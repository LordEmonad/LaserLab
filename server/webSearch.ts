import { z } from 'zod'

export type WebSearchProvider = 'tavily' | 'exa' | 'brave'

const PROVIDER_LABELS: Record<WebSearchProvider, string> = {
  tavily: 'Tavily',
  exa: 'Exa',
  brave: 'Brave',
}

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 2_147_483_647
const MAX_RESULTS = 5
const MAX_TITLE_LENGTH = 200
const MAX_URL_LENGTH = 500
const MAX_SNIPPET_LENGTH = 500
const MAX_ERROR_LENGTH = 300
const EXA_TEXT_CHARACTERS = 600

type SnippetField = 'content' | 'text' | 'description'
type SearchResult = { title: string; url: string; snippet: string }
type SearchRequest = { url: string; init: RequestInit }

function fail(message: string): string {
  return JSON.stringify({ error: message.slice(0, MAX_ERROR_LENGTH) })
}

function readEnvValue(source: unknown, name: string): string | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  try {
    const value = (source as Record<string, unknown>)[name]
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed ? trimmed : undefined
  } catch {
    return undefined
  }
}

export function configuredSearchProvider(
  env?: NodeJS.ProcessEnv,
): { provider: WebSearchProvider; key: string } | undefined {
  const source: unknown = env === undefined ? process.env : env
  const tavily = readEnvValue(source, 'TAVILY_API_KEY')
  if (tavily) return { provider: 'tavily', key: tavily }
  const exa = readEnvValue(source, 'EXA_API_KEY')
  if (exa) return { provider: 'exa', key: exa }
  const brave = readEnvValue(source, 'BRAVE_SEARCH_API_KEY') ?? readEnvValue(source, 'BRAVE_API_KEY')
  if (brave) return { provider: 'brave', key: brave }
  return undefined
}

export const webSearchToolDef: {
  type: 'function'
  function: { name: 'web_search'; description: string; parameters: Record<string, unknown> }
} = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for current information and return titles, urls and snippets. Use this when the answer depends on recent events, live data or facts you are unsure about. Returns up to 5 results.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 400, description: 'Search query' },
      },
      required: ['query'],
    },
  },
}

const searchArgs = z.strictObject({
  query: z.string().trim().min(1).max(400),
})

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  nbsp: ' ',
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|#39|nbsp);/gi,
    (_match: string, name: string) => ENTITIES[name.toLowerCase()] ?? '',
  )
}

function sanitizeSnippet(value: unknown): string {
  if (typeof value !== 'string') return ''
  const withoutTags = value.replace(/<[^>]*>/g, ' ')
  return decodeEntities(withoutTags).replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_LENGTH).trim()
}

function sanitizeTitle(value: unknown, url: string, hostname: string): string {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return (raw || hostname || url).slice(0, MAX_TITLE_LENGTH).trim()
}

function normalizeUrl(value: unknown): { url: string; hostname: string } | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  return { url: raw.slice(0, MAX_URL_LENGTH), hostname: parsed.hostname }
}

function normalizeResults(items: unknown[], snippetField: SnippetField): SearchResult[] {
  const results: SearchResult[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (results.length >= MAX_RESULTS) break
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const normalized = normalizeUrl(record.url)
    if (!normalized || seen.has(normalized.url)) continue
    seen.add(normalized.url)
    results.push({
      title: sanitizeTitle(record.title, normalized.url, normalized.hostname),
      url: normalized.url,
      snippet: sanitizeSnippet(record[snippetField]),
    })
  }
  return results
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function extractResults(provider: WebSearchProvider, payload: unknown): unknown[] | null {
  const root = asRecord(payload)
  if (!root) return null
  if (provider === 'brave') {
    const web = asRecord(root.web)
    if (!web) return null
    return Array.isArray(web.results) ? web.results : null
  }
  return Array.isArray(root.results) ? root.results : null
}

function snippetFieldFor(provider: WebSearchProvider): SnippetField {
  if (provider === 'tavily') return 'content'
  if (provider === 'exa') return 'text'
  return 'description'
}

function buildRequest(provider: WebSearchProvider, key: string, query: string): SearchRequest {
  if (provider === 'tavily') {
    return {
      url: 'https://api.tavily.com/search',
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: key,
          query,
          max_results: MAX_RESULTS,
          include_answer: false,
        }),
        redirect: 'error',
      },
    }
  }
  if (provider === 'exa') {
    return {
      url: 'https://api.exa.ai/search',
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({
          query,
          numResults: MAX_RESULTS,
          type: 'auto',
          contents: { text: { maxCharacters: EXA_TEXT_CHARACTERS } },
        }),
        redirect: 'error',
      },
    }
  }
  return {
    url: `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${MAX_RESULTS}`,
    init: {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      redirect: 'error',
    },
  }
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

export async function webSearchTool(
  args: unknown,
  opts?: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<string> {
  try {
    const configured = configuredSearchProvider(opts?.env)
    if (!configured) {
      return fail(
        'No web search provider is configured. Set TAVILY_API_KEY, EXA_API_KEY or BRAVE_API_KEY on the server.',
      )
    }
    const parsed = searchArgs.safeParse(args)
    if (!parsed.success) return fail('Invalid arguments.')

    const query = parsed.data.query
    const { provider, key } = configured
    const label = PROVIDER_LABELS[provider]
    const timeoutMs = resolveTimeoutMs(opts?.timeoutMs)
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const userSignal = opts?.signal
    const signal = userSignal ? AbortSignal.any([userSignal, timeoutSignal]) : timeoutSignal
    const request = buildRequest(provider, key, query)
    const fetchImpl = opts?.fetchImpl ?? fetch

    const cancelled = () => userSignal?.aborted === true
    const timedOut = () => timeoutSignal.aborted
    const abortMessage = () => (cancelled() ? 'Web search was cancelled.' : 'Web search timed out.')

    const run = async (): Promise<string> => {
      let response: Response
      try {
        response = await fetchImpl(request.url, { ...request.init, signal })
      } catch (error) {
        if (cancelled()) return fail('Web search was cancelled.')
        if (timedOut()) return fail('Web search timed out.')
        const name = errorName(error)
        if (name === 'AbortError') return fail('Web search was cancelled.')
        if (name === 'TimeoutError') return fail('Web search timed out.')
        return fail(`Could not reach ${label}. Check the connection.`)
      }
      if (!response.ok) {
        return fail(`${label} returned ${response.status}. Check the API key and quota.`)
      }
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        if (cancelled()) return fail('Web search was cancelled.')
        if (timedOut()) return fail('Web search timed out.')
        return fail(`${label} returned an unexpected response.`)
      }
      const items = extractResults(provider, payload)
      if (!items) return fail(`${label} returned an unexpected response.`)
      return JSON.stringify({
        provider,
        query,
        results: normalizeResults(items, snippetFieldFor(provider)),
      })
    }

    return await new Promise<string>((resolvePromise) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      function onAbort() {
        finish(fail(abortMessage()))
      }
      function onTimeout() {
        finish(fail('Web search timed out.'))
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
      run().then(finish, () => finish(fail(`Could not reach ${label}. Check the connection.`)))
    })
  } catch {
    return fail('Web search failed.')
  }
}
