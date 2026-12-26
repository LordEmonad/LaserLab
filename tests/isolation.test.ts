import { buildSource } from '../server/ecosystemMap.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import {
  ecosystem,
  snapshot,
  serveSnapshot,
  validateSource,
  readSource,
  suggestPatch,
  applyPatch,
} from '../server/isolation.ts'

async function fixture(run: (src: string, out: string) => Promise<void>, root = 'tests/fixtures') {
  const id = 'isolation-' + randomUUID()
  const src = path.resolve(root, id)
  const out = path.resolve('.data', id)
  await fs.mkdir(src, { recursive: true })
  try {
    await fs.writeFile(
      path.join(src, 'index.html'),
      '<!DOCTYPE html><html><title>Trial</title><p>Only a test.</p></html>',
    )
    await run(src, out)
  } finally {
    await fs.rm(src, { recursive: true, force: true })
    await fs.rm(out, { recursive: true, force: true })
  }
}

test('only staged public files enter the fingerprint and the HTTP allowlist', () =>
  fixture(async (src, out) => {
    for (const file of [
      '.env',
      'service-account.json',
      'secrets.js',
      'package.json',
      '.git/metadata.json',
      'backend.ts',
      'private/account.html',
      'node_modules/a.js',
      'foo/config.json',
      'api/route.js',
      'source.js.map',
    ]) {
      const abs = path.join(src, file)
      await fs.mkdir(path.dirname(abs), { recursive: true })
      await fs.writeFile(abs, 'do not copy')
    }
    const media = Buffer.alloc(800_000, 0x5f)
    await fs.writeFile(path.join(src, 'sample clip.mp4'), media)
    await fs.mkdir(path.join(src, 'styles'))
    await fs.writeFile(path.join(src, 'styles', 'main.css'), 'body{}')
    const baseline = await snapshot(src, path.join(out, 'baseline'))
    assert.equal(baseline.files, 3)
    assert.deepEqual((await fs.readdir(baseline.root)).sort(), [
      '.laserlab-files',
      'index.html',
      'sample clip.mp4',
      'styles',
    ])
    assert.deepEqual(await fs.readFile(path.join(baseline.root, 'sample clip.mp4')), media)
    assert.equal(await readSource(baseline.root, 'styles/main.css'), 'body{}')
    assert.match(baseline.hash, /^[0-9a-f]{64}$/)
    await fs.writeFile(path.join(baseline.root, 'extra.html'), 'not in snapshot')
    const server = await serveSnapshot(baseline.root)
    try {
      const { url } = server
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
      const res = await fetch(url)
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type')!, /^text\/html/)
      assert.equal(await res.text(), await readSource(baseline.root))
      assert.equal((await fetch(url, { method: 'DELETE' })).status, 405)
      assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403)
      const fakeHost = await new Promise<number | undefined>((resolve, reject) => {
        request(url, { headers: { host: 'example.org' } }, (msg) => {
          resolve(msg.statusCode)
          msg.resume()
        })
          .on('error', reject)
          .end()
      })
      assert.equal(fakeHost, 403)
      for (const name of [
        '.env',
        'extra.html',
        '.laserlab-files',
        '%2e%2e%2findex.html',
        'linked/main.css',
        'styles/',
        '%zz',
      ]) {
        assert.equal((await fetch(url + name)).status, 404)
      }
      const video = url + 'sample%20clip.mp4?v=1'
      assert.equal((await fetch(video, { method: 'HEAD' })).headers.get('content-length'), '800000')
      const partial = await fetch(video, { headers: { range: 'bytes=40-42' } })
      assert.equal(partial.status, 206)
      assert.equal(partial.headers.get('content-range'), 'bytes 40-42/800000')
      assert.match(partial.headers.get('content-type')!, /^video\/mp4/)
      assert.equal(await partial.text(), '___')
      assert.equal((await fetch(video, { headers: { range: 'bytes=800000-' } })).status, 416)
    } finally {
      await server.close()
    }
  }))

test('bounded clone, atomic exact patch, preserved originals and deterministic build IDs', () =>
  fixture(async (src, out) => {
    const { root, hash } = await snapshot(src, path.join(out, 'baseline'))
    const copy = await snapshot(root, path.join(out, 'candidate'))
    assert.equal(copy.hash, hash)
    const original = await readSource(root)
    const patch = await suggestPatch(root)
    assert.ok(patch)
    await assert.rejects(applyPatch(src, patch))
    await assert.rejects(applyPatch(copy.root, { ...patch, file: '../index.html' }))
    await assert.rejects(applyPatch(copy.root, { ...patch, after: '<html onclick="alert(1)">' }))
    await assert.rejects(readSource(copy.root, '../index.html'))
    await applyPatch(copy.root, patch)
    await assert.rejects(applyPatch(copy.root, patch))
    assert.match(await readSource(copy.root), /<html lang="en">/)
    assert.equal(await readSource(root), original)
    assert.equal(await fs.readFile(path.join(src, 'index.html'), 'utf8'), original)
    const changed = await snapshot(copy.root, path.join(out, 'changed'))
    assert.notEqual(changed.hash, hash)
    await assert.rejects(snapshot(src, path.join(out, 'candidate')))
    await assert.rejects(snapshot(src, path.join(out, 'tooBig'), { maxBytes: 5 }), /byte limit/)
    await assert.rejects(snapshot(src, path.join(out, 'aborted'), { signal: AbortSignal.abort() }))
    await assert.rejects(snapshot(src, src))
    await assert.rejects(serveSnapshot(src))
    await assert.rejects(validateSource('relative'))
    await assert.rejects(validateSource(path.resolve('.')))
    await assert.rejects(validateSource(path.resolve('..')))
  }))

test('suspected credentials interrupt the snapshot before anything can be served', () =>
  fixture(async (src, out) => {
    const body = ' '.repeat(1024 * 1024 - 8) + 'const apiKey = "' + 'test'.repeat(8) + '"'
    await fs.writeFile(path.join(src, 'bundle.js'), body)
    const dest = path.join(out, 'blocked')
    await assert.rejects(snapshot(src, dest), /embedded credential/)
    await assert.rejects(fs.lstat(dest))
  }))

test('directory symlinks and junctions are excluded when supported by the disk', (t) =>
  fixture(
    async (src, out) => {
      const linked = path.join(src, 'linked')
      try {
        await fs.symlink(src, linked, process.platform === 'win32' ? 'junction' : 'dir')
      } catch (e) {
        if (['EISDIR', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes((e as NodeJS.ErrnoException).code ?? '')) {
          return t.skip('The underlying drive does not support symlinks.')
        }
        throw e
      }
      await assert.rejects(validateSource(linked))
      const { root } = await snapshot(src, path.join(out, 'links'))
      await assert.rejects(fs.lstat(path.join(root, 'linked')))
    },
    process.platform === 'win32' ? tmpdir() : undefined,
  ))

test('visible label mismatches and hidden secondary images allow narrow proposals', () =>
  fixture(async (src, out) => {
    await fs.writeFile(
      path.join(src, 'index.html'),
      '<html lang="en"><button id="watchRoblox" aria-label="Watch The Demo World on Roblox trailer, one minute">Watch trailer <small>1:00</small></button><img hidden src="abc.png" alt=""></html>',
    )
    const { root } = await snapshot(src, path.join(out, 'trial'))
    const name = await suggestPatch(root)
    assert.ok(name)
    assert.match(name.after, /aria-label="Watch trailer 1:00 — The Demo World on Roblox"/)
    await applyPatch(root, name)
    const image = await suggestPatch(root)
    assert.ok(image)
    assert.match(image.after, /loading="lazy"/)
    await applyPatch(root, image)
    assert.equal(await suggestPatch(root), null)
  }))

test('a plain button proposal uses visible text, ignoring hidden decorations', () =>
  fixture(async (src, out) => {
    await fs.writeFile(
      path.join(src, 'index.html'),
      '<html lang="en"><button aria-label="Show details"><span aria-hidden="true">Icon</span>Open <b>card</b></button></html>',
    )
    const { root } = await snapshot(src, path.join(out, 'trial'))
    const patch = await suggestPatch(root)
    assert.ok(patch)
    assert.equal(patch.after, '<button aria-label="Open card — Show details">')
    await applyPatch(root, patch)
    assert.equal(await suggestPatch(root), null)
  }))

test('homepage snapshot accepts standalone builds and still filters optional icon directories', () =>
  fixture(async (src, out) => {
    const home = ecosystem[1]
    const prior = home.path
    home.path = src
    try {
      const page = buildSource(src).file
      await fs.writeFile(page, '<title>Standalone</title>')
      const basic = await snapshot(src, path.join(out, 'basic'))
      assert.match(await readSource(basic.root), /Standalone/)
      await fs.mkdir(path.join(src, 'arcade'))
      await fs.writeFile(path.join(src, 'arcade', 'game-icon.webp'), 'asset')
      await fs.writeFile(
        path.join(src, 'arcade', path.basename(page) === 'index.html' ? '.hidden.webp' : 'other.webp'),
        'other',
      )
      const extras = await snapshot(src, path.join(out, 'extras'))
      assert.deepEqual(await fs.readdir(path.join(extras.root, 'arcade')), ['game-icon.webp'])
    } finally {
      home.path = prior
    }
  }))
