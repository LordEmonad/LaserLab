import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { commitPatch, preparePatch } from '../server/chatCode'

const config = JSON.stringify({ semi: false, singleQuote: true, printWidth: 80 })

async function fixture(withConfig: boolean) {
  const root = await mkdtemp(resolve('tests/fixtures', 'chat-formatter-'))
  await mkdir(join(root, 'src'), { recursive: true })
  const before = 'export const a = 1\n'
  await writeFile(join(root, 'src/app.ts'), before)
  if (withConfig) await writeFile(join(root, '.prettierrc'), config)
  return { root, files: new Map([['src/app.ts', before]]) }
}

test('preparePatch formats the reviewable draft with the project Prettier config', async () => {
  const { root, files } = await fixture(true)
  try {
    const patch = await preparePatch(
      root,
      files,
      { edits: [{ file: 'src/app.ts', before: 'export const a = 1\n', after: 'export const a = 2;' }] },
      new AbortController().signal,
    )
    assert.equal(patch.blocked, undefined)
    const file = patch.files?.[0]
    assert(file)
    assert.equal(file.after, 'export const a = 2\n')
    assert.match(patch.diff, /^\+export const a = 2$/m)
    assert.doesNotMatch(patch.diff, /^\+export const a = 2;$/m)
    assert.equal(files.get('src/app.ts'), 'export const a = 1\n')
    commitPatch(root, patch, 'apply')
    assert.equal(await readFile(join(root, 'src/app.ts'), 'utf8'), 'export const a = 2\n')
    commitPatch(root, patch, 'undo')
    assert.equal(await readFile(join(root, 'src/app.ts'), 'utf8'), 'export const a = 1\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('preparePatch leaves the patch unformatted without a project Prettier config', async () => {
  const { root, files } = await fixture(false)
  try {
    const patch = await preparePatch(
      root,
      files,
      { edits: [{ file: 'src/app.ts', before: 'export const a = 1\n', after: 'export const a = 2;' }] },
      new AbortController().signal,
    )
    assert.equal(patch.blocked, undefined)
    const file = patch.files?.[0]
    assert(file)
    assert.equal(file.after, 'export const a = 2;')
    assert.match(patch.diff, /^\+export const a = 2;$/m)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a change Prettier leaves untouched still applies', async () => {
  const { root, files } = await fixture(true)
  try {
    const patch = await preparePatch(
      root,
      files,
      { edits: [{ file: 'src/app.ts', before: 'export const a = 1\n', after: 'export const a = 3\n' }] },
      new AbortController().signal,
    )
    assert.equal(patch.blocked, undefined)
    const file = patch.files?.[0]
    assert(file)
    assert.equal(file.after, 'export const a = 3\n')
    assert.match(patch.diff, /^\+export const a = 3$/m)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
