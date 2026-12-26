import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'

process.env.LASERLAB_TEST = '1'
process.env.FORTYTWO_API_KEY = 'test-only-revision-fixture'
const { scheduledPrompt } = await import('../server/chat')
const { editPlan, lookup } = await import('../server/chatCode')
const store = await import('../server/store')
store.configure({ ...store.settings(), budget: 10 })
after(() => store.close())

// Drive the production tool loop with one synthetic proposal and a final reply.
// Keep the local files and budget in this test process's isolated workspace.
async function propose(prompt: string, name: string, edits: object[] = []) {
  const base = resolve('tests/fixtures')
  const target = await mkdtemp(join(base, 'localqa-'))
  const project = randomUUID()
  const original = '<!doctype html><html lang="en"><head><title>Orbit</title></head><body>Start</body></html>'
  const previous = join(target, 'Orbit preview')
  const real = global.fetch
  const messages: string[] = []
  try {
    await writeFile(join(target, 'index.html'), original)
    await mkdir(previous)
    await writeFile(join(previous, 'keep.txt'), 'untouched')
    await writeFile(join(target, 'Orbit preview 2'), 'reserved')
    const before = (await readdir(target, { recursive: true })).sort()
    store.saveProject({
      id: project,
      kind: 'repository',
      name: 'Orbit',
      adapter: 'web',
      environment: 'Test',
      goals: '',
      target,
    })
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const request = JSON.parse(String(init?.body))
      messages.push(request.messages.at(-1).content)
      const first = messages.length === 1
      const delta = first
        ? {
            tool_calls: [
              {
                index: 0,
                id: randomUUID(),
                type: 'function',
                function: {
                  name: 'propose_test_copy',
                  arguments: JSON.stringify({ name, edits }),
                },
              },
            ],
          }
        : { content: 'Check the review panel.' }
      const events = [
        { choices: [{ delta, finish_reason: first ? 'tool_calls' : 'stop' }] },
        { choices: [], usage: { prompt_tokens: 1600, completion_tokens: 150 } },
      ]
      return new Response(
        events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }
    const turn = await scheduledPrompt(
      {
        id: randomUUID(),
        title: 'Review test copy',
        project,
        target,
        model: 'fortytwo/laser-blue',
        prompt,
        mode: 'prompt',
        rate: 'once',
        next: Date.now(),
        enabled: true,
        remaining: 1,
        missed: 0,
        tz: 'UTC',
        budget: 1,
      },
      AbortSignal.timeout(20_000),
      () => {},
    )
    assert.equal(turn.error, undefined)
    assert.equal(turn.usage.hold, 0)
    assert.equal(messages.length, 2)
    assert.deepEqual((await readdir(target, { recursive: true })).sort(), before)
    assert.equal(await readFile(join(target, 'index.html'), 'utf8'), original)
    assert.equal(await readFile(join(previous, 'keep.txt'), 'utf8'), 'untouched')
    assert.equal(await readFile(join(target, 'Orbit preview 2'), 'utf8'), 'reserved')
    return { turn, result: messages[1] }
  } finally {
    global.fetch = real
    assert.match(relative(base, resolve(target)), /^localqa-[a-zA-Z0-9-]+$/)
    await rm(target, { recursive: true, force: true })
  }
}

test('duplicate copy names skip existing folders and files and propose an unused suffix without writing', async () => {
  const { turn, result } = await propose('Improve the start screen in a test copy', 'Orbit preview', [
    { file: 'index.html', before: '>Start<', after: '>Launch<' },
  ])
  assert.equal(turn.status, 'Draft ready')
  assert.equal(turn.patch?.state, 'pending')
  assert.equal(turn.patch?.copy?.name, 'Orbit preview 3')
  assert.equal(JSON.parse(result).copy.name, 'Orbit preview 3')
  assert.ok(
    turn.activity?.some(
      (e) => e.label === 'Existing folder protected' && e.detail?.includes('Orbit preview 3'),
    ),
  )
  assert.match(turn.patch!.diff, /Launch/)
})

test('level it the fuck up requires actual edits even when a new test copy is requested', async () => {
  const { turn, result } = await propose('Make a test copy and level it the fuck up', 'New orbit')
  assert.equal(turn.patch, undefined)
  assert.equal(turn.status, 'No draft created')
  assert.match(result, /copy without edits/i)
  assert.ok(turn.activity?.some((e) => e.label === 'Tool declined' && e.problem))
})

test('explicitly asking for an unchanged copy still allows a separate pending copy', async () => {
  const { turn } = await propose('Just an unchanged copy, no changes', 'New orbit')
  assert.equal(turn.status, 'Copy only')
  assert.equal(turn.patch?.copy?.name, 'New orbit')
  assert.deepEqual(turn.patch?.paths, [])
})

test('blank test copy names cannot turn copy edits into edits of the original', async () => {
  const edits = [{ file: 'index.html', before: 'Start', after: 'Launch' }]
  for (const name of ['', '   ']) assert.throws(() => editPlan('propose_test_copy', { name, edits }))
  const { turn } = await propose('Improve the title in a new test copy', '  ', edits)
  assert.equal(turn.patch, undefined)
  assert.equal(turn.status, 'No draft created')
  assert.ok(turn.activity?.some((e) => e.label === 'Tool declined'))
})

test('long-line search returns the match and nearby text at the correct line', () => {
  const needle = 'found'.padEnd(160, 'z')
  const files = new Map([
    ['library.js', 'first\n' + 'x'.repeat(80_000) + 'left-' + needle + '-right' + 'y'.repeat(12_000)],
  ])
  assert.throws(() => lookup(files, 'read_source', { file: 'library.js', line: 2 }), /search_source/)
  const result = lookup(files, 'search_source', { query: needle })
  assert.match(result.text, /^library\.js:2 /)
  assert.ok(result.text.includes('left-' + needle + '-right'))
  assert.ok(result.text.length < 400)
})
