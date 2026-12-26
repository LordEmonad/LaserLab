import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import type { BrowserContext, Route } from 'playwright'
import { redact as redactSecrets } from './modelPrivacy.ts'
import { hasProviderSecret } from './providerPrivacy.ts'

export type Transfer = { path: string; type: string; status: number; bytes: number }
type Origin = { url: URL; address: string; local: boolean }

export function isPublicAddress(address: string) {
  if (!ipaddr.isValid(address)) return false
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast') return false
  if (ip.kind() === 'ipv6') {
    // Accept only global unicast, excluding protocol assignments and documentation.
    return (
      ip.match(ipaddr.parse('2000::'), 3) &&
      !ip.match(ipaddr.parse('2001::'), 23) &&
      !ip.match(ipaddr.parse('3fff::'), 20)
    )
  }
  return address !== '168.63.129.16' // Azure's virtual platform address
}

export async function pinOrigin(raw: string, local: boolean): Promise<Origin> {
  const url = new URL(raw)
  const { protocol, port, hostname } = url
  if (url.username || url.password || url.search || url.hash || raw.length > 2048 || hasProviderSecret(raw))
    throw new Error('Use a clean entry URL without credentials, query, or fragment.')
  if (local) {
    if (protocol !== 'http:' || hostname !== '127.0.0.1' || Number(port) < 1024)
      throw new Error('Only the local snapshot server can be audited in local mode.')
    return { url, address: hostname, local }
  }
  if (
    protocol !== 'https:' ||
    port ||
    isIP(hostname) ||
    hostname.length > 253 ||
    !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(hostname) ||
    /\.(localhost|local|internal|lan|home|test|invalid|onion)$/.test(hostname)
  )
    throw new Error('Use a public HTTPS hostname on the standard port.')
  const records = await lookup(hostname, { all: true, order: 'ipv4first' }).catch(() => [])
  if (!records.length || records.some((row) => !isPublicAddress(row.address)))
    throw new Error('Target did not resolve exclusively to public addresses.')
  return { url, address: records[0].address, local }
}

// Audit text is untrusted. Strip URLs with query parameters, credential-like
// strings and controls before exposing summaries. Keep raw page logs out of DB.
export function redact(value: string) {
  if (hasProviderSecret(value)) return '[redacted]'
  return redactSecrets(value.slice(0, 1500), process.env.FORTYTWO_API_KEY ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\bhttps?:\/\/[^/\s]*@/gi, '[credentials]/')
    .replace(/\?[^\s]*/g, '?…')
    .replace(
      /(?:\b(?:user(?:name)?|bearer|session|authorization|secret|password|passwd|pwd|(?:api[_-]?)?key|token|cookie)\b["'\s:=]+).*$/i,
      '[redacted]',
    )
    .replace(/[\w+/=-]{28,}/g, '[redacted]')
    .replace(/[\w.-]+@[\w.-]+\.\w+/g, '[email]')
    .slice(0, 260)
}

const MiB = 1024 * 1024
const allowedHeaders = [
  'content-type',
  'content-security-policy',
  'content-language',
  'x-content-type-options',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'permissions-policy',
  'referrer-policy',
  'accept-ranges',
  'content-range',
  'x-frame-options',
]

// Do not use route.continue or route.fetch. Every HTTP request is re-created
// here from an allowlist. DNS is pinned even for subresources. Browser-native
// connections hit an offline proxy, including those missed by interception.
export async function restrictNetwork(
  ctx: BrowserContext,
  target: Origin,
  max: number,
  signal: AbortSignal,
  stop: (reason: string) => void,
  allowSameOriginNavigation = false,
) {
  const records: Transfer[] = []
  // The snapshot host caps concurrent connections. Queue large audio banks
  // locally instead of opening one socket per asset and dropping the overflow.
  const localPool = target.local
    ? new http.Agent({ keepAlive: true, maxSockets: 12, maxFreeSockets: 4 })
    : false
  if (localPool) ctx.once('close', () => localPool.destroy())
  let requests = 0,
    received = 0,
    blocked = 0

  async function handle(route: Route) {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    if (signal.aborted) return route.abort()
    if (++requests > max) {
      stop('Request limit exceeded.')
      return route.abort()
    }
    if (
      url.origin !== target.url.origin ||
      url.protocol !== target.url.protocol ||
      url.username ||
      url.password ||
      !['GET', 'HEAD'].includes(method) ||
      url.href.length > 4096 ||
      hasProviderSecret(url.href) ||
      (!allowSameOriginNavigation && req.isNavigationRequest() && url.href !== target.url.href)
    ) {
      blocked++
      return route.abort('blockedbyclient')
    }
    const entry: Transfer = { path: redact(url.pathname), type: req.resourceType(), status: 0, bytes: 0 }
    records.push(entry)
    const headers: Record<string, string> = {
      host: target.url.host,
      'accept-encoding': 'identity',
      'user-agent': req.headers()['user-agent'] || 'LaserLab/1',
      accept: req.headers().accept || '*/*',
    }
    const range = req.headers().range?.match(/^bytes=(\d{1,12})-(\d{0,12})$/)
    if (range) {
      const first = Number(range[1])
      const end = Math.min(first + 2 * MiB - 1, Number(range[2] || Infinity))
      headers.range = 'bytes=' + first + '-' + end
    }
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = (target.local ? http : https).request(
        {
          hostname: target.address,
          port: Number(target.url.port) || 443,
          servername: target.url.hostname,
          rejectUnauthorized: true,
          path: url.pathname + url.search,
          headers,
          method,
          agent: localPool,
          signal,
          timeout: 12000,
        },
        resolve,
      )
      request.on('error', reject)
      request.on('timeout', () => request.destroy(new Error('Request timeout')))
      request.end()
    })
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400) {
      response.destroy()
      blocked++
      return route.abort('blockedbyclient')
    }
    // Reject unexpected compression. Never buffer or inflate unbounded responses.
    if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
      response.destroy()
      return route.abort()
    }
    const chunks: Buffer[] = []
    for await (const chunk of response) {
      entry.bytes += chunk.length
      received += chunk.length
      if (entry.bytes > 48 * MiB || received > 256 * MiB) {
        stop('Response byte limit exceeded.')
        return route.abort()
      }
      chunks.push(chunk)
    }
    const responseHeaders: Record<string, string> = {}
    for (const key of allowedHeaders) {
      const value = response.headers[key]
      if (typeof value === 'string') responseHeaders[key] = value
    }
    entry.status = status
    await route.fulfill({ status, headers: responseHeaders, body: Buffer.concat(chunks) })
  }
  await ctx.route('**/*', async (route) => {
    try {
      await handle(route)
    } catch {
      await route.abort().catch(() => {})
    }
  })
  await ctx.routeWebSocket('**/*', (socket) => {
    blocked++
    void socket.close().catch(() => {})
  })
  return { records, blocked: () => blocked }
}
