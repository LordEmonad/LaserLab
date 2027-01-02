import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  symlink,
  truncate,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createOpenCodeSnapshot } from '../server/openCodeSnapshot'
import { ModelError } from '../server/modelStream'

process.env.LASERLAB_TEST = '1'
const fresh = () => new AbortController().signal

async function snapshot(t: TestContext, files: Record<string, string> = {}, signal = fresh()) {
  const copy = await createOpenCodeSnapshot(new Map(Object.entries(files)), signal)
  t.after(copy.close)
  return copy
}

test('snapshot keeps an isolated profile, byte-exact original files and complete ordered proposals', async (t) => {
  const before = '\ufeffconst a = "🍎"\r\nconst b = 1\n'
  const after = before.replace('1', '2')
  const files = new Map([
    ['src/café.ts', before],
    ['README.md', 'original'],
  ])
  const copy = await createOpenCodeSnapshot(files, fresh())
  t.after(copy.close)
  assert.notEqual(copy.home, copy.dir)
  assert.equal(dirname(copy.home), dirname(copy.dir))
  assert.deepEqual(copy.files, files)
  assert.deepEqual(await readdir(copy.home), [])
  for (const path of [copy.dir, copy.home, dirname(copy.dir), join(copy.dir, 'src', 'café.ts')])
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o077, 0)
  await writeFile(join(copy.home, 'opencode.json'), 'profile-only')
  assert.equal(await readFile(join(copy.dir, 'src', 'café.ts'), 'utf8'), before)
  assert.deepEqual(await copy.changes(), [])
  // Neither the input map nor the exposed list is the authoritative baseline.
  files.clear()
  ;(copy.files as Map<string, string>).clear()
  await writeFile(join(copy.dir, 'src', 'café.ts'), after)
  await mkdir(join(copy.dir, 'lib'))
  await writeFile(join(copy.dir, 'lib', 'added.ts'), 'export const added = 1\r\n')
  const expected = [
    { file: 'lib/added.ts', before: '', after: 'export const added = 1\r\n' },
    { file: 'src/café.ts', before, after },
  ]
  assert.deepEqual(await copy.changes(), expected)
  assert.deepEqual(await copy.changes(), expected)
  await Promise.all([copy.close(), copy.close()])
  assert.equal(existsSync(dirname(copy.dir)), false)
  await assert.rejects(copy.changes(), /closed/)
})

test('only eligible sources are staged, with no hidden instructions, device names or provider secrets', async (t) => {
  const key = 'mock-only-never-send-12345678'
  const original = process.env.FORTYTWO_API_KEY
  process.env.FORTYTWO_API_KEY = key
  t.after(() => {
    if (original === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = original
  })
  const names = [
    '../home/leak.ts',
    './module.ts',
    'src/../module.ts',
    'src//bad.ts',
    'C:/forbidden.ts',
    '/absolute.ts',
    'src\\bad.ts',
    'app.ts:stream.ts',
    'bad./entry.ts',
    'bad /entry.ts',
    'NUL.ts',
    'com1.test.ts',
    'LPT².ts',
    'CON .js',
    'CONOUT$.ts',
    'AGENTS~1.MD',
    'src/\u202ehidden.ts',
    'src/.env',
    'private/data.ts',
    'credentials.json',
    'node_modules/pkg/index.ts',
    'build/index.js',
    'dist/bundle.js',
    'app.min.js',
    'image.png',
    'bundle.bin',
    '.opencode/plugins/start.ts',
    'src/.opencode/agent/run.md',
    'opencode.json',
    'src/OpenCode.JSONC',
    'AGENTS.md',
    'src/CLAUDE.md',
    'skills/sample/SKILL.md',
    'prettier.config.js',
    'docs/INSTRUCTIONS.md',
    'a'.repeat(201) + '.ts',
    'a/'.repeat(25) + 'x.ts',
    key + '.ts',
  ]
  const copy = await snapshot(t, {
    ...Object.fromEntries(names.map((file) => [file, 'unsafe'])),
    'good.ts': 'export const ok = true',
    'blank.txt': '',
    'key.ts': key,
    'code.ts': 'const password = "unsafe-literal"',
    'masked.ts': 'const x = "REDACTED"',
    'data.txt': 'a\0b',
    'broken.ts': '\ud801',
    'large.ts': 'x'.repeat(2 * 1024 * 1024 + 1),
  })
  assert.deepEqual([...copy.files.keys()].sort(), ['blank.txt', 'good.ts'])
  assert.deepEqual((await readdir(copy.dir)).sort(), ['blank.txt', 'good.ts'])
  assert.deepEqual(await readdir(copy.home), [])
  assert.deepEqual(await copy.changes(), [])
  // An excluded source cannot come back as a new, apparently safe file.
  await writeFile(join(copy.dir, 'code.ts'), 'safe replacement')
  await assert.rejects(copy.changes(), ModelError)
})

test('empty projects support new files while unsafe, oversized and empty outputs invalidate the entire result', async (t) => {
  const copy = await snapshot(t)
  const proposed = 'export const good = true'
  await writeFile(join(copy.dir, 'good.ts'), proposed)
  const bad: [string, string | Buffer][] = [
    ['blank.ts', ''],
    ['spaces.txt', ' \t\r\n'],
    ['opencode.jsonc', '{}'],
    ['AGENTS.md', 'ignored'],
    ['.env', 'x'],
    ['customer-secrets.txt', 'blocked'],
    ['bad.ts', 'const password = "unsafe-literal"'],
    ['blob.ts', Buffer.from([0xc3, 0x28])],
    ['nul-byte.ts', '1\0'],
    ['asset.png', 'untrusted'],
    ['huge.ts', 'a'.repeat(100001)],
  ]
  for (const [name, text] of bad) {
    const path = join(copy.dir, name)
    await writeFile(path, text)
    await assert.rejects(copy.changes(), (error: Error) => {
      assert(error instanceof ModelError)
      assert(!error.message.includes(name) && !error.message.includes(copy.dir))
      assert.doesNotMatch(error.message, /unsafe-literal/)
      return true
    })
    await unlink(path)
  }
  const large = join(copy.dir, 'larger.ts')
  await writeFile(large, '')
  await truncate(large, 2 * 1024 * 1024 + 1)
  await assert.rejects(copy.changes(), /limits/)
  await unlink(large)
  assert.deepEqual(await copy.changes(), [{ file: 'good.ts', before: '', after: proposed }])
  await mkdir(join(copy.dir, '.opencode'))
  await assert.rejects(copy.changes(), ModelError)
})

test('deletions, renames and edits that cannot be represented never become partial proposals', async (t) => {
  const copy = await snapshot(t, { 'keep.ts': 'abc', 'empty.ts': '' })
  const source = join(copy.dir, 'keep.ts')
  await writeFile(join(copy.dir, 'new.ts'), 'new')
  await writeFile(source, '')
  await assert.rejects(copy.changes(), ModelError)
  await writeFile(source, 'abc')
  await writeFile(join(copy.dir, 'empty.ts'), 'formerly empty')
  await assert.rejects(copy.changes(), ModelError)
  await writeFile(join(copy.dir, 'empty.ts'), '')
  await rename(source, join(copy.dir, 'renamed.ts'))
  await assert.rejects(copy.changes(), /removed|renamed/)
  await unlink(join(copy.dir, 'renamed.ts'))
  await assert.rejects(copy.changes(), /removed|renamed/)
})

test('case and normalization aliases and unrepresentable edit counts fail closed', async (t) => {
  for (const names of [
    ['FILE.ts', 'file.ts'],
    ['Src/a.ts', 'src/b.ts'],
    ['café.ts', 'cafe\u0301.ts'],
  ])
    await assert.rejects(
      createOpenCodeSnapshot(new Map(names.map((name) => [name, 'x'])), fresh()),
      ModelError,
    )
  const copy = await snapshot(t)
  for (let i = 0; i < 33; i++) await writeFile(join(copy.dir, i + '.ts'), 'ok')
  await assert.rejects(copy.changes(), /limits/)
})

test('links to another tree are refused, and cleanup leaves the other tree untouched', async (t) => {
  const outside = await snapshot(t, { 'external.ts': 'external data' })
  const target = join(outside.dir, 'external.ts')
  const copy = await snapshot(t)
  const linked = join(copy.dir, 'linked.ts')
  await link(target, linked)
  await assert.rejects(copy.changes(), ModelError)
  await unlink(linked)
  if (process.platform !== 'win32') {
    await symlink(target, linked)
    await assert.rejects(copy.changes(), ModelError)
    await unlink(linked)
  }
  await symlink(outside.dir, join(copy.dir, 'nested'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(copy.changes(), ModelError)
  await copy.close()
  assert.equal(await readFile(target, 'utf8'), 'external data')
})

test('a newly configured credential cannot leak through the original side of an edit', async (t) => {
  const value = 'safe-fixture-that-becomes-a-provider-key'
  const copy = await snapshot(t, { 'index.md': value })
  await writeFile(join(copy.dir, 'index.md'), 'replacement')
  const original = process.env.FORTYTWO_API_KEY
  try {
    process.env.FORTYTWO_API_KEY = value
    await assert.rejects(copy.changes(), (error: Error) => {
      assert(error instanceof ModelError)
      assert(!error.message.includes(value))
      return true
    })
  } finally {
    if (original === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = original
  }
})

test('too many sources or excessive aggregate size fail before a partial tree is created', async () => {
  const many = new Map(Array.from({ length: 4001 }, (_, n) => [n + '.txt', 'ok'] as const))
  const large = 'a'.repeat(2 * 1024 * 1024)
  const huge = new Map(Array.from({ length: 17 }, (_, n) => [n + '.txt', large] as const))
  for (const files of [many, huge])
    await assert.rejects(createOpenCodeSnapshot(files, fresh()), /source limits/)
})

test('cancellation stops creation and diffing without preventing cleanup', async (t) => {
  const controller = new AbortController()
  const copy = await snapshot(t, { 'index.ts': 'abc' }, controller.signal)
  controller.abort()
  await assert.rejects(createOpenCodeSnapshot(new Map(), controller.signal), { name: 'AbortError' })
  await assert.rejects(copy.changes(), { name: 'AbortError' })
  await copy.close()
  assert.equal(existsSync(copy.home), false)
  assert.equal(existsSync(copy.dir), false)
})
