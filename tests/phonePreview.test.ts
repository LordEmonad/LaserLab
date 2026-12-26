import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request, createServer, type IncomingHttpHeaders } from 'node:http'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { openPreview, closePreview } from '../server/preview'

const moduleName = '../phone-preview.mjs'
const { createPhonePreview } = await import(moduleName)
const owner = 'tester@example.invalid'
const host = 'demo.testing.ts.net'
const origin = 'https://' + host + ':9443'
const chatPath = '/api/chat/' + randomUUID() + '/preview'
const projectPath = '/api/chat/project/' + randomUUID() + '/preview'
const options = { owner, origin, verifyPeer: async () => true, localPorts: [0, 0] }
const html = (label: string) =>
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

// Simulate Serve's inbound HTTP hop, always over loopback. No production
// gateway, DNS, VPN, credentials, or third-party requests are used.
async function fromPeer(
  port: number,
  url: URL,
  path = url.pathname,
  headers: Record<string, string | string[]> = {},
  method = 'GET',
) {
  const req = request({
    host: '127.0.0.1',
    port,
    path,
    method,
    agent: false,
    headers: {
      Host: url.host,
      'Tailscale-User-Login': owner,
      ...headers,
    },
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

test('phone preview relays only an issued snapshot to its matching origin, user and peer', async () => {
  let trusted = true
  const proxy = createPhonePreview({ ...options, verifyPeer: async () => trusted })
  const ports: number[] = await proxy.start()
  const pair = await openPreview(async () => ({ original: html('before'), draft: html('candidate') }), 4288)
  const replacement = await openPreview(async () => ({ original: html('replacement') }), 4288)
  try {
    assert.throws(() => createPhonePreview({ ...options, ports: [9444, 9444] }))
    assert.throws(() => createPhonePreview({ ...options, ports: [9443, 9445] }))
    assert.throws(() => createPhonePreview({ ...options, origin: 'http://' + host }))
    assert.throws(() => createPhonePreview({ ...options, origin: 'https://example.invalid' }))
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
    assert.deepEqual(
      [original.origin, draft.origin],
      ['https://' + host + ':9444', 'https://' + host + ':9445'],
    )
    assert.equal(view.id, pair.id)
    assert.equal(original.pathname, new URL(pair.original).pathname)
    const before = await fromPeer(ports[0], original, original.pathname, {
      'Sec-Fetch-Site': 'same-site',
      Origin: origin,
    })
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
    const after = await fromPeer(ports[1], draft)
    assert(after.body.toString().includes('candidate'))
    const sprite = await fromPeer(ports[0], original, original.pathname + 'sprites/a%20b.png?v=1', {
      Origin: original.origin,
    })
    assert.deepEqual(sprite.body, Buffer.from([0, 2, 7, 9]))
    for (const path of [
      '/api/state',
      draft.pathname,
      original.pathname + '%2e%2e/index.html',
      original.pathname + '%2Fapi',
      original.pathname + '%ff',
      original.pathname + 'missing.png',
    ]) {
      assert.equal((await fromPeer(ports[0], original, path)).status, 404)
    }
    const denied: Record<string, string | string[]>[] = [
      { Host: draft.host },
      { Origin: draft.origin },
      { Origin: 'null' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Service-Worker': 'script' },
      { 'Tailscale-User-Login': 'different' },
      { 'Tailscale-User-Login': [owner, owner] },
    ]
    for (const headers of denied)
      assert.equal((await fromPeer(ports[0], original, original.pathname, headers)).status, 404)
    assert.equal((await fromPeer(ports[0], original, original.pathname, {}, 'POST')).status, 404)
    trusted = false
    assert.equal((await fromPeer(ports[0], original)).status, 404)
    trusted = true
    const other = new URL(proxy.rewrite(projectPath, replacement).original)
    assert.equal(proxy.drop(pair.id), false)
    assert.equal((await fromPeer(ports[0], original)).status, 404)
    assert.equal((await fromPeer(ports[1], draft)).status, 404)
    assert.equal((await fromPeer(ports[0], other)).status, 200)
    assert.equal(proxy.drop(replacement.id), true)
    assert.equal((await fromPeer(ports[0], other)).status, 404)
  } finally {
    closePreview(pair.id)
    closePreview(replacement.id)
    await proxy.close()
  }
})

test('preview relay does not forward inbound credentials, redirects or upstream cookies', async () => {
  const proxy = createPhonePreview(options)
  const [port] = await proxy.start()
  const seen: IncomingHttpHeaders[] = []
  const snapshot = createServer((req, res) => {
    seen.push(req.headers)
    if (req.url?.endsWith('redirect')) return res.writeHead(302, { location: '/api/state' }).end()
    res
      .writeHead(200, {
        'Content-Type': 'text/javascript',
        'X-Content-Type-Options': 'nosniff',
        'Set-Cookie': 'forbidden=example',
        'Content-Security-Policy': 'frame-ancestors http://127.0.0.1:4288',
      })
      .end('example')
  })
  snapshot.listen(0, '127.0.0.1')
  await once(snapshot, 'listening')
  try {
    const addr = snapshot.address()
    assert(addr && typeof addr !== 'string')
    const local = 'http://127.0.0.1:' + addr.port + '/' + randomUUID() + '/'
    const view = new URL(proxy.rewrite(projectPath, { id: randomUUID(), original: local }).original)
    const script = await fromPeer(port, view, view.pathname + 'entry.js', {
      Cookie: 'private=example',
      Authorization: 'example',
    })
    assert.equal(script.status, 200)
    assert.equal(script.headers['set-cookie'], undefined)
    for (const key of ['cookie', 'authorization', 'tailscale-user-login'])
      assert.equal(seen[0][key], undefined)
    assert.equal((await fromPeer(port, view, view.pathname + 'redirect')).status, 404)
    assert.equal(seen.length, 2)
  } finally {
    snapshot.close()
    snapshot.closeAllConnections()
    await proxy.close()
  }
})

test(
  'phone browser receives screenshot and error messages from an isolated HTTPS preview',
  { timeout: 30000 },
  async () => {
    const proxy = createPhonePreview(options)
    const [port] = await proxy.start()
    const pair = await openPreview(async () => ({ original: html('missing texture') }), 4288)
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
    try {
      const view = proxy.rewrite(projectPath, pair)
      const childOrigin = new URL(view.original).origin
      browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
      // Intercept *every* navigation and subrequest, including the synthetic HTTPS
      // origins. Only the in-process HTTP adapter receives a real socket request.
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.origin === origin && url.pathname === '/')
          return route.fulfill({
            contentType: 'text/html',
            headers: { 'Content-Security-Policy': "default-src 'none'; frame-src " + childOrigin },
            body: '<!doctype html><iframe sandbox="allow-scripts allow-same-origin allow-pointer-lock" width="320" height="500"></iframe>',
          })
        if (url.origin !== childOrigin) return route.abort()
        const reply = await fromPeer(port, url)
        const headers: Record<string, string> = {}
        for (const [name, value] of Object.entries(reply.headers)) {
          if (typeof value === 'string' && !['transfer-encoding', 'connection'].includes(name))
            headers[name] = value
        }
        await route.fulfill({ status: reply.status, headers, body: reply.body })
      })
      await page.goto(origin)
      const response = await page.evaluate(
        (url: string) =>
          new Promise<{ errors: string[]; selector: string; image: string }>((done, fail) => {
            const frame = document.querySelector('iframe')!
            const origin = new URL(url).origin
            const id = crypto.randomUUID()
            const timer = setTimeout(() => fail(Error('Timed out waiting for preview capture')), 9000)
            window.addEventListener('message', (event) => {
              if (event.origin !== origin || event.source !== frame.contentWindow || event.data?.id !== id)
                return
              clearTimeout(timer)
              done(event.data)
            })
            frame.onload = () =>
              frame.contentWindow!.postMessage({ type: 'laserlab:point', id, x: 0.25, y: 0.25 }, origin)
            frame.src = url
          }),
        view.original,
      )
      assert.equal(response.selector, 'canvas#game')
      assert.match(response.image, /^data:image\/png;base64,/)
      assert(response.errors.includes('missing texture'))
    } finally {
      await browser?.close()
      closePreview(pair.id)
      await proxy.close()
    }
  },
)
