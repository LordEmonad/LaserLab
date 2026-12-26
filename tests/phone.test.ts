import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { request, createServer, type IncomingMessage, type Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const moduleName = '../phone.mjs'
const { createPhoneGateway, createPeerVerifier, phoneIdentity } = await import(moduleName)
const dns = 'desktop.testing.ts.net'
const host = dns + ':9443'
const origin = 'https://' + host
const owner = 'owner@example.invalid'
const loopback = '127.0.0.1'
const fixture = {
  BackendState: 'Running',
  Self: { DNSName: dns + '.', UserID: 321 },
  User: { 321: { LoginName: owner } },
}

test('phone access requires a named user and a running, untagged tailnet device', () => {
  assert.deepEqual(phoneIdentity(fixture), { owner, origin })
  for (const state of [
    { ...fixture, BackendState: 'Stopped' },
    { ...fixture, User: {} },
    { ...fixture, Self: { ...fixture.Self, Tags: ['tag:server'] } },
    { ...fixture, Self: { ...fixture.Self, DNSName: 'example.org.' } },
  ])
    assert.throws(() => phoneIdentity(state))
})

async function listen(server: Server) {
  server.listen(0, loopback)
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  return addr.port
}
async function read(message: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of message) chunks.push(chunk)
  return Buffer.concat(chunks).toString()
}

// Simulate both HTTP hops and a disposable worker ticket store. Never depend
// on a running app, a Tailscale connection or the user's account.
test(
  'private phone gateway enforces identity and pins each request to its authenticated socket',
  { timeout: 20000 },
  async (suite) => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE launch_tickets(digest TEXT PRIMARY KEY,expires INTEGER)')
    let trusted = true
    let consume = true
    let disconnect = false
    const sessions = new Set()
    const tickets = new Set()
    const calls: { path: string; body: string }[] = []
    const secret = 'llNext=' + 'c'.repeat(64)
    const uuid = randomUUID()
    const backend = createServer(async (req, res) => {
      const body = await read(req)
      const path = req.url!
      if (path === '/session') {
        const { key } = JSON.parse(body)
        assert.match(key, /^[a-f0-9]{64}$/)
        assert(!tickets.has(key))
        tickets.add(key)
        if (consume) {
          const hash = createHash('sha256').update(key).digest('hex')
          assert.equal(db.prepare('DELETE FROM launch_tickets WHERE digest=?').run(hash).changes, 1)
        }
        sessions.add(req.socket)
        if (disconnect) res.setHeader('Connection', 'close')
        res.setHeader('set-cookie', secret + '; Path=/api; HttpOnly')
        res.end('{"ok":true}')
        return
      }
      assert(sessions.delete(req.socket))
      assert.equal(req.headers.cookie, secret)
      assert.equal(req.headers.host, loopback + ':' + appPort)
      assert.equal(req.headers.origin, 'http://' + loopback + ':' + appPort)
      for (const h of ['authorization', 'x-forwarded-host', 'tailscale-user-login', 'x-forwarded-proto'])
        assert(!req.headers[h])
      calls.push({ path, body })
      if (path.startsWith('/assets/')) {
        if (req.headers.range) {
          assert.equal(req.headers.range, 'bytes=0-1')
          assert.match(path, /\.mp3$/)
          res
            .writeHead(206, {
              'Content-Length': '2',
              'Accept-Ranges': 'bytes',
              'Content-Range': 'bytes 0-1/100',
              'Content-Type': 'audio/mpeg',
            })
            .end('ID')
        } else res.writeHead(200).end('full')
        return
      }
      if (path === '/api/local-media/download/' + uuid) {
        assert.equal(req.method, 'HEAD')
        assert.equal(req.headers.range, 'bytes=0-1')
        res
          .writeHead(206, {
            'Content-Length': '2',
            'Accept-Ranges': 'bytes',
            'Content-Range': 'bytes 0-1/100',
            'Content-Type': 'video/mp4',
          })
          .end()
        return
      }
      if (path === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write('data: pulse\n\n')
        return
      }
      if (path === '/api/go') {
        res.writeHead(302, { location: 'https://example.invalid' }).end()
        return
      }
      res.setHeader('set-cookie', 'sensitive=hidden')
      res.setHeader('access-control-allow-origin', '*')
      res.setHeader(
        'content-security-policy',
        "default-src 'self'; frame-src http://127.0.0.1:*; frame-ancestors 'none'",
      )
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          path.endsWith('/preview') ? { id: uuid, original: 'http://127.0.0.1:59999/' } : { ok: true },
        ),
      )
    })
    const appPort = await listen(backend)
    const previewOrigin = 'https://' + dns + ':9444'
    let dropped = ''
    const preview = {
      origins: [previewOrigin, 'https://' + dns + ':9445'],
      rewrite(path: string, pair: { id: string }) {
        assert.equal(path, '/api/chat/project/' + uuid + '/preview')
        return { id: pair.id, original: previewOrigin + '/foo/' }
      },
      drop(id: string) {
        dropped = id
      },
    }
    const server = createPhoneGateway({
      origin,
      owner,
      appPort,
      db,
      preview,
      verifyPeer: async () => trusted,
    })
    const port = await listen(server)
    const post = { origin, 'content-type': 'application/json' }
    async function open(
      path: string,
      headers: Record<string, string> = {},
      body?: string,
      method = body ? 'POST' : 'GET',
    ) {
      const r = request({
        host: loopback,
        port,
        path,
        method,
        headers: { host, 'tailscale-user-login': owner, ...headers },
        agent: false,
      })
      r.end(body)
      const [response] = await once(r, 'response')
      return response as IncomingMessage
    }
    async function get(...args: Parameters<typeof open>) {
      const r = await open(...args)
      return { status: r.statusCode, headers: r.headers, body: await read(r) }
    }
    try {
      await suite.test(
        'reject hostile and unverified traffic before issuing any session tickets',
        async () => {
          trusted = false
          assert.equal((await get('/lab')).status, 403)
          trusted = true
          for (const bad of ['tailscale-user-login', 'host', 'origin', 'sec-fetch-site', 'service-worker'])
            assert.equal((await get('/assets/index.js', { [bad]: 'other' })).status, 403)
          const invalidHeaders: Record<string, string>[] = [
            {},
            { origin },
            { ...post, origin: 'null' },
            { ...post, origin: previewOrigin },
            { ...post, 'content-type': 'text/plain' },
          ]
          for (const bad of invalidHeaders) assert.equal((await get('/api/project', bad, '{}')).status, 403)
          for (const path of [
            '/session',
            '//example.invalid',
            '/api/../session',
            '/api/%2E%2E/session',
            '/.data/workspace/access.txt',
          ])
            assert.equal((await get(path)).status, 403)
          assert.equal((await get('/api/project', post, '{}', 'PUT')).status, 403)
          assert.equal((await get('/api/project', post, 'bad')).status, 403)
          assert.equal(tickets.size, 0)
        },
      )
      await suite.test('local launch tickets are single-use and cookies never cross to phones', async () => {
        const extra = {
          cookie: 'custom=1',
          authorization: 'bad',
          'x-forwarded-host': 'example.invalid',
          'x-forwarded-proto': 'http',
        }
        const out = await get('/api/state', extra)
        assert.equal(out.status, 200)
        assert.equal(out.headers['set-cookie'], undefined)
        assert.equal(out.headers['access-control-allow-origin'], undefined)
        assert(!JSON.stringify(out).includes(secret))
        assert(out.headers['content-security-policy']?.includes('frame-src ' + preview.origins.join(' ')))
        assert.equal((await get('/health')).status, 200)
        assert.equal((await get('/lab')).status, 200)
        assert.equal((await get('/api/chat/send', { ...post, ...extra }, '{"prompt":"Hello"}')).status, 200)
        assert.deepEqual(calls.at(-1), { path: '/api/chat/send', body: '{"prompt":"Hello"}' })
        assert.equal(tickets.size, 4)
        assert.equal((await get('/api/go')).status, 502)
      })
      await suite.test('local downloads accept authenticated HEAD probes', async () => {
        const path = '/api/local-media/download/' + uuid
        assert.equal((await get('/api/state', {}, undefined, 'HEAD')).status, 403)
        assert.equal((await get(path, { 'tailscale-user-login': 'other' }, undefined, 'HEAD')).status, 403)
        const result = await get(path, { range: 'bytes=0-1' }, undefined, 'HEAD')
        assert.equal(result.status, 206)
        assert.equal(result.headers['content-length'], '2')
        assert.equal(result.headers['content-range'], 'bytes 0-1/100')
        assert.equal(result.body, '')
      })
      await suite.test('only bundled voice samples accept static HEAD and single byte ranges', async () => {
        const header = { range: 'bytes=0-1' }
        for (const voice of ['af_heart', 'am_michael', 'bf_emma']) {
          const path = '/assets/' + voice + '-B1x_w-8Z.mp3'
          assert.equal((await get(path, { 'tailscale-user-login': 'other' }, undefined, 'HEAD')).status, 403)
          for (const method of ['HEAD', 'GET']) {
            const sample = await get(path, header, undefined, method)
            assert.equal(sample.status, 206)
            assert.equal(sample.headers['content-length'], '2')
            assert.equal(sample.headers['content-range'], 'bytes 0-1/100')
            assert.equal(sample.headers['accept-ranges'], 'bytes')
            assert.equal(sample.headers['content-type'], 'audio/mpeg')
            assert.equal(sample.body, method === 'GET' ? 'ID' : '')
          }
          assert.equal((await get(path, { range: 'bytes=0-1,5-6' })).body, 'full')
        }
        for (const name of ['af_heart.mp3', 'another-12345678.mp3', 'bf_emma-12345678.js']) {
          assert.equal((await get('/assets/' + name, header, undefined, 'HEAD')).status, 403)
          assert.equal((await get('/assets/' + name, header)).body, 'full')
        }
      })
      await suite.test('only owner document navigations may enter from a different site', async () => {
        const navigation = {
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        }
        assert.equal((await get('/lab', navigation)).status, 200)
        assert.equal((await get('/lab', { ...navigation, 'sec-fetch-dest': 'iframe' })).status, 403)
        assert.equal((await get('/lab', { ...navigation, 'tailscale-user-login': 'other' })).status, 403)
        assert.equal((await get('/api/state', navigation)).status, 403)
        for (const path of ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/app.webmanifest']) {
          assert.equal((await get(path, { 'sec-fetch-site': 'same-origin' })).status, 200)
          assert.equal((await get(path, { 'tailscale-user-login': 'other' })).status, 403)
        }
      })
      await suite.test(
        'refuse a replacement local listener and never reconnect with an old cookie',
        async () => {
          const count = calls.length
          consume = false
          assert.equal((await get('/api/chat/send', post, '{"prompt":"private"}')).status, 502)
          consume = true
          disconnect = true
          assert.equal((await get('/api/state')).status, 502)
          disconnect = false
          assert.equal(calls.length, count)
          assert.equal(db.prepare('SELECT digest FROM launch_tickets').all().length, 0)
        },
      )
      await suite.test(
        'SSE streams immediately and preview routes use the assigned isolated origins',
        async () => {
          const stream = await open('/api/events')
          assert.equal(stream.statusCode, 200)
          assert.equal(stream.headers['content-type'], 'text/event-stream')
          const [chunk] = await once(stream, 'data')
          assert.equal(String(chunk), 'data: pulse\n\n')
          stream.destroy()
          const path = '/api/chat/project/' + uuid + '/preview'
          const view = await get(path, post, JSON.stringify({ embedded: true }))
          assert.equal(view.status, 200)
          assert.equal(JSON.parse(view.body).original, previewOrigin + '/foo/')
          const external = await get(path, post, '{}')
          assert.equal(JSON.parse(external.body).url, previewOrigin + '/foo/')
          assert.deepEqual(JSON.parse(calls.at(-1)!.body), { embedded: true })
          await get('/api/chat/preview/close', post, JSON.stringify({ id: uuid }))
          assert.equal(dropped, uuid)
        },
      )
    } finally {
      for (const s of [server, backend]) {
        s.closeAllConnections()
        s.close()
      }
      db.close()
    }
  },
)

test(
  'Windows socket verifier identifies this test process and rejects the non-Serve connection',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async () => {
    const check = createPeerVerifier()
    const server = createServer(async (req, res) => {
      const result = await check.lookup(req.socket)
      res.end(JSON.stringify({ pid: result?.pid, accepted: await check.verifyPeer(req.socket) }))
    })
    try {
      const port = await listen(server)
      const result = await fetch('http://127.0.0.1:' + port)
      assert.deepEqual(await result.json(), { pid: process.pid, accepted: false })
    } finally {
      server.close()
      check.close()
    }
  },
)
