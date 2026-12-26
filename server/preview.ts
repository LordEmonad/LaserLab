import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { parse } from 'parse5'
import { ModelError } from './modelStream'

type Snapshot = Map<string, Buffer>
const types: Record<string, string> = {
  json: 'application/json',
  svg: 'image/svg+xml',
  webmanifest: 'application/manifest+json',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript',
  cjs: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  ico: 'image/vnd.microsoft.icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  webm: 'video/webm',
  mp4: 'video/mp4',
}

const bridge = readFileSync(new URL('./previewCapture.js', import.meta.url))
const renderer = readFileSync(createRequire(import.meta.url).resolve('html2canvas/dist/html2canvas.min.js'))

// Insert the bridge before project scripts, preserving the original document mode
// and markup. This modifies the in-memory response only, never a draft or file.
function instrument(body: Buffer, src: string, origin: string) {
  const html = body.toString('utf8')
  const doc = parse(html, { sourceCodeLocationInfo: true })
  const element = doc.childNodes.find((n) => n.nodeName === 'html')
  const head =
    element && 'childNodes' in element ? element.childNodes.find((n) => n.nodeName === 'head') : null
  const position =
    (head && 'tagName' in head && head.sourceCodeLocation?.startTag?.endOffset) ||
    (element && 'tagName' in element && element.sourceCodeLocation?.startTag?.endOffset) ||
    doc.childNodes.find((n) => n.nodeName === '#documentType')?.sourceCodeLocation?.endOffset ||
    (html.startsWith('\uFEFF') ? 1 : 0)
  const tag = '<script src="' + src + '" data-parent="' + origin + '"></script>'
  return Buffer.from(html.slice(0, position) + tag + html.slice(position))
}

async function expose(items: Snapshot, parent: string | undefined, cleanup: (() => void)[]) {
  const prefix = '/' + randomUUID() + '/'
  const script = randomUUID() + '.js'
  const policy = [
    'sandbox allow-scripts allow-same-origin allow-pointer-lock',
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    'frame-ancestors ' + (parent ?? "'none'"),
    "script-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
  ].join('; ')
  const server = createServer((req, res) => {
    if (
      req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
      req.method !== 'GET' ||
      req.headers['service-worker'] ||
      !req.url?.startsWith(prefix)
    ) {
      res.writeHead(404).end()
      return
    }
    let file = ''
    try {
      file = decodeURIComponent(req.url.slice(prefix.length).split('?')[0]) || 'index.html'
    } catch {}
    let body = items.get(file)
    if (parent) {
      if (file === script) body = bridge
      else if (file === script + '.canvas.js') body = renderer
      else if (body && /\.html?$/i.test(file)) {
        try {
          body = instrument(body, prefix + script, parent)
        } catch {
          res.writeHead(422).end('This page could not be prepared for preview.')
          return
        }
      }
    }
    if (!body) {
      res.writeHead(404).end()
      return
    }
    res
      .writeHead(200, {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-DNS-Prefetch-Control': 'off',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Content-Security-Policy': policy,
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=()',
        'Content-Type': types[file.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream',
      })
      .end(body)
  })
  await new Promise<void>((ok, bad) => server.once('error', bad).listen(0, '127.0.0.1', ok))
  cleanup.push(() => {
    server.close()
    server.closeAllConnections()
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') throw new ModelError('Could not open preview.')
  return 'http://127.0.0.1:' + address.port + prefix
}

// Original and draft share a short-lived lease, never an origin or storage.
const sessions = new Map<string, () => void>()
let starting = 0
export function closePreview(id: string) {
  const close = sessions.get(id)
  if (!close) return false
  sessions.delete(id)
  close()
  return true
}

export async function openPreview(
  snapshot: () => Promise<{ original: Snapshot; draft?: Snapshot }>,
  port?: number,
) {
  if (sessions.size + starting >= 4)
    throw new ModelError('Four previews are open. Close one or wait for it to expire.')
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    throw new ModelError('Invalid preview parent.')
  starting++
  const cleanup: (() => void)[] = []
  const close = () => cleanup.forEach((fn) => fn())
  try {
    const parent = port ? 'http://127.0.0.1:' + port : undefined
    const pair = await snapshot()
    const id = randomUUID()
    const original = await expose(pair.original, parent, cleanup)
    const draft = pair.draft && (await expose(pair.draft, parent, cleanup))
    const timer = setTimeout(() => closePreview(id), 15 * 60 * 1000).unref()
    cleanup.push(() => clearTimeout(timer))
    sessions.set(id, close)
    return { id, original, draft }
  } catch (error) {
    close()
    throw error
  } finally {
    starting--
  }
}
