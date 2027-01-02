import assert from 'node:assert/strict'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { CodePatch } from '../chat'
import { applyAgentEdits, undoAgentEdit } from '../server/agentWorkspace'
import { ModelError } from '../server/modelStream'

process.env.LASERLAB_TEST = '1'
const change = (file: string, before: string, after: string) => ({ file, before, after })
const input = (...edits: ReturnType<typeof change>[]) => ({ edits })
const update = input(change('index.md', 'before', 'after'))

function fixture(
  t: TestContext,
  sources: Record<string, string> = { 'index.md': 'before' },
  base = resolve('tests/fixtures'),
) {
  const root = mkdtempSync(join(base, 'agent-workspace-'))
  t.after(() => {
    assert.equal(dirname(root), base)
    assert.match(basename(root), /^agent-workspace-[a-zA-Z0-9]{6}$/)
    rmSync(root, { recursive: true, force: true })
  })
  const files = new Map(Object.entries(sources))
  const saved: CodePatch[] = []
  const disk = (file: string) => readFileSync(join(root, file), 'utf8')
  for (const [file, text] of files) writeFileSync(join(root, file), text)
  const controller = new AbortController()
  const options = {
    root,
    input: update,
    files,
    masked: new Set<string>(),
    signal: controller.signal,
    guard() {},
    save(patch: CodePatch) {
      saved.push(patch)
    },
  }
  return { options, root, disk, files, saved, controller }
}

test('agent writes preserve bytes, skip executable configs and support persisted undo in reverse order', async (t) => {
  const original = 'export const n = 1\r\n'
  const { options, root, disk, files, saved } = fixture(t, { 'index.js': original })
  const extra = 'src/nested/data.json'
  writeFileSync(
    join(root, '.prettierrc.cjs'),
    "require('node:fs').writeFileSync(__dirname + '/loaded', 'yes'); module.exports = {}",
  )
  const result = JSON.parse(
    await applyAgentEdits({
      ...options,
      input: input(change('index.js', '= 1\n', '= 2\n'), change(extra, '', '{"n":2}')),
      save(patch) {
        assert.equal(patch.state, 'applied')
        assert.equal(disk('index.js'), original.replace('1', '2'))
        assert.equal(files.get('index.js'), original)
        assert.equal(patch.files?.[0].before, original)
        assert.equal(patch.files?.[1].before, null)
        saved.push(JSON.parse(JSON.stringify(patch)))
      },
    }),
  )
  assert.equal(result.status, 'applied')
  assert.deepEqual(result.paths, ['index.js', extra])
  assert.ok(result.passed > 0)
  assert.equal(existsSync(join(root, 'loaded')), false)
  assert.equal(files.get('index.js'), disk('index.js'))
  assert.equal(files.get(extra), disk(extra))
  await applyAgentEdits({ ...options, input: input(change(extra, '2', '3')) })
  assert.equal(disk(extra), '{"n":3}')
  assert.throws(() => undoAgentEdit(root, saved[0]), /changed/)
  assert.equal(disk('index.js'), original.replace('1', '2'))
  undoAgentEdit(root, saved[1])
  undoAgentEdit(root, saved[0])
  assert.equal(saved[0].state, 'undone')
  assert.equal(disk('index.js'), original)
  assert.equal(existsSync(join(root, 'src')), false)
  assert.throws(() => undoAgentEdit(root, saved[0]))
})

test('Markdown and HTML edits in a static project report no applicable checks', async (t) => {
  const { options, disk } = fixture(t, { 'index.md': '# before', 'index.html': '<h1>before</h1>' })
  const result = JSON.parse(
    await applyAgentEdits({
      ...options,
      input: input(...update.edits, change('index.html', 'before', 'after')),
    }),
  )
  assert.equal(result.checks, 'no applicable checks')
  assert.equal(result.passed, 0)
  assert.equal(disk('index.md'), '# after')
  assert.equal(disk('index.html'), '<h1>after</h1>')
})

test('parallel workers keep their original snapshots and can commit disjoint files', async (t) => {
  const { options, files, saved, disk } = fixture(t, { 'a.md': 'left right', 'b.md': 'other' })
  const run = (file: string, before: string, after: string) =>
    applyAgentEdits({ ...options, input: input(change(file, before, after)), files: new Map(files) })
  const [a, b, other] = await Promise.allSettled([
    run('a.md', 'left', 'one'),
    run('a.md', 'right', 'two'),
    run('b.md', 'other', 'done'),
  ])
  assert.deepEqual([a.status, b.status].sort(), ['fulfilled', 'rejected'])
  assert.equal(other.status, 'fulfilled')
  assert.equal(disk('a.md'), a.status === 'fulfilled' ? 'one right' : 'left two')
  assert.equal(disk('b.md'), 'done')
  assert.equal(files.get('a.md'), 'left right')
  assert.equal(saved.length, 2)
  await assert.rejects(run('a.md', a.status === 'fulfilled' ? 'right' : 'left', 'three'), /changed/)
})

test('agent writes reject path escapes, hidden and generated files and malformed plans', async (t) => {
  const { options, saved, disk } = fixture(t)
  for (const file of ['../a.md', '/a.md', 'C:/a.md', 'src\\a.md', '.git/a.md', 'dist/a.js', 'secrets.txt'])
    await assert.rejects(applyAgentEdits({ ...options, input: input(change(file, '', 'text')) }), ModelError)
  await assert.rejects(applyAgentEdits({ ...options, input: { ...update, name: 'copy' } }), ModelError)
  await assert.rejects(
    applyAgentEdits({ ...options, input: input(change('x.md', '', '\ud800')) }),
    ModelError,
  )
  assert.equal(disk('index.md'), 'before')
  assert.equal(saved.length, 0)
})

test('undo rejects files replaced with hard links even when the bytes match', async (t) => {
  const { options, saved } = fixture(t)
  await applyAgentEdits(options)
  // A checkout can be on exFAT. Use the system temporary volume for hard links.
  const { root, disk } = fixture(t, { 'index.md': 'after' }, realpathSync.native(tmpdir()))
  linkSync(join(root, 'index.md'), join(root, 'alias.md'))
  assert.throws(() => undoAgentEdit(root, { ...saved[0], root }), /changed/)
  assert.equal(disk('index.md'), 'after')
  assert.equal(disk('alias.md'), 'after')
})

test('masked, credential-bearing and newly sensitive files never reach persistence', async (t) => {
  const { options, files, root, saved } = fixture(t)
  const previous = process.env.FORTYTWO_API_KEY
  const key = 'worker-credential-fixture'
  process.env.FORTYTWO_API_KEY = key
  try {
    await assert.rejects(applyAgentEdits({ ...options, masked: new Set(['INDEX.md']) }), /masked/)
    for (const text of [key, 'const password = "fixture"'])
      await assert.rejects(
        applyAgentEdits({ ...options, input: input(change('new.md', '', text)) }),
        /credential/,
      )
    for (const original of [key + ' before', 'worker-credential-before']) {
      files.set('index.md', original)
      writeFileSync(join(root, 'index.md'), original)
      await assert.rejects(
        applyAgentEdits({ ...options, input: input(change('index.md', 'before', 'fixture')) }),
        ModelError,
      )
    }
    assert.equal(saved.length, 0)
    assert.equal(existsSync(join(root, 'new.md')), false)
  } finally {
    if (previous === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = previous
  }
})

test('new syntax errors and still-failing project checks both block writes', async (t) => {
  const clean = fixture(t, { 'index.js': 'const n = 1\n' })
  await assert.rejects(
    applyAgentEdits({ ...clean.options, input: input(change('index.js', '1', '(')) }),
    /Checks failed/,
  )
  assert.equal(clean.disk('index.js'), 'const n = 1\n')
  const broken = fixture(t, { 'index.md': 'before', 'bad.json': '{' })
  await assert.rejects(applyAgentEdits(broken.options), /Checks failed/)
  assert.equal(broken.disk('index.md'), 'before')
  assert.equal(clean.saved.length + broken.saved.length, 0)
})

test('YOLO can carry existing import and type findings but flags them and rejects new ones', async (t) => {
  const before = "import './missing'\nconst x: number = 'old'\nexport const flag = false\n"
  const { options, disk, saved } = fixture(t, { 'app.ts': before })
  const enable = input(change('app.ts', 'flag = false', 'flag = true'))
  await assert.rejects(
    applyAgentEdits({ ...options, input: enable }),
    /Relative imports \(also failed before\)/,
  )
  const result = JSON.parse(await applyAgentEdits({ ...options, yolo: true, input: enable }))
  assert.deepEqual(result.existingFailures, ['Relative imports', 'TypeScript types'])
  assert.equal(result.skipped, saved[0].checks.filter((c) => c.after === 'skipped').length)
  assert.match(saved[0].notes.join(' '), /Existing failures/)
  for (const [from, to] of [
    ["'old'", "'different'"],
    ['./missing', './another'],
    ['flag = true', 'flag = )'],
  ]) {
    await assert.rejects(
      applyAgentEdits({ ...options, yolo: true, input: input(change('app.ts', from, to)) }),
      /Checks failed.*app\.ts/,
    )
  }
  assert.equal(disk('app.ts'), before.replace('false', 'true'))
  assert.equal(saved.length, 1)
})

test('workers see completed sibling dependencies while edits to the same file still conflict', async (t) => {
  const { options, files, disk } = fixture(t, {
    'a.ts': 'export const base = 1\n',
    'b.ts': 'export const value = 2\n',
  })
  const worker = new Map(files)
  await applyAgentEdits({ ...options, input: input(change('a.ts', 'base = 1', 'base = 1, other = 3')) })
  const work = { ...options, files: worker, projectFiles: files, yolo: true }
  await assert.rejects(
    applyAgentEdits({ ...work, input: input(change('a.ts', 'base = 1', 'base = 4')) }),
    /Another agent/,
  )
  await applyAgentEdits({
    ...work,
    input: input(
      change('b.ts', 'export const value = 2', "import { other } from './a'\nexport const value = other"),
    ),
  })
  assert.match(disk('b.ts'), /value = other/)
  assert.match(disk('a.ts'), /base = 1, other = 3/)
})

test('YOLO compares diagnostics past the 200-row report limit and still blocks broken manifests', async (t) => {
  const sources = Array.from({ length: 206 }, (_, i) => "import './missing" + i + "'").join('\n')
  const { options, disk } = fixture(t, { 'app.ts': sources })
  await assert.rejects(
    applyAgentEdits({ ...options, yolo: true, input: input(change('app.ts', 'missing205', 'newProblem')) }),
    /Checks failed.*app\.ts/,
  )
  assert.equal(disk('app.ts'), sources)
  const broken = fixture(t, { 'index.md': 'before', 'bad.json': '{' })
  await assert.rejects(
    applyAgentEdits({ ...broken.options, yolo: true }),
    /Checks failed.*JSON and manifests/,
  )
  assert.equal(broken.disk('index.md'), 'before')
})

test('last-moment authorization, cancellation and disk conflicts stop the entire write', async (t) => {
  const { options, root, disk, controller, saved } = fixture(t)
  await assert.rejects(
    applyAgentEdits({
      ...options,
      guard() {
        throw new ModelError('Permission revoked')
      },
    }),
    /Permission revoked/,
  )
  await assert.rejects(applyAgentEdits({ ...options, guard: () => controller.abort() }), {
    name: 'AbortError',
  })
  await assert.rejects(applyAgentEdits(options), { name: 'AbortError' })
  assert.equal(disk('index.md'), 'before')
  await assert.rejects(
    applyAgentEdits({
      ...options,
      signal: new AbortController().signal,
      input: input(change('other.md', '', 'new'), ...update.edits),
      guard: () => writeFileSync(join(root, 'index.md'), 'user edit'),
    }),
    /changed/,
  )
  assert.equal(disk('index.md'), 'user edit')
  assert.equal(existsSync(join(root, 'other.md')), false)
  assert.equal(saved.length, 0)
})

test('persistence failure rolls back all writes unless doing so would overwrite a later edit', async (t) => {
  const { options, root, disk, files, saved } = fixture(t)
  await assert.rejects(
    applyAgentEdits({
      ...options,
      input: input(...update.edits, change('src/file.md', '', 'new')),
      save(patch) {
        saved.push(patch)
        throw Error('untrusted database diagnostic')
      },
    }),
    /original files were restored/,
  )
  assert.equal(saved[0].state, 'undone')
  assert.equal(disk('index.md'), 'before')
  assert.equal(existsSync(join(root, 'src')), false)
  assert.equal(files.get('index.md'), 'before')
  assert.equal(files.has('src/file.md'), false)
  await assert.rejects(
    applyAgentEdits({
      ...options,
      save() {
        writeFileSync(join(root, 'index.md'), 'manual update')
        throw Error('untrusted database diagnostic')
      },
    }),
    /Check the project/,
  )
  assert.equal(disk('index.md'), 'manual update')
})

test('undo refuses unrelated directories, copies, wrong roots and changed originals', async (t) => {
  const { options, root, disk, saved } = fixture(t)
  await applyAgentEdits(options)
  const [patch] = saved
  mkdirSync(join(root, 'unrelated'))
  assert.throws(() => undoAgentEdit(root, { ...patch, directories: ['unrelated'] }))
  assert.throws(() => undoAgentEdit(root, { ...patch, copy: {} as CodePatch['copy'] }))
  assert.throws(() => undoAgentEdit(join(root, 'unrelated'), patch))
  assert.equal(existsSync(join(root, 'unrelated')), true)
  assert.equal(disk('index.md'), 'after')
  writeFileSync(join(root, 'index.md'), 'manual update')
  assert.throws(() => undoAgentEdit(root, patch), /changed/)
  assert.equal(patch.state, 'applied')
  assert.equal(disk('index.md'), 'manual update')
})
