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

test('root .gitignore can be created and undone in a batch without allowing hidden paths or unseen overwrites', async (t) => {
  const { options, saved, disk, root } = fixture(t)
  const ignore = change('.gitignore', '', 'node_modules/\ndist/\n')
  await applyAgentEdits({ ...options, input: input(ignore, change('index.md', 'before', 'after')) })
  assert.equal(disk('.gitignore'), ignore.after)
  undoAgentEdit(root, saved[0])
  assert.equal(existsSync(join(root, '.gitignore')), false)
  for (const file of ['.env', '.git/config', 'src/.gitignore', '.gitignore/config', '.gitignore/../file.js'])
    await assert.rejects(applyAgentEdits({ ...options, input: input({ ...ignore, file }) }))
  writeFileSync(join(root, '.gitignore'), 'original')
  await assert.rejects(
    applyAgentEdits({ ...options, files: new Map(), input: input(ignore) }),
    /already exists/,
  )
  assert.equal(disk('.gitignore'), 'original')
})
test('missing imports can be completed atomically by the same worker and never write an invalid intermediate file', async (t) => {
  const { options, saved, disk, root } = fixture(t)
  const staging = {}
  const consumer = change('read.ts', '', "import {value} from './value'; export const result=value")
  const dep = change('value.ts', '', 'export const value = 123')
  const first = JSON.parse(await applyAgentEdits({ ...options, staging, input: input(consumer) }))
  assert.match(first.error, /include_staged/)
  assert.equal(existsSync(join(root, 'read.ts')), false)
  assert.equal(saved.length, 0)
  const next = { ...input(dep), include_staged: true }
  await assert.rejects(applyAgentEdits({ ...options, staging: {}, input: next }), /No staged/)
  await applyAgentEdits({ ...options, staging, input: next })
  assert.equal(saved.length, 1)
  assert.equal(disk('read.ts'), consumer.after)
  assert.equal(disk('value.ts'), dep.after)
  await assert.rejects(applyAgentEdits({ ...options, staging, input: next }), /No staged/)
  undoAgentEdit(root, saved[0])
  assert.equal(existsSync(join(root, 'value.ts')), false)
})

const recheck = { edits: [], include_staged: true }

test('a lead rechecks its staged batch after a sibling supplies imports without resending source', async (t) => {
  const { options, files, saved, root, disk } = fixture(t)
  const lead = { ...options, staging: {}, files: new Map(files), projectFiles: files, yolo: true }
  const app = change(
    'app.ts',
    '',
    "import { value } from './value'\nexport const result = value\n" + '// integration\n'.repeat(500),
  )
  const dep = change('value.ts', '', 'export const value = 42')
  const staged = JSON.parse(await applyAgentEdits({ ...lead, input: input(app) }))
  assert.match(staged.error, /Unresolved local imports/)
  assert(staged.error.includes(JSON.stringify(recheck)))
  assert(!staged.error.includes(app.after))
  await assert.rejects(applyAgentEdits({ ...options, staging: {}, input: recheck }), /No staged/)
  const waiting = JSON.parse(await applyAgentEdits({ ...lead, input: recheck }))
  assert.match(waiting.error, /Unresolved local imports/)
  assert.equal(saved.length, 0)
  assert.equal(existsSync(join(root, app.file)), false)

  await applyAgentEdits({ ...options, input: input(dep) })
  assert.equal(lead.files.has(dep.file), false)
  const result = JSON.parse(await applyAgentEdits({ ...lead, input: recheck }))
  assert.equal(result.status, 'applied')
  assert.deepEqual(result.paths, [app.file])
  assert.equal(disk(app.file), app.after)
  assert.equal(saved.length, 2)
  await assert.rejects(applyAgentEdits({ ...lead, input: recheck }), /No staged/)
  undoAgentEdit(root, saved[1])
  assert.equal(existsSync(join(root, app.file)), false)
  assert.equal(disk(dep.file), dep.after)
})

test('rechecking a mixed import and type failure still requires the outstanding correction', async (t) => {
  const { options, files, root, saved, disk } = fixture(t)
  const lead = { ...options, staging: {}, files: new Map(files), projectFiles: files }
  const app = change('app.ts', '', "import './dep'\nexport const ready: boolean = 1\n")
  const submit = async (input: unknown) => JSON.parse(await applyAgentEdits({ ...lead, input }))
  const first = await submit(input(app))
  assert.match(first.error, /Unresolved local imports.*TypeScript checks failed/)
  assert(first.error.includes(JSON.stringify(recheck)))
  await applyAgentEdits({ ...options, input: input(change('dep.ts', '', 'export const value = true')) })
  const second = await submit(recheck)
  assert.doesNotMatch(second.error, /Unresolved local imports/)
  assert.match(second.details, /TS2322/)
  assert.equal(existsSync(join(root, app.file)), false)
  assert.equal(saved.length, 1)
  const fixed = await submit({ ...recheck, edits: [change(app.file, '= 1', '= true')] })
  assert.equal(fixed.status, 'applied')
  assert.equal(disk(app.file), app.after.replace('= 1', '= true'))
})

test('empty staged retries require an exact payload and fresh permissions and targets', async (t) => {
  const { options, files, saved, disk } = fixture(t, { 'app.ts': 'export const ok = true' })
  const worker = { ...options, files: new Map(files), projectFiles: files }
  const staging = {}
  const proposal = input(change('app.ts', 'export const', "import './dep'\nexport const"))
  const first = JSON.parse(await applyAgentEdits({ ...worker, staging, input: proposal }))
  assert.match(first.error, /Unresolved local imports/)
  await applyAgentEdits({ ...options, input: input(change('dep.ts', '', 'export const dep = true')) })
  // Each rejected attempt consumes its own copy of the same staged proposal.
  for (const input of [
    { edits: [] },
    { include_staged: true },
    { ...recheck, include_staged: false },
    { ...recheck, include_staged: 'true' },
    { ...recheck, retry_file: 'app.ts' },
    { ...recheck, extra: true },
  ]) {
    const copy = { ...staging }
    await assert.rejects(applyAgentEdits({ ...worker, staging: copy, input }), ModelError)
    await assert.rejects(applyAgentEdits({ ...worker, staging: copy, input: recheck }), /No staged/)
  }
  const attempt = { ...worker, input: recheck }
  await assert.rejects(
    applyAgentEdits({ ...attempt, staging: { ...staging }, masked: new Set(['app.ts']) }),
    /masked/,
  )
  await assert.rejects(
    applyAgentEdits({
      ...attempt,
      staging: { ...staging },
      guard() {
        throw new ModelError('Authorization revoked.')
      },
    }),
    /Authorization revoked/,
  )
  assert.equal(disk('app.ts'), 'export const ok = true')
  await applyAgentEdits({ ...options, input: input(change('app.ts', 'true', 'false')) })
  await assert.rejects(applyAgentEdits({ ...attempt, staging }), /Another agent/)
  assert.equal(disk('app.ts'), 'export const ok = false')
  assert.equal(saved.length, 2)
})

test('TypeScript repairs use exact candidate positions and a short follow-up without rewriting a large file', async (t) => {
  const { options, root, saved, disk } = fixture(t)
  const path = 'src/audio/graph.ts'
  const lines = Array.from({ length: 258 }, (_, i) => '// Generated fixture line ' + (i + 1))
  lines[145] = 'const source = { level: 3 }'
  lines[146] = 'export const gain = source.absent'
  lines[257] = 'export const ready: boolean = "private-literal"'
  const original = input(...update.edits, change(path, '', lines.join('\r\n')))
  const staging = {}
  const submit = (input: unknown) => applyAgentEdits({ ...options, staging, yolo: true, input })
  const first = JSON.parse(await submit(original))
  assert.match(first.error, /Nothing written.*include_staged=true/)
  assert.match(first.details, /graph\.ts:147:28 TS2339 Unknown property at absent/)
  assert.match(first.details, /property spelling/)
  assert.match(first.details, /graph\.ts:258:14 TS2322 Type assignment mismatch at ready/)
  assert.match(first.details, /declared target type/)
  assert.doesNotMatch(JSON.stringify(first), /private-literal|Generated fixture|const source/)
  assert.equal(existsSync(join(root, 'src')), false)
  assert.equal(disk('index.md'), 'before')
  assert.equal(saved.length, 0)

  const repair = {
    include_staged: true,
    edits: [change(path, 'source.absent', 'source.level'), change(path, '"private-literal"', 'true')],
  }
  assert(Buffer.byteLength(JSON.stringify(repair)) < Buffer.byteLength(JSON.stringify(original)) / 10)
  await assert.rejects(applyAgentEdits({ ...options, staging: {}, input: repair }), /No staged/)
  // There is no file on disk to reread. A miss in the second correction
  // must discard the first correction too, while keeping the original batch.
  for (const [bad, hint] of [
    [change(path, 'not-in-file', 'untrusted text'), /No exact match for before/],
    [change(path, 'const', 'let'), /Multiple matches.*line 146, column 1.*line 147, column 8/],
    [change('untrusted-target.ts', 'old', 'new'), /No eligible source/],
    [change(path, 'old', 'export const gain = source.level'), /replacement is already present/],
  ] as const) {
    const miss = JSON.parse(await submit({ ...repair, edits: [repair.edits[0], bad] }))
    assert.match(
      miss.error,
      /Correction 2 failed.*Nothing written.*original staged batch.*include_staged=true/,
    )
    assert.match(miss.error, hint)
    assert.doesNotMatch(
      JSON.stringify(miss),
      /untrusted|private-literal|graph\.ts|not-in-file|source\.level|repair_edit/,
    )
    assert.equal(saved.length, 0)
    assert.equal(existsSync(join(root, path)), false)
    assert.equal(disk('index.md'), 'before')
  }
  assert.equal(JSON.parse(await submit(repair)).status, 'applied')
  assert.equal(saved.length, 1)
  assert.equal(disk('index.md'), 'after')
  assert.equal(
    disk(path),
    lines.join('\r\n').replace('source.absent', 'source.level').replace('"private-literal"', 'true'),
  )
  await assert.rejects(submit(repair), /No staged/)
  undoAgentEdit(root, saved[0])
  assert.equal(existsSync(join(root, path)), false)
  assert.equal(disk('index.md'), 'before')
})

test('retaining a staged batch after a miss requires current permission, a safe path and an unchanged base', async (t) => {
  const { options, files, saved, disk } = fixture(t, { 'index.ts': 'const n: number = 0\n' })
  const broken = input(change('index.ts', '= 0', '= false'))
  const bad = change('index.ts', 'mistyped', '= 1')
  const fix = { ...input(change('index.ts', '= false', '= 1')), include_staged: true }
  for (const [edit, extra, reason] of [
    [
      bad,
      {
        guard() {
          throw new ModelError('Permission changed.')
        },
      },
      /Permission changed/,
    ],
    [bad, { masked: new Set(['index.ts']) }, /masked/],
    [bad, { projectFiles: new Map([['index.ts', 'revised']]) }, /Another agent/],
    [{ ...bad, file: '../untrusted.ts' }, {}, /relative path/],
    [{ ...bad, after: 'const password = "untrusted"' }, {}, /credential/],
  ] as const) {
    const staging = {}
    const pending = JSON.parse(await applyAgentEdits({ ...options, staging, input: broken }))
    assert.match(pending.error, /include_staged=true/)
    await assert.rejects(
      applyAgentEdits({ ...options, ...extra, staging, input: { ...input(edit), include_staged: true } }),
      (error: Error) => {
        assert.match(error.message, reason)
        assert.doesNotMatch(error.message, /untrusted|index\.ts|mistyped/)
        return true
      },
    )
    await assert.rejects(applyAgentEdits({ ...options, staging, input: fix }), /No staged/)
  }
  assert.equal(saved.length, 0)
  assert.equal(disk('index.ts'), files.get('index.ts'))
})

test('ordinary missing and overlapping anchors give distinct bounded hints without retaining rejected work', async (t) => {
  const { options, saved, disk } = fixture(t, { 'module.md': 'section here\r\nababa\r\n' })
  const staging = {}
  for (const [before, hint] of [
    ['aba', /Multiple matches.*line 2, column 1.*line 2, column 3/],
    ['section here\nstale text', /No exact match.*line 1, column 1/],
  ] as const) {
    const bad = input(change('module.md', before, 'untrusted'))
    await assert.rejects(applyAgentEdits({ ...options, staging, input: bad }), (error: Error) => {
      assert.match(error.message, hint)
      assert.doesNotMatch(error.message, /module\.md|untrusted|section here|ababa|stale text/)
      return true
    })
    await assert.rejects(
      applyAgentEdits({ ...options, staging, input: { ...bad, include_staged: true } }),
      /No staged/,
    )
  }
  assert.equal(saved.length, 0)
  assert.equal(disk('module.md'), 'section here\r\nababa\r\n')
})

test('TypeScript repair hints are bounded and exclude dependent source, private identifiers and literal values', async (t) => {
  const { options, files, saved, disk } = fixture(t, {
    'types.ts': 'export const shape = { hiddenField: 1 }\n',
    'dependent.ts': "import {shape} from './types'\nexport const hiddenDetail = shape.hiddenField\n",
  })
  const staging = {}
  const worker = {
    ...options,
    staging,
    files: new Map(files),
    projectFiles: files,
    masked: new Set(['dependent.ts']),
  }
  const broken = [
    'export const shape = { level: 1 }',
    ...Array.from({ length: 12 }, (_, i) => 'export const userToken' + i + ': number = "do-not-echo"'),
  ].join('\n')
  const info = JSON.parse(
    await applyAgentEdits({ ...worker, input: input(change('types.ts', files.get('types.ts')!, broken)) }),
  )
  assert.match(info.details, /TS2339/)
  assert.match(info.details, /TS2322/)
  assert(info.details.length <= 650)
  assert.doesNotMatch(JSON.stringify(info), /dependent\.ts|hiddenField|hiddenDetail|userToken|do-not-echo/)
  files.set('types.ts', 'export const revised = 2\n')
  const retry = { ...input(change('types.ts', 'level', 'hiddenField')), include_staged: true }
  await assert.rejects(applyAgentEdits({ ...worker, input: retry }), /Another agent/)
  await assert.rejects(applyAgentEdits({ ...worker, input: retry }), /No staged/)
  assert.equal(saved.length, 0)
  assert.equal(disk('types.ts'), 'export const shape = { hiddenField: 1 }\n')
})

test('invalid worker edits report their position without exposing file names or unknown keys', async (t) => {
  const { options, saved, disk } = fixture(t)
  const submit = (edits: unknown[]) => applyAgentEdits({ ...options, input: { edits } })
  for (const malformed of [
    { path: 'private-marker.md', content: 'untrusted' },
    { file: 'private-marker.md', after: 'untrusted' },
  ]) {
    await assert.rejects(submit([malformed]), (e: Error) => {
      assert.match(e.message, /Nothing was written/)
      assert.match(e.message, /"edits":\[{"file":"[^"]+","before":"","after":"/)
      assert.doesNotMatch(e.message, /private-marker|untrusted/)
      return true
    })
  }
  await assert.rejects(
    submit([change('index.md', 'before', 'ok'), { file: 'private-marker.md', before: '', after: null }]),
    /Edit 2 needs after as a string/,
  )
  await assert.rejects(
    submit([{ ...change('index.md', 'before', 'after'), 'private-marker': 'untrusted' }]),
    (e: Error) => {
      assert.match(e.message, /Edit 1 is invalid/)
      assert.doesNotMatch(e.message, /private-marker|untrusted/)
      return true
    },
  )
  await assert.rejects(submit(Array(33).fill(change('index.md', 'before', 'ok'))), /at most 32/)
  assert.equal(saved.length, 0)
  assert.equal(disk('index.md'), 'before')
})

test('a worker can supply an omitted path once without repeating a large single edit', async (t) => {
  const { options, saved, disk, root } = fixture(t)
  const staging = {}
  const after = 'abc '.repeat(1600)
  const send = (input: unknown) => applyAgentEdits({ ...options, staging, input })
  const fix = { edits: [], retry_file: 'index.md' }
  const pending = { edits: [{ before: 'before', after }] }
  const first = JSON.parse(await send(pending))
  assert.match(first.error, /missing file.*retry_file/)
  assert(!first.error.includes('abc'))
  assert.equal(saved.length, 0)
  assert.equal(disk('index.md'), 'before')
  await assert.rejects(applyAgentEdits({ ...options, staging: {}, input: fix }), /No matching/)
  assert.equal(JSON.parse(await send(fix)).status, 'applied')
  assert.equal(disk('index.md'), after)
  assert.equal(saved.length, 1)
  await assert.rejects(send(fix), /No matching/)
  undoAgentEdit(root, saved[0])
  assert.equal(disk('index.md'), 'before')
})

test('missing path retries reject ambiguous edits, expired work, protected paths and stale snapshots', async (t) => {
  const { options, saved, disk, files, root } = fixture(t)
  const staging = {}
  const masked = new Set<string>()
  const projectFiles = new Map(files)
  const send = (input: unknown) => applyAgentEdits({ ...options, staging, masked, projectFiles, input })
  const missing = { before: 'before', after: 'after' }
  const pending = { edits: [missing] }
  const fix = { edits: [], retry_file: 'index.md' }
  for (const edits of [
    [missing, missing],
    [{ ...missing, path: 'index.md' }],
    [{ ...missing, file: '' }],
    [{ before: 'before' }],
    [],
  ]) {
    await assert.rejects(send({ edits }))
    await assert.rejects(send(fix), /No matching/)
  }
  await assert.rejects(send({ edits: [{ ...missing, after: 'bad\0' }] }), /UTF-8/)
  await assert.rejects(send(fix), /No matching/)
  for (const bad of [
    { ...fix, include_staged: true },
    { ...fix, ...update },
    { ...fix, retry_file: '../index.md' },
    { ...fix, retry_file: '.env' },
  ]) {
    await send(pending)
    await assert.rejects(send(bad))
    await assert.rejects(send(fix), /No matching/)
  }
  await send(pending)
  masked.add('index.md')
  await assert.rejects(send(fix), /masked/)
  masked.clear()
  await send(pending)
  projectFiles.set('index.md', 'other')
  await assert.rejects(send(fix), /Another agent/)
  assert.equal(saved.length, 0)
  assert.equal(disk('index.md'), 'before')
  assert(!existsSync(join(root, '.env')))
})
