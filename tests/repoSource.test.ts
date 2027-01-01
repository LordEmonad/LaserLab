import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readRepository, validateRepository, type ChatScan } from '../server/repoSource.ts'

const options = { signal: new AbortController().signal, maxBytes: 4 * 1024 * 1024 }
const newScan = (): ChatScan => ({ assets: [], omitted: [], masked: new Set() })
async function fixture(contents: Record<string, string | Buffer>, run: (root: string) => Promise<void>) {
  const root = path.resolve('tests', 'fixtures', 'repository-' + randomUUID())
  await fs.mkdir(root, { recursive: true })
  try {
    for (const [file, value] of Object.entries(contents)) {
      const dest = path.join(root, file)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.writeFile(dest, value)
    }
    await run(root)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

test('maps multiple languages, tests and nested package manifests without executing code', () =>
  fixture(
    {
      'package.json': JSON.stringify({
        scripts: { test: 'node fail.js', build: 'tsc', postinstall: 'THIS MUST NOT EXECUTE' },
        dependencies: { core: '1' },
        devDependencies: { core: '2', cli: '1' },
        peerDependencies: { other: '1' },
      }),
      'app/package.json': '{"scripts":{"test:unit":"x"}}',
      'app/src/test_app.py': 'def test_app():\r\n    assert True\r\n',
      'app/src/widget.tsx': 'export function Widget() { return null }\n',
      'go/pkg_test.go': 'package main\n',
      'src/test.rs': '#[test]\nfn ok() {}',
      'src/main.cpp': 'int main() {}\n',
      'src/other.cs': 'class Foo {}',
      'src/vite-env.d.ts': '/// <reference types="vite/client" />',
      'tsconfig.app.json': '{"compilerOptions":{}}',
      'tsconfig.json': '{}',
      'fail.js': 'throw new Error("Do not run untrusted source")',
    },
    async (root) => {
      assert.equal(await validateRepository(root), root)
      const { map, files } = await readRepository(root, options)
      assert.equal(map.files, 12)
      assert.equal(map.tests, 3)
      assert.equal(map.lines, 14)
      assert.equal(
        map.bytes,
        [...files.values()].reduce((n, text) => n + Buffer.byteLength(text), 0),
      )
      assert.deepEqual(map.packages, [
        { file: 'app/package.json', scripts: ['test:unit'], dependencies: 0 },
        { file: 'package.json', scripts: ['build', 'postinstall', 'test'], dependencies: 3 },
      ])
      assert(!JSON.stringify(map).includes('THIS MUST NOT EXECUTE'))
      assert.deepEqual(
        new Set(map.languages.map((group) => group.name)),
        new Set(['JavaScript', 'JSON', 'TypeScript', 'C++', 'C#', 'Python', 'Rust', 'Go']),
      )
      assert.equal(files.get('app/src/test_app.py'), 'def test_app():\r\n    assert True\r\n')
      assert.match(map.hash, /^[0-9a-f]{64}$/)
      assert.deepEqual(await readRepository(root, options), { map, files })
      await fs.appendFile(path.join(root, 'fail.js'), '\n')
      assert.notEqual((await readRepository(root, options)).map.hash, map.hash)
    },
  ))

test('filters hidden, generated, non-source, binary, oversized and sensitive files', () =>
  fixture(
    {
      'src/main.ts': 'export const title = "Hello 🌍"\n',
      'dist/bundle.js': 'generated',
      'target/main.rs': 'generated',
      'node_modules/module/index.ts': 'dependency',
      'vendor/module.py': 'dependency',
      'src/module.min.js': 'generated',
      '.git/config.js': 'internal',
      '.env': 'hidden',
      '.env.ts': 'hidden',
      'account.credentials.py': 'sensitive',
      'private/service.ts': 'private',
      'src/inline.ts': 'const apiKey = "example"',
      'config.ts': 'const endpoint = "https://user:pass@example.org/"',
      'session.js': 'sensitive',
      'records.json': 'unstructured',
      'binary.js': Buffer.from([0, 1, 2]),
      'badUtf8.ts': Buffer.from([255]),
      'big.js': Buffer.alloc(2 * 1024 * 1024 + 1, 65),
    },
    async (root) => {
      const { map, files } = await readRepository(root, options)
      assert.deepEqual([...files.keys()], ['src/main.ts'])
      assert.equal(map.files, 1)
      assert.equal(map.excluded, 17)
      assert.equal(map.lines, 1)
      assert.equal(map.bytes, Buffer.byteLength('export const title = "Hello 🌍"\n'))
      await fs.appendFile(path.join(root, 'account.credentials.py'), 'modified')
      assert.equal((await readRepository(root, options)).map.hash, map.hash)
    },
  ))

test('chat preserves Blood source and reports when ignored output and bulk results dwarf the project', () =>
  fixture(
    {
      '.gitignore': '/local/\r\n# notes\r\n/tmp*/\r\n',
      'local/sdk/duplicate.blood': 'unneeded',
      'local/capture.png': 'picture',
      'src/local/keep.blood': 'namespace keep',
      'workspace.blood': 'Workspace {}',
      'README.md': 'Start here',
      'qa/check/README.md': 'Checks passed',
      'qa/check/metrics.json': '["' + 'x'.repeat(260) + '"]',
      'qa/check/second.json': '["' + 'y'.repeat(260) + '"]',
      'v23/scene/page.blood': 'pub fn cook() {}',
      'v23/scene/unsafe.blood': 'const password = "example"',
      'v23/scene/private.blood': 'private',
    },
    async (root) => {
      const chat = newScan()
      const opts = { ...options, maxBytes: 400, chat }
      const result = await readRepository(root, opts)
      assert.equal(result.map.languages.find((l) => l.name === 'Blood')?.files, 3)
      assert.deepEqual([...result.files.keys()].sort(), [
        'README.md',
        'qa/check/README.md',
        'src/local/keep.blood',
        'v23/scene/page.blood',
        'workspace.blood',
      ])
      assert.deepEqual(chat.assets, [])
      assert.deepEqual(chat.omitted, ['v23/scene/unsafe.blood'])
      assert.match(chat.notice!, /2 files left out/)
      const focused = await readRepository(root, {
        ...opts,
        focus: 'Inspect qa\\check\\metrics.json and private.blood',
      })
      assert.ok(focused.files.has('qa/check/metrics.json'))
      assert.ok(!focused.files.has('v23/scene/private.blood'))
      assert.ok(!focused.files.has('qa/check/second.json'))
      assert.ok(focused.map.bytes <= opts.maxBytes)
      const full = await readRepository(root, { ...options, chat })
      assert.ok(full.files.has('qa/check/second.json'))
      assert.equal(chat.notice, undefined)
      const strict = await readRepository(root, options)
      assert.equal(strict.map.files, 3)
      assert.ok(!strict.files.has('local/sdk/duplicate.blood'))
    },
  ))

test('any oversized project chat fits relevant paths first, while audits keep strict limits', () =>
  fixture(
    {
      'src/a.ts': 'a'.repeat(80),
      'src/b.ts': 'b'.repeat(80),
      'src/c.ts': 'c'.repeat(40),
      'src/credentials.ts': 'ignore',
      'node_modules/tool.ts': 'ignore',
    },
    async (root) => {
      const chat = newScan()
      const opts = { ...options, maxBytes: 120, chat, focus: 'explain b.ts, credentials.ts and tool.ts' }
      const result = await readRepository(root, opts)
      assert.deepEqual([...result.files.keys()].sort(), ['src/b.ts', 'src/c.ts'])
      assert.equal(result.map.bytes, 120)
      assert.match(chat.notice!, /Partial project scan/)
      assert.equal(result.map.hash, (await readRepository(root, opts)).map.hash)
      await assert.rejects(readRepository(root, { ...options, maxBytes: 120 }), /source limit/)
      await assert.rejects(readRepository(root, { ...opts, signal: AbortSignal.abort() }), {
        name: 'AbortError',
      })
    },
  ))

test('deep directories do not prevent a chat from reading other source', () =>
  fixture(
    { 'src/keep.rs': 'fn main() {}', ['nested/'.repeat(25) + 'deep.rs']: 'fn deep() {}' },
    async (root) => {
      const chat = newScan()
      const { files } = await readRepository(root, { ...options, chat })
      assert.deepEqual([...files.keys()], ['src/keep.rs'])
      assert.match(chat.notice!, /Directory scan limit/)
      await assert.rejects(readRepository(root, options), /Excessive nesting/)
    },
  ))

test('rejects non-local targets, protected roots, traversal and direct access to workspace secrets', async () => {
  for (const root of [
    path.resolve('.'),
    path.resolve('..'),
    path.resolve('.data'),
    path.parse(process.cwd()).root,
    homedir(),
    '../example',
    'https://example.org/',
    '\\\\example.org\\share',
    path.resolve('tests') + path.sep + '..',
  ]) {
    await assert.rejects(validateRepository(root))
  }
})

test('respects cancellation and byte budgets and fails on empty filtered projects', () =>
  fixture(
    {
      'src/app.js': 'hello',
    },
    async (root) => {
      await assert.rejects(readRepository(root, { ...options, maxBytes: 4 }), /source limit/)
      await assert.rejects(readRepository(root, { ...options, maxBytes: NaN }), /byte limit/)
      await assert.rejects(readRepository(root, { ...options, signal: AbortSignal.abort() }), {
        name: 'AbortError',
      })
      await fs.rename(path.join(root, 'src', 'app.js'), path.join(root, 'src', 'credentials.js'))
      await assert.rejects(readRepository(root, options), /No eligible source files/)
    },
  ))
