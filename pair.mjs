// OpenCode-style LAN pairing for LaserLab. Run alongside the local worker:
//   node pair.mjs            (or double-click LaserLab Pair.cmd)
// Starts a hidden background gateway (once) and prints a one-time link plus a
// QR code. The link sets a signed browser session cookie derived from the
// workspace access code; no Tailscale or cloud relay is involved and nothing is
// exposed beyond the local network.
import { createServer, request, Agent } from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { DatabaseSync } from 'node:sqlite'
import { bodyOf, connectWorker, send } from './phone.mjs'
import { createPairPreview } from './pair-preview.mjs'
import { renderTerminalQr } from './pair-qr.mjs'

const loopback = '127.0.0.1'
const cookieName = 'llPair'
const defaultPort = 4289
const previewPorts = [4293, 4294]
const linkTtl = 5 * 60 * 1000
const sessionMaxAge = 30 * 24 * 60 * 60 * 1000
const attemptsWindow = 5 * 60 * 1000
const attemptsLimit = 10
const ipv4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/

const requireValid = (value, message = 'Invalid pairing configuration.') => {
  if (!value) throw Error(message)
}
const validPort = (port) => Number.isInteger(port) && port >= 1024 && port <= 65535

export function pickLanAddress(interfaces = networkInterfaces()) {
  const virtualName =
    /(?:tailscale|wsl|vethernet|hyper-v|vmware|virtualbox|docker|loopback|vpn|zerotier|wireguard|bluetooth|tun|tap|utun)/i
  const candidates = []
  for (const [name, entries] of Object.entries(interfaces || {})) {
    if (virtualName.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || entry.address === '127.0.0.1') continue
      const address = entry.address
      if (
        !ipv4.test(address) ||
        /^169\.254\./.test(address) ||
        /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)
      )
        continue
      const rank = /^192\.168\./.test(address)
        ? 0
        : /^10\./.test(address)
          ? 1
          : /^172\.(?:1[6-9]|2\d|3[01])\./.test(address)
            ? 2
            : 3
      candidates.push({ name, address, rank })
    }
  }
  candidates.sort((a, b) => a.rank - b.rank)
  return candidates[0]?.address
}

export function createPairing({
  ttl = linkTtl,
  now = Date.now,
  random = () => randomBytes(24).toString('base64url'),
} = {}) {
  let active
  const digest = (token) => createHash('sha256').update(token).digest()
  return {
    issue() {
      const token = random()
      active = { digest: digest(token), expires: now() + ttl }
      return { token, expires: active.expires }
    },
    consume(token) {
      if (!active || typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(token)) return false
      const ok = active.expires > now() && timingSafeEqual(digest(token), active.digest)
      if (ok) active = undefined
      return ok
    },
    clear() {
      active = undefined
    },
    get expires() {
      return active?.expires ?? 0
    },
    get pending() {
      return !!active && active.expires > now()
    },
  }
}

export function createSessions(
  password,
  { maxAge = sessionMaxAge, now = Date.now, random = () => randomBytes(16).toString('hex') } = {},
) {
  requireValid(typeof password === 'string' && password.length >= 16, 'Invalid workspace access code.')
  const key = createHash('sha256')
    .update('laserlab-pair-session\0' + password)
    .digest()
  const passwordDigest = createHash('sha256').update(password).digest()
  const sign = (expires, nonce) =>
    createHmac('sha256', key)
      .update('v1.' + expires + '.' + nonce)
      .digest('base64url')
  function issue() {
    const expires = now() + maxAge
    const nonce = random()
    return { value: 'v1.' + expires + '.' + nonce + '.' + sign(expires, nonce), expires }
  }
  function verify(header) {
    if (typeof header !== 'string') return false
    const values = header
      .split(/;\s*/)
      .filter((part) => part.startsWith(cookieName + '='))
      .map((part) => part.slice(cookieName.length + 1))
    if (values.length !== 1) return false
    const match = /^v1\.(\d{1,16})\.([a-f0-9]{16,64})\.([A-Za-z0-9_-]{43})$/.exec(values[0])
    if (!match) return false
    const expires = Number(match[1])
    const current = now()
    if (!(expires > current) || expires > current + maxAge + 60000) return false
    const expected = Buffer.from(sign(match[1], match[2]))
    const actual = Buffer.from(match[3])
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  }
  function matchesPassword(code) {
    if (typeof code !== 'string') return false
    return timingSafeEqual(createHash('sha256').update(code).digest(), passwordDigest)
  }
  function cookie(value) {
    return cookieName + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + Math.floor(maxAge / 1000)
  }
  return { issue, verify, matchesPassword, cookie }
}

function tokenFromInput(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return ''
  if (/^[A-Za-z0-9_-]{16,80}$/.test(raw)) return raw
  try {
    const url = new URL(raw)
    const match = /^\/auth\/connect\/([A-Za-z0-9_-]{16,80})$/.exec(url.pathname)
    if (match) return match[1]
  } catch {
    /* not a URL */
  }
  const match = /\/auth\/connect\/([A-Za-z0-9_-]{16,80})(?:[?#]|$)/.exec(raw)
  return match ? match[1] : ''
}

function gatePage({ error = '', expired = false } = {}) {
  const heading = expired ? 'Pairing link expired' : 'Connect to LaserLab'
  const intro = expired
    ? 'This link was already used or has expired. Press Enter in the LaserLab Pair window on the PC for a fresh link, or enter the workspace unlock code below.'
    : 'Scan the QR code or open the one-time link shown by LaserLab Pair on the PC. You can also enter the workspace unlock code from .data/workspace/access.txt.'
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>LaserLab — Pair</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        background: radial-gradient(700px 320px at 80% 0%, rgba(90, 166, 255, 0.18), transparent 60%), #080a0e;
        color: #e8edf6;
        font-family: Inter, 'Segoe UI', system-ui, -apple-system, sans-serif;
      }
      main {
        width: min(430px, 100%);
        padding: 28px 26px 24px;
        border: 1px solid #252a33;
        border-radius: 18px;
        background: linear-gradient(180deg, #101722, #0c0f14);
        box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55);
      }
      .brand { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; margin-bottom: 18px; }
      .brand span { color: #64d9ff; }
      h1 { margin: 0 0 8px; font-size: 20px; letter-spacing: -0.015em; }
      p { margin: 0 0 14px; color: #9ca6b6; font-size: 13.5px; line-height: 1.55; }
      .error {
        padding: 9px 11px;
        border: 1px solid rgba(255, 120, 120, 0.35);
        border-radius: 10px;
        background: rgba(255, 90, 90, 0.08);
        color: #ffb4b4;
      }
      form { display: flex; flex-direction: column; gap: 8px; margin: 16px 0 14px; }
      label { font-size: 12px; color: #b5c1d3; letter-spacing: 0.02em; }
      input {
        width: 100%;
        padding: 11px 12px;
        border: 1px solid #2b3648;
        border-radius: 11px;
        background: #0a0e15;
        color: #e8edf6;
        font: inherit;
        font-size: 16px;
        outline: none;
      }
      input:focus { border-color: #5aa6ff; box-shadow: 0 0 0 3px rgba(90, 166, 255, 0.16); }
      button {
        margin-top: 4px;
        padding: 11px 14px;
        border: 0;
        border-radius: 11px;
        background: linear-gradient(135deg, #43b3ff, #1461f6);
        color: white;
        font: inherit;
        font-size: 14px;
        font-weight: 650;
        cursor: pointer;
      }
      .hint { margin: 0; font-size: 12px; color: #7f8b9e; }
    </style>
  </head>
  <body>
    <main>
      <div class="brand">Laser<span>Lab</span></div>
      <h1>${heading}</h1>
      <p>${intro}</p>
      ${error ? `<p class="error" role="alert">${error}</p>` : ''}
      <form method="post" action="/auth/unlock">
        <label for="code">Pairing link or unlock code</label>
        <input
          id="code"
          name="code"
          type="text"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          autofocus
          placeholder="Paste link or unlock code"
        />
        <button type="submit">Connect</button>
      </form>
      <p class="hint">Links work once and expire after 5 minutes. Same Wi-Fi only.</p>
    </main>
  </body>
</html>`
}

function gateResponse(res, status, options) {
  if (res.headersSent || res.destroyed) return res.destroy()
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  })
  res.end(gatePage(options))
}

function errorResponse(res, code) {
  if (res.headersSent || res.destroyed) return res.destroy()
  const messages = {
    401: 'Pair this browser with a link or unlock code from LaserLab Pair.',
    403: 'LAN access denied.',
    502: 'LaserLab is unavailable. Check the desktop worker.',
  }
  res.writeHead(code, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify({ error: messages[code] || messages[502] }))
}

export function createPairGateway({
  origin,
  db,
  appPort = 4288,
  sessions,
  pairing,
  preview,
  now = Date.now,
}) {
  const base = new URL(origin)
  requireValid(base.protocol === 'http:' && origin === base.origin && base.port)
  requireValid((ipv4.test(base.hostname) || base.hostname === 'localhost') && validPort(Number(base.port)))
  requireValid(Number.isInteger(appPort) && validPort(appPort))
  requireValid(db && typeof db.prepare === 'function')
  requireValid(
    sessions &&
      typeof sessions.issue === 'function' &&
      typeof sessions.verify === 'function' &&
      typeof sessions.matchesPassword === 'function' &&
      typeof sessions.cookie === 'function',
  )
  requireValid(pairing && typeof pairing.issue === 'function' && typeof pairing.consume === 'function')
  requireValid(
    preview &&
      Array.isArray(preview.origins) &&
      preview.origins.length === 2 &&
      typeof preview.rewrite === 'function' &&
      typeof preview.drop === 'function',
  )
  const host = base.host
  const frameSources = preview.origins.join(' ')
  const attempts = new Map()
  function blocked(ip) {
    const entry = attempts.get(ip)
    if (!entry) return false
    if (entry.reset <= now()) {
      attempts.delete(ip)
      return false
    }
    return entry.count >= attemptsLimit
  }
  function failed(ip) {
    const current = now()
    let entry = attempts.get(ip)
    if (!entry || entry.reset <= current) {
      entry = { count: 0, reset: current + attemptsWindow }
      attempts.set(ip, entry)
    }
    entry.count++
    if (attempts.size > 200) {
      for (const [key, value] of attempts) if (value.reset <= current) attempts.delete(key)
    }
  }
  function grant(res) {
    const session = sessions.issue()
    res.writeHead(303, {
      Location: '/lab',
      'Set-Cookie': sessions.cookie(session.value),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end()
  }
  return createServer(async (req, res) => {
    const cancel = new AbortController()
    res.once('close', () => cancel.abort())
    const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 })
    try {
      const h = req.headers
      const post = req.method === 'POST'
      const site = h['sec-fetch-site']
      const path = req.url.split('?')[0]
      const duplicated = ['host', 'origin', 'content-type', 'cookie', 'sec-fetch-site', 'referer'].some(
        (name) => (req.headersDistinct[name]?.length ?? 0) > 1,
      )
      if (
        h.host !== host ||
        duplicated ||
        path.includes('//') ||
        path.includes('..') ||
        path.includes('/./') ||
        h['service-worker']
      )
        return errorResponse(res, 403)

      const connect = /^\/auth\/connect\/([A-Za-z0-9_-]{16,80})$/.exec(path)
      if (connect) {
        if (req.method !== 'GET') return errorResponse(res, 403)
        if (pairing.consume(connect[1])) return grant(res)
        return gateResponse(res, 410, {
          expired: true,
          error: 'This pairing link expired or was already used.',
        })
      }
      if (path === '/auth/unlock') {
        if (!post) return errorResponse(res, 403)
        const originOk =
          h.origin === undefined || h.origin === origin || (h.origin === 'null' && site === 'same-origin')
        if (
          !originOk ||
          (site !== undefined && site !== 'same-origin' && site !== 'none') ||
          !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'] || '') ||
          h['content-encoding']
        )
          return errorResponse(res, 403)
        const ip = req.socket.remoteAddress || ''
        if (blocked(ip))
          return gateResponse(res, 429, {
            error: 'Too many attempts. Wait a few minutes and try again.',
          })
        let body
        try {
          body = await bodyOf(req, 4096)
        } catch {
          return errorResponse(res, 403)
        }
        const input = new URLSearchParams(body.toString('utf8')).get('code')?.trim() || ''
        const token = tokenFromInput(input)
        if ((token && pairing.consume(token)) || sessions.matchesPassword(input)) {
          attempts.delete(ip)
          return grant(res)
        }
        failed(ip)
        return gateResponse(res, 401, {
          error: 'That pairing link or unlock code did not match.',
        })
      }
      if (path.startsWith('/auth/')) return errorResponse(res, 403)

      const authed = sessions.verify(h.cookie)
      const gateNavigation = !post && req.method === 'GET' && (path === '/lab' || path === '/')
      if (!authed) {
        if (gateNavigation) return gateResponse(res, 200, {})
        return errorResponse(res, 401)
      }
      if (!post && req.method === 'GET' && path === '/') {
        res.writeHead(303, { Location: '/lab', 'Cache-Control': 'no-store' }).end()
        return
      }

      // Only the bundled speaker tests and local downloads need authenticated
      // HEAD probes. Keep other static assets GET-only.
      const probeable =
        /^\/assets\/(?:af_heart|am_michael|bf_emma)-[a-zA-Z0-9_-]{8}\.mp3$/.test(path) ||
        /^\/api\/local-media\/download\/[a-f0-9-]+$/.test(path)
      const navigation =
        !post && path === '/lab' && h['sec-fetch-dest'] === 'document' && h['sec-fetch-mode'] === 'navigate'
      const allowedPath =
        /^\/api\/[A-Za-z0-9_./-]+$/.test(path) ||
        (!post &&
          /^\/(?:lab|health|assets\/[a-zA-Z0-9_.-]+|imgnai-(?:mark|wordmark)\.png|mark\.svg|laserlab\.svg|foundation\.webp|optics\.png|apple-touch-icon\.png|icon-(?:192|512)\.png|app\.webmanifest|share\/[a-zA-Z0-9_-]+)?$/.test(
            path,
          ))
      if (
        !allowedPath ||
        /^\/api\/fortytwo\/?$/i.test(path) ||
        (site !== undefined && site !== 'same-origin' && !(site === 'none' && !post) && !navigation) ||
        (h.origin !== undefined && h.origin !== origin) ||
        (!post &&
          ((req.method !== 'GET' && !(req.method === 'HEAD' && probeable)) ||
            h['transfer-encoding'] ||
            Number(h['content-length'] || 0))) ||
        (post &&
          (h.origin !== origin ||
            !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'] || '') ||
            h['content-encoding']))
      )
        return errorResponse(res, 403)

      const media = !post && (probeable || /^\/api\/imgn\/gallery\/[a-f0-9-]+\/media\/\d+$/.test(path))
      const range =
        media && /^bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})$/.test(h.range || '') ? h.range : undefined
      const isPreview = post && /^\/api\/chat\/(?:project\/)?[a-f0-9-]+\/preview$/.test(path)
      const isClose = post && path === '/api/chat/preview/close'
      let data,
        body,
        external = false
      if (post) {
        body = await bodyOf(req, 14 * 1024 * 1024)
        try {
          data = JSON.parse(body)
        } catch {
          return errorResponse(res, 403)
        }
        if (isPreview && path.startsWith('/api/chat/project/')) {
          external = data?.embedded !== true
          body = JSON.stringify({ embedded: true })
        }
      }
      const auth = await connectWorker(db, appPort, agent, cancel.signal)
      const reply = await send(
        {
          hostname: loopback,
          port: appPort,
          path: req.url,
          method: req.method,
          agent,
          headers: {
            ...auth,
            ...(range ? { range } : {}),
            ...(post ? { 'content-type': 'application/json' } : {}),
          },
          signal: cancel.signal,
        },
        body,
      )
      requireValid(
        !reply.headers.location &&
          !reply.headers['content-encoding'] &&
          (reply.statusCode < 300 || reply.statusCode >= 400),
      )
      const policy = reply.headers['content-security-policy'] || "default-src 'none'; frame-ancestors 'none'"
      const headers = {
        'Content-Type': reply.headers['content-type'] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Content-Security-Policy': policy.replace(
          'frame-src http://127.0.0.1:*',
          'frame-src ' + frameSources,
        ),
      }
      if (media) {
        for (const name of ['content-length', 'content-range', 'accept-ranges']) {
          if (reply.headers[name]) headers[name] = reply.headers[name]
        }
      }
      if (reply.headers['content-disposition'])
        headers['Content-Disposition'] = reply.headers['content-disposition']
      if (isPreview && reply.statusCode === 200) {
        const pair = preview.rewrite(path, JSON.parse(await bodyOf(reply, 8192)))
        return res.writeHead(200, headers).end(JSON.stringify(external ? { url: pair.original } : pair))
      }
      if (isClose && reply.statusCode === 200) preview.drop(data.id)
      res.writeHead(reply.statusCode, headers)
      res.flushHeaders()
      await pipeline(reply, res)
    } catch {
      errorResponse(res, 502)
    } finally {
      agent.destroy()
    }
  })
}

export function createPairControl({ pairing, origin, token, onStop, pid = process.pid }) {
  requireValid(
    pairing &&
      typeof pairing.issue === 'function' &&
      typeof pairing.expires === 'number' &&
      typeof origin === 'string',
  )
  requireValid(typeof token === 'string' && token.length >= 32 && typeof onStop === 'function')
  return createServer((req, res) => {
    const h = req.headers
    const auth =
      typeof h.authorization === 'string' && h.authorization.startsWith('Bearer ')
        ? h.authorization.slice(7)
        : ''
    const expected = Buffer.from(token)
    const actual = Buffer.from(auth)
    const authed =
      h.host === loopback + ':' + req.socket.localPort &&
      (req.headersDistinct.authorization?.length ?? 0) === 1 &&
      actual.length === expected.length &&
      timingSafeEqual(actual, expected)
    const sendJson = (code, payload) => {
      res.writeHead(code, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(JSON.stringify(payload))
    }
    if (!authed) return sendJson(403, { error: 'Control access denied.' })
    if (req.method !== 'POST') return sendJson(405, { error: 'Method not allowed.' })
    const path = req.url.split('?')[0]
    if (path === '/link') {
      const { token: linkToken, expires } = pairing.issue()
      return sendJson(200, { link: origin + '/auth/connect/' + linkToken, expires })
    }
    if (path === '/status') return sendJson(200, { origin, pid, expires: pairing.expires })
    if (path === '/stop') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end('{"ok":true}', () => onStop())
      return
    }
    sendJson(404, { error: 'Not found.' })
  })
}

function parseArgs(args) {
  const options = {
    host: '',
    port: undefined,
    noQr: false,
    help: false,
    serve: false,
    stop: false,
    status: false,
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--no-qr') options.noQr = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--serve') options.serve = true
    else if (arg === '--stop') options.stop = true
    else if (arg === '--status') options.status = true
    else if (arg === '--new') {
      /* default action */
    } else if (arg === '--host') options.host = args[++i] || ''
    else if (arg.startsWith('--host=')) options.host = arg.slice(7)
    else if (arg === '--port') options.port = Number(args[++i])
    else if (arg.startsWith('--port=')) options.port = Number(arg.slice(7))
    else throw Error('Unknown option ' + arg)
  }
  return options
}

function usage() {
  console.log('Usage: node pair.mjs [--new] [--host <ip>] [--port <n>] [--no-qr]')
  console.log('       node pair.mjs --status | --stop')
  console.log(
    'Starts a background gateway (once) and prints a one-time link plus QR code to open LaserLab from a Mac or phone on the same Wi-Fi.',
  )
}

function statePath(directory) {
  return join(directory, '.data', 'workspace', 'pair.json')
}

function readState(directory) {
  try {
    const data = JSON.parse(readFileSync(statePath(directory), 'utf8'))
    if (
      data &&
      Number.isInteger(data.pid) &&
      Number.isInteger(data.port) &&
      Number.isInteger(data.controlPort) &&
      typeof data.host === 'string' &&
      typeof data.origin === 'string' &&
      typeof data.controlToken === 'string' &&
      Array.isArray(data.previewPorts)
    )
      return data
  } catch {
    /* missing or unreadable */
  }
  return undefined
}

function controlCall(state, path, timeout = 1500) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: loopback,
        port: state.controlPort,
        path,
        method: 'POST',
        agent: false,
        headers: {
          host: loopback + ':' + state.controlPort,
          authorization: 'Bearer ' + state.controlToken,
        },
        signal: AbortSignal.timeout(timeout),
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          let body = {}
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            /* ignore malformed body */
          }
          resolve({ status: res.statusCode, body })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

async function runningState(directory) {
  const state = readState(directory)
  if (!state) return undefined
  try {
    const status = await controlCall(state, '/status', 1000)
    if (status.status === 200) return state
  } catch {
    /* stale state */
  }
  try {
    unlinkSync(statePath(directory))
  } catch {
    /* already gone */
  }
  return undefined
}

async function startDaemon(directory, options) {
  const args = [fileURLToPath(import.meta.url), '--serve']
  if (options.host) args.push('--host', options.host)
  if (options.port !== undefined) args.push('--port', String(options.port))
  const child = spawn(process.execPath, args, {
    cwd: directory,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  })
  let exited = false
  child.once('exit', () => {
    exited = true
  })
  child.unref()
  for (let i = 0; i < 80; i++) {
    await new Promise((done) => setTimeout(done, 150))
    const state = readState(directory)
    if (state) {
      try {
        const status = await controlCall(state, '/status', 1000)
        if (status.status === 200) return state
      } catch {
        /* still starting */
      }
    }
    if (exited) break
  }
  throw Error(
    'LaserLab Pair did not start. Check that LaserLab.cmd is running and ports 4289, 4293-4294 are free.',
  )
}

function printLink(link, expires, noQr, state, startedNew) {
  const minutes = Math.max(1, Math.round((expires - Date.now()) / 60000))
  console.log('\nLaserLab Pair â€” same Wi-Fi only\n')
  console.log('  Open this one-time link on your Mac or phone:\n')
  console.log('    ' + link + '\n')
  if (!noQr) console.log(renderTerminalQr(link) + '\n')
  console.log(
    '  Works once; expires in ' +
      minutes +
      ' minutes. Pairing stays active in the background, so you can close this window.',
  )
  console.log('  Run LaserLab Pair.cmd again for a new link. Stop with: node pair.mjs --stop')
  if (startedNew && process.platform === 'win32') {
    console.log('\n  If another device cannot connect, allow Node.js on Private networks (admin PowerShell):')
    console.log(
      '    New-NetFirewallRule -DisplayName "LaserLab Pair" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ' +
        [state.port, ...state.previewPorts].join(',') +
        ' -Profile Private',
    )
  }
  console.log('')
}

async function serve(directory, options) {
  const appPort = Number(process.env.LASERLAB_PORT || 4288)
  const pairPort = options.port ?? Number(process.env.LASERLAB_PAIR_PORT || defaultPort)
  requireValid(validPort(appPort) && validPort(pairPort))
  requireValid(
    pairPort !== appPort && !previewPorts.includes(pairPort),
    'Choose another --port; ' + pairPort + ' is used by another LaserLab listener.',
  )
  const dbFile = join(directory, '.data', 'workspace', 'lab.sqlite')
  const accessFile = join(directory, '.data', 'workspace', 'access.txt')
  if (!existsSync(dbFile) || !existsSync(accessFile))
    throw Error('Open LaserLab.cmd first so the local workspace is ready.')
  const password = readFileSync(accessFile, 'utf8').trim()
  requireValid(password.length >= 16, 'The workspace access code is missing or too short.')
  const health = await send({
    hostname: loopback,
    port: appPort,
    method: 'GET',
    path: '/health',
    headers: { host: loopback + ':' + appPort },
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined)
  const healthOk =
    health &&
    health.statusCode === 200 &&
    JSON.parse(await bodyOf(health, 4096).catch(() => '{}')).service === 'LaserLab'
  if (!healthOk) throw Error('LaserLab is not running. Open LaserLab.cmd first.')
  const host = options.host || pickLanAddress()
  if (!host || !(ipv4.test(host) || host === 'localhost'))
    throw Error('No local network address found. Connect to Wi-Fi or pass --host <ip>.')
  const origin = 'http://' + host + ':' + pairPort
  const db = new DatabaseSync(dbFile)
  db.exec('PRAGMA busy_timeout=2000')
  db.prepare('SELECT digest FROM launch_tickets LIMIT 1').get()
  const sessions = createSessions(password)
  const pairing = createPairing()
  const preview = createPairPreview({
    origin,
    appPort,
    ports: previewPorts,
    localPorts: previewPorts,
    bindHost: host,
    authorize: (req) => (req.headersDistinct.cookie?.length ?? 1) <= 1 && sessions.verify(req.headers.cookie),
  })
  const server = createPairGateway({ origin, db, appPort, sessions, pairing, preview })
  const controlToken = randomBytes(24).toString('base64url')
  const file = statePath(directory)
  let closing = false
  const control = createPairControl({
    pairing,
    origin,
    token: controlToken,
    onStop: () => void shutdown(0),
  })
  async function shutdown(code = 0, clean = true) {
    if (closing) return
    closing = true
    if (clean) {
      try {
        unlinkSync(file)
      } catch {
        /* already gone */
      }
    }
    try {
      control.closeAllConnections?.()
      control.close()
    } catch {
      /* not listening */
    }
    try {
      server.closeAllConnections()
      await new Promise((done) => server.close(() => done()))
    } catch {
      /* not listening */
    }
    await preview.close().catch(() => {})
    try {
      db.close()
    } catch {
      /* already closed */
    }
    process.exit(code)
  }
  try {
    await preview.start()
    await new Promise((ok, bad) => {
      server.once('error', bad)
      server.listen(pairPort, host, ok)
    })
    await new Promise((ok, bad) => {
      control.once('error', bad)
      control.listen(0, loopback, ok)
    })
    const address = control.address()
    requireValid(address && typeof address !== 'string')
    writeFileSync(
      file,
      JSON.stringify({
        pid: process.pid,
        origin,
        host,
        port: pairPort,
        previewPorts,
        controlPort: address.port,
        controlToken,
        started: Date.now(),
      }),
      { mode: 0o600 },
    )
  } catch (e) {
    await shutdown(1, false)
    throw e
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      void shutdown(0)
    })
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) return usage()
  const directory = fileURLToPath(new URL('.', import.meta.url))
  if (options.serve) return serve(directory, options)
  if (options.stop) {
    const state = await runningState(directory)
    if (!state) {
      console.log('LaserLab Pair is not running.')
      return
    }
    const reply = await controlCall(state, '/stop', 2500).catch(() => undefined)
    try {
      unlinkSync(statePath(directory))
    } catch {
      /* already gone */
    }
    console.log(reply?.status === 200 ? 'LaserLab Pair stopped.' : 'LaserLab Pair is not running.')
    return
  }
  if (options.status) {
    const state = await runningState(directory)
    if (!state) {
      console.log('LaserLab Pair is not running.')
      return
    }
    console.log('LaserLab Pair is running on ' + state.origin + ' (PID ' + state.pid + ').')
    return
  }
  let state = await runningState(directory)
  if (
    state &&
    ((options.host && options.host !== state.host) ||
      (options.port !== undefined && options.port !== state.port))
  )
    throw Error(
      'LaserLab Pair is already running on ' + state.origin + '. Stop it first with: node pair.mjs --stop',
    )
  const startedNew = !state
  if (!state) state = await startDaemon(directory, options)
  const reply = await controlCall(state, '/link', 3000).catch(() => undefined)
  if (!reply || reply.status !== 200 || typeof reply.body.link !== 'string')
    throw Error('LaserLab Pair did not return a link. Try again or run node pair.mjs --stop.')
  printLink(reply.body.link, reply.body.expires, options.noQr, state, startedNew)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(e?.message || 'LaserLab Pair unavailable. Check that LaserLab.cmd is running.')
    process.exitCode = 1
  })
