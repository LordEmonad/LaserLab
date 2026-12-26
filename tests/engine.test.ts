import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { auditPage, type Adapter } from '../server/engine.ts'
import { pinOrigin, isPublicAddress, redact } from '../server/engineNet.ts'

// Use an isolated loopback fixture server so forbidden requests that actually
// reach the network are visible to assertions, independent of client logs.
async function fixture(name: 'broken' | 'game' | 'pinball-controls', adapter: Adapter, limit = 64) {
  const parent = resolve('.data')
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, 'engine-test-'))
  const html = await readFile(new URL('./fixtures/' + name + '/index.html', import.meta.url), 'utf8')
  const seen: string[] = []
  const trap = createServer((_req, res) => {
    seen.push('outside origin')
    res.end()
  })
  trap.listen(0, '127.0.0.1')
  await new Promise<void>((done) => trap.once('listening', done))
  const trapSocket = trap.address()
  assert(trapSocket && typeof trapSocket === 'object')
  const server = createServer((req, res) => {
    seen.push(req.method + ' ' + req.url)
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html;charset=UTF-8')
      res.end(
        html.replace(
          '</body>',
          '<script>fetch("http://127.0.0.1:' + trapSocket.port + '/").catch(()=>{})</script></body>',
        ),
      )
    } else if (name === 'pinball-controls' && req.url?.startsWith('/sound/')) {
      setTimeout(() => res.writeHead(200).end('sample'), 60)
    } else res.writeHead(404).end()
  })
  if (name === 'pinball-controls') server.maxConnections = 16
  server.listen(0, '127.0.0.1')
  await new Promise<void>((done) => server.once('listening', done))
  try {
    const sock = server.address()
    assert(sock && typeof sock === 'object')
    const sample = await auditPage({
      url: 'http://127.0.0.1:' + sock.port + '/',
      local: true,
      device: 'mobile',
      adapter,
      prefix: name,
      dir,
      maxRequests: limit,
    })
    const archive = unzipSync(await readFile(join(dir, sample.trace)))
    const png = await readFile(join(dir, sample.screenshot))
    return { sample, seen, archive, png }
  } finally {
    trap.close()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}

test('host validation, redaction and early cancellation', async () => {
  for (const host of [
    '127.0.0.1',
    '203.0.113.2',
    '169.254.169.254',
    '100.64.0.1',
    '10.1.1.1',
    '0.0.0.0',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::10',
    '2001:db8::1',
    'ff00::1',
    '3fff::1',
  ]) {
    assert.equal(isPublicAddress(host), false, host)
  }
  assert(isPublicAddress('8.8.8.8'))
  assert(isPublicAddress('2606:4700:4700::1111'))
  assert(!redact('https://host.example/?token=abc').includes('abc'))
  assert(!redact('Authorization: Bearer abc').includes('abc'))
  for (const url of [
    'http://localhost:4000/',
    'file:///C:/',
    'https://[::1]/',
    'https://127.0.0.1/',
    'https://user:password@example.com/',
    'https://example.com/?token=abc',
    'https://example.com:8443/',
  ]) {
    await assert.rejects(pinOrigin(url, false))
  }
  await assert.rejects(pinOrigin('https://example.com/', true))
  await assert.rejects(
    auditPage({
      url: 'http://127.0.0.1:9000/',
      local: true,
      device: 'mobile',
      adapter: 'web',
      dir: '.data',
      prefix: 'cancelled',
      signal: AbortSignal.abort(),
    }),
    { name: 'AbortError' },
  )
})

test('seeded defect recall, evidence and network isolation', async (t) => {
  const { sample, seen, archive, png } = await fixture('broken', 'web')
  const expected = [
    'js-error',
    'console-error',
    'layout-overflow',
    'image-broken',
    'network-http',
    'link-fragment',
    'axe-image-alt',
    'axe-html-has-lang',
  ]
  const codes = new Set(sample.findings.map((f) => f.code))
  const hits = expected.filter((code) => codes.has(code))
  t.diagnostic(
    'Seeded signal recall ' +
      hits.length +
      '/' +
      expected.length +
      ' · additional signals ' +
      ([...codes].filter((code) => !expected.includes(code)).join(', ') || 'none'),
  )
  assert.deepEqual(hits, expected)
  assert.deepEqual(seen, ['GET /', 'GET /missing.png'])
  assert(sample.findings.some((f) => f.code === 'image-broken' && f.rect?.width === 96))
  assert(sample.network.some((r) => r.path === '/missing.png' && r.status === 404))
  assert(sample.metrics.fps > 0 && sample.metrics.bytes > 0 && sample.metrics.loadMs > 0)
  assert(!JSON.stringify(sample).includes('local-private-value'))
  const timeline = strFromU8(archive['trace.trace'])
  assert(!timeline.includes('local-private-value'))
  assert(timeline.includes('screencast-frame'))
  const refs = timeline
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  for (const event of refs.filter((e) => e.file)) assert(archive[event.file])
  assert.equal(png.readUInt32BE(16), sample.width)
  assert.equal(png.readUInt32BE(20), sample.height)
})

test('game adapter sends touch and repeatable keyboard inputs', async () => {
  const { sample, seen } = await fixture('game', 'game')
  assert.deepEqual(seen, ['GET /'])
  assert(sample.replay.includes('Tap canvas center'))
  assert.equal(sample.replay.length, 6)
  assert(sample.checks.some((c) => c.name === 'Game checkpoint' && c.passed))
  assert(!sample.findings.some((f) => f.severity === 'high'))
})

test('pinball starts by tapping Play, checks both flippers and queues an asset burst', async () => {
  const { sample } = await fixture('pinball-controls', 'game', 160)
  const audio = sample.network.filter((r) => r.path.startsWith('/sound/'))
  assert.equal(audio.length, 80)
  assert.ok(audio.every((r) => r.status === 200))
  assert.ok(sample.replay.includes('Tap Play'))
  for (const name of [
    'Start a game',
    'Plunger launches the ball',
    'Left flipper press and release',
    'Right flipper press and release',
  ]) {
    assert.ok(
      sample.checks.some((c) => c.name === name && c.passed),
      name,
    )
  }
})

test('exceeding the request limit stops the browser', async () => {
  await assert.rejects(fixture('broken', 'web', 1), /Request limit exceeded/)
})
