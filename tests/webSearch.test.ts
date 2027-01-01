import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  configuredSearchProvider,
  webSearchTool,
  webSearchToolDef,
  type WebSearchProvider,
} from '../server/webSearch'

type SearchResponse = {
  provider: WebSearchProvider
  query: string
  results: Array<{ title: string; url: string; snippet: string }>
}

type FetchCall = { url: string; init: RequestInit | undefined }

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}

function parseError(value: string): string {
  const parsed = parseJson<{ error?: unknown }>(value)
  assert.equal(typeof parsed.error, 'string', 'expected an error JSON result, got: ' + value)
  return String(parsed.error)
}

function fakeFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: FetchCall[] = []
  const impl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init })
    return await handler(url, init)
  }
  return { impl, calls }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function header(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name)
}

function bodyRecord(init: RequestInit | undefined): Record<string, unknown> {
  assert.equal(typeof init?.body, 'string')
  return parseJson<Record<string, unknown>>(String(init?.body))
}

function hangUntilAborted(_url: string, init: RequestInit | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal
    if (!signal) return
    const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'))
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

test('webSearchToolDef describes the web_search function tool', () => {
  assert.equal(webSearchToolDef.type, 'function')
  assert.equal(webSearchToolDef.function.name, 'web_search')
  assert.match(webSearchToolDef.function.description.toLowerCase(), /search the web for current information/)
  assert.match(webSearchToolDef.function.description.toLowerCase(), /titles, urls and snippets/)
  const params = webSearchToolDef.function.parameters
  assert.equal(params.type, 'object')
  assert.equal(params.additionalProperties, false)
  assert.deepEqual(params.required, ['query'])
  assert.deepEqual(params.properties, {
    query: { type: 'string', minLength: 1, maxLength: 400, description: 'Search query' },
  })
})

test('configuredSearchProvider picks providers in priority order and trims keys', () => {
  assert.deepEqual(
    configuredSearchProvider({
      TAVILY_API_KEY: '  tavily-key  ',
      EXA_API_KEY: 'exa-key',
      BRAVE_SEARCH_API_KEY: 'brave-search-key',
      BRAVE_API_KEY: 'brave-key',
    }),
    { provider: 'tavily', key: 'tavily-key' },
  )
  assert.deepEqual(
    configuredSearchProvider({ EXA_API_KEY: '  exa-key  ', BRAVE_SEARCH_API_KEY: 'brave-search-key' }),
    { provider: 'exa', key: 'exa-key' },
  )
  assert.deepEqual(
    configuredSearchProvider({
      EXA_API_KEY: '   ',
      BRAVE_SEARCH_API_KEY: '  brave-search-key  ',
      BRAVE_API_KEY: 'brave-key',
    }),
    { provider: 'brave', key: 'brave-search-key' },
  )
  assert.deepEqual(
    configuredSearchProvider({ BRAVE_SEARCH_API_KEY: '   ', BRAVE_API_KEY: '  brave-key  ' }),
    { provider: 'brave', key: 'brave-key' },
  )
  assert.equal(
    configuredSearchProvider({
      TAVILY_API_KEY: '',
      EXA_API_KEY: '  ',
      BRAVE_SEARCH_API_KEY: '',
      BRAVE_API_KEY: ' ',
    }),
    undefined,
  )
  assert.equal(configuredSearchProvider({}), undefined)
})

test('configuredSearchProvider tolerates undefined env and non-string values', () => {
  const nonString = {
    TAVILY_API_KEY: 123,
    EXA_API_KEY: { toString: () => 'exa' },
    BRAVE_SEARCH_API_KEY: null,
    BRAVE_API_KEY: ['brave'],
  } as unknown as NodeJS.ProcessEnv
  assert.equal(configuredSearchProvider(nonString), undefined)

  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error('boom')
      },
    },
  ) as NodeJS.ProcessEnv
  assert.equal(configuredSearchProvider(hostile), undefined)
  assert.equal(configuredSearchProvider(null as unknown as NodeJS.ProcessEnv), undefined)

  const names = ['TAVILY_API_KEY', 'EXA_API_KEY', 'BRAVE_SEARCH_API_KEY', 'BRAVE_API_KEY'] as const
  const saved = new Map<string, string | undefined>()
  for (const name of names) {
    saved.set(name, process.env[name])
    delete process.env[name]
  }
  try {
    assert.equal(configuredSearchProvider(undefined), undefined)
    assert.equal(configuredSearchProvider(), undefined)
    process.env.BRAVE_API_KEY = '  from-process  '
    assert.deepEqual(configuredSearchProvider(undefined), { provider: 'brave', key: 'from-process' })
    process.env.EXA_API_KEY = 'exa-from-process'
    assert.deepEqual(configuredSearchProvider(undefined), { provider: 'exa', key: 'exa-from-process' })
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('web_search reports when no provider is configured', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ results: [] }))
  const raw = await webSearchTool(
    { query: 'anything' },
    {
      env: { TAVILY_API_KEY: '   ', EXA_API_KEY: '', BRAVE_SEARCH_API_KEY: '', BRAVE_API_KEY: '  ' },
      fetchImpl: impl,
    },
  )
  assert.equal(
    parseError(raw),
    'No web search provider is configured. Set TAVILY_API_KEY, EXA_API_KEY or BRAVE_API_KEY on the server.',
  )
  assert.equal(calls.length, 0)
})

test('web_search rejects invalid arguments before calling the provider', async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ results: [] }))
  const env = { TAVILY_API_KEY: 'tvly-key' }
  const badArgs: unknown[] = [
    {},
    { query: '' },
    { query: '   ' },
    { query: 'x'.repeat(401) },
    { query: 'valid', extra: true },
    { query: 42 },
    null,
    undefined,
    'query',
    ['query'],
  ]
  for (const args of badArgs) {
    const raw = await webSearchTool(args, { env, fetchImpl: impl })
    assert.equal(parseError(raw), 'Invalid arguments.', 'args: ' + JSON.stringify(args))
  }
  assert.equal(calls.length, 0)

  const accepted = await webSearchTool({ query: 'x'.repeat(400) }, { env, fetchImpl: impl })
  assert.equal(parseJson<SearchResponse>(accepted).query, 'x'.repeat(400))
  assert.equal(calls.length, 1)
})

test('tavily request sends the key and query, and normalizes results', async () => {
  const { impl, calls } = fakeFetch(() =>
    jsonResponse({
      results: [
        { title: '  First   Result  ', url: 'https://example.com/a', content: '<p>Hello &amp; welcome</p>' },
        { title: '', url: 'https://docs.example.org/guide', content: 'No title here' },
        { title: 'Bad scheme', url: 'ftp://example.com/file', content: 'skip me' },
        { title: 'Bad url', url: 'not a url', content: 'skip me too' },
        { title: 'Duplicate', url: 'https://example.com/a', content: 'duplicate' },
      ],
    }),
  )
  const raw = await webSearchTool(
    { query: '  latest laser news  ' },
    { env: { TAVILY_API_KEY: '  tvly-key-123  ' }, fetchImpl: impl },
  )
  assert.deepEqual(parseJson<SearchResponse>(raw), {
    provider: 'tavily',
    query: 'latest laser news',
    results: [
      { title: 'First Result', url: 'https://example.com/a', snippet: 'Hello & welcome' },
      { title: 'docs.example.org', url: 'https://docs.example.org/guide', snippet: 'No title here' },
    ],
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.tavily.com/search')
  const init = calls[0].init
  assert.equal(init?.method, 'POST')
  assert.equal(init?.redirect, 'error')
  assert.equal(header(init, 'content-type'), 'application/json')
  assert.ok(init?.signal instanceof AbortSignal)
  assert.deepEqual(bodyRecord(init), {
    api_key: 'tvly-key-123',
    query: 'latest laser news',
    max_results: 5,
    include_answer: false,
  })
  assert.ok(!raw.includes('tvly-key-123'), 'api key must not appear in output')
})

test('exa request uses x-api-key and normalizes text snippets', async () => {
  const { impl, calls } = fakeFetch(() =>
    jsonResponse({
      results: [
        {
          title: 'Exa One',
          url: 'https://exa.ai/one',
          text: 'Some   text\n with <b>markup</b> &lt;tag&gt; &amp; more',
        },
        { title: 'Exa Two', url: 'https://exa.ai/two', text: '<em>Plain</em> text' },
      ],
    }),
  )
  const raw = await webSearchTool(
    { query: 'vector databases' },
    { env: { EXA_API_KEY: 'exa-key-1' }, fetchImpl: impl },
  )
  assert.deepEqual(parseJson<SearchResponse>(raw), {
    provider: 'exa',
    query: 'vector databases',
    results: [
      { title: 'Exa One', url: 'https://exa.ai/one', snippet: 'Some text with markup <tag> & more' },
      { title: 'Exa Two', url: 'https://exa.ai/two', snippet: 'Plain text' },
    ],
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.exa.ai/search')
  const init = calls[0].init
  assert.equal(init?.method, 'POST')
  assert.equal(init?.redirect, 'error')
  assert.equal(header(init, 'content-type'), 'application/json')
  assert.equal(header(init, 'x-api-key'), 'exa-key-1')
  assert.ok(init?.signal instanceof AbortSignal)
  assert.deepEqual(bodyRecord(init), {
    query: 'vector databases',
    numResults: 5,
    type: 'auto',
    contents: { text: { maxCharacters: 600 } },
  })
  assert.ok(!raw.includes('exa-key-1'), 'api key must not appear in output')
})

test('brave request encodes the query, sends headers and sanitizes snippets', async () => {
  const query = 'c++ & rust: "search"?'
  const { impl, calls } = fakeFetch(() =>
    jsonResponse({
      web: {
        results: [
          {
            title: 'Brave & Co',
            url: 'https://search.brave.com/result?x=1',
            description:
              '<strong>Fast</strong> &amp; private&nbsp;search &lt;3 &#39;quoted&#39; &quot;yes&quot;',
          },
        ],
      },
    }),
  )
  const raw = await webSearchTool(
    { query },
    { env: { BRAVE_SEARCH_API_KEY: 'brave-key-1' }, fetchImpl: impl },
  )
  assert.deepEqual(parseJson<SearchResponse>(raw), {
    provider: 'brave',
    query,
    results: [
      {
        title: 'Brave & Co',
        url: 'https://search.brave.com/result?x=1',
        snippet: `Fast & private search <3 'quoted' "yes"`,
      },
    ],
  })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].url.includes('q=' + encodeURIComponent(query)))
  assert.ok(calls[0].url.endsWith('&count=5'))
  const url = new URL(calls[0].url)
  assert.equal(url.origin + url.pathname, 'https://api.search.brave.com/res/v1/web/search')
  assert.equal(url.searchParams.get('q'), query)
  assert.equal(url.searchParams.get('count'), '5')
  const init = calls[0].init
  assert.equal(init?.method, 'GET')
  assert.equal(init?.redirect, 'error')
  assert.equal(init?.body, undefined)
  assert.equal(header(init, 'accept'), 'application/json')
  assert.equal(header(init, 'x-subscription-token'), 'brave-key-1')
  assert.ok(init?.signal instanceof AbortSignal)
  assert.ok(!raw.includes('brave-key-1'))
})

test('web_search dedupes urls, caps results at 5 and trims long fields', async () => {
  const longTitle = 'T'.repeat(260)
  const longSnippet = 'S'.repeat(700)
  const longUrl = 'https://example.com/' + 'p'.repeat(600)
  const { impl } = fakeFetch(() =>
    jsonResponse({
      results: [
        { title: longTitle, url: 'https://example.com/1', content: longSnippet },
        { title: 'Long url', url: longUrl, content: 'long' },
        { title: 'One again', url: 'https://example.com/1', content: 'duplicate' },
        { title: 'Three', url: 'http://example.com/3', content: 'three' },
        { title: 'Four', url: 'https://example.com/4', content: 'four' },
        { title: 'Five', url: 'https://example.com/5', content: 'five' },
        { title: 'Six', url: 'https://example.com/6', content: 'six' },
      ],
    }),
  )
  const raw = await webSearchTool(
    { query: 'limits' },
    { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl: impl },
  )
  const parsed = parseJson<SearchResponse>(raw)
  assert.equal(parsed.results.length, 5)
  assert.deepEqual(
    parsed.results.map((result) => result.url),
    [
      'https://example.com/1',
      longUrl.slice(0, 500),
      'http://example.com/3',
      'https://example.com/4',
      'https://example.com/5',
    ],
  )
  assert.equal(parsed.results[0].title.length, 200)
  assert.equal(parsed.results[0].title, 'T'.repeat(200))
  assert.equal(parsed.results[0].snippet.length, 500)
  assert.equal(parsed.results[0].snippet, 'S'.repeat(500))
  assert.equal(parsed.results[1].url.length, 500)
  assert.equal(parsed.results[1].title, 'Long url')
  assert.ok(!raw.includes('example.com/6'))
})

test('non-2xx provider responses report the status without leaking keys or bodies', async () => {
  const cases: Array<{ env: NodeJS.ProcessEnv; key: string; status: number; label: string }> = [
    { env: { TAVILY_API_KEY: 'tvly-secret-key' }, key: 'tvly-secret-key', status: 401, label: 'Tavily' },
    { env: { EXA_API_KEY: 'exa-secret-key' }, key: 'exa-secret-key', status: 429, label: 'Exa' },
    { env: { BRAVE_API_KEY: 'brave-secret-key' }, key: 'brave-secret-key', status: 500, label: 'Brave' },
  ]
  for (const item of cases) {
    const { impl, calls } = fakeFetch(
      () => new Response('raw upstream failure mentioning ' + item.key, { status: item.status }),
    )
    const raw = await webSearchTool({ query: 'status check' }, { env: item.env, fetchImpl: impl })
    assert.equal(calls.length, 1)
    const message = parseError(raw)
    assert.equal(message, `${item.label} returned ${item.status}. Check the API key and quota.`)
    assert.ok(message.length <= 300)
    assert.ok(!raw.includes(item.key), 'api key leaked for ' + item.label)
    assert.ok(!raw.includes('raw upstream failure'), 'raw response body leaked for ' + item.label)
  }
})

test('malformed provider responses and network failures return safe errors', async () => {
  const env = { TAVILY_API_KEY: 'tvly-key' }

  const badJson = fakeFetch(() => new Response('definitely not json tvly-key', { status: 200 }))
  const badJsonRaw = await webSearchTool({ query: 'x' }, { env, fetchImpl: badJson.impl })
  assert.equal(parseError(badJsonRaw), 'Tavily returned an unexpected response.')
  assert.ok(!badJsonRaw.includes('tvly-key'))
  assert.ok(!badJsonRaw.includes('definitely not json'))

  const wrongShape = fakeFetch(() => jsonResponse({ results: 'nope' }))
  assert.equal(
    parseError(await webSearchTool({ query: 'x' }, { env, fetchImpl: wrongShape.impl })),
    'Tavily returned an unexpected response.',
  )

  const emptyPayload = fakeFetch(() => jsonResponse(null))
  assert.equal(
    parseError(await webSearchTool({ query: 'x' }, { env, fetchImpl: emptyPayload.impl })),
    'Tavily returned an unexpected response.',
  )

  const braveWrongShape = fakeFetch(() => jsonResponse({ web: { results: {} } }))
  assert.equal(
    parseError(
      await webSearchTool(
        { query: 'x' },
        { env: { BRAVE_API_KEY: 'brave-key' }, fetchImpl: braveWrongShape.impl },
      ),
    ),
    'Brave returned an unexpected response.',
  )

  const network = fakeFetch(() => {
    throw new TypeError('fetch failed for tvly-key')
  })
  const networkRaw = await webSearchTool({ query: 'x' }, { env, fetchImpl: network.impl })
  assert.equal(parseError(networkRaw), 'Could not reach Tavily. Check the connection.')
  assert.ok(!networkRaw.includes('tvly-key'))
  assert.ok(!networkRaw.includes('fetch failed'))

  const exaNetwork = fakeFetch(() => Promise.reject(new Error('socket hang up')))
  assert.equal(
    parseError(
      await webSearchTool({ query: 'x' }, { env: { EXA_API_KEY: 'exa-key' }, fetchImpl: exaNetwork.impl }),
    ),
    'Could not reach Exa. Check the connection.',
  )
})

test('web_search times out when the provider hangs', { timeout: 5000 }, async () => {
  const { impl, calls } = fakeFetch(hangUntilAborted)
  const started = Date.now()
  const raw = await webSearchTool(
    { query: 'slow query' },
    { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl: impl, timeoutMs: 50 },
  )
  const elapsed = Date.now() - started
  assert.equal(parseError(raw), 'Web search timed out.')
  assert.equal(calls.length, 1)
  assert.ok(calls[0].init?.signal instanceof AbortSignal)
  assert.ok(elapsed < 2000, 'timeout took too long: ' + elapsed + 'ms')

  const ignoring = fakeFetch(() => new Promise<Response>(() => {}))
  const ignoredRaw = await webSearchTool(
    { query: 'ignores signal' },
    { env: { TAVILY_API_KEY: 'tvly-key' }, fetchImpl: ignoring.impl, timeoutMs: 30 },
  )
  assert.equal(parseError(ignoredRaw), 'Web search timed out.')
})

test('web_search reports cancellation when the signal aborts', { timeout: 5000 }, async () => {
  const env = { TAVILY_API_KEY: 'tvly-key' }

  const pre = new AbortController()
  pre.abort()
  const preFetch = fakeFetch(hangUntilAborted)
  const preRaw = await webSearchTool(
    { query: 'already cancelled' },
    { env, fetchImpl: preFetch.impl, signal: pre.signal },
  )
  assert.equal(parseError(preRaw), 'Web search was cancelled.')
  assert.equal(preFetch.calls.length, 0)

  const controller = new AbortController()
  const { impl, calls } = fakeFetch(hangUntilAborted)
  const timer = setTimeout(() => controller.abort(), 25)
  const started = Date.now()
  try {
    const raw = await webSearchTool(
      { query: 'cancel me' },
      { env, fetchImpl: impl, signal: controller.signal, timeoutMs: 5000 },
    )
    const elapsed = Date.now() - started
    assert.equal(parseError(raw), 'Web search was cancelled.')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].init?.signal?.aborted, true)
    assert.ok(elapsed < 2000, 'abort took too long: ' + elapsed + 'ms')
  } finally {
    clearTimeout(timer)
  }
})
