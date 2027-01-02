import assert from 'node:assert/strict'
import test from 'node:test'
import { ModelError, readStream, type Counts } from '../server/modelStream'
import { readChatReply } from '../server/readChatReply'
import type { StreamStats } from '../shared'

const frame = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\n\n'
const usage = { prompt_tokens: 10, completion_tokens: 5 }
const choice = (delta: unknown, finish_reason: string | null = null) =>
  frame({ choices: [{ index: 0, delta, finish_reason }] })

function packets(...chunks: (string | Uint8Array)[]) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      controller.close()
    },
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

async function streamReply(source: string) {
  const counts: Counts[] = []
  const snapshots: StreamStats[] = []
  const result = await readStream(
    packets(source),
    'fortytwo/laser-blue',
    (c) => counts.push(c),
    new AbortController().signal,
    (stats) => snapshots.push(stats),
  )
  return { result, counts, snapshots }
}

test('streamed parallel tool calls keep their own ids, names and split arguments', async () => {
  const { result } = await streamReply(
    choice({
      tool_calls: [
        {
          index: 0,
          id: 'call_a',
          type: 'function',
          function: { name: 'read_source', arguments: '{"file":' },
        },
        {
          index: 1,
          id: 'call_b',
          type: 'function',
          function: { name: 'search_source', arguments: '{"query":' },
        },
      ],
    }) +
      choice({ tool_calls: [{ index: 1, function: { arguments: '"ship"}' } }] }) +
      choice({ tool_calls: [{ index: 0, function: { arguments: '"index.html"}' } }] }, 'tool_calls') +
      frame({ choices: [], usage }) +
      'data: [DONE]\n\n',
  )
  assert.equal(result.finish, 'tool_calls')
  assert.deepEqual(result.calls, [
    { index: 0, id: 'call_a', name: 'read_source', args: '{"file":"index.html"}' },
    { index: 1, id: 'call_b', name: 'search_source', args: '{"query":"ship"}' },
  ])
  assert.equal(result.name, 'read_source')
  assert.equal(result.args, '{"file":"index.html"}')
})

test('stop alongside tool calls is treated as a tool step, and empty arguments become an object', async () => {
  const { result, snapshots } = await streamReply(
    choice(
      { tool_calls: [{ id: 'only', function: { name: 'open_workspace_tool', arguments: '' } }] },
      'stop',
    ) +
      frame({ choices: [], usage }) +
      'data: [DONE]\n\n',
  )
  assert.equal(result.finish, 'tool_calls')
  assert.deepEqual(result.calls, [{ index: 0, id: 'only', name: 'open_workspace_tool', args: '{}' }])
  assert.equal(snapshots[0].toolChars, 0)
  assert.equal(snapshots[0].toolUpdates, 1)
  assert.equal(snapshots[0].firstOutput, snapshots[0].firstPacket)
})

test('plain text replies still complete as stop with no tool calls', async () => {
  const { result, snapshots } = await streamReply(
    choice({ content: 'Hello' }, 'stop') + frame({ choices: [], usage }) + 'data: [DONE]\n\n',
  )
  assert.equal(result.finish, 'stop')
  assert.equal(result.content, 'Hello')
  assert.deepEqual(result.calls, [])
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].answerChars, 5)
  assert.equal(snapshots[0].toolChars, 0)
  assert.equal(snapshots[0].firstOutput, snapshots[0].lastOutput)
})

test('a missing final usage still fails closed', async () => {
  await assert.rejects(
    streamReply(choice({ content: 'Hello' }, 'stop') + 'data: [DONE]\n\n'),
    (e: unknown) => e instanceof ModelError && /usage/i.test(e.message),
  )
})

test('progress distinguishes transport, reasoning, and parallel argument fragments without leaking data', async (t) => {
  let now = 1700000000000
  t.mock.method(Date, 'now', () => now)
  const snapshots: StreamStats[] = []
  const prefix = '{"file":'
  const suffix = '"café.txt"}'
  const other = '{"query":"PRIVATE_QUERY"}'
  const partial = Buffer.from(choice({ tool_calls: [{ index: 0, function: { arguments: suffix } }] }))
  const split = partial.indexOf('é') + 1
  const response = packets(
    ': PRIVATE_HEARTBEAT\n\n',
    choice({ role: 'assistant', content: '' }),
    choice({
      reasoning: 'PRIVATE_TRACE',
      reasoning_content: 'PRIVATE_MIRROR',
      reasoning_details: ['PRIVATE_DETAIL'],
    }),
    choice({
      tool_calls: [
        { index: 0, id: 'PRIVATE_ID', function: { name: 'PRIVATE_TOOL', arguments: prefix } },
        { index: 1, id: 'PRIVATE_ID_2', function: { name: 'PRIVATE_TOOL_2', arguments: null } },
      ],
    }),
    partial.subarray(0, split),
    Buffer.concat([
      partial.subarray(split),
      Buffer.from(choice({ tool_calls: [{ index: 1, function: { arguments: other } }] }, 'tool_calls')),
    ]),
    frame({ choices: [], usage }) + 'data: [DONE]\n\n',
  )
  const counts: Counts[] = []
  const reply = await readStream(
    response,
    'fortytwo/laser-blue',
    (c) => counts.push(c),
    new AbortController().signal,
    (stats) => {
      snapshots.push(stats)
      now += 10
    },
  )
  assert.deepEqual(counts, [usage])
  assert.equal(reply.calls[0].args, prefix + suffix)
  assert.equal(reply.calls[1].args, other)
  assert.equal(snapshots.length, 7)
  const first = 1700000000000
  assert.ok(snapshots.every((s) => s.firstPacket === first))
  assert.deepEqual(
    snapshots.map((s) => s.lastPacket),
    snapshots.map((_, i) => first + i * 10),
  )
  assert.deepEqual(
    snapshots.map((s) => s.firstOutput),
    [undefined, undefined, ...Array(5).fill(first + 20)],
  )
  assert.deepEqual(
    snapshots.map((s) => s.lastOutput),
    [undefined, undefined, first + 20, first + 30, first + 30, first + 50, first + 50],
  )
  assert.equal(snapshots[2].reasoningUpdates, 1)
  assert.equal(snapshots[3].toolChars, prefix.length)
  assert.equal(snapshots[4].toolChars, prefix.length)
  assert.equal(snapshots[5].toolChars, (prefix + suffix + other).length)
  assert.equal(snapshots[6].toolUpdates, 4)
  assert.doesNotMatch(JSON.stringify(snapshots), /PRIVATE_|café/)
})

test('keepalives and usage alone never count as model output', async () => {
  const { snapshots } = await streamReply(
    ': ping\n\n' + choice({}, 'length') + frame({ choices: [], usage }) + 'data: [DONE]\n\n',
  )
  assert.equal(snapshots.length, 1)
  assert.equal(typeof snapshots[0].firstPacket, 'number')
  assert.equal(snapshots[0].firstOutput, undefined)
  assert.equal(snapshots[0].lastOutput, undefined)
  assert.equal(snapshots[0].toolChars, 0)
})

test('chat progress remains numeric and usage settles even when a split credential blocks a reply', async () => {
  const previous = process.env.FORTYTWO_API_KEY
  const key = 'synthetic-stream-credential'
  process.env.FORTYTWO_API_KEY = key
  try {
    const snapshots: StreamStats[] = []
    const counts: Counts[] = []
    let visible = ''
    const response = packets(
      choice({ content: 'Hello synthetic-stream-' }),
      choice({ content: 'credential' }),
      choice({ tool_calls: [{ id: 'test', function: { name: 'example', arguments: key } }] }, 'tool_calls'),
      frame({ choices: [], usage }) + 'data: [DONE]\n\n',
    )
    await assert.rejects(
      readChatReply(
        response,
        'openai/gpt-4.1-mini',
        (c) => counts.push(c),
        new AbortController().signal,
        (stats) => snapshots.push(stats),
        {
          text: (part) => {
            visible += part
          },
          cite: () => assert.fail(),
        },
      ),
      /configured credential/,
    )
    assert.equal(visible, 'Hello ')
    assert.deepEqual(counts, [usage])
    assert.equal(snapshots.length, 4)
    assert.ok(snapshots.every((s) => Object.values(s).every(Number.isFinite)))
    assert.equal(snapshots.at(-1)?.toolChars, key.length)
    assert.equal(snapshots[0].firstOutput, snapshots[0].firstPacket)
    assert.doesNotMatch(JSON.stringify(snapshots), /synthetic|credential|Hello/)
  } finally {
    if (previous === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = previous
  }
})
