// Dedicated LAN listeners for the pairing gateway. Only the gateway can mint
// routes, from an authenticated preview response. HTTP requests select files
// in the current immutable snapshot, never an upstream address.
import { createServer, get } from 'node:http'
import { once } from 'node:events'

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const sessionID = new RegExp('^' + uuid + '$')
const previewPath = new RegExp('^/api/chat/(project/)?' + uuid + '/preview$')
const snapshotURL = new RegExp('^http://127\\.0\\.0\\.1:([1-9][0-9]{3,4})/(' + uuid + ')/$')
const loopback = '127.0.0.1'
const maxAge = 15 * 60 * 1000
const port = (n) => Number.isInteger(n) && n >= 1024 && n <= 65535
function ensure(ok) {
  if (!ok) throw Error('Pair preview unavailable. Open a fresh preview on the computer.')
}

function assetPath(url, prefix) {
  const path = url.split('?')[0]
  if (!path.startsWith(prefix)) return
  if (path === prefix) return path
  const parts = path
    .slice(prefix.length)
    .split('/')
    .map((part) => decodeURIComponent(part))
  if (parts.some((p) => !p || p === '.' || p === '..' || /[\\/:?#\x00-\x1f\x7f]/.test(p))) return
  return prefix + parts.map((p) => encodeURIComponent(p)).join('/')
}

// Deny redirects, service workers and unrecognized upstream responses. No
// request headers (cookies, identity, auth, Origin, etc.) ride the second hop.
async function relay(route, path, localOrigin, origin, signal, res) {
  const request = get({
    hostname: loopback,
    port: route.port,
    path,
    agent: false,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  })
  // After headers, an interrupted transfer also emits a ClientRequest error.
  // The response iteration handles that failure; keep its twin from escaping.
  request.on('error', () => {})
  const [reply] = await once(request, 'response')
  try {
    const type = reply.headers['content-type']
    const policy = reply.headers['content-security-policy']?.split('; ') ?? []
    ensure(reply.statusCode === 200 && !reply.headers.location && !reply.headers['content-encoding'])
    ensure(type && reply.headers['x-content-type-options'] === 'nosniff')
    ensure(policy.includes('frame-ancestors ' + localOrigin))
    const html = type.startsWith('text/html')
    const headers = {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-DNS-Prefetch-Control': 'off',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=()',
      'Content-Security-Policy': [
        'sandbox allow-scripts allow-same-origin allow-pointer-lock',
        "default-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        'frame-ancestors ' + origin,
        "script-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self' data:",
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self'",
        "worker-src 'self' blob:",
      ].join('; '),
    }
    if (!html) {
      res.writeHead(200, headers)
      for await (const chunk of reply) {
        if (!res.write(chunk)) await once(res, 'drain', { signal })
      }
      res.end()
      return
    }
    const chunks = []
    let size = 0
    for await (const chunk of reply) {
      size += chunk.length
      ensure(size <= 3 * 1024 * 1024)
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks, size).toString('utf8')
    const bridge = new RegExp(
      '<script src="' + route.prefix + uuid + '\\.js" data-parent="([^"]+)"></script>',
    )
    const match = text.match(bridge)
    ensure(match && match[1] === localOrigin)
    // Separate ports isolate the two versions. Ask browsers to forget the
    // previous project's storage on first use of each version's fixed origin.
    if (route.fresh) {
      headers['Clear-Site-Data'] = '"storage"'
      route.fresh = false
    }
    res.writeHead(200, headers).end(text.replace(bridge, () => match[0].replace(localOrigin, origin)))
  } finally {
    reply.destroy()
  }
}

export function createPairPreview({
  origin,
  authorize,
  appPort = 4288,
  ports = [4293, 4294],
  localPorts = [4293, 4294],
  bindHost,
}) {
  const base = new URL(origin)
  ensure(base.protocol === 'http:' && origin === base.origin)
  ensure(/^(?:\d{1,3}\.){3}\d{1,3}$/.test(base.hostname) || base.hostname === 'localhost')
  ensure(base.port && port(Number(base.port)))
  ensure(typeof authorize === 'function')
  ensure(port(appPort) && Array.isArray(ports) && ports.length === 2 && ports.every(port))
  ensure(Array.isArray(localPorts) && localPorts.length === 2 && localPorts.every((p) => p === 0 || port(p)))
  const host = base.hostname
  const origins = Object.freeze(ports.map((p) => 'http://' + host + ':' + p))
  ensure(new Set([origin, ...origins]).size === 3)
  const listenHost = bindHost || host
  ensure(typeof listenHost === 'string' && listenHost.length > 0)
  const localOrigin = 'http://' + loopback + ':' + appPort
  const servers = []
  let current
  function drop(id) {
    if (!current || current.id !== id) return false
    const old = current
    current = undefined
    clearTimeout(old.timer)
    old.stop.abort()
    return true
  }

  // Only one active pair is exposed on the two stable LAN preview origins.
  // Issuing a replacement invalidates both earlier paths even before close.
  function rewrite(path, output) {
    const match = typeof path === 'string' && previewPath.exec(path)
    ensure(match && servers.length === 2 && servers.every((server) => server.listening))
    ensure(output && typeof output.id === 'string' && sessionID.test(output.id))
    ensure(Object.keys(output).every((k) => ['id', 'original', 'draft'].includes(k)))
    const project = !!match[1]
    ensure(project ? output.draft === undefined : typeof output.draft === 'string')
    const used = new Set([
      appPort,
      ...ports,
      ...servers.map((s) => s.address().port),
      Number(base.port || 80),
    ])
    const routes = (project ? [output.original] : [output.original, output.draft]).map((url) => {
      const snapshot = typeof url === 'string' && snapshotURL.exec(url)
      ensure(snapshot)
      const n = Number(snapshot[1])
      ensure(port(n) && !used.has(n))
      used.add(n)
      return { port: n, prefix: '/' + snapshot[2] + '/', fresh: true }
    })
    ensure(routes.length === 1 || routes[0].prefix !== routes[1].prefix)
    if (current) drop(current.id)
    const id = output.id
    const timer = setTimeout(() => drop(id), maxAge).unref()
    current = { id, routes, stop: new AbortController(), timer, expires: Date.now() + maxAge }
    return {
      id,
      original: origins[0] + routes[0].prefix,
      ...(routes[1] ? { draft: origins[1] + routes[1].prefix } : {}),
    }
  }

  async function serve(index, req, res) {
    const headers = req.headersDistinct
    const hostHeader = new URL(origins[index]).host
    const active = current
    const route = active?.routes[index]
    ensure(route && active.expires > Date.now() && req.method === 'GET')
    ensure(!headers['service-worker'])
    ensure(headers.host?.length === 1 && headers.host[0] === hostHeader)
    ensure(
      !headers.origin ||
        (headers.origin.length === 1 && [origin, origins[index]].includes(headers.origin[0])),
    )
    ensure(req.headers['sec-fetch-site'] !== 'cross-site')
    ensure((await authorize(req)) === true)
    const path = assetPath(req.url, route.prefix)
    ensure(path && active === current && !res.destroyed)
    const disconnected = new AbortController()
    res.once('close', () => disconnected.abort())
    await relay(
      route,
      path,
      localOrigin,
      origin,
      AbortSignal.any([active.stop.signal, disconnected.signal]),
      res,
    )
  }
  async function close() {
    if (current) drop(current.id)
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise((resolve) => {
            server.close(() => resolve())
            server.closeAllConnections()
          }),
      ),
    )
  }
  async function start() {
    ensure(!servers.length)
    try {
      for (const [index, n] of localPorts.entries()) {
        const server = createServer((req, res) => {
          serve(index, req, res).catch(() => {
            if (!res.headersSent)
              res
                .writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' })
                .end('Preview unavailable.')
            else res.destroy()
          })
        })
        servers.push(server)
        server.listen(n, listenHost)
        await once(server, 'listening')
      }
      return servers.map((s) => s.address().port)
    } catch (e) {
      await close()
      throw e
    }
  }
  return { origins, start, close, rewrite, drop }
}
