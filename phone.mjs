// Optional private Windows gateway. Start only alongside the local LaserLab worker.
// Tailscale Serve terminates HTTPS. No secrets, credentials or identity headers
// from the phone ever cross the second hop to the desktop workspace.
import { createServer, request, Agent } from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'

const loopback = '127.0.0.1'
const machineDir = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files'
const systemRoot = process.env.SystemRoot || 'C:\\Windows'
const directory = fileURLToPath(new URL('.', import.meta.url))
const requireValid = (value) => {
  if (!value) throw Error('Invalid phone connection.')
}

export function phoneIdentity(status) {
  const self = status.Self
  const owner = status.User?.[String(self?.UserID)]?.LoginName
  const host = String(self?.DNSName).replace(/\.$/, '').toLowerCase()
  requireValid(status.BackendState === 'Running' && self.UserID && !self.Tags?.length)
  requireValid(typeof owner === 'string' && /^[!-~]{1,254}$/.test(owner) && !owner.includes(','))
  requireValid(/^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.ts\.net$/.test(host))
  return { owner, origin: 'https://' + host + ':9443' }
}

// Only Serve may assert the login header. Authenticate the client half of the
// exact established IPv4 connection. Looking at the listener PID would always
// identify this gateway. Both endpoints have already been checked as loopback.
// A single private helper avoids starting PowerShell for each asset. It accepts
// only a numeric request ID and two ports. The service path and process family
// are pinned on startup, including Tailscale's Windows service child.
const peerProbe = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LaserLabLoopback {
    [DllImport("iphlpapi.dll")]
    private static extern uint GetExtendedTcpTable(byte[] table, ref int bytes, bool sort, int family, int kind, int reserved);
    public static int Owner(int client, int server) {
        int bytes = 0;
        if (GetExtendedTcpTable(null, ref bytes, false, 2, 4, 0) != 122) return 0;
        for (int attempt = 0; attempt < 3 && bytes > 0 && bytes <= 16777216; attempt++) {
            byte[] table = new byte[bytes];
            uint code = GetExtendedTcpTable(table, ref bytes, false, 2, 4, 0);
            if (code == 122) continue;
            if (code != 0 || bytes < 4) return 0;
            int n = BitConverter.ToInt32(table, 0);
            // MIB_TCPROW_OWNER_PID rows have six DWORDs. Ports are in network order.
            if (n < 0 || n > (bytes-4)/24) return 0;
            for (int i = 4; i < 4 + n * 24; i += 24) {
                if (BitConverter.ToInt32(table,i) != 5 ||
                    BitConverter.ToInt32(table,i+4) != 0x0100007f ||
                    BitConverter.ToInt32(table,i+12) != 0x0100007f) continue;
                if ((table[i+8]*256 + table[i+9]) == client &&
                    (table[i+16]*256 + table[i+17]) == server)
                    return BitConverter.ToInt32(table,i+20);
            }
            return 0;
        }
        return 0;
    }
}
"@
$binary = Join-Path $env:ProgramFiles 'Tailscale\tailscaled.exe'
$trusted = @()
$service = Get-CimInstance Win32_Service -Filter "Name='Tailscale'"
if ($service.State -eq 'Running' -and $service.ProcessId -gt 0 -and $service.PathName.Trim('"') -eq $binary) {
  $trusted = @(Get-CimInstance Win32_Process -Filter "Name='tailscaled.exe'" | Where-Object { $_.SessionId -eq 0 -and ($_.ProcessId -eq $service.ProcessId -or $_.ParentProcessId -eq $service.ProcessId) } | ForEach-Object { $_.ProcessId })
}
while ($null -ne ($line = [Console]::ReadLine())) {
  if ($line -notmatch '^([0-9]+) ([0-9]{1,5}) ([0-9]{1,5})$') { break }
  $id = $Matches[1]
  $accepted = 0
  $clientId = 0
  try {
    $clientId = [LaserLabLoopback]::Owner([int]$Matches[2],[int]$Matches[3])
    if ($clientId -gt 0 -and $trusted -contains $clientId) {
      $current = Get-Process -Id $clientId
      if ($current.SessionId -eq 0 -and $current.Name -eq 'tailscaled') { $accepted = 1 }
    }
  } catch {}
  [Console]::WriteLine("$id $clientId $accepted")
}
`

export function createPeerVerifier() {
  requireValid(process.platform === 'win32')
  const child = spawn(
    join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', peerProbe],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        SystemRoot: systemRoot,
        WINDIR: systemRoot,
        ProgramFiles: machineDir,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        PATH: join(systemRoot, 'System32'),
      },
    },
  )
  let next = 0,
    stopped = false
  const pending = new Map()
  const peers = new WeakMap()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    const parts = /^(\d+) (\d+) ([01])$/.exec(line.trim())
    if (parts) pending.get(+parts[1])?.({ pid: +parts[2], allowed: parts[3] === '1' })
  })
  function close() {
    if (stopped) return
    stopped = true
    for (const finish of pending.values()) finish()
    child.stdin.end()
    lines.close()
    if (child.exitCode === null) child.kill()
  }
  child.once('error', close)
  child.once('exit', close)
  child.stdin.once('error', close)
  function lookup(socket) {
    if (
      stopped ||
      socket.destroyed ||
      socket.localAddress !== loopback ||
      socket.remoteAddress !== loopback ||
      !Number.isInteger(socket.localPort) ||
      !Number.isInteger(socket.remotePort)
    )
      return Promise.resolve(undefined)
    if (peers.has(socket)) return peers.get(socket)
    if (pending.size >= 64) return Promise.resolve(undefined)
    const probe = new Promise((done) => {
      const id = ++next
      const timer = setTimeout(() => finish(), 8500)
      function finish(result) {
        clearTimeout(timer)
        pending.delete(id)
        done(socket.destroyed ? undefined : result)
      }
      pending.set(id, finish)
      child.stdin.write(id + ' ' + socket.remotePort + ' ' + socket.localPort + '\n')
    })
    peers.set(socket, probe)
    return probe
  }
  const verifyPeer = async (socket) => (await lookup(socket))?.allowed === true && !socket.destroyed
  return { verifyPeer, lookup, close }
}

export function bodyOf(req, limit) {
  return new Promise((done, fail) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= limit) chunks.push(chunk)
      else fail(Error('Request too large.'))
    })
    req.on('error', fail)
    req.on('end', () => done(Buffer.concat(chunks)))
  })
}

export function send(options, body) {
  return new Promise((resolve, reject) => {
    const req = request(options, resolve)
    req.on('error', reject)
    req.end(body)
  })
}

// Prove that the local worker consumed a fresh, one-use launch ticket in the
// same workspace. Pin that TCP connection. Never replay a request after a
// reconnect, or send the cookie to a process that took over a local port.
export async function connectWorker(db, port, agent, signal) {
  const key = randomBytes(32).toString('hex')
  const hash = createHash('sha256').update(key).digest('hex')
  const remove = db.prepare('DELETE FROM launch_tickets WHERE digest=?')
  db.prepare('INSERT INTO launch_tickets VALUES(?,?)').run(hash, Date.now() + 60000)
  const origin = 'http://' + loopback + ':' + port
  try {
    const reply = await send(
      {
        hostname: loopback,
        port,
        method: 'POST',
        path: '/session',
        agent,
        headers: { origin, 'content-type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      },
      JSON.stringify({ key }),
    )
    const cookie = reply.headers['set-cookie']?.[0].split(';')[0]
    const data = await bodyOf(reply, 4096)
    requireValid(
      reply.statusCode === 200 && /^llNext=[a-f0-9]{64}$/.test(cookie) && JSON.parse(data).ok === true,
    )
    requireValid(remove.run(hash).changes === 0)
    requireValid(reply.headers.connection !== 'close')
    agent.createConnection = (_options, done) => {
      queueMicrotask(() => done(Error('Workspace connection closed.')))
    }
    return { origin, cookie }
  } finally {
    remove.run(hash)
  }
}

function errorResponse(res, code) {
  if (res.headersSent || res.destroyed) return res.destroy()
  res.writeHead(code, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(
    JSON.stringify({
      error: code === 403 ? 'Phone access denied.' : 'LaserLab is unavailable. Check the desktop worker.',
    }),
  )
}

export function createPhoneGateway({ origin, owner, verifyPeer, db, appPort = 4288, preview }) {
  const host = new URL(origin).host
  requireValid(origin === 'https://' + host && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:9443$/.test(host))
  requireValid(
    owner &&
      typeof verifyPeer === 'function' &&
      Number.isInteger(appPort) &&
      appPort >= 1024 &&
      appPort <= 65535,
  )
  const frameSources = (preview?.origins || []).join(' ') || "'none'"
  return createServer(async (req, res) => {
    const cancel = new AbortController()
    res.once('close', () => cancel.abort())
    const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 })
    try {
      const h = req.headers
      const post = req.method === 'POST'
      const site = h['sec-fetch-site']
      const path = req.url.split('?')[0]
      // Only the three bundled speaker tests and local downloads need
      // authenticated HEAD probes. Keep other static assets GET-only.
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
        req.socket.localAddress !== loopback ||
        req.socket.remoteAddress !== loopback ||
        !allowedPath ||
        /^\/api\/fortytwo\/?$/i.test(path) ||
        path.includes('//') ||
        path.includes('..') ||
        path.includes('/./') ||
        ['host', 'origin', 'content-type', 'tailscale-user-login', 'sec-fetch-site'].some(
          (name) => req.headersDistinct[name]?.length > 1,
        ) ||
        h.host !== host ||
        h['tailscale-user-login'] !== owner ||
        h['service-worker'] ||
        (site !== undefined && site !== 'same-origin' && !(site === 'none' && !post) && !navigation) ||
        (h.origin !== undefined && h.origin !== origin) ||
        (!post &&
          ((req.method !== 'GET' && !(req.method === 'HEAD' && probeable)) ||
            h['transfer-encoding'] ||
            Number(h['content-length'] || 0))) ||
        (post &&
          (h.origin !== origin ||
            !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'] || '') ||
            h['content-encoding'])) ||
        !(await verifyPeer(req.socket))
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

async function main() {
  const { createPhonePreview } = await import('./phone-preview.mjs')
  const appPort = Number(process.env.LASERLAB_PORT || 4288)
  const file = join(directory, '.data', 'workspace', 'lab.sqlite')
  requireValid(process.platform === 'win32' && existsSync(file))
  const status = execFileSync(join(machineDir, 'Tailscale', 'tailscale.exe'), ['status', '--json'], {
    env: {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      ProgramData: process.env.ProgramData,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
    },
    windowsHide: true,
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 8 * 1024 * 1024,
  })
  const identity = phoneIdentity(JSON.parse(status))
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=2000')
  db.prepare('SELECT digest FROM launch_tickets LIMIT 1').get()
  const verifier = createPeerVerifier()
  const config = { ...identity, verifyPeer: verifier.verifyPeer, db, appPort }
  const preview = createPhonePreview(config)
  const server = createPhoneGateway({ ...config, preview })
  function close() {
    server.close()
    server.closeAllConnections()
    void preview.close()
    verifier.close()
  }
  try {
    await preview.start()
    await new Promise((ok, bad) => server.once('error', bad).listen(4290, loopback, ok))
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
    console.log('Private phone gateway listening on loopback.')
  } catch (e) {
    close()
    throw e
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(() => {
    console.error('Phone gateway unavailable. Check Tailscale, the local workspace and ports 4290–4292.')
    process.exitCode = 1
  })
