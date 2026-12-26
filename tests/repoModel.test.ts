import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { analyze, type ModelTask, type Usage } from '../server/model.ts'
import type { RepoTask } from '../server/repoModel.ts'
import type { RepoEdit } from '../repository.ts'

// All excerpts and server events here are synthetic. No disk or provider access.
const key = 'fixture-key-not-for-real-inference'
const original = { fetch: globalThis.fetch, key: process.env.FORTYTWO_API_KEY }
type Body = {
  messages: { role: string; content?: string }[]
  tools?: { function: { name: string } }[]
  response_format?: { json_schema: { strict: boolean; name: string } }
  tool_choice?: string
  reasoning_effort: string
}
let requests: Body[], replies: Response[], events: string[], usage: Usage[]
beforeEach(() => {
  process.env.FORTYTWO_API_KEY = key
  requests = []
  replies = []
  events = []
  usage = []
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.fortytwo.network/v1/chat/completions')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + key)
    requests.push(JSON.parse(String(init?.body)))
    return replies.shift()!
  }
})
afterEach(() => {
  globalThis.fetch = original.fetch
  if (original.key === undefined) delete process.env.FORTYTWO_API_KEY
  else process.env.FORTYTWO_API_KEY = original.key
})
const repo: RepoTask = {
  goal: 'Make the tax rate configurable in the cart.',
  map: {
    files: 3,
    lines: 54,
    bytes: 1560,
    excluded: 1,
    tests: 1,
    hash: 'PRIVATE_HASH',
    languages: [{ name: 'TypeScript', files: 3, lines: 54 }],
    packages: [{ file: 'package.json', scripts: ['test', 'do PRIVATE_COMMAND'], dependencies: 4 }],
  },
  checks: [{ name: 'Type check', status: 'passed', detail: 'Three source files' }],
  findings: [],
  contexts: [
    { file: 'src/cart.ts', line: 11, text: 'const password = "PRIVATE_PASSWORD";\nexport const tax = 0.1;' },
    { file: 'src/shop.ts', line: 1, text: 'const total = due * (1 + tax);' },
    { file: 'src/unrelated.ts', line: 2, text: 'const value = "PRIVATE_OTHER";' },
    { file: '../private.ts', line: 1, text: 'PRIVATE_PATH' },
    { file: 'src/cart.test.ts', line: 1, text: 'expect(tax).toBe(0.1);' },
    { file: 'vite.config.ts', line: 1, text: 'export const port = 3000;' },
  ],
}
const patch: RepoEdit = {
  file: 'src/cart.ts',
  before: 'export const tax = 0.1;',
  after: 'export const tax = (rate = 0.1) => rate;',
  title: 'Accept a rate',
  benefit: 'Preserve the current default.',
  risk: 'Update existing callers.',
}
const second: RepoEdit = {
  ...patch,
  file: 'src/shop.ts',
  before: 'const total = due * (1 + tax);',
  after: 'const total = due * (1 + tax());',
}
function run(repository: RepoTask, options: Partial<ModelTask> = {}) {
  return analyze({
    repository,
    budgetUsd: 0.25,
    effort: 'high',
    evidence: {
      samples: [
        {
          device: 'mobile',
          metrics: { lcpMs: 450 },
          checks: [{ name: 'Open cart', passed: true }],
          findings: [],
        },
      ],
    },
    onEvent: (e) => events.push(e),
    onUsage: (u) => usage.push(u),
    ...options,
  })
}
function stream(chunks: unknown[]) {
  const billing = { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } }
  const raw =
    [...chunks, billing].map((c) => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n'
  return new Response(raw, { headers: { 'Content-Type': 'text/event-stream' } })
}
const delta = (value: unknown, finish_reason: string | null = null) => ({
  choices: [{ delta: value, finish_reason }],
})
const inspect = (args: unknown = { ids: ['S1', 'S2'] }, name = 'inspect_repo') =>
  stream([
    delta(
      { tool_calls: [{ id: 'call_1', index: 0, function: { name, arguments: JSON.stringify(args) } }] },
      'tool_calls',
    ),
  ])
const answer = (edits: RepoEdit[] = []) =>
  stream([
    delta({ reasoning: 'PRIVATE_REASONING' }),
    delta(
      {
        content: JSON.stringify({
          summary: 'The cart currently applies a fixed rate.',
          hypotheses: [
            {
              file: 'src/cart.ts',
              line: 12,
              title: 'Fixed rate',
              cause: 'Literal tax rate',
              recommendation: 'Accept a rate',
              impact: 'medium',
            },
          ],
          tests: ['Check zero and default rates'],
          edits,
        }),
      },
      'stop',
    ),
  ])

test('goal-driven tool selects only authorized excerpts and returns coordinated edits with reported usage', async () => {
  replies.push(inspect(), answer([patch, second]))
  const result = await run(repo)
  assert.equal(result.error, undefined)
  assert.equal(result.protocol, 'laserlab-repo-v1')
  assert.deepEqual(result.repoEdits, [patch, second])
  assert.equal(result.analysis?.patch, null)
  assert.match(result.analysis!.hypotheses[0].title, /src\/cart\.ts:12/)
  assert.deepEqual(result.analysis?.tests, ['Check zero and default rates'])
  assert.equal(requests[0].tools?.[0].function.name, 'inspect_repo')
  assert.equal(requests[0].tool_choice, 'required')
  assert.match(JSON.stringify(requests[0]), /tax rate configurable/)
  assert.match(JSON.stringify(requests[0]), /lcpMs/)
  assert.doesNotMatch(JSON.stringify(requests[0]), /export const tax/)
  assert.match(JSON.stringify(requests[1]), /export const tax/)
  assert.equal(requests[1].tool_choice, 'none')
  assert.equal(requests[1].reasoning_effort, 'high')
  assert.equal(requests[1].response_format?.json_schema.name, 'repository')
  assert.equal(requests[1].response_format?.json_schema.strict, true)
  assert.doesNotMatch(JSON.stringify([events, requests, result]), /PRIVATE_|fixture-key/)
  assert.deepEqual(
    usage.map((u) => u.reservedUsd > 0),
    [true, false, true, false],
  )
  assert.deepEqual(result.usage, {
    calls: 2,
    input: 2000,
    cached: 0,
    output: 200,
    costUsd: 0.00063,
    reservedUsd: 0,
  })
})

test('public review plans are validated and scrubbed before display and subsequent requests', async () => {
  replies.push(
    inspect({ ids: ['S1'], plan: { analysis: 'Check the configured rate. api_key=PRIVATE_VALUE' } }),
    answer(),
  )
  const result = await run(repo)
  assert.match(result.requests![0].plan!.analysis!, /Check the configured rate/)
  assert.doesNotMatch(JSON.stringify([requests, events, result]), /PRIVATE_/)
  assert.equal(result.requests?.[0].files?.[0].file, 'src/cart.ts')
  assert.equal(result.requests?.[1].reasoningUpdates, 1)
  assert.equal(result.requests?.[1].tokens?.output, 100)
  replies.push(inspect({ ids: ['S1'], plan: { analysis: 'One check', file: 'foo' } }))
  const malformed = await run(repo)
  assert.match(malformed.error!, /Rejected/)
  assert.equal(malformed.usage.calls, 1)
})

test('metadata-only mode gives an explanation, never attaching other source or permitting edits', async () => {
  replies.push(answer([patch]))
  const result = await run(
    { ...repo, goal: 'Explain the map', contexts: [] },
    {
      source: 'PRIVATE_HTML',
      screenshot: Buffer.from('PRIVATE_SCREEN'),
      evidence: { samples: [] },
    },
  )
  assert.equal(result.usage.calls, 1)
  assert.equal(requests[0].tools, undefined)
  assert.doesNotMatch(JSON.stringify(requests), /PRIVATE_|export const tax|inspect_index/)
  assert.ok(result.analysis?.summary)
  assert.deepEqual(result.repoEdits, [])
  assert.match(result.patchNote!, /Rejected/)
})

test('unauthorized functions, unknown IDs, extra paths and repeated IDs stop before any source disclosure', async () => {
  for (const reply of [
    inspect({ ids: ['S1'] }, 'read_file'),
    inspect({ ids: ['S1', 'S1'] }),
    inspect({ ids: ['S99'] }),
    inspect({ ids: ['S1'], file: 'src/cart.ts' }),
  ]) {
    replies.push(reply)
    const result = await run(repo)
    assert.match(result.error!, /Rejected/)
    assert.equal(result.usage.calls, 1)
  }
  assert.doesNotMatch(JSON.stringify(requests), /export const tax|PRIVATE_/)
})

test('ambiguous, overlapping, secret, uninspected, test or configuration edits reject the entire group', async () => {
  const changes = [
    { ...second, before: 'unseen' },
    { ...second, after: key },
    { ...second, file: '../private.ts' },
    { ...patch, before: 'tax = 0.1;' },
    { ...second, file: 'src/cart.test.ts', before: 'expect(tax).toBe(0.1);' },
    { ...second, file: 'vite.config.ts', before: 'export const port = 3000;' },
    { ...second, file: 'src/unrelated.ts', before: 'const value' },
    { ...second, before: 't' },
  ]
  for (const change of changes) {
    replies.push(inspect({ ids: ['S1', 'S2', 'S4', 'S5'] }), answer([patch, change]))
    const result = await run(repo)
    assert.equal(result.error, undefined)
    assert.ok(result.analysis?.summary)
    assert.deepEqual(result.repoEdits, [])
    assert.match(result.patchNote!, /Rejected/)
    assert.doesNotMatch(JSON.stringify(result), /fixture-key/)
  }
})

const verification: RepoTask = {
  ...repo,
  proof: { type: 'source', title: 'Incorrect tax', code: 'tax', targets: ['src/cart.ts:12'] },
}
const invalid = { ...patch, before: 'PRIVATE_MISTYPED_SOURCE', after: 'PRIVATE_REJECTED_TEXT' }
const reference = { ...patch, before: '@S1:12' }

test('a correctable mismatch receives local feedback and gets a trial with exact inspected source', async () => {
  const trials: RepoEdit[][] = []
  replies.push(inspect(), answer([invalid, second]), answer([reference, second]))
  const result = await run(verification, {
    onTrial: async (edits) => {
      trials.push(edits)
      return undefined
    },
  })
  assert.equal(result.error, undefined)
  assert.deepEqual(
    result.requests?.map((q) => q.phase),
    ['selection', 'analysis', 'correction'],
  )
  assert.match(result.requests![1].validation!, /Edit 1 \(src\/cart\.ts\).*No exact match/)
  assert.match(requests[2].messages.at(-1)!.content!, /No exact match/)
  assert.equal(requests[2].tool_choice, 'none')
  assert.match(JSON.stringify(requests[1]), /@S1:12/)
  assert.doesNotMatch(JSON.stringify([result, events, requests]), /PRIVATE_|fixture-key/)
  assert.deepEqual(trials, [[patch, second]])
  assert.equal(result.usage.calls, 3)
  assert.equal(result.usage.costUsd, 0.000945)
  assert.equal(result.usage.reservedUsd, 0)
  assert.equal(result.patchNote, undefined)
})

test('each proposal can be corrected once independently of the measured revision', async () => {
  replies.push(
    inspect(),
    answer([invalid]),
    answer([reference]),
    answer([{ ...patch, before: '@S2:12' }]),
    answer([{ ...reference, after: 'export const tax = 0.2;' }]),
  )
  const attempts: number[] = []
  const result = await run(verification, {
    onTrial: async (_, attempt) => {
      attempts.push(attempt)
      return attempt === 1 ? 'Target still fails' : undefined
    },
  })
  assert.deepEqual(attempts, [1, 2])
  assert.deepEqual(
    result.requests?.map((q) => q.phase),
    ['selection', 'analysis', 'correction', 'revision', 'correction'],
  )
  assert.match(requests[3].messages.at(-1)!.content!, /Target still fails/)
  assert.match(requests[4].messages.at(-1)!.content!, /Unknown edit reference/)
  assert.equal(result.repoEdits?.[0].before, patch.before)
  assert.equal(result.usage.calls, 5)
})

test('repeated mismatch stops cleanly, no partial edit group or fuzzy match is staged', async () => {
  const calls: number[] = []
  replies.push(inspect(), answer([invalid, second]), answer([patch, { ...second, before: 't' }]))
  const result = await run(verification, {
    onTrial: async (_, n) => {
      calls.push(n)
      return undefined
    },
  })
  assert.equal(result.usage.calls, 3)
  assert.deepEqual(result.repoEdits, [])
  assert.match(result.patchNote!, /Edit 2 .*Multiple matches/)
  assert.deepEqual(calls, [])
  assert.doesNotMatch(JSON.stringify([result, events, requests]), /PRIVATE_/)
})

test('no automatic correction on an abstention, a protected edit, a suppression or an ordinary review', async () => {
  const calls: number[] = []
  for (const edits of [[], [{ ...patch, after: key }], [{ ...patch, after: '// @ts-ignore' }]]) {
    replies.push(inspect(), answer(edits))
    const result = await run(verification, {
      onTrial: async (_, n) => {
        calls.push(n)
        return undefined
      },
    })
    assert.deepEqual(result.repoEdits, [])
    assert.equal(result.usage.calls, 2)
  }
  replies.push(inspect(), answer([invalid]))
  assert.equal((await run(repo)).usage.calls, 2)
  assert.deepEqual(calls, [])
  assert.doesNotMatch(JSON.stringify([events, requests]), /PRIVATE_|fixture-key/)
})

test('preserve uniform file line endings without accepting indentation changes or ambiguous source', async () => {
  const text = 'const amount = 10;\r\n  export const tax = 0.1;\r\n'
  const file = { ...repo, contexts: [{ file: patch.file, text, line: 1 }] }
  const edit = {
    ...patch,
    before: text.replaceAll('\r\n', '\n'),
    after: 'const amount = 12;\n  export const tax = 0.2;\n',
  }
  replies.push(inspect({ ids: ['S1'] }), answer([edit]))
  const result = await run(file)
  assert.equal(result.repoEdits?.[0].before, text)
  assert.equal(result.repoEdits?.[0].after, edit.after.replaceAll('\n', '\r\n'))
  replies.push(inspect({ ids: ['S1'] }), answer([{ ...edit, before: edit.before.replace('  ', ' ') }]))
  assert.match((await run(file)).patchNote!, /No exact match/)
  replies.push(inspect({ ids: ['S1'] }), answer([edit]))
  assert.match((await run({ ...file, unique: () => false })).patchNote!, /Multiple matches/)
  replies.push(inspect({ ids: ['S1'] }), answer([edit]))
  assert.match(
    (await run({ ...file, contexts: [{ file: patch.file, text: text.replace('\r\n', '\n'), line: 1 }] }))
      .patchNote!,
    /No exact match/,
  )
})

test('cancellation after a rejected edit prevents correction and keeps its billed usage', async () => {
  const controller = new AbortController()
  replies.push(inspect(), answer([invalid]))
  const result = await run(verification, {
    signal: controller.signal,
    onEvent: (e) => {
      if (e.startsWith('Rejected')) controller.abort()
    },
    onTrial: async () => {
      throw Error('Unexpected trial')
    },
  })
  assert.match(result.error!, /cancelled/)
  assert.equal(result.usage.calls, 2)
  assert.equal(result.usage.reservedUsd, 0)
  assert.match(result.requests![1].validation!, /No exact match/)
})

test('the analysis call rechecks funds after repository inspection', async () => {
  replies.push(inspect())
  const result = await run(repo, { budgetUsd: 0.23605 })
  assert.match(result.error!, /budget/)
  assert.equal(requests.length, 1)
  assert.equal(result.usage.costUsd, 0.000315)
  assert.equal(result.usage.reservedUsd, 0)
})

test('comprehensive review uses authorized images only for design, retaining prior sections on final interruption', async () => {
  const options = {
    budgetUsd: 200,
    viewports: ['desktop', 'tablet', 'mobile'].map((device) => ({
      device,
      image: Buffer.from('89504e470d0a1a0a', 'hex'),
    })),
  }
  const full = {
    ...repo,
    comprehensive: true,
    contexts: [
      { file: 'src/cart.ts', line: 1, text: 'const value = 1;\n'.repeat(900) + '// End of file' },
      ...repo.contexts.slice(1),
    ],
  }
  replies.push(inspect(), answer(), answer(), answer())
  const complete = await run(full, options)
  assert.equal(complete.usage.calls, 4)
  assert.equal(complete.reviews?.length, 2)
  assert.ok(complete.analysis)
  assert.match(JSON.stringify(requests[1]), /End of file/)
  assert.deepEqual(
    requests.map((r) => JSON.stringify(r).split('data:image/png').length - 1),
    [0, 0, 3, 0],
  )
  assert.match(JSON.stringify(requests[3]), /Experience and design/)
  replies.push(inspect(), answer(), answer(), stream([delta({}, 'length')]), stream([delta({}, 'length')]))
  const partial = await run(full, options)
  assert.equal(partial.analysis, undefined)
  assert.equal(partial.reviews?.length, 2)
  assert.equal(partial.usage.calls, 5)
  assert.match(partial.error!, /both attempts/)
})
