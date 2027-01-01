import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { request, createServer, type IncomingHttpHeaders, type IncomingMessage, type Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { openPreview, closePreview } from '../server/preview'

const pairModule = '../pair.mjs'
const previewModule = '../pair-preview.mjs'
const qrModule = '../pair-qr.mjs'
const { createPairControl, createPairGateway, createPairing, createSessions, pickLanAddress } = await import(
  pairModule
)
const { createPairPreview } = await import(previewModule)
const { qrMatrix, renderTerminalQr } = await import(qrModule)

const loopback = '127.0.0.1'
const password = '0123456789abcdef'.repeat(2)

test('LAN pairing primitives: address selection, one-time codes, signed sessions and QR', () => {
  const wifi = {
    Tailscale: [{ family: 'IPv4', address: '100.64.1.9', internal: false }],
    'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.40', internal: false }],
    'vEthernet (WSL (Hyper-V firewall))': [{ family: 'IPv4', address: '172.28.0.1', internal: false }],
    Ethernet: [{ family: 'IPv4', address: '10.0.0.5', internal: false }],
    Odd: [{ family: 'IPv4', address: '169.254.10.2', internal: false }],
    Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    LAN6: [{ family: 'IPv6', address: 'fe80::1', internal: false }],
  }
  assert.equal(pickLanAddress(wifi), '192.168.1.40')
  assert.equal(pickLanAddress({ Ethernet: wifi.Ethernet }), '10.0.0.5')
  assert.equal(
    pickLanAddress({ Tailscale: wifi.Tailscale, Odd: wifi.Odd, Loopback: wifi.Loopback }),
    undefined,
  )

  let clock = 1000
  const pairing = createPairing({ ttl: 1000, now: () => clock })
  const first = pairing.issue()
  assert.match(first.token, /^[A-Za-z0-9_-]{32}$/)
  assert.equal(pairing.pending, true)
  const second = pairing.issue()
  assert.equal(pairing.consume(first.token), false)
  assert.equal(pairing.consume(second.token), true)
  assert.equal(pairing.consume(second.token), false)
  assert.equal(pairing.pending, false)
  const expired = pairing.issue()
  clock += 1001
  assert.equal(pairing.consume(expired.token), false)
  assert.equal(pairing.consume('short'), false)

  clock = 5000
  const sessions = createSessions(password, { maxAge: 60_000, now: () => clock })
  const session = sessions.issue()
  const header = 'llPair=' + session.value
  assert.equal(sessions.verify(header), true)
  assert.equal(sessions.verify('other=1; ' + header + '; more=2'), true)
  assert.equal(sessions.verify('llPair=' + session.value.replace(/.$/, 'x')), false)
  assert.equal(sessions.verify(header.replace(/\.(\d+)\./, '.$1x.')), false)
  assert.equal(sessions.verify(header + '; llPair=' + session.value), false)
  assert.equal(sessions.verify(undefined), false)
  const cookie = sessions.cookie(session.value)
  assert.match(
    cookie,
    /^llPair=v1\.\d+\.[a-f0-9]{32}\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=60$/,
  )
  assert.equal(sessions.matchesPassword(password), true)
  assert.equal(sessions.matchesPassword(password + 'x'), false)
  assert.equal(sessions.matchesPassword(undefined), false)
  clock += 60_001
  assert.equal(sessions.verify(header), false)
  const changed = createSessions(password + 'changed', { now: () => clock })
  assert.equal(changed.verify(header), false)

  assert.throws(() => createSessions('short'))
  assert.throws(() => qrMatrix(''))
  assert.throws(() => qrMatrix('x'.repeat(400)))

  for (const text of [
    'hi',
    'http://192.168.1.50:4289/auth/connect/' + 'a'.repeat(32),
    'http://192.168.1.50:4289/auth/connect/' + 'B'.repeat(96),
  ]) {
    const matrix = qrMatrix(text)
    assert.equal(matrix.modules.length, matrix.size)
    assert(matrix.size >= 21 && matrix.size % 4 === 1)
    const plain = renderTerminalQr(text, { color: false, margin: 2 }).split('\n')
    assert.equal(plain.length, Math.ceil((matrix.size + 4) / 2))
    assert(plain.every((line: string) => line.length === matrix.size + 4))
    assert(plain.every((line: string) => /^[ ▀▄█]+$/.test(line)))
    assert(renderTerminalQr(text).split('\n')[0].startsWith('\x1b[30;107m'))
    assert(plain[1].startsWith('  █▀▀▀▀▀█'))
  }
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
function firstCookie(headers: IncomingHttpHeaders) {
  const raw = headers['set-cookie']
  return (Array.isArray(raw) ? raw[0] : raw)?.split(';')[0] || ''
}

const origin = 'http://192.168.1.50:4289'
const host = '192.168.1.50:4289'
const previewOrigins = ['http://192.168.1.50:4293', 'http://192.168.1.50:4294']

test(
  'LAN pair gateway gates access with one-time links, signed cookies and strict proxy checks',
  { timeout: 30000 },
  async (suite) => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE launch_tickets(digest TEXT PRIMARY KEY,expires INTEGER)')
    let consume = true
    let disconnect = false
    const sessionsSeen = new Set()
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
        sessionsSeen.add(req.socket)
        if (disconnect) res.setHeader('Connection', 'close')
        res.setHeader('set-cookie', secret + '; Path=/api; HttpOnly')
        res.end('{"ok":true}')
        return
      }
      assert(sessionsSeen.delete(req.socket))
      assert.equal(req.headers.cookie, secret)
      assert.equal(req.headers.host, loopback + ':' + appPort)
      assert.equal(req.headers.origin, 'http://' + loopback + ':' + appPort)
      for (const h of ['authorization', 'x-forwarded-host', 'x-forwarded-proto']) assert(!req.headers[h])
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
    let clock = 1_000_000
    const sessions = createSessions(password, { now: () => clock })
    const pairing = createPairing({ now: () => clock })
    let dropped = ''
    const preview = {
      origins: previewOrigins,
      rewrite(path: string, result: { id: string }) {
        assert.equal(path, '/api/chat/project/' + uuid + '/preview')
        return { id: result.id, original: previewOrigins[0] + '/foo/' }
      },
      drop(id: string) {
        dropped = id
      },
    }
    const server = createPairGateway({
      origin,
      appPort,
      db,
      sessions,
      pairing,
      preview,
      now: () => clock,
    })
    const port = await listen(server)
    const jsonPost = { origin, 'content-type': 'application/json' }
    async function open(
      path: string,
      headers: Record<string, string | string[]> = {},
      body?: string,
      method = body ? 'POST' : 'GET',
    ) {
      const r = request({
        host: loopback,
        port,
        path,
        method,
        headers: { host, ...headers },
        agent: false,
      })
      r.end(body)
      const [response] = await once(r, 'response')
      return response as IncomingMessage
    }
    async function get(
      path: string,
      headers: Record<string, string | string[]> = {},
      body?: string,
      method = body ? 'POST' : 'GET',
    ) {
      const r = await open(path, headers, body, method)
      return { status: r.statusCode, headers: r.headers, body: await read(r) }
    }
    let cookie = ''
    try {
      await suite.test('blocks unpaired traffic before any worker ticket is created', async () => {
        const gate = await get('/lab', { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' })
        assert.equal(gate.status, 200)
        assert.match(String(gate.headers['content-type']), /text\/html/)
        assert.match(String(gate.headers['content-security-policy']), /form-action 'self'/)
        assert(gate.body.includes('Connect to LaserLab'))
        assert(gate.body.includes('action="/auth/unlock"'))
        assert.equal(gate.headers['set-cookie'], undefined)
        assert.equal((await get('/')).status, 200)
        assert.equal((await get('/api/state')).status, 401)
        assert.equal((await get('/assets/index.js')).status, 401)
        assert.equal((await get('/health')).status, 401)
        assert.equal((await get('/api/project', jsonPost, '{}')).status, 401)
        assert.equal((await get('/session')).status, 401)
        assert.equal((await get('/lab', { host: 'evil.test:4289' })).status, 403)
        assert.equal((await get('/api/../session')).status, 403)
        assert.equal((await get('//example.invalid')).status, 403)
        assert.equal((await get('/lab', { 'service-worker': 'script' })).status, 403)
        assert.equal((await get('/api/state', { cookie: 'llPair=bad' })).status, 401)
        assert.equal(tickets.size, 0)
        assert.deepEqual(calls, [])
      })
      await suite.test('one-time pairing links set a signed session and expire', async () => {
        const { token } = pairing.issue()
        assert.equal((await get('/auth/connect/' + token, { host: 'evil.test:4289' })).status, 403)
        assert.equal((await get('/auth/connect/short')).status, 403)
        const granted = await get('/auth/connect/' + token, {
          'sec-fetch-site': 'none',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        })
        assert.equal(granted.status, 303)
        assert.equal(granted.headers.location, '/lab')
        cookie = firstCookie(granted.headers)
        assert.match(cookie, /^llPair=v1\.\d+\.[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/)
        assert.match(String(granted.headers['set-cookie']), /HttpOnly; SameSite=Lax/)
        const reused = await get('/auth/connect/' + token)
        assert.equal(reused.status, 410)
        assert(reused.body.includes('Pairing link expired'))
        assert.equal(reused.headers['set-cookie'], undefined)
        assert.equal((await get('/auth/connect/' + pairing.issue().token, {}, '', 'POST')).status, 403)
        const expiring = pairing.issue()
        clock += 5 * 60 * 1000 + 1
        assert.equal((await get('/auth/connect/' + expiring.token)).status, 410)
        assert.equal(tickets.size, 0)
      })
      await suite.test('unlock form accepts the workspace code and pasted pairing links', async () => {
        const form = {
          origin,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        }
        assert.equal(
          (await get('/auth/unlock', { ...form, origin: 'http://evil.test' }, 'code=x')).status,
          403,
        )
        assert.equal(
          (await get('/auth/unlock', { origin, 'content-type': 'text/plain' }, 'code=x')).status,
          403,
        )
        const wrong = await get('/auth/unlock', form, 'code=wrong-code')
        assert.equal(wrong.status, 401)
        assert(wrong.body.includes('did not match'))
        assert.equal(wrong.headers['set-cookie'], undefined)
        assert.equal(
          (await get('/auth/unlock', { ...form, origin: 'null', 'sec-fetch-site': 'cross-site' }, 'code=x'))
            .status,
          403,
        )
        const browserForm = await get('/auth/unlock', { ...form, origin: 'null' }, 'code=still-wrong')
        assert.equal(browserForm.status, 401)
        const code = await get('/auth/unlock', form, 'code=' + encodeURIComponent(password))
        assert.equal(code.status, 303)
        assert.equal(code.headers.location, '/lab')
        const codeCookie = firstCookie(code.headers)
        assert(sessions.verify(codeCookie))
        const token = pairing.issue().token
        const pasted = await get(
          '/auth/unlock',
          form,
          'code=' + encodeURIComponent(origin + '/auth/connect/' + token),
        )
        assert.equal(pasted.status, 303)
        assert(sessions.verify(firstCookie(pasted.headers)))
        assert.equal((await get('/auth/connect/' + token)).status, 410)
        assert.equal((await get('/auth/unlock', form, 'code=' + encodeURIComponent(token))).status, 401)
      })
      await suite.test('paired requests proxy with strict host, origin and header checks', async () => {
        assert.equal(sessions.verify(cookie), true)
        const lab = await get('/lab', { cookie, 'sec-fetch-site': 'none' })
        assert.equal(lab.status, 200)
        assert.equal(lab.headers['set-cookie'], undefined)
        assert.equal(lab.headers['access-control-allow-origin'], undefined)
        assert(!lab.body.includes(secret))
        assert(
          String(lab.headers['content-security-policy']).includes('frame-src ' + previewOrigins.join(' ')),
        )
        const state = await get('/api/state', {
          cookie: cookie + '; custom=1',
          authorization: 'bad',
          'x-forwarded-host': 'example.invalid',
          'x-forwarded-proto': 'http',
        })
        assert.equal(state.status, 200)
        assert.equal(state.headers['set-cookie'], undefined)
        assert.equal(state.headers['access-control-allow-origin'], undefined)
        assert(!JSON.stringify(state).includes(secret))
        assert.equal((await get('/health', { cookie })).status, 200)
        assert.equal((await get('/', { cookie })).status, 303)
        const nav = {
          cookie,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        }
        assert.equal((await get('/lab', nav)).status, 200)
        assert.equal((await get('/lab', { ...nav, 'sec-fetch-dest': 'iframe' })).status, 403)
        assert.equal((await get('/api/state', { cookie, 'sec-fetch-site': 'cross-site' })).status, 403)
        assert.equal((await get('/api/state', { cookie, origin: previewOrigins[0] })).status, 403)
        assert.equal((await get('/api/state', { cookie, 'service-worker': 'script' })).status, 403)
        for (const bad of [
          '/session',
          '/api/../session',
          '/api/%2E%2E/session',
          '/.data/workspace/access.txt',
          '/assets/../package.json',
        ])
          assert.equal((await get(bad, { cookie })).status, 403)
        assert.equal((await get('/api/state', { cookie: 'llPair=v1.bad' })).status, 401)
        assert.equal(
          (await get('/api/state', { cookie: cookie.replace(/.$/, cookie.endsWith('A') ? 'B' : 'A') }))
            .status,
          401,
        )
        const sent = await get('/api/chat/send', { ...jsonPost, cookie }, '{"prompt":"Hello"}')
        assert.equal(sent.status, 200)
        assert.deepEqual(calls.at(-1), { path: '/api/chat/send', body: '{"prompt":"Hello"}' })
        const badJsonHeaders: Record<string, string | string[]>[] = [
          { cookie },
          { cookie, ...jsonPost, origin: 'http://evil.test' },
          { cookie, 'content-type': 'application/json' },
          { cookie, ...jsonPost, 'content-type': 'text/plain' },
          { cookie, origin: [origin, origin], 'content-type': 'application/json' },
        ]
        for (const bad of badJsonHeaders) assert.equal((await get('/api/chat/send', bad, '{}')).status, 403)
        assert.equal((await get('/api/chat/send', { ...jsonPost, cookie }, '{}', 'PUT')).status, 403)
        assert.equal((await get('/api/chat/send', { ...jsonPost, cookie }, 'bad')).status, 403)
        assert.equal((await get('/api/go', { cookie })).status, 502)
        const duplicate = await get('/api/state', { cookie: [cookie, cookie] })
        assert([401, 403].includes(duplicate.status ?? 0))
      })
      await suite.test(
        'downloads, voice ranges, SSE and previews behave like the phone gateway',
        async () => {
          const download = '/api/local-media/download/' + uuid
          assert.equal((await get('/api/state', { cookie }, undefined, 'HEAD')).status, 403)
          const head = await get(download, { cookie, range: 'bytes=0-1' }, undefined, 'HEAD')
          assert.equal(head.status, 206)
          assert.equal(head.headers['content-length'], '2')
          assert.equal(head.headers['content-range'], 'bytes 0-1/100')
          assert.equal(head.body, '')
          const voice = '/assets/af_heart-B1x_w-8Z.mp3'
          const sample = await get(voice, { cookie, range: 'bytes=0-1' })
          assert.equal(sample.status, 206)
          assert.equal(sample.headers['content-type'], 'audio/mpeg')
          assert.equal(sample.body, 'ID')
          assert.equal((await get('/assets/af_heart.mp3', { cookie, range: 'bytes=0-1' })).body, 'full')
          const stream = await open('/api/events', { cookie })
          assert.equal(stream.statusCode, 200)
          assert.equal(stream.headers['content-type'], 'text/event-stream')
          const [chunk] = await once(stream, 'data')
          assert.equal(String(chunk), 'data: pulse\n\n')
          stream.destroy()
          const path = '/api/chat/project/' + uuid + '/preview'
          const view = await get(path, { ...jsonPost, cookie }, JSON.stringify({ embedded: true }))
          assert.equal(view.status, 200)
          assert.equal(JSON.parse(view.body).original, previewOrigins[0] + '/foo/')
          const external = await get(path, { ...jsonPost, cookie }, '{}')
          assert.equal(JSON.parse(external.body).url, previewOrigins[0] + '/foo/')
          assert.deepEqual(JSON.parse(calls.at(-1)!.body), { embedded: true })
          await get('/api/chat/preview/close', { ...jsonPost, cookie }, JSON.stringify({ id: uuid }))
          assert.equal(dropped, uuid)
        },
      )
      await suite.test('worker replacement and failed logins are refused safely', async () => {
        const count = calls.length
        consume = false
        assert.equal(
          (await get('/api/chat/send', { ...jsonPost, cookie }, '{"prompt":"private"}')).status,
          502,
        )
        consume = true
        disconnect = true
        assert.equal((await get('/api/state', { cookie })).status, 502)
        disconnect = false
        assert.equal(calls.length, count)
        assert.equal(db.prepare('SELECT digest FROM launch_tickets').all().length, 0)
        const form = {
          origin,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        }
        clock += 5 * 60 * 1000 + 1
        for (let i = 0; i < 10; i++)
          assert.equal((await get('/auth/unlock', form, 'code=wrong-' + i)).status, 401)
        const blocked = await get('/auth/unlock', form, 'code=' + encodeURIComponent(password))
        assert.equal(blocked.status, 429)
        assert(blocked.body.includes('Too many attempts'))
        assert.equal((await get('/api/state', { cookie })).status, 200)
      })
    } finally {
      for (const s of [server, backend]) {
        s.closeAllConnections()
        s.close()
      }
      db.close()
    }
  },
)

test('background control channel mints links and stops only with its loopback token', async () => {
  const pairing = createPairing()
  const token = 't'.repeat(32)
  let stopped = false
  const server = createPairControl({
    pairing,
    origin,
    token,
    onStop: () => {
      stopped = true
    },
  })
  const port = await listen(server)
  const call = async (path: string, auth?: string) => {
    const res = await fetch('http://127.0.0.1:' + port + path, {
      method: 'POST',
      headers: auth === undefined ? {} : { authorization: 'Bearer ' + auth },
    })
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> }
  }
  try {
    assert.equal((await call('/link')).status, 403)
    assert.equal((await call('/link', 'x'.repeat(32))).status, 403)
    assert.equal((await call('/stop', 'x'.repeat(32))).status, 403)
    const link = await call('/link', token)
    assert.equal(link.status, 200)
    assert(typeof link.json.link === 'string' && link.json.link.startsWith(origin + '/auth/connect/'))
    const linkToken = link.json.link.slice((origin + '/auth/connect/').length)
    assert.equal(pairing.consume(linkToken), true)
    assert.equal(pairing.consume(linkToken), false)
    const status = await call('/status', token)
    assert.equal(status.status, 200)
    assert.equal(status.json.origin, origin)
    assert.equal(status.json.pid, process.pid)
    assert.equal((await call('/nope', token)).status, 404)
    assert.equal(stopped, false)
    assert.equal((await call('/stop', token)).status, 200)
    await new Promise((done) => setTimeout(done, 60))
    assert.equal(stopped, true)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

const previewHtml = (label: string) =>
  new Map([
    [
      'index.html',
      Buffer.from(
        '<!doctype html><style>body{margin:0;background:#1199bb}</style><canvas id="game"></canvas><script>console.error("' +
          label +
          '")</script>',
      ),
    ],
    ['sprites/a b.png', Buffer.from([0, 2, 7, 9])],
  ])

async function fromPeer(
  port: number,
  url: URL,
  path = url.pathname,
  headers: Record<string, string | string[]> = {},
  method = 'GET',
) {
  const req = request({
    host: loopback,
    port,
    path,
    method,
    agent: false,
    headers: { Host: url.host, ...headers },
  })
  req.end()
  const [res] = await once(req, 'response')
  const chunks: Buffer[] = []
  for await (const chunk of res) chunks.push(chunk)
  return {
    status: res.statusCode as number,
    headers: res.headers as IncomingHttpHeaders,
    body: Buffer.concat(chunks),
  }
}

test('LAN preview relays an issued snapshot only to signed sessions on its matching origin', async () => {
  const sessions = createSessions(password)
  const cookie = 'llPair=' + sessions.issue().value
  const authorize = (req: IncomingMessage) =>
    (req.headersDistinct.cookie?.length ?? 1) <= 1 && sessions.verify(req.headers.cookie)
  const options = {
    origin,
    authorize,
    ports: [4293, 4294],
    localPorts: [0, 0],
    bindHost: loopback,
  }
  const proxy = createPairPreview(options)
  const ports: number[] = await proxy.start()
  const pair = await openPreview(
    async () => ({ original: previewHtml('before'), draft: previewHtml('candidate') }),
    4288,
  )
  const replacement = await openPreview(async () => ({ original: previewHtml('replacement') }), 4288)
  try {
    assert.throws(() => createPairPreview({ ...options, ports: [4293, 4293] }))
    assert.throws(() => createPairPreview({ ...options, ports: [4289, 4294] }))
    assert.throws(() => createPairPreview({ ...options, origin: 'https://192.168.1.50:4289' }))
    assert.throws(() => createPairPreview({ ...options, origin: 'http://example.invalid:4289' }))
    assert.throws(() => createPairPreview({ ...options, authorize: undefined }))
    const chatPath = '/api/chat/' + randomUUID() + '/preview'
    const projectPath = '/api/chat/project/' + randomUUID() + '/preview'
    assert.throws(() => proxy.rewrite('/api/state', pair))
    assert.throws(() => proxy.rewrite(chatPath + '?other', pair))
    assert.throws(() => proxy.rewrite(projectPath, pair))
    assert.throws(() => proxy.rewrite(chatPath, { ...pair, draft: pair.original }))
    for (const url of [
      'https://example.invalid/',
      'http://localhost:4288/',
      'http://127.0.0.1:4288/' + randomUUID() + '/',
      pair.original + '../api/',
      pair.original + '?param=1',
    ]) {
      assert.throws(() => proxy.rewrite(projectPath, { id: randomUUID(), original: url }))
    }
    const view = proxy.rewrite(chatPath, pair)
    const original = new URL(view.original)
    const draft = new URL(view.draft)
    assert.deepEqual([original.origin, draft.origin], previewOrigins)
    assert.equal(view.id, pair.id)
    assert.equal(original.pathname, new URL(pair.original).pathname)
    const before = await fromPeer(
      ports[0],
      original,
      original.pathname,
      { Cookie: cookie, 'Sec-Fetch-Site': 'same-site', Origin: origin },
      'GET',
    )
    assert.equal(before.status, 200)
    assert.equal(before.headers['clear-site-data'], '"storage"')
    assert.equal(before.headers['set-cookie'], undefined)
    const csp = before.headers['content-security-policy']!
    assert(csp.includes('frame-ancestors ' + origin + ';'))
    assert(!csp.includes('127.0.0.1'))
    const body = before.body.toString()
    assert(body.includes('data-parent="' + origin + '"'))
    assert(!body.includes('127.0.0.1'))
    assert(body.includes('before'))
    const after = await fromPeer(ports[1], draft, draft.pathname, { Cookie: cookie })
    assert(after.body.toString().includes('candidate'))
    const sprite = await fromPeer(
      ports[0],
      original,
      original.pathname + 'sprites/a%20b.png?v=1',
      { Cookie: cookie, Origin: original.origin },
      'GET',
    )
    assert.deepEqual(sprite.body, Buffer.from([0, 2, 7, 9]))
    for (const path of [
      '/api/state',
      draft.pathname,
      original.pathname + '%2e%2e/index.html',
      original.pathname + '%2Fapi',
      original.pathname + '%ff',
      original.pathname + 'missing.png',
    ]) {
      assert.equal((await fromPeer(ports[0], original, path, { Cookie: cookie })).status, 404)
    }
    const denied: Record<string, string | string[]>[] = [
      {},
      { Cookie: cookie.replace(/.$/, 'x') },
      { Cookie: cookie, Host: draft.host },
      { Cookie: cookie, Origin: draft.origin },
      { Cookie: cookie, Origin: 'null' },
      { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' },
      { Cookie: cookie, 'Service-Worker': 'script' },
      { Cookie: [cookie, cookie] },
    ]
    for (const headers of denied)
      assert.equal((await fromPeer(ports[0], original, original.pathname, headers)).status, 404)
    assert.equal(
      (await fromPeer(ports[0], original, original.pathname, { Cookie: cookie }, 'POST')).status,
      404,
    )
    const other = new URL(proxy.rewrite(projectPath, replacement).original)
    assert.equal(proxy.drop(pair.id), false)
    assert.equal((await fromPeer(ports[0], original, original.pathname, { Cookie: cookie })).status, 404)
    assert.equal((await fromPeer(ports[1], draft, draft.pathname, { Cookie: cookie })).status, 404)
    assert.equal((await fromPeer(ports[0], other, other.pathname, { Cookie: cookie })).status, 200)
    assert.equal(proxy.drop(replacement.id), true)
    assert.equal((await fromPeer(ports[0], other, other.pathname, { Cookie: cookie })).status, 404)
  } finally {
    closePreview(pair.id)
    closePreview(replacement.id)
    await proxy.close()
  }
})
