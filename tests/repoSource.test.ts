import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readRepository, validateRepository } from '../server/repoSource.ts'

const options = { signal: new AbortController().signal, maxBytes: 4 * 1024 * 1024 }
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
