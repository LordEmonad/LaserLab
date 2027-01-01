import assert from 'node:assert/strict'
import test from 'node:test'
import { ModelError, readStream, type Counts } from '../server/modelStream'

const frame = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\n\n'
const usage = { prompt_tokens: 10, completion_tokens: 5 }
const choice = (delta: unknown, finish_reason: string | null = null) =>
  frame({ choices: [{ index: 0, delta, finish_reason }] })

async function streamReply(source: string) {
  const counts: Counts[] = []
  const result = await readStream(
    new Response(source, { headers: { 'Content-Type': 'text/event-stream' } }),
    'fortytwo/laser-blue',
    (c) => counts.push(c),
    new AbortController().signal,
    () => {},
  )
  return { result, counts }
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
  const { result } = await streamReply(
    choice(
      { tool_calls: [{ id: 'only', function: { name: 'open_workspace_tool', arguments: '' } }] },
      'stop',
    ) +
      frame({ choices: [], usage }) +
      'data: [DONE]\n\n',
  )
  assert.equal(result.finish, 'tool_calls')
  assert.deepEqual(result.calls, [{ index: 0, id: 'only', name: 'open_workspace_tool', args: '{}' }])
})

test('plain text replies still complete as stop with no tool calls', async () => {
  const { result } = await streamReply(
    choice({ content: 'Hello' }, 'stop') + frame({ choices: [], usage }) + 'data: [DONE]\n\n',
  )
  assert.equal(result.finish, 'stop')
  assert.equal(result.content, 'Hello')
  assert.deepEqual(result.calls, [])
})

test('a missing final usage still fails closed', async () => {
  await assert.rejects(
    streamReply(choice({ content: 'Hello' }, 'stop') + 'data: [DONE]\n\n'),
    (e: unknown) => e instanceof ModelError && /usage/i.test(e.message),
  )
})
