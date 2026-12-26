import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, relative } from 'node:path'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Job } from '../work'
process.env.LASERLAB_TEST = '1'
const store = await import('../server/store')
const { put, item, notesFor, recoverJobs } = await import('../server/desk')
const { replay, sample, actions, decide } = await import('../server/replay')
const { createTask, inspect, checkpoint, merge } = await import('../server/workGit')
const { contextFiles, applyCopy, proposeCopy } = await import('../server/testCopy')
const { preparePatch, commitPatch } = await import('../server/chatCode')
const base = resolve('tests/fixtures')
const fixture = () => mkdtemp(join(base, 'localqa-'))
async function clean(dir: string) {
  assert.match(relative(base, resolve(dir)), /^(?:localqa|task)-[A-Za-z0-9-]+$/)
  await rm(dir, { recursive: true, force: true })
}
function project(root: string) {
  const p = {
    id: randomUUID(),
    name: 'Demo',
    kind: 'repository' as const,
    adapter: 'web' as const,
    target: root,
    goals: '',
    environment: 'QA',
  }
  store.saveProject(p)
  return p
}
test('masked project, nested folders, byte guards, offline copy and undo', async () => {
  const root = await fixture(),
    signal = AbortSignal.timeout(20000)
  try {
    const fake = 'eyJ' + 'a'.repeat(14) + '.' + 'u'.repeat(14) + '.' + 'i'.repeat(14)
    const original =
      'const SITE_KEY="' +
      fake +
      '";\nconst headers={\n"Authorization": "Bearer " + SITE_KEY\n};\nconst speed=1;'
    await writeFile(join(root, 'script.js'), original)
    await writeFile(join(root, 'index.html'), '<script src="script.js"></script>')
    await writeFile(join(root, 'sprite.PNG'), 'example')
    await writeFile(join(root, '.env'), 'not public')
    const p = project(root),
      ctx = await contextFiles(root, signal)
    assert(ctx.masked.has('script.js'))
    assert(!ctx.files.get('script.js')!.includes(fake))
    const edit = { edits: [{ file: 'script.js', before: 'speed=1', after: 'speed=2' }] }
    const patch = await proposeCopy(root, ctx, { name: 'test jump', ...edit }, signal)
    assert(!JSON.stringify(patch).includes(fake))
    await writeFile(join(root, 'sprite.PNG'), 'changed')
    assert.throws(() => applyCopy(p, ctx, patch)) // changed asset
    await writeFile(join(root, 'sprite.PNG'), 'example')
    applyCopy(p, ctx, patch)
    const copy = join(root, 'test jump')
    assert.equal(await readFile(join(root, 'script.js'), 'utf8'), original)
    assert.match(await readFile(join(copy, 'script.js'), 'utf8'), /speed=2/)
    assert(!existsSync(join(copy, '.env')))
    assert(existsSync(join(copy, 'sprite.PNG')))
    assert(![...(await contextFiles(root, signal)).files.keys()].some((f) => f.startsWith('test jump/')))
    const nested = await preparePatch(
      root,
      ctx.files,
      { edits: [{ file: 'new/theme/color.css', before: '', after: 'body{color:red}' }] },
      signal,
    )
    commitPatch(root, nested, 'apply')
    assert(existsSync(join(root, 'new/theme/color.css')))
    await writeFile(join(root, 'new', 'user.txt'), 'keep')
    commitPatch(root, nested, 'undo')
    assert.equal(await readFile(join(root, 'new', 'user.txt'), 'utf8'), 'keep')
    assert(!existsSync(join(root, 'new/theme')))
  } finally {
    await clean(root)
  }
})
test('parent checks and audits exclude generated test copies but the copy remains independently scannable', async () => {
  const { readRepository } = await import('../server/repoSource')
  const root = await fixture()
  const options = { signal: AbortSignal.timeout(20000), maxBytes: 1024 * 1024 }
  try {
    await writeFile(join(root, 'index.html'), '<h1>Original</h1>')
    await writeFile(join(root, 'clock.test.js'), 'test("clock", () => {})')
    const before = await readRepository(root, options)
    const ctx = await contextFiles(root, options.signal)
    const patch = await proposeCopy(root, ctx, { name: 'New clock', edits: [] }, options.signal)
    applyCopy(project(root), ctx, patch)
    const copy = join(root, 'New clock')
    await writeFile(join(copy, 'clock.test.js'), 'test("other", () => {})')
    const after = await readRepository(root, options)
    assert.equal(after.map.tests, 1)
    assert.equal(after.map.hash, before.map.hash)
    assert.deepEqual(after.files, before.files)
    const separate = await readRepository(copy, options)
    assert.equal(separate.map.tests, 1)
    assert.notEqual(separate.map.hash, before.map.hash)
  } finally {
    await clean(root)
  }
})
test('worktree hunk selection, stale checkpoint refusal and original edits preserved', async () => {
  const root = await fixture()
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.hooksPath=' + store.data,
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=QA',
        '-c',
        'user.email=qa@example.invalid',
        ...args,
      ],
      { cwd: root, windowsHide: true },
    )
  let folder = ''
  try {
    git('init', '--quiet', '-b', 'main')
    const first = 'const a=1\n// separator\nconst b=2\n',
      next = first.replace('=1', '=3').replace('=2', '=4')
    await writeFile(join(root, 'demo.js'), first)
    git('add', 'demo.js')
    git('commit', '-qm', 'base')
    const t = await createTask(project(root).id, 'Fix', '')
    folder = t.folder
    await writeFile(join(root, 'demo.js'), 'working')
    await writeFile(join(folder, 'demo.js'), next)
    const r = (await inspect(t)).review
    assert.equal(r.hunks.length, 2)
    await checkpoint(t, r.stamp, [r.hunks[0].id], 'First')
    assert.equal((await inspect(t)).review.hunks.length, 1)
    await assert.rejects(checkpoint(t, r.stamp, [r.hunks[1].id], 'Stale'))
    const b = (await inspect(t)).review
    await checkpoint(t, b.stamp, [b.hunks[0].id], 'Second')
    const final = (await inspect(t)).review
    await assert.rejects(merge(t, final.stamp))
    assert.equal(await readFile(join(root, 'demo.js'), 'utf8'), 'working')
    await writeFile(join(root, 'demo.js'), first)
    await merge(t, final.stamp)
    assert.equal((await readFile(join(root, 'demo.js'), 'utf8')).replaceAll('\r', ''), next)
  } finally {
    if (folder) await clean(folder)
    await clean(root)
  }
})
test('notes never cross roots, orphaned jobs require manual retry', () => {
  const p = project(join(base, 'orbit-before')),
    id = randomUUID()
  put('note', { id, project: p.id, target: p.target, kind: 'Instruction', text: 'Do not edit physics' })
  assert.match(notesFor(p.id, [id]), /physics/)
  assert.equal(notesFor(p.id, []), '')
  assert.throws(() => notesFor(project(join(base, 'orbit-after')).id, [id]))
  store.saveProject({ ...p, target: base })
  assert.throws(() => notesFor(p.id, [id]))
  const j = put('job', {
    id: randomUUID(),
    status: 'running',
    title: 'test',
    created: 1,
    attempt: 1,
    log: 'start',
  })
  recoverJobs()
  assert.equal(item('job', j.id).status, 'interrupted')
})
test(
  'repeated offline browser replay detects fix, identical build and flake',
  { timeout: 60000 },
  async () => {
    assert.throws(() => actions('evaluate document.cookie'))
    const j: Job = {
      id: randomUUID(),
      status: 'running',
      title: 'test',
      created: 1,
      attempt: 1,
      log: '',
      scenario: {
        before: sample('before'),
        after: sample('after'),
        width: 760,
        height: 440,
        steps: 'press ArrowRight\n'.repeat(4),
        seed: 42,
        selector: '#state',
        expected: 'Docked',
      },
    }
    const status = await replay(j, AbortSignal.timeout(40000), () => {})
    assert.equal(status, 'passed', JSON.stringify(j.result?.runs.map((r) => r.map((f) => f.value))))
    const report = j.result!
    assert.equal(report.first, 4)
    report.hashes[0] = report.hashes[1]
    assert.equal(decide(report), 'inconclusive')
    report.runs[0][1].hash = 'different'
    assert.equal(decide(report), 'inconclusive')
    assert.equal(report.unstable, 1)
  },
)

test('routine schedule, overlap, restart and missed windows', async () => {
  const { tick } = await import('../server/routines')
  const now = Date.now()
  const r = put('routine', {
    id: randomUUID(),
    mode: 'verify',
    title: 'Check',
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    enabled: true,
    rate: 'hourly',
    remaining: 2,
    next: now,
    missed: 0,
  })
  let calls = 0
  const dispatch = () => {
    calls++
    return { title: 'x', id: 'test', log: '', attempt: 1, created: now, status: 'queued' as const }
  }
  tick(dispatch, now)
  tick(dispatch, now)
  assert.equal(calls, 1)
  const updated = item('routine', r.id)
  assert.equal(updated.remaining, 1)
  assert.equal(updated.next, now + 3600000)
  tick(dispatch, now + 4500000)
  assert.equal(calls, 1)
  assert.equal(item('routine', r.id).missed, 1)
  tick(dispatch, now + 7200000)
  assert.equal(calls, 2)
  assert.equal(item('routine', r.id).enabled, false)
})

test('repair one anchor while preserving all other draft edits and the copy name', async () => {
  const { editPlan, lookup } = await import('../server/chatCode')
  const root = await fixture(),
    signal = AbortSignal.timeout(30000)
  try {
    await writeFile(join(root, 'index.html'), '<html><body></body></html>')
    await writeFile(join(root, 'style.css'), 'body{color:red}')
    const ctx = await contextFiles(root, signal)
    const plan = editPlan('propose_test_copy', {
      name: 'test jump',
      edits: [
        { file: 'style.css', before: '[[APPEND_TO_END]]', after: 'h1{color:blue}' },
        { file: 'index.html', before: '<BODY>', after: '<body id="demo">' },
      ],
    })
    await assert.rejects(proposeCopy(root, ctx, plan, signal), /repair_edit with index 2/)
    const fixed = editPlan('repair_edit', { index: 2, before: '<body>' }, plan)
    assert.equal(fixed.name, plan.name)
    const copy = await proposeCopy(root, ctx, fixed, signal)
    assert.equal(copy.paths.length, 2)
    assert.match(copy.diff, /h1\{color:blue\}/)
    assert.match(copy.diff, /id="demo"/)
    assert.throws(() => editPlan('repair_edit', { index: 3, before: 'x' }, plan))
    const large = new Map([
      ['script.js', Array.from({ length: 2500 }, (_, i) => 'let x' + i + '=1').join('\n')],
    ])
    assert.match(lookup(large, 'read_source', { file: 'script.js', line: 1 }).text, /continue at 1001/)
  } finally {
    await clean(root)
  }
})

test('a visual pass adds linked files, preserves gameplay and scopes the next turn to the approved copy', async () => {
  const { visualPlan } = await import('../server/chatCode')
  const { chatScope } = await import('../chat')
  const root = await fixture()
  try {
    const script = 'const gravity=1.2;\n'
    const signal = AbortSignal.timeout(25000)
    await writeFile(
      join(root, 'index.html'),
      '<html><head><title>Flight</title></head><body><script src="script.js"></script></body></html>',
    )
    await writeFile(join(root, 'script.js'), script)
    const ctx = await contextFiles(root, signal)
    const p = project(root)
    assert.throws(() => visualPlan(ctx.files, { name: 'copy', css: '/* placeholder */', javascript: '' }))
    const proposal = visualPlan(ctx.files, {
      name: 'test flight',
      css: 'body { background: blue; }',
      javascript: 'document.body.classList.add("flight")',
    })
    const draft = await proposeCopy(root, ctx, proposal, signal)
    assert.equal(draft.blocked, undefined)
    assert.deepEqual(draft.paths.sort(), ['index.html', 'laserlab-visual.css', 'laserlab-visual.js'])
    const chat = { turns: [{ project: p.id, patch: draft }] } as import('../chat').Conversation
    assert.equal(chatScope(chat), p.id)
    applyCopy(p, ctx, draft)
    assert.equal(chatScope(chat), draft.copy!.project)
    assert.equal(await readFile(join(root, 'test flight/script.js'), 'utf8'), script)
    assert.match(await readFile(join(root, 'test flight/index.html'), 'utf8'), /laserlab-visual\.js/)
    assert(!existsSync(join(root, 'laserlab-visual.css')))
  } finally {
    await clean(root)
  }
})

test('repair an invalid file path without regenerating text or relaxing draft checks', async () => {
  const { editPlan, codeTools } = await import('../server/chatCode')
  const root = await fixture()
  const signal = AbortSignal.timeout(30000)
  try {
    const source = '<html><body>Ready</body></html>'
    await writeFile(join(root, 'index.html'), source)
    await writeFile(join(root, 'style.css'), 'body{color:red}')
    const ctx = await contextFiles(root, signal)
    const draft = editPlan('propose_test_copy', {
      name: 'test jump',
      edits: [
        { file: 'style.css', before: 'red', after: 'blue' },
        { file: './index.html', before: 'Ready', after: 'Play' },
      ],
    })
    const repair = (file: string) => editPlan('repair_edit', { index: 2, file }, draft)
    assert.match(
      JSON.stringify(codeTools.find((t) => t.function.name === 'repair_edit')?.function.parameters),
      /"file"/,
    )
    assert.throws(() => editPlan('repair_edit', { index: 2 }, draft), /corrected field/)
    await assert.rejects(
      proposeCopy(root, ctx, draft, signal),
      /Edit 2 of 2.*relative path.*repair_edit with index 2/,
    )
    for (const [file, reason] of [
      ['../index.html', /relative path/],
      ['C:\\demo\\index.html', /relative path/],
      ['.hidden/index.html', /Hidden paths/],
      ['dist/index.html', /excluded build/],
      ['app.min.js', /minified/],
      ['sprite.png', /file type/],
      ['secrets/private-info.js', /protected/],
    ] as const) {
      await assert.rejects(proposeCopy(root, ctx, repair(file), signal), (error: Error) => {
        assert.match(error.message, reason)
        assert(!error.message.includes(file))
        assert(!error.message.includes('private-info'))
        return true
      })
    }
    const fixed = repair('index.html')
    assert.equal(fixed.name, draft.name)
    assert.deepEqual(fixed.edits[0], draft.edits[0])
    assert.equal(fixed.edits[1].before, 'Ready')
    assert.equal(fixed.edits[1].after, 'Play')
    for (const [control, expected] of [
      ['\u0000', /U\+0000 on line 2/],
      ['\u202e', /U\+202E on line 2/],
      ['\u2066', /U\+2066 on line 2/],
    ] as const) {
      const invalid = editPlan('repair_edit', { index: 2, after: 'Play\n' + control }, fixed)
      await assert.rejects(proposeCopy(root, ctx, invalid, signal), expected)
    }
    const copy = await proposeCopy(root, ctx, fixed, signal)
    assert.match(copy.diff, /color:blue/)
    assert.match(copy.diff, /Play/)
    assert.equal(await readFile(join(root, 'index.html'), 'utf8'), source)
    assert(!existsSync(join(root, 'test jump')))
  } finally {
    await clean(root)
  }
})
