import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { formatPatchedFiles } from '../server/formatter'

const config = JSON.stringify({ semi: false, singleQuote: true, printWidth: 80 })

async function fixture(files: Record<string, string>) {
  const root = await mkdtemp(resolve('tests/fixtures', 'formatter-'))
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  return root
}

const signal = new AbortController().signal

test('no prettier config leaves files unchanged', async () => {
  const source = 'export const a = "x";\n'
  const root = await fixture({ 'src/app.ts': source })
  try {
    const files = new Map([['src/app.ts', source]])
    const changed = await formatPatchedFiles(root, files, ['src/app.ts'], signal)
    assert.deepEqual(changed, [])
    assert.equal(files.get('src/app.ts'), source)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('formats with the project config and is idempotent', async () => {
  const root = await fixture({ '.prettierrc': config, 'src/app.ts': 'export const a = "hello";\n' })
  try {
    const files = new Map([['src/app.ts', 'export const a = "hello";\n']])
    const changed = await formatPatchedFiles(root, files, ['src/app.ts'], signal)
    assert.deepEqual(changed, ['src/app.ts'])
    assert.equal(files.get('src/app.ts'), "export const a = 'hello'\n")
    assert.deepEqual(await formatPatchedFiles(root, files, ['src/app.ts'], signal), [])
    assert.equal(files.get('src/app.ts'), "export const a = 'hello'\n")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skips files matched by prettierignore', async () => {
  const root = await fixture({
    '.prettierrc': config,
    '.prettierignore': 'src/ignored.ts\n',
    'src/app.ts': 'export const a = "hello";\n',
    'src/ignored.ts': 'export const b = "skip";\n',
  })
  try {
    const files = new Map([
      ['src/app.ts', 'export const a = "hello";\n'],
      ['src/ignored.ts', 'export const b = "skip";\n'],
    ])
    const changed = await formatPatchedFiles(root, files, ['src/ignored.ts', 'src/app.ts'], signal)
    assert.deepEqual(changed, ['src/app.ts'])
    assert.equal(files.get('src/app.ts'), "export const a = 'hello'\n")
    assert.equal(files.get('src/ignored.ts'), 'export const b = "skip";\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('leaves files with syntax errors unchanged without throwing', async () => {
  const bad = 'export const a = ;\n'
  const root = await fixture({
    '.prettierrc': config,
    'src/bad.ts': bad,
    'src/app.ts': 'export const a = "hello";\n',
  })
  try {
    const files = new Map([
      ['src/bad.ts', bad],
      ['src/app.ts', 'export const a = "hello";\n'],
    ])
    const changed = await formatPatchedFiles(root, files, ['src/bad.ts', 'src/app.ts'], signal)
    assert.deepEqual(changed, ['src/app.ts'])
    assert.equal(files.get('src/bad.ts'), bad)
    assert.equal(files.get('src/app.ts'), "export const a = 'hello'\n")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skips files over the size cap', async () => {
  const large = 'export const a = "hello";\n// ' + 'x'.repeat(300_000) + '\n'
  const root = await fixture({ '.prettierrc': config })
  try {
    const files = new Map([['src/large.ts', large]])
    const changed = await formatPatchedFiles(root, files, ['src/large.ts'], signal)
    assert.deepEqual(changed, [])
    assert.equal(files.get('src/large.ts'), large)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('skips binary extensions and lockfiles', async () => {
  const root = await fixture({ '.prettierrc': config })
  try {
    const image = 'export const a = "hello";\n'
    const lock = '{"lockfileVersion":3,"packages":{"":{"name":"x"}}}'
    const files = new Map([
      ['assets/logo.png', image],
      ['media/clip.mp4', image],
      ['package-lock.json', lock],
    ])
    const changed = await formatPatchedFiles(
      root,
      files,
      ['assets/logo.png', 'media/clip.mp4', 'package-lock.json'],
      signal,
    )
    assert.deepEqual(changed, [])
    assert.equal(files.get('assets/logo.png'), image)
    assert.equal(files.get('media/clip.mp4'), image)
    assert.equal(files.get('package-lock.json'), lock)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stops when the signal is already aborted', async () => {
  const source = 'export const a = "hello";\n'
  const root = await fixture({ '.prettierrc': config, 'src/app.ts': source })
  try {
    const files = new Map([['src/app.ts', source]])
    const controller = new AbortController()
    controller.abort()
    const changed = await formatPatchedFiles(root, files, ['src/app.ts'], controller.signal)
    assert.deepEqual(changed, [])
    assert.equal(files.get('src/app.ts'), source)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
