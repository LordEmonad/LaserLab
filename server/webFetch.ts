import { z } from 'zod'

type FetchFormat = 'text' | 'markdown' | 'html'
type Ipv4 = [number, number, number, number]

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 2_147_483_647
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MAX_TEXT_LENGTH = 20_000
const MAX_TITLE_LENGTH = 200
const MAX_ERROR_LENGTH = 300
const MAX_CONTENT_TYPE_LENGTH = 80
const TRUNCATION_SUFFIX = '\n…[truncated]'
const ACCEPT_HEADER =
  'text/html, application/xhtml+xml, text/plain, text/markdown, application/json, application/xml, text/xml;q=0.9, */*;q=0.1'
const USER_AGENT = 'LaserLab/0.2'

const HTML_CONTENT_TYPES = new Set(['text/html', 'application/xhtml+xml'])
const ALLOWED_CONTENT_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/markdown',
  'application/json',
  'text/xml',
  'application/xml',
])

export const webFetchToolDef: {
  type: 'function'
  function: { name: 'webfetch'; description: string; parameters: Record<string, unknown> }
} = {
  type: 'function',
  function: {
    name: 'webfetch',
    description:
      'Fetch a public web page or text resource by http(s) URL and return readable text. Use after web_search to read a promising result. Private or local network addresses are blocked.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 2000, description: 'http(s) URL to fetch' },
        format: {
          type: 'string',
          enum: ['text', 'markdown', 'html'],
          description: 'Output format (default text)',
        },
      },
      required: ['url'],
    },
  },
}

const fetchArgs = z.strictObject({
  url: z.string().trim().min(8).max(2000),
  format: z.enum(['text', 'markdown', 'html']).optional(),
})

function fail(message: string): string {
  return JSON.stringify({ error: message.slice(0, MAX_ERROR_LENGTH) })
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS
  return Math.max(0, Math.min(Math.floor(value), MAX_TIMEOUT_MS))
}

function errorName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  try {
    const name = (error as { name?: unknown }).name
    return typeof name === 'string' ? name : undefined
  } catch {
    return undefined
  }
}

function parseIpv4(value: string): Ipv4 | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value)
  if (!match) return null
  const octets: number[] = []
  for (let i = 1; i <= 4; i++) {
    const octet = Number(match[i])
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    octets.push(octet)
  }
  return [octets[0], octets[1], octets[2], octets[3]]
}

function isBlockedIpv4(ip: Ipv4): boolean {
  const [a, b] = ip
  if (a === 0) return true // 0.0.0.0/8 ("this network", includes 0.0.0.0)
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 10) return true // 10.0.0.0/8 private
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true // 192.168.0.0/16 private
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link local
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 carrier-grade NAT
  return false
}

function parseIpv6(value: string): number[] | null {
  const input = value.toLowerCase()
  if (!input || !/^[0-9a-f:.]+$/.test(input)) return null
  const doubleColon = input.indexOf('::')
  if (doubleColon !== input.lastIndexOf('::')) return null

  const parseSide = (side: string): number[] | null => {
    if (side === '') return []
    const parts = side.split(':')
    const groups: number[] = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (part === '') return null
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null
        const v4 = parseIpv4(part)
        if (!v4) return null
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null
      groups.push(Number.parseInt(part, 16))
    }
    return groups
  }

  if (doubleColon === -1) {
    const groups = parseSide(input)
    return groups && groups.length === 8 ? groups : null
  }
  const left = parseSide(input.slice(0, doubleColon))
  const right = parseSide(input.slice(doubleColon + 2))
  if (!left || !right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function isBlockedIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  if ((g0 & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true // fe80::/10 link local
  const leadingZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  if (leadingZero && g5 === 0 && g6 === 0 && g7 === 0) return true // :: unspecified
  if (leadingZero && g5 === 0 && g6 === 0 && g7 === 1) return true // ::1 loopback
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) forms.
  if (leadingZero && (g5 === 0xffff || g5 === 0)) {
    const mapped: Ipv4 = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]
    return isBlockedIpv4(mapped)
  }
  return false
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal'])
const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal']

function isBlockedHostname(hostname: string): boolean {
  let host = hostname.trim().toLowerCase().replace(/\.+$/, '')
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host) return true
  if (BLOCKED_HOSTNAMES.has(host)) return true
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  if (host.includes(':')) {
    const groups = parseIpv6(host)
    return groups === null ? true : isBlockedIpv6(groups)
  }
  // Conservative guard for numeric IPv4 spellings (decimal, hex) that might bypass dotted-quad checks.
  if (/^\d+$/.test(host) || /^0x[0-9a-f]*$/.test(host)) return true
  const ipv4 = parseIpv4(host)
  if (ipv4 !== null) return isBlockedIpv4(ipv4)
  return false
}

function validateFetchUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, error: 'Invalid URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https URLs are supported.' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'URLs with credentials are not supported.' }
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { ok: false, error: 'Private or local network addresses are blocked.' }
  }
  return { ok: true, url: raw }
}

function normalizeContentType(header: string | null): string {
  if (!header) return ''
  return header.split(';')[0].toLowerCase().trim()
}

function sanitizeContentType(value: string): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CONTENT_TYPE_LENGTH)
  return cleaned || 'unknown'
}

function discardBody(response: Response): void {
  try {
    const body = response.body
    if (body && !body.locked) {
      void body.cancel().catch(() => {})
    }
  } catch {
    // Ignore body cleanup failures.
  }
}

async function readBodyCapped(
  response: Response,
): Promise<{ chunks: Uint8Array[]; total: number; truncated: boolean }> {
  const body = response.body
  if (!body) return { chunks: [], total: 0, truncated: false }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = MAX_BODY_BYTES - total
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining))
          total += remaining
        }
        truncated = true
        try {
          await reader.cancel()
        } catch {
          // Ignore cancel failures after hitting the cap.
        }
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // Ignore release failures.
    }
  }
  return { chunks, total, truncated }
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
}

function codePointToString(code: number, fallback: string): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return fallback
  if (code >= 0xd800 && code <= 0xdfff) return fallback
  try {
    return String.fromCodePoint(code)
  } catch {
    return fallback
  }
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi,
    (match: string, body: string) => {
      const lower = body.toLowerCase()
      if (lower.startsWith('#x')) return codePointToString(Number.parseInt(lower.slice(2), 16), match)
      if (lower.startsWith('#')) return codePointToString(Number.parseInt(lower.slice(1), 10), match)
      return NAMED_ENTITIES[lower] ?? match
    },
  )
}

const COMMENT_PATTERN = /<!--[\s\S]*?-->/g
const SCRIPT_PATTERN = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi
const STYLE_PATTERN = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi
const NOSCRIPT_PATTERN = /<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi
const LINE_BREAK_TAG_PATTERN = /<\/?(?:br|hr)\b[^>]*>/gi
const BLOCK_TAG_PATTERN =
  /<\/?(?:p|div|li|ul|ol|h[1-6]|tr|table|section|article|header|footer|main|aside|blockquote|pre)\b[^>]*>/gi
const TITLE_PATTERN = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i

function stripHiddenHtml(html: string): string {
  return html
    .replace(COMMENT_PATTERN, ' ')
    .replace(SCRIPT_PATTERN, ' ')
    .replace(STYLE_PATTERN, ' ')
    .replace(NOSCRIPT_PATTERN, ' ')
}

function extractTitle(html: string): string | undefined {
  const match = TITLE_PATTERN.exec(stripHiddenHtml(html))
  if (!match) return undefined
  const decoded = decodeEntities(match[1].replace(/<[^>]*>/g, ' '))
  const title = decoded.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH).trim()
  return title || undefined
}

function htmlToText(html: string): string {
  const stripped = stripHiddenHtml(html)
    .replace(/\r\n?/g, '\n')
    .replace(LINE_BREAK_TAG_PATTERN, '\n')
    .replace(BLOCK_TAG_PATTERN, '\n\n')
    .replace(/<[^>]*>/g, '')
  return decodeEntities(stripped)
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function webFetchTool(
  args: unknown,
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<string> {
  try {
    const parsed = fetchArgs.safeParse(args)
    if (!parsed.success) return fail('Invalid arguments.')
    const format: FetchFormat = parsed.data.format ?? 'text'
    const checked = validateFetchUrl(parsed.data.url)
    if (!checked.ok) return fail(checked.error)
    const targetUrl = checked.url

    const timeoutMs = resolveTimeoutMs(opts?.timeoutMs)
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const userSignal = opts?.signal
    const signal = userSignal ? AbortSignal.any([userSignal, timeoutSignal]) : timeoutSignal
    const fetchImpl = opts?.fetchImpl ?? fetch

    const cancelled = () => userSignal?.aborted === true
    const timedOut = () => timeoutSignal.aborted
    const abortMessage = () => (cancelled() ? 'Web fetch was cancelled.' : 'Web fetch timed out.')

    const run = async (): Promise<string> => {
      const classify = (error: unknown): string => {
        if (cancelled()) return 'Web fetch was cancelled.'
        if (timedOut()) return 'Web fetch timed out.'
        const name = errorName(error)
        if (name === 'AbortError') return 'Web fetch was cancelled.'
        if (name === 'TimeoutError') return 'Web fetch timed out.'
        return 'Could not reach this URL.'
      }

      let response: Response
      try {
        response = await fetchImpl(targetUrl, {
          method: 'GET',
          redirect: 'error',
          headers: { Accept: ACCEPT_HEADER, 'User-Agent': USER_AGENT },
          signal,
        })
      } catch (error) {
        return fail(classify(error))
      }

      if (!response.ok) {
        discardBody(response)
        return fail(`Request failed with HTTP ${response.status}.`)
      }

      const contentType = normalizeContentType(response.headers.get('content-type'))
      if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
        discardBody(response)
        return fail(`Unsupported content type: ${sanitizeContentType(contentType)}.`)
      }

      let body: { chunks: Uint8Array[]; total: number; truncated: boolean }
      try {
        body = await readBodyCapped(response)
      } catch (error) {
        return fail(classify(error))
      }

      const rawText = new TextDecoder().decode(concatChunks(body.chunks, body.total))
      let text: string
      let title: string | undefined
      if (HTML_CONTENT_TYPES.has(contentType)) {
        title = extractTitle(rawText)
        text = format === 'html' ? rawText : htmlToText(rawText)
      } else {
        text = rawText
      }

      let truncated = body.truncated
      if (text.length > MAX_TEXT_LENGTH) {
        text = text.slice(0, MAX_TEXT_LENGTH)
        truncated = true
      }
      if (truncated) text += TRUNCATION_SUFFIX

      return JSON.stringify({
        url: targetUrl,
        ...(title !== undefined ? { title } : {}),
        format,
        text,
        truncated,
        bytes: body.total,
      })
    }

    return await new Promise<string>((resolvePromise) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      function onAbort() {
        finish(fail(abortMessage()))
      }
      function onTimeout() {
        finish(fail('Web fetch timed out.'))
      }
      function finish(value: string) {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolvePromise(value)
      }
      if (signal.aborted) {
        finish(fail(abortMessage()))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      // AbortSignal.timeout() uses an unref'd timer, so keep our own referenced timer
      // to guarantee the deadline still fires when nothing else holds the event loop open.
      timer = setTimeout(onTimeout, timeoutMs)
      run().then(finish, () => finish(fail('Could not reach this URL.')))
    })
  } catch {
    return fail('Web fetch failed.')
  }
}
