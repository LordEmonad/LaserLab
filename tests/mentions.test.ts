import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { mentionFiles } from '../server/mentions'

test('@file mentions resolve inside the project only, skip emails/traversal and cap at five files', async () => {
  const root = await mkdtemp(resolve('tests/fixtures', 'mentions-'))
  try {
    await mkdir(resolve(root, 'src'), { recursive: true })
    for (let i = 1; i <= 6; i++)
      await writeFile(resolve(root, 'src', 'file' + i + '.ts'), 'export const value' + i + ' = ' + i + '\n')
    const mentions = await mentionFiles(
      root,
      'Check @src/file1.ts and @src/file2.ts, mail user@example.com about @src/file3.ts @src/file4.ts @src/file5.ts @src/file6.ts @../outside.ts @src/missing.ts',
    )
    assert.deepEqual(
      mentions.map((m) => m.path),
      ['src/file1.ts', 'src/file2.ts', 'src/file3.ts', 'src/file4.ts', 'src/file5.ts'],
    )
    assert.match(mentions[0].text, /1\| export const value1 = 1/)
    assert(
      !mentions.some(
        (m) => m.path.includes('example') || m.path.includes('outside') || m.path.includes('missing'),
      ),
    )

    const windows = await mentionFiles(root, 'See @src\\file2.ts.')
    assert.deepEqual(
      windows.map((m) => m.path),
      ['src/file2.ts'],
    )
    assert.deepEqual(await mentionFiles(root, 'no mentions here'), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
