import test from 'node:test'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import type { ChatTurn, Conversation } from '../chat'
import type { LocalJob } from '../localMedia'
import {
  wantsEdit,
  reviewOnly,
  agentReviewOnly,
  agentReviewReason,
  agentEditsWithoutShell,
  requestedPreview,
} from '../pilot'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
const store = await import('../server/store')
testWorkspace(store.data)
const { executeTask, startRender } = await import('../server/autoTask')
const { contextFiles } = await import('../server/testCopy')
const { preparePatch, commitPatch } = await import('../server/chatCode')

function thread(extra: Partial<ChatTurn> = {}): Conversation {
  const t: ChatTurn = {
    id: randomUUID(),
    start: Date.now(),
    model: 'fixture',
    effort: 'none',
    status: 'Draft ready',
    actions: [],
    omitted: 0,
    prompt: 'Fix the clock and show me a preview.',
    answer: '',
    attachments: [],
    sources: [],
    web: false,
    usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 },
    ...extra,
  }
  return { id: randomUUID(), title: 'QA', updated: t.start, turns: [t] }
}

test('design and scope limits never override a separate instruction to review first', () => {
  const request = [
    "We're building Tidepool, an artificial life simulator.",
    'The application must run locally, work offline after setup, and support Windows and macOS.',
    'Every screenshot should look intentional and beautiful. Avoid generic dashboard aesthetics.',
    'Do not modify unrelated projects, publish anything externally, access credentials or make purchases.',
    'Do not stop at planning, scaffolding, a technical demonstration or the first successful build.',
  ].join('\n')
  assert.equal(agentReviewReason(request), undefined)
  assert.equal(agentReviewOnly(request), false)
  assert.equal(reviewOnly(request), true)
  assert.equal(wantsEdit(request), false)
  for (const constraint of [
    'Avoid placeholder icons.',
    'Avoid generic gradients and stock photos.',
    'Never touch unrelated files.',
    'Do not stop after the first build.',
  ]) {
    const request = 'Implement the settings panel. ' + constraint
    assert.equal(agentReviewOnly(request), false, constraint)
    assert.equal(reviewOnly(request), true, constraint)
  }
  for (const instruction of [
    'Avoid editing any files.',
    'Avoid placeholder icons and running shell commands.',
    'Review only.',
    'Review first.',
    'Ask before editing.',
    'Do not modify this project.',
    'Do not modify unrelated projects, publish anything externally or edit files.',
    'Do not modify unrelated projects\nor edit files.',
    'Do not\nrun commands.',
    'Do not edit other files, modify the project or run commands.',
    'Do not stop at planning, run commands or change this project.',
    'Do not edit secret-filename.txt.',
    'No file changes.',
    'No shell commands.',
    'Without running anything.',
    'Ask me first.',
    'Wait for my approval.',
    'Just show the draft.',
    'Only after I confirm.',
  ]) {
    for (const mixed of [request + ' ' + instruction, instruction + '\n' + request]) {
      assert.equal(agentReviewOnly(mixed), true, instruction)
      assert.doesNotMatch(agentReviewReason(mixed)!, /Tidepool|secret-filename/)
    }
  }
})

test('automatic work requires an actionable request and respects review-only language', () => {
  for (const request of [
    'How would you fix this?',
    'Show me how to fix it',
    'Do not change it',
    'Fix this but ask me first',
    '"fix this"',
    'Review the code and suggest a fix',
    'Fix this as a dry run',
    'Can you show me how to fix this?',
    'Can you explain why we should change the header?',
    'Fix this only after I confirm',
    'Fix this but show me the diff first',
    'Fix this but check with me before writing',
    'Would it be possible to fix this?',
  ])
    assert.equal(wantsEdit(request), false, request)
  assert(wantsEdit('Can you fix the clock and show me a preview?'))
  assert(requestedPreview('fix it then open a preview'))
  assert(!agentReviewOnly('Fix the file without delegation.'))
  assert(agentReviewOnly('Work without delegation. Do not edit until I approve.'))
  assert(agentReviewOnly('Inspect without changing anything.'))
  assert(agentReviewOnly('Proceed without further changes.'))
  const mixed = 'Implement the view. Delegate a nested read-only review. Do not edit other files.'
  assert(!agentReviewOnly(mixed))
  assert(reviewOnly(mixed))
  assert(agentReviewOnly(mixed + ' Ask me first.'))
  assert(agentReviewOnly('Fix the header. Do not edit any files.'))
  assert(agentReviewOnly('Fix this. Read-only review only.'))
  assert(agentReviewOnly('Delegate a read-only review. Do not edit other files.'))
  assert(!agentReviewOnly('Monitor the project until I say stop.'))
  assert(agentReviewOnly('Wait until I say go.'))
  assert(agentReviewOnly('Do not edit. Monitor until I say stop.'))
  assert(reviewOnly('Fix the file without delegation.'))
  assert(reviewOnly('create an image but wait for approval'))
  assert(reviewOnly('make a poster but ask first'))
  assert(reviewOnly('make an image but show me the brief before generating'))
  assert(!reviewOnly('make an image without text'))
  assert(!reviewOnly('make a song without vocals'))
  assert(reviewOnly('make a song without vocals but do not generate yet'))
})

test('prepared local render binds same-chat still and stable job identity, never repeats or changes destination', () => {
  const target = { kind: 'image', via: 'local', count: 1, montage: false, consistency: false } as const
  const job = { kind: 'image', id: randomUUID(), created: 1, status: 'complete', result: {} } as LocalJob
  const render = () =>
    thread({
      prompt: 'make it darker',
      auto: { kind: 'render', stage: 'planning' },
      mediaTarget: target,
      mediaPlan: { ...target, brief: 'A dark sky over the harbor' },
    })
  const c = render()
  const submitted: unknown[] = []
  const submit = (payload: unknown) => {
    submitted.push(payload)
    return [{ ...job, id: c.turns[0].id }]
  }
  startRender(c, submit, () => [job])
  assert.equal(c.turns[0].auto?.stage, 'queued')
  startRender(c, submit, () => [job])
  for (const extra of [
    { end: 1 },
    { error: 'stopped' },
    { steering: [{ text: 'wait', id: 'a', at: 1 }] },
    { mediaTarget: { ...target, via: 'imgn' as const } },
    { auto: undefined },
  ]) {
    const r = render()
    Object.assign(r.turns[0], extra)
    startRender(r, submit, () => [job])
  }
  assert.equal(submitted.length, 1)
  assert.deepEqual(submitted[0], {
    chatId: c.id,
    id: c.turns[0].id,
    kind: 'image',
    prompt: 'A dark sky over the harbor',
    referenceId: job.id,
    seconds: undefined,
  })
})

test(
  'checked edits detect stale sibling files and support stop, recovery and byte-exact undo',
  { timeout: 45000 },
  async (t) => {
    const base = resolve('tests/fixtures')
    const dir = mkdtempSync(join(base, 'localqa-auto-'))
    t.after(() => {
      assert.equal(dirname(dir), base)
      assert.match(basename(dir), /^localqa-auto-[a-zA-Z0-9]{6}$/)
      rmSync(dir, { recursive: true, force: true })
    })
    const id = randomUUID()
    store.saveProject({
      id,
      kind: 'repository',
      name: 'Pilot fixture',
      adapter: 'web',
      environment: 'test',
      target: dir,
      goals: '',
    })
    const code = join(dir, 'math.js'),
      page = join(dir, 'index.html')
    const initial = 'export const add = (x,y) => x - y\n'
    writeFileSync(page, '<h1>Original</h1>')
    writeFileSync(code, initial)
    writeFileSync(
      join(dir, 'math.test.js'),
      "import {add} from './math.js'\ntest('add',()=>expect(add(4,3)).toBe(7))",
    )
    const signal = AbortSignal.timeout(40000)
    const { files } = await contextFiles(dir, signal)
    const patch = await preparePatch(
      dir,
      files,
      { edits: [{ file: 'math.js', before: 'x - y', after: 'x + y' }] },
      signal,
    )
    assert(!patch.blocked)
    const task = () =>
      thread({ project: id, patch: structuredClone(patch), auto: { kind: 'edit', stage: 'planning' } })
    const stale = task()
    writeFileSync(page, '<h1>Concurrent user edit</h1>')
    await executeTask(stale, signal, dir, files)
    assert.match(stale.turns[0].auto?.detail ?? '', /changed/)
    assert.equal(readFileSync(code, 'utf8'), initial)
    assert.equal(readFileSync(page, 'utf8'), '<h1>Concurrent user edit</h1>')
    writeFileSync(page, '<h1>Original</h1>')
    const missing = task()
    delete missing.turns[0].auto
    await executeTask(missing, signal, dir, files)
    assert.equal(readFileSync(code, 'utf8'), initial)
    const cancel = task()
    const controller = new AbortController()
    const timer = setInterval(() => {
      if (cancel.turns[0].patch?.state === 'applied') controller.abort()
    }, 1)
    try {
      await executeTask(cancel, controller.signal, dir, files)
    } finally {
      clearInterval(timer)
    }
    assert.equal(cancel.turns[0].auto?.stage, 'rolled-back')
    assert.equal(readFileSync(code, 'utf8'), initial)
    const c = task()
    await executeTask(c, signal, dir, files)
    assert.equal(c.turns[0].auto?.stage, 'applied', JSON.stringify(c.turns[0].auto))
    assert.equal(readFileSync(code, 'utf8'), initial.replace('x - y', 'x + y'))
    commitPatch(dir, c.turns[0].patch!, 'undo')
    assert.equal(readFileSync(code, 'utf8'), initial)
  },
)

test('explicit edit permission can honor a separate command ban without granting automatic work', () => {
  for (const phrase of ['No shell commands.', 'No commands.', 'Do not run any shell commands.']) {
    const request = 'Fix the TypeScript report. ' + phrase + ' Count deltas (counters never reset).'
    assert(agentReviewOnly(request))
    assert(agentEditsWithoutShell(request))
    for (const extra of [
      'Do not write anything.',
      'No edits.',
      'Ask me first.',
      'Review only.',
      'Never reset the counter.',
      'Do not run commands or modify any files.',
    ]) {
      assert(!agentEditsWithoutShell(request + ' ' + extra), extra)
    }
  }
  assert(!agentEditsWithoutShell('Explain this function. No shell commands.'))
  assert(!agentEditsWithoutShell('Fix the panel. No commands or edits.'))
  assert(!agentEditsWithoutShell('Fix the panel. No commands except tests.'))
  assert(!agentEditsWithoutShell('Fix the panel. No commands. Counters never reset these files.'))
  for (const fact of [
    'Timestamps never decrease',
    'The sequence numbers never reset',
    'Values never overflow',
  ]) {
    assert(agentEditsWithoutShell('Update the chart. No commands. ' + fact + '.'))
    assert(!agentEditsWithoutShell('Update the chart. No commands. ' + fact + ' or edit any files.'))
    assert(!agentEditsWithoutShell('Update the chart. No commands. ' + fact + '. Never write.'))
  }
  assert(agentReviewOnly('Fix this. Never reset the counters.'))
  assert(reviewOnly('Fix it (counters never reset).'))
  assert(!agentReviewOnly('Implement median and never mutate the array.'))
  assert(!agentReviewOnly('Fix the sort. Do not mutate the input arrays.'))
  assert(agentReviewOnly('Implement median. Never mutate the array or edit these files.'))
  assert(agentReviewOnly('Implement median. Never mutate the array. No edits.'))
  assert(reviewOnly('Implement median and never mutate the array.'))
})
