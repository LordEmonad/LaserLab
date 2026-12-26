import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createTwoFilesPatch } from 'diff'
import { preparePatch, recoverNewDraft } from '../server/chatCode'
import { ModelError } from '../server/modelStream'

const signal = new AbortController().signal
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'laserlab-recover-'))
  t.after(() => rmdirSync(root))
  return root
}
function archive(...entries: [string, string][]) {
  const paths = entries.map(([file]) => file)
  const diff = entries
    .map(([file, text]) => createTwoFilesPatch('/dev/null', 'b/' + file, '', text))
    .join('\n')
  return { paths, diff }
}

test('recover a checked pending draft from real archived new-file edits without touching disk or normalizing text', async (t) => {
  const root = fixture(t)
  const files = new Map<string, string>()
  const edits = [
    {
      file: 'index.html',
      before: '',
      after: '<!doctype html>\r\n<h1>音楽 · Studio</h1>\r\n<script src="js/main.js"></script>',
    },
    { file: 'js/main.js', before: '', after: 'let total = 1\n++ total\r\nconsole.log(total)\n' },
    { file: 'theme files/hero.css', before: '', after: 'h1 {\r\n  color: navy;\r\n}\r\n' },
  ]
  const original = await preparePatch(root, files, { edits }, signal)
  assert(!original.blocked)
  const prior = { paths: original.paths, diff: original.diff }
  const recovered = await recoverNewDraft(root, files, structuredClone(prior), signal)
  assert.equal(recovered.state, 'pending')
  assert.equal(recovered.previewable, true)
  assert.equal(recovered.root, root)
  assert.deepEqual(recovered.paths, original.paths)
  assert.deepEqual(recovered.files, original.files)
  assert.deepEqual(recovered.directories, original.directories)
  assert.equal(recovered.diff, prior.diff)
  assert(recovered.checks.length)
  assert(!recovered.blocked)
  assert.equal(files.size, 0)
  assert.deepEqual(readdirSync(root), [])
})

test('existing unrelated index enables preview while ordinary new files do not', async (t) => {
  const root = fixture(t)
  const prior = archive(['about.txt', 'Test note'])
  const files = new Map<string, string>()
  assert.equal((await recoverNewDraft(root, files, prior, signal)).previewable, false)
  const html = '<h1>Existing page</h1>\n'
  const path = join(root, 'index.html')
  writeFileSync(path, html)
  try {
    files.set('index.html', html)
    const patch = await recoverNewDraft(root, files, prior, signal)
    assert.equal(patch.previewable, true)
    assert.deepEqual(patch.files, [{ file: 'about.txt', before: null, after: 'Test note' }])
    assert.deepEqual([...files], [['index.html', html]])
    assert.deepEqual(readdirSync(root), ['index.html'])
    assert.equal(readFileSync(path, 'utf8'), html)
  } finally {
    unlinkSync(path)
  }
})

test('reject stale paths in the source map, on disk, and appearing during checks', async (t) => {
  const root = fixture(t)
  const prior = archive(['index.html', '<h1>Archived</h1>'])
  const path = join(root, 'index.html')
  const current = '<h1>Live</h1>'
  for (const file of ['index.html', 'INDEX.html'])
    await assert.rejects(recoverNewDraft(root, new Map([[file, current]]), prior, signal), ModelError)
  const inFlight = recoverNewDraft(root, new Map(), prior, signal)
  writeFileSync(path, current)
  try {
    await assert.rejects(inFlight, ModelError)
    await assert.rejects(recoverNewDraft(root, new Map(), prior, signal), ModelError)
    assert.equal(readFileSync(path, 'utf8'), current)
  } finally {
    unlinkSync(path)
  }
})

test('reject mismatched paths, modified/deleted files, truncation and noncanonical sections', async (t) => {
  const root = fixture(t)
  const single = archive(['readme.md', 'Review this\n'])
  const pair = archive(['a.ts', 'const a=1\n'], ['b.ts', 'const b=2\n'])
  for (const bad of [
    { paths: [], diff: '' },
    { ...single, paths: ['README.md'] },
    { ...single, paths: ['readme.md', 'more.md'] },
    { ...single, diff: single.diff.replace('+++ b/', '+++ a/') },
    { ...single, diff: single.diff.replace('--- /dev/null', '--- a/readme.md') },
    { ...single, diff: createTwoFilesPatch('a/readme.md', 'b/readme.md', 'old', 'new') },
    { ...single, diff: createTwoFilesPatch('a/readme.md', '/dev/null', 'old', '') },
    { ...single, diff: single.diff.slice(0, -1) },
    { ...single, diff: single.diff.replace('+Review this', 'private-invalid-line') },
    { ...single, diff: single.diff + 'Ignored prose\n' },
    { ...single, diff: single.diff.replace('+1,1', '+4,1') },
    { ...single, diff: single.diff + 'x'.repeat(200000) },
    { ...single, copy: { name: 'alternate' } },
    { ...pair, paths: ['b.ts', 'a.ts'] },
    { ...pair, paths: ['a.ts'] },
    { ...pair, diff: pair.diff.slice(0, pair.diff.lastIndexOf('+const')) },
    archive(['x.ts', 'a'], ['x.ts', 'b']),
    archive(['x.ts', 'a'], ['X.ts', 'b']),
    archive(['x.ts', 'a'], ['X.ts/y.ts', 'b']),
  ])
    await assert.rejects(
      recoverNewDraft(root, new Map(), bad, signal),
      (e) => e instanceof ModelError && !/private-invalid-line/.test(e.message),
    )
  assert.deepEqual(readdirSync(root), [])
})

test('normal file, sensitivity and diagnostic checks apply, with no source text in errors', async (t) => {
  const root = fixture(t)
  for (const bad of [
    archive(['../escape.ts', 'abc']),
    archive(['.env', 'abc']),
    archive(['private.ts', 'abc']),
    archive(['src\\code.js', 'abc']),
    archive(['dist/index.html', '<p>Built</p>']),
    archive(['photo.png', 'abc']),
    archive(['readme.txt', '   ']),
    archive(['index.html', '<!DOCTYPE html><html><body></body></html>']),
    archive(['data.txt', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')]),
    archive(['note.txt', '\u202Eunsafe']),
    archive(['draft.txt', 'invalid\ud800']),
    archive(['page.js', 'const missing = ;\n']),
  ])
    await assert.rejects(
      recoverNewDraft(root, new Map(), bad, signal),
      (e) => e instanceof ModelError && !/private|unsafe|missing|escape/i.test(e.message),
    )
  assert.deepEqual(readdirSync(root), [])
})

test('abort before and during checks never yields a recovered patch', async (t) => {
  const root = fixture(t)
  const prior = archive(['index.html', '<h1>Safe</h1>'])
  const cancel = new AbortController()
  const inFlight = recoverNewDraft(root, new Map(), prior, cancel.signal)
  cancel.abort()
  await assert.rejects(inFlight, { name: 'AbortError' })
  await assert.rejects(recoverNewDraft(root, new Map(), prior, cancel.signal), { name: 'AbortError' })
  assert.deepEqual(readdirSync(root), [])
})
