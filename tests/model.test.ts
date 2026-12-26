import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import { analyze, CATALOG, MODELS, modelReady, type Usage } from '../server/model.ts'
import { isSafePatch, resolveEdit, targetsFor } from '../server/modelPatch.ts'
import { excerpt } from '../server/modelPrivacy.ts'

// Recorded protocol shapes only. These tests must never contact a real service.
const fixtureKey = 'mock-provider-key-for-test-only'
const originalFetch = globalThis.fetch
const originalKey = process.env.FORTYTWO_API_KEY
type RequestBody = {
  max_tokens: number
  model: string
  messages: { role: string; content: string | { type: string; image_url?: { url: string } }[] }[]
  reasoning_effort: string
  tool_choice?: string
  response_format?: { json_schema: { strict: boolean } }
  stream_options: { include_usage: boolean }
}
let replies: Response[]
let requests: RequestBody[]
let events: string[]
let ledger: Usage[]
beforeEach(() => {
  requests = []
  replies = []
  events = []
  ledger = []
  process.env.FORTYTWO_API_KEY = fixtureKey
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.fortytwo.network/v1/chat/completions')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + fixtureKey)
    requests.push(JSON.parse(init?.body as string))
    return replies.shift()!
  }
})
afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalKey === undefined) delete process.env.FORTYTWO_API_KEY
  else process.env.FORTYTWO_API_KEY = originalKey
})

const task = {
  evidence: { samples: [{ findings: ['invalid role'], checks: [] }] },
  budgetUsd: 0.25,
  onEvent: (message: string) => events.push(message),
  onUsage: (entry: Usage) => ledger.push(entry),
}
const before = '<div class="chapters" aria-label="Scenes">'
const after = '<div class="chapters" aria-label="Scenes" role="group">'
const source = before + '</div>'
const wirePatch = {
  target: 'T1',
  attribute: 'role',
  value: 'group',
  benefit: 'Valid accessible name',
  risk: 'Extra group announcement',
}
const patch = {
  find: before,
  replace: after,
  benefit: 'Valid accessible name',
  risk: 'Extra group announcement',
}
const hypothesis = {
  title: 'Role',
  impact: 'medium',
  cause: 'Generic container',
  recommendation: 'Group controls',
  x: 25,
  y: 35,
}
const analysis = { summary: 'One observation · β', hypotheses: [hypothesis], tests: ['Run axe'], patch: null }
const billed = {
  choices: [],
  usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 500 }, completion_tokens: 100 },
}

function stream(chunks: unknown[], done = true) {
  const raw =
    ': keepalive\r\n\r\n' +
    chunks.map((c) => 'data: ' + JSON.stringify(c) + '\r\n\r\n').join('') +
    (done ? 'data: [DONE]\n\n' : '')
  const bytes = new TextEncoder().encode(raw)
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7))
        controller.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream; charset=UTF-8' } },
  )
}
const delta = (value: unknown, finish_reason: string | null = null) => ({
  choices: [{ delta: value, finish_reason }],
})
const answer = (result: unknown = analysis) =>
  stream([
    delta({ reasoning: 'PRIVATE', reasoning_details: [{ value: 'PRIVATE' }] }),
    delta({ content: JSON.stringify(result).slice(0, 11) }),
    delta({ content: JSON.stringify(result).slice(11) }, 'stop'),
    billed,
  ])
const inspect = (file = 'index.html') =>
  stream([
    delta({
      tool_calls: [
        {
          index: 0,
          type: 'function',
          id: 'call_1',
          function: { name: 'inspect_index', arguments: '{"file":' },
        },
      ],
    }),
    delta({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(file) + '}' } }] }, 'tool_calls'),
    billed,
  ])
const declined = (code: string, status = 429, wait = '0') =>
  Response.json({ error: { code, message: 'PRIVATE' } }, { status, headers: { 'Retry-After': wait } })

test('preflight blocks missing server key, out-of-policy requests, and insufficient or invalid budgets', async () => {
  assert.equal(modelReady(), true)
  for (const config of [
    { model: 'anything:free' },
    { effort: 'other' },
    { budgetUsd: 0.001 },
    { budgetUsd: NaN },
    { budgetUsd: Infinity },
    { screenshot: Buffer.from('bad') },
    { signal: AbortSignal.abort() },
  ]) {
    const result = await analyze({ ...task, ...config })
    assert.ok(result.error)
    assert.equal(result.usage.calls, 0)
  }
  delete process.env.FORTYTWO_API_KEY
  assert.equal(modelReady(), false)
  assert.match((await analyze(task)).error!, /FORTYTWO_API_KEY/)
  assert.equal(requests.length, 0)
})

test('streamed tool and structured vision round trip keeps reasoning, secrets and URL queries private', async () => {
  replies.push(inspect(), answer({ ...analysis, patch: wirePatch }))
  const evidence = {
    ...task.evidence,
    headers: { cookie: 'PRIVATE' },
    url: 'https://example.org/page?q=PRIVATE',
    error: fixtureKey,
  }
  const screenshot = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const result = await analyze({
    ...task,
    effort: 'xhigh',
    evidence,
    source: source + '<script>let api_key="PRIVATE"</script>',
    screenshot,
  })
  assert.equal(result.model, MODELS[0])
  assert.deepEqual(result.analysis, { ...analysis, patch })
  assert.deepEqual(result.usage, {
    calls: 2,
    input: 2000,
    cached: 1000,
    output: 200,
    costUsd: 0.00041,
    reservedUsd: 0,
  })
  assert.deepEqual(
    ledger.map((x) => x.reservedUsd > 0),
    [true, false, true, false],
  )
  assert.equal(requests[0].tool_choice, 'required')
  const final = requests[1]
  assert.equal(final.reasoning_effort, 'xhigh')
  assert.equal(final.response_format?.json_schema.strict, true)
  assert.equal(final.stream_options.include_usage, true)
  assert.equal(final.messages.at(-2)?.role, 'tool')
  assert.match(JSON.stringify(final.messages.at(-1)), /data:image\/png;base64,/)
  assert.doesNotMatch(JSON.stringify([requests, events, result]), /PRIVATE|mock-provider-key/)
  assert.ok(events.some((v) => v.includes('inspect_index')))
})

test('each model receives identical audit messages and settles its own list price', async () => {
  const costs: number[] = []
  for (const { id } of CATALOG) {
    replies.push(answer())
    const result = await analyze({ ...task, model: id })
    assert.equal(result.analysis?.summary, analysis.summary)
    assert.equal(result.protocol, 'laserlab-html-v3')
    assert.equal(result.prices?.input, CATALOG.find((entry) => entry.id === id)?.input)
    assert.equal(result.analysis?.hypotheses[0].x, null)
    assert.equal(result.usage.calls, 1)
    costs.push(result.usage.costUsd)
    assert.deepEqual(requests.at(-1)?.messages, requests[0].messages)
  }
  assert.deepEqual(costs, [0.000205, 0.000137, 0.000068])
})

test('a clean audit distinguishes model abstention from a speculative edit blocked by LaserLab', async () => {
  const evidence = { samples: [{ findings: [], checks: [{ passed: true }] }] }
  const clean = { ...analysis, hypotheses: [], summary: 'All checks passed.' }
  replies.push(inspect(), answer(clean), inspect(), answer({ ...clean, patch: wirePatch }))
  const abstained = await analyze({ ...task, evidence, source })
  assert.equal(abstained.patchNote, 'Model returned no proposed change.')
  assert.deepEqual(abstained.analysis, clean)
  const blocked = await analyze({ ...task, evidence, source })
  assert.match(blocked.patchNote!, /blocked a model edit/)
  assert.equal(blocked.analysis?.patch, null)
  assert.equal(blocked.usage.reservedUsd, 0)
  assert.equal(blocked.usage.costUsd, abstained.usage.costUsd)
  assert.ok(events.includes(blocked.patchNote!))
  assert.doesNotMatch(JSON.stringify(events), /edit validated/)
})

test('a failed check in a later sample remains actionable even without a separate finding', async () => {
  const samples = [true, false].map((passed) => ({ findings: [], checks: [{ passed }] }))
  replies.push(inspect(), answer({ ...analysis, patch: wirePatch }))
  const result = await analyze({ ...task, source, evidence: { samples } })
  assert.deepEqual(result.analysis?.patch, patch)
  assert.equal(result.patchNote, undefined)
})

test('HTML excerpts retain ordinary tags but exclude forms, comments, script bodies, and URL credentials', () => {
  const privateContent = [
    '<!-- PRIVATE -->',
    '<style>.PRIVATE{}</style>',
    '<script>var hidden = "PRIVATE"</script>',
    '<input type="hidden" value="PRIVATE">',
    '<textarea>PRIVATE</textarea>',
    '<template>PRIVATE</template>',
    '<p data-hidden="PRIVATE" onclick="PRIVATE()">Public</p>',
    '<meta name="csrf" content="PRIVATE">',
    '<a href="https://PRIVATE:PRIVATE@example.org/page?secret=PRIVATE#PRIVATE">Example</a>',
    '<script>var hidden="PRIVATE"',
    '<textarea>PRIVATE',
    '<input value="PRIVATE',
  ]
  for (const part of privateContent) {
    const text = excerpt(before + part, fixtureKey)
    assert.equal(text.includes(before), true)
    assert.equal(text.includes('PRIVATE'), false)
  }
})

test('retries only documented admission errors within the wait limit', async () => {
  replies.push(declined('rate_limit_exceeded'), declined('server_draining', 503), answer())
  const result = await analyze(task)
  assert.equal(result.usage.calls, 3)
  assert.equal(result.usage.costUsd, 0.000205)
  assert.equal(result.usage.reservedUsd, 0)
  for (const response of [
    declined('billing_limit_exceeded'),
    declined('rate_limit_exceeded', 429, '3610'),
    declined('invalid_api_key', 401),
  ]) {
    replies.push(response)
    const failed = await analyze(task)
    assert.ok(failed.error)
    assert.equal(failed.usage.calls, 1)
    assert.equal(failed.usage.reservedUsd, 0)
    assert.doesNotMatch(JSON.stringify(failed), /PRIVATE/)
  }
})

test('ambiguous stream charges keep their reservation and never trigger another request', async () => {
  for (const response of [
    declined('upstream_timeout', 504),
    stream([delta({ content: 'PRIVATE' })], false),
    stream([{ error: { message: 'PRIVATE' } }]),
    stream([{ model: 'surprise/alias' }, billed]),
    stream([]),
  ]) {
    replies.push(response)
    const result = await analyze(task)
    assert.ok(result.error)
    assert.equal(result.usage.calls, 1)
    assert.ok(result.usage.reservedUsd > 0.24)
    assert.doesNotMatch(JSON.stringify([result, events]), /PRIVATE/)
  }
})

test('cancelling an in-flight request holds its maximum and discards diagnostics', async () => {
  const cancel = new AbortController()
  globalThis.fetch = async (_, init) => {
    assert.ok(init?.signal)
    cancel.abort(new Error('PRIVATE'))
    init.signal.throwIfAborted()
    return answer()
  }
  const result = await analyze({ ...task, signal: cancel.signal })
  assert.equal(result.error, 'Analysis cancelled.')
  assert.equal(result.usage.calls, 1)
  assert.equal(result.usage.reservedUsd, 0.25)
  assert.deepEqual(ledger.at(-1), result.usage)
  assert.doesNotMatch(JSON.stringify([events, result]), /PRIVATE/)
})

test(
  'abort before headers releases the worker and closes a late response without accepting usage',
  { timeout: 3000 },
  async () => {
    let deliver!: (response: Response) => void
    const controller = new AbortController()
    globalThis.fetch = () =>
      new Promise<Response>((resolve) => {
        deliver = resolve
      })
    const pending = analyze({ ...task, signal: controller.signal })
    controller.abort()
    const result = await pending
    assert.equal(result.error, 'Analysis cancelled.')
    assert.equal(result.requests?.[0].status, 'cancelled')
    assert.equal(result.usage.reservedUsd, 0.25)
    let closed = false
    deliver(
      new Response(
        new ReadableStream({
          cancel() {
            closed = true
          },
        }),
      ),
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(closed, true)
    assert.equal(ledger.length, 1)
  },
)

test('second request rechecks available budget, wrong tool arguments stop the run', async () => {
  replies.push(inspect())
  const denied = await analyze({ ...task, source, budgetUsd: 0.23605 })
  assert.match(denied.error!, /budget/)
  assert.equal(denied.usage.calls, 1)
  replies.push(inspect('another.txt'))
  const rejected = await analyze({ ...task, source })
  assert.match(rejected.error!, /tool/)
  assert.equal(rejected.usage.calls, 1)
})

test('invalid results are discarded without losing settled costs or exposing raw output', async () => {
  for (const response of [answer({ ...analysis, private: 'PRIVATE' }), stream([billed], false)]) {
    replies.push(response)
    const result = await analyze(task)
    assert.ok(result.error)
    assert.equal(result.analysis, undefined)
    assert.equal(result.usage.costUsd, 0.000205)
    assert.equal(result.usage.reservedUsd, 0)
    assert.doesNotMatch(JSON.stringify([result, events]), /PRIVATE/)
  }
  replies.push(inspect(), answer({ ...analysis, patch: { ...wirePatch, value: 'group onclick="x()"' } }))
  const refused = await analyze({ ...task, source })
  assert.equal(refused.analysis?.patch, null)
  assert.match(refused.patchNote!, /Patch rejected/)
})

test('provider output allowance, long reasoning stream and ten recommendations survive past the old ceiling', async () => {
  const large = { ...analysis, hypotheses: Array.from({ length: 10 }, () => hypothesis) }
  const frames = Array.from({ length: 140 }, () => delta({ reasoning: 'PRIVATE'.repeat(9000) }))
  const data = [
    ...frames,
    delta({ content: JSON.stringify(large) }, 'stop'),
    { choices: [], usage: { prompt_tokens: 8192, completion_tokens: 24500 } },
  ].map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n')
  replies.push(
    new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder()
          for (const d of data) c.enqueue(enc.encode(d))
          c.enqueue(enc.encode('data: [DONE]\n\n'))
          c.close()
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    ),
  )
  const result = await analyze({ ...task, effort: 'max', budgetUsd: 199 })
  assert.equal(requests[0].max_tokens, 393216)
  assert.equal(result.analysis?.hypotheses.length, 10)
  assert.equal(result.usage.output, 24500)
  assert.equal(result.usage.reservedUsd, 0)
  assert.doesNotMatch(JSON.stringify([result, events]), /PRIVATE/)
})
test('explicitly uncapped requests use the full model window and still record cost', async () => {
  replies.push(answer())
  const result = await analyze({ ...task, budgetUsd: null })
  assert.ok(result.analysis)
  assert.equal(requests[0].max_tokens, 393216)
  assert.ok(result.usage.costUsd > 0)
  assert.equal(result.usage.reservedUsd, 0)
})

test('a settled length stop retries only that pass, bills both attempts and never accepts partial JSON', async () => {
  const cutoff = () => stream([delta({ content: 'PRIVATE' }, 'length'), billed])
  replies.push(cutoff(), answer(), cutoff(), cutoff())
  const ok = await analyze({ ...task, budgetUsd: 200, effort: 'max' })
  assert.ok(ok.analysis)
  assert.equal(ok.usage.calls, 2)
  assert.equal(ok.usage.costUsd, 0.00041)
  assert.equal(requests[1].reasoning_effort, 'high')
  assert.doesNotMatch(JSON.stringify(requests[1]), /PRIVATE/)
  const bad = await analyze({ ...task, budgetUsd: 200 })
  assert.match(bad.error!, /both attempts/)
  assert.equal(bad.analysis, undefined)
  assert.equal(bad.usage.calls, 2)
  assert.equal(bad.usage.reservedUsd, 0)
})

test('patch guard checks actual HTML contexts, uniqueness, changed attributes and value grammar', () => {
  const change = { file: 'index.html', before, after }
  assert.equal(isSafePatch(change, source), true)
  assert.equal(
    isSafePatch({ ...change, before: '<html>', after: '<html lang="en-US">' }, '<!doctype html><html>'),
    true,
  )
  assert.equal(
    isSafePatch(
      { ...change, before: '<img src="x">', after: '<img loading="lazy" src="x">' },
      '<img src="x">',
    ),
    true,
  )
  for (const page of [
    '',
    source + source,
    '<!--' + source + '-->',
    '<script>' + source + '</script>',
    '<template>' + source + '</template>',
  ]) {
    assert.equal(isSafePatch(change, page), false)
  }
  for (const invalid of [
    after + '<br>',
    after.replace('group', 'region" tabindex="0'),
    after.replace('group', 'alert'),
    after.replace('group', 'group" ROLE="group'),
    after.replace('group', 'group&'),
    after.replace('role', 'id'),
    after.replace('Scenes', 'Other'),
    after.replace('class', 'CLASS'),
    after.replace('div ', 'div\u00a0'),
  ]) {
    assert.equal(isSafePatch({ ...change, after: invalid }, source), false)
  }
  assert.equal(isSafePatch({ ...change, file: 'other.html' }, source), false)
})

test('model edits resolve stable IDs and preserve the original HTML outside one attribute', () => {
  const text = '<html lang="en"><body><button id="toggle" aria-pressed="false"></button></body></html>'
  const targets = targetsFor(text)
  const edit = { target: 'T2', attribute: 'aria-label', value: 'Favorite' }
  const result = resolveEdit(edit, targets, text, text)
  assert('change' in result)
  assert.equal(result.change.after, '<button id="toggle" aria-pressed="false" aria-label="Favorite">')
  const revised = resolveEdit({ ...edit, target: 'T1', attribute: 'lang', value: 'fr' }, targets, text, text)
  assert('change' in revised)
  assert.equal(revised.change.after, '<html lang="fr">')
  for (const changes of [
    { target: 'T0' },
    { attribute: 'onclick' },
    { value: 'bad" autofocus' },
    { value: '<img>' },
    { attribute: 'lang' },
  ]) {
    assert('reason' in resolveEdit({ ...edit, ...changes }, targets, text, text))
  }
  assert(!targetsFor('<button></button><button></button>').length)
  assert(!targetsFor('<script><button id="fake"></button></script>').some((t) => t.tag.includes('fake')))
  assert('reason' in resolveEdit(edit, targets, text, text.replace('toggle', 'changed')))
})
