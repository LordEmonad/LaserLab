import assert from 'node:assert/strict'
import { test } from 'node:test'
import { webFetchTool, webFetchToolDef } from '../server/webFetch'

type FetchResult = {
  url: string
  title?: string
  format: 'text' | 'markdown' | 'html'
  text: string
  truncated: boolean
  bytes: number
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

function parseResult(value: string): FetchResult {
  const parsed = parseJson<FetchResult & { error?: unknown }>(value)
  assert.equal(parsed.error, undefined, 'expected a success JSON result, got: ' + value)
  return parsed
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

function textResponse(body: string, contentType = 'text/plain; charset=utf-8', status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': contentType } })
}

function header(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name)
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length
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

const SUFFIX = '\n…[truncated]'

test('webFetchToolDef describes the webfetch function tool', () => {
  assert.equal(webFetchToolDef.type, 'function')
  assert.equal(webFetchToolDef.function.name, 'webfetch')
  const description = webFetchToolDef.function.description.toLowerCase()
  assert.match(description, /fetch a public web page or text resource/)
  assert.match(description, /web_search/)
  assert.match(description, /private or local network addresses are blocked/)
  const params = webFetchToolDef.function.parameters
  assert.equal(params.type, 'object')
  assert.equal(params.additionalProperties, false)
  assert.deepEqual(params.required, ['url'])
  assert.deepEqual(params.properties, {
    url: { type: 'string', minLength: 8, maxLength: 2000, description: 'http(s) URL to fetch' },
    format: {
      type: 'string',
      enum: ['text', 'markdown', 'html'],
      description: 'Output format (default text)',
    },
  })
})

test('webfetch rejects invalid arguments before calling fetch', async () => {
  const { impl, calls } = fakeFetch(() => textResponse('ok'))
  const badArgs: unknown[] = [
    {},
    { url: '' },
    { url: '   ' },
    { url: 'short' },
    { url: 'http://' },
    { url: 'x'.repeat(2001) },
    { url: 'https://example.com/', format: 'pdf' },
    { url: 'https://example.com/', format: 'text', extra: true },
    { url: 'https://example.com/', format: 1 },
    { url: 42 },
    { url: null },
    null,
    undefined,
    'https://example.com/',
    ['https://example.com/'],
  ]
  for (const args of badArgs) {
    const raw = await webFetchTool(args, { fetchImpl: impl })
    assert.equal(parseError(raw), 'Invalid arguments.', 'args: ' + JSON.stringify(args))
  }
  assert.equal(calls.length, 0)

  const accepted = await webFetchTool({ url: '  https://example.com/trimmed  ' }, { fetchImpl: impl })
  assert.deepEqual(parseResult(accepted), {
    url: 'https://example.com/trimmed',
    format: 'text',
    text: 'ok',
    truncated: false,
    bytes: 2,
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://example.com/trimmed')
})

test('webfetch blocks private and local targets without calling fetch', async () => {
  const blockedNetworkUrls = [
    'http://localhost:8080/x',
    'http://localhost/',
    'http://api.localhost/',
    'http://localhost./',
    'http://127.0.0.1/',
    'http://127.255.255.254/',
    'http://10.0.0.5/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.10/',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://printer.local/',
    'http://metadata.google.internal/',
    'http://service.internal/',
    'http://100.64.0.1/',
    'http://100.127.255.255/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://127.1/',
  ]
  const otherBlockedUrls: Array<[string, string]> = [
    ['http://' + 'user:pass@example.com/', 'URLs with credentials are not supported.'],
    ['http://user@example.com/', 'URLs with credentials are not supported.'],
    ['ftp://example.com/', 'Only http and https URLs are supported.'],
    ['file:///C:/x', 'Only http and https URLs are supported.'],
    ['javascript:alert(1)', 'Only http and https URLs are supported.'],
  ]
  const { impl, calls } = fakeFetch(() => textResponse('should not be fetched'))
  for (const url of blockedNetworkUrls) {
    const raw = await webFetchTool({ url }, { fetchImpl: impl })
    const message = parseError(raw)
    assert.equal(message, 'Private or local network addresses are blocked.', 'url: ' + url)
    assert.ok(message.length <= 300)
  }
  for (const [url, message] of otherBlockedUrls) {
    const raw = await webFetchTool({ url }, { fetchImpl: impl })
    assert.equal(parseError(raw), message, 'url: ' + url)
  }
  assert.equal(calls.length, 0)
})

test('webfetch fetches allowed public URLs with the expected request options', async () => {
  const allowedUrls = [
    'https://example.com/page',
    'http://example.com/page',
    'http://172.32.0.1/',
    'http://100.128.0.1/',
    'http://192.169.0.1/',
    'http://8.8.8.8/',
    'http://[2606:4700:4700::1111]/',
    'http://[::ffff:8.8.8.8]/',
    'https://example.com:8443/path?q=1#frag',
  ]
  for (const url of allowedUrls) {
    const { impl, calls } = fakeFetch(() => textResponse('ok'))
    const raw = await webFetchTool({ url }, { fetchImpl: impl })
    const parsed = parseResult(raw)
    assert.deepEqual(parsed, { url, format: 'text', text: 'ok', truncated: false, bytes: 2 }, 'url: ' + url)
    assert.equal('title' in parsed, false)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, url)
    const init = calls[0].init
    assert.equal(init?.method, 'GET')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.body, undefined)
    assert.equal(
      header(init, 'accept'),
      'text/html, application/xhtml+xml, text/plain, text/markdown, application/json, application/xml, text/xml;q=0.9, */*;q=0.1',
    )
    assert.equal(header(init, 'user-agent'), 'LaserLab/0.2')
    assert.ok(init?.signal instanceof AbortSignal)
  }
})

test('webfetch converts HTML to readable text with title, entities and block newlines', async () => {
  const html =
    '<html><head><title>  Test &amp; Title </title><style>body{color:red}</style><script>alert(1)</script></head><body><!-- hidden --><h1>Heading</h1><p>Hello &amp; welcome&nbsp;friend.</p><p>Line one<br>Line two</p></body></html>'
  const { impl, calls } = fakeFetch(() => textResponse(html, 'text/html; charset=utf-8'))
  const raw = await webFetchTool({ url: 'https://example.com/article' }, { fetchImpl: impl })
  assert.deepEqual(parseResult(raw), {
    url: 'https://example.com/article',
    title: 'Test & Title',
    format: 'text',
    text: 'Test & Title\n\nHeading\n\nHello & welcome friend.\n\nLine one\nLine two',
    truncated: false,
    bytes: byteLength(html),
  })
  assert.equal(calls.length, 1)
})

test('webfetch strips hidden markup from a full page and keeps numeric entities', async () => {
  const html = [
    '<!doctype html>',
    '<html>',
    '<head>',
    '  <title>  Laser &amp; Optics&nbsp;Guide  </title>',
    '  <style>.hidden { display: none; }</style>',
    '  <script type="text/javascript">const secret = "<p>do not show</p>"</script>',
    '</head>',
    '<body>',
    '  <!-- comment to hide -->',
    '  <h1>Hello&nbsp;World</h1>',
    '  <p>First   paragraph &amp; more &lt;stuff&gt; &#39;quoted&#39; &#x27;hex&#x27;.</p>',
    '  <noscript>Enable JavaScript</noscript>',
    '  <div>Second line<br>after break</div>',
    '  <ul>',
    '    <li>One</li>',
    '    <li>Two</li>',
    '  </ul>',
    '</body>',
    '</html>',
  ].join('\n')
  const { impl, calls } = fakeFetch(() => textResponse(html, 'application/xhtml+xml; charset=utf-8'))
  const raw = await webFetchTool({ url: 'https://example.com/full' }, { fetchImpl: impl })
  const parsed = parseResult(raw)
  assert.equal(calls.length, 1)
  assert.equal(parsed.title, 'Laser & Optics Guide')
  assert.equal(parsed.format, 'text')
  assert.equal(parsed.truncated, false)
  assert.equal(parsed.bytes, byteLength(html))
  assert.ok(parsed.text.includes('Hello World'))
  assert.ok(parsed.text.includes("First paragraph & more <stuff> 'quoted' 'hex'."))
  assert.ok(parsed.text.includes('Second line\nafter break'))
  assert.match(parsed.text, /One\s+Two/)
  assert.ok(!parsed.text.includes('do not show'))
  assert.ok(!parsed.text.includes('display: none'))
  assert.ok(!parsed.text.includes('comment to hide'))
  assert.ok(!parsed.text.includes('Enable JavaScript'))
  assert.ok(!parsed.text.includes('alert(1)'))
  assert.ok(!parsed.text.includes('<h1>'))
  assert.ok(!parsed.text.includes('<p>'))
  assert.ok(!/\n{3,}/.test(parsed.text))
  assert.ok(!/ {2,}/.test(parsed.text))
  assert.equal(parsed.text, parsed.text.trim())
})

test('webfetch markdown format uses the same readable extraction', async () => {
  const html =
    '<html><head><title>Doc</title></head><body><h1>Title</h1><p>Some <b>bold</b> text &amp; more.</p><script>hidden()</script></body></html>'
  const { impl, calls } = fakeFetch(() => textResponse(html, 'text/html'))
  const textResult = parseResult(await webFetchTool({ url: 'https://example.com/doc' }, { fetchImpl: impl }))
  const markdownResult = parseResult(
    await webFetchTool({ url: 'https://example.com/doc', format: 'markdown' }, { fetchImpl: impl }),
  )
  assert.equal(calls.length, 2)
  assert.equal(textResult.format, 'text')
  assert.equal(markdownResult.format, 'markdown')
  assert.equal(markdownResult.title, 'Doc')
  assert.equal(markdownResult.text, textResult.text)
  assert.equal(markdownResult.text, 'Doc\n\nTitle\n\nSome bold text & more.')
  assert.ok(!markdownResult.text.includes('<'))
  assert.ok(!markdownResult.text.includes('hidden()'))
})

test('webfetch html format returns the raw body with tags intact', async () => {
  const html =
    '<!doctype html><html><head><title>Raw &amp; Ready</title><script>keep()</script></head><body><p>Hello &amp; welcome</p></body></html>'
  const { impl, calls } = fakeFetch(() => textResponse(html, 'text/html'))
  const raw = await webFetchTool({ url: 'https://example.com/raw', format: 'html' }, { fetchImpl: impl })
  assert.deepEqual(parseResult(raw), {
    url: 'https://example.com/raw',
    title: 'Raw & Ready',
    format: 'html',
    text: html,
    truncated: false,
    bytes: byteLength(html),
  })
  assert.equal(calls.length, 1)
})

test('webfetch truncates long titles and omits missing titles', async () => {
  const longTitle = 'T'.repeat(260)
  const longTitleHtml = '<html><head><title>' + longTitle + '</title></head><body><p>Body</p></body></html>'
  const withTitle = fakeFetch(() => textResponse(longTitleHtml, 'text/html'))
  const longResult = parseResult(
    await webFetchTool({ url: 'https://example.com/long-title' }, { fetchImpl: withTitle.impl }),
  )
  assert.equal(longResult.title, 'T'.repeat(200))
  assert.equal(longResult.text, longTitle + '\n\nBody')

  const noTitleHtml = '<html><body><p>No title here</p></body></html>'
  const withoutTitle = fakeFetch(() => textResponse(noTitleHtml, 'text/html'))
  const noTitleResult = parseResult(
    await webFetchTool({ url: 'https://example.com/no-title' }, { fetchImpl: withoutTitle.impl }),
  )
  assert.equal('title' in noTitleResult, false)
  assert.equal(noTitleResult.text, 'No title here')

  const messyTitleHtml =
    '<html><head><title>\n  Multi\n  Line &amp;  Title \n</title></head><body><p>x</p></body></html>'
  const messy = fakeFetch(() => textResponse(messyTitleHtml, 'text/html'))
  const messyResult = parseResult(
    await webFetchTool({ url: 'https://example.com/messy-title' }, { fetchImpl: messy.impl }),
  )
  assert.equal(messyResult.title, 'Multi Line & Title')
})

test('webfetch returns plain text and JSON bodies as-is', async () => {
  const plain = '  Line one\n\tLine two\r\nUnicode: café — 激光  \n'
  const plainFetch = fakeFetch(() => textResponse(plain, 'text/plain; charset=utf-8'))
  const plainRaw = await webFetchTool(
    { url: 'https://example.com/plain.txt' },
    { fetchImpl: plainFetch.impl },
  )
  assert.deepEqual(parseResult(plainRaw), {
    url: 'https://example.com/plain.txt',
    format: 'text',
    text: plain,
    truncated: false,
    bytes: byteLength(plain),
  })

  const json = '{\n  "name": "laser",\n  "tags": ["a", "b"]\n}'
  const jsonFetch = fakeFetch(() => textResponse(json, 'application/json; charset=utf-8'))
  const jsonParsed = parseResult(
    await webFetchTool({ url: 'https://example.com/data.json' }, { fetchImpl: jsonFetch.impl }),
  )
  assert.equal(jsonParsed.format, 'text')
  assert.equal(jsonParsed.text, json)
  assert.equal(jsonParsed.bytes, byteLength(json))
  assert.equal(jsonParsed.truncated, false)
  assert.equal('title' in jsonParsed, false)

  const otherTypes: Array<[string, string, string]> = [
    ['text/markdown; charset=utf-8', '# Heading\n\nBody', '# Heading\n\nBody'],
    ['text/xml', '<root><item>1</item></root>', '<root><item>1</item></root>'],
    ['application/xml; charset=utf-8', '<root>xml</root>', '<root>xml</root>'],
    ['application/xhtml+xml', '<p>xhtml</p>', 'xhtml'],
  ]
  for (const [contentType, body, expected] of otherTypes) {
    const okFetch = fakeFetch(() => textResponse(body, contentType))
    const parsed = parseResult(
      await webFetchTool({ url: 'https://example.com/resource' }, { fetchImpl: okFetch.impl }),
    )
    assert.equal(parsed.text, expected, 'content type: ' + contentType)
  }
})

test('webfetch rejects unsupported content types', async () => {
  const { impl, calls } = fakeFetch(() => textResponse('%PNG binary', 'image/png; charset=binary'))
  const raw = await webFetchTool({ url: 'https://example.com/image.png' }, { fetchImpl: impl })
  const message = parseError(raw)
  assert.equal(message, 'Unsupported content type: image/png.')
  assert.equal(calls.length, 1)
  assert.ok(!raw.includes('%PNG binary'))
  assert.ok(message.length <= 300)

  const longType = 'application/' + 'x'.repeat(200)
  const longFetch = fakeFetch(() => textResponse('data', longType))
  const longRaw = await webFetchTool({ url: 'https://example.com/long-type' }, { fetchImpl: longFetch.impl })
  assert.equal(parseError(longRaw), 'Unsupported content type: ' + longType.slice(0, 80) + '.')

  const messyFetch = fakeFetch(() => textResponse('data', '  Text/Weird   Type  ; foo=bar'))
  const messyRaw = await webFetchTool(
    { url: 'https://example.com/messy-type' },
    { fetchImpl: messyFetch.impl },
  )
  assert.equal(parseError(messyRaw), 'Unsupported content type: text/weird type.')

  const missing = fakeFetch(() => new Response(new Uint8Array([1, 2, 3]), { headers: {} }))
  const missingRaw = await webFetchTool({ url: 'https://example.com/no-type' }, { fetchImpl: missing.impl })
  assert.equal(parseError(missingRaw), 'Unsupported content type: unknown.')
})

test('webfetch reports non-2xx responses without leaking the body', async () => {
  for (const status of [404, 500, 429]) {
    const { impl, calls } = fakeFetch(
      () =>
        new Response('raw upstream failure secret-token', {
          status,
          headers: { 'Content-Type': 'text/plain' },
        }),
    )
    const raw = await webFetchTool({ url: 'https://example.com/status' }, { fetchImpl: impl })
    const message = parseError(raw)
    assert.equal(message, `Request failed with HTTP ${status}.`)
    assert.equal(calls.length, 1)
    assert.ok(message.length <= 300)
    assert.ok(!raw.includes('raw upstream failure'))
    assert.ok(!raw.includes('secret-token'))
  }

  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start() {},
    cancel() {
      cancelled = true
    },
  })
  const { impl } = fakeFetch(
    () => new Response(stream, { status: 503, headers: { 'Content-Type': 'text/plain' } }),
  )
  const raw = await webFetchTool({ url: 'https://example.com/unavailable' }, { fetchImpl: impl })
  assert.equal(parseError(raw), 'Request failed with HTTP 503.')
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(cancelled, true)
})

test('webfetch caps output at 20000 chars and flags truncation', async () => {
  const long = 'a'.repeat(30000)
  const { impl } = fakeFetch(() => textResponse(long, 'text/plain'))
  const raw = await webFetchTool({ url: 'https://example.com/long' }, { fetchImpl: impl })
  const parsed = parseResult(raw)
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.text, 'a'.repeat(20000) + SUFFIX)
  assert.equal(parsed.text.length, 20000 + SUFFIX.length)
  assert.equal(parsed.bytes, 30000)
  assert.equal('title' in parsed, false)

  const exact = 'b'.repeat(20000)
  const exactFetch = fakeFetch(() => textResponse(exact, 'text/plain'))
  const exactParsed = parseResult(
    await webFetchTool({ url: 'https://example.com/exact' }, { fetchImpl: exactFetch.impl }),
  )
  assert.equal(exactParsed.truncated, false)
  assert.equal(exactParsed.text, exact)
  assert.equal(exactParsed.bytes, 20000)
})

test('webfetch stops reading bodies beyond 2 MiB and marks them truncated', { timeout: 5000 }, async () => {
  const maxBodyBytes = 2 * 1024 * 1024

  const body = 'b'.repeat(maxBodyBytes + 4096)
  const { impl } = fakeFetch(() => textResponse(body, 'text/plain'))
  const parsed = parseResult(await webFetchTool({ url: 'https://example.com/huge' }, { fetchImpl: impl }))
  assert.equal(parsed.bytes, maxBodyBytes)
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.text, 'b'.repeat(20000) + SUFFIX)

  const html = '<p>Short</p>' + ' '.repeat(maxBodyBytes)
  const htmlFetch = fakeFetch(() => textResponse(html, 'text/html'))
  const htmlParsed = parseResult(
    await webFetchTool({ url: 'https://example.com/huge.html' }, { fetchImpl: htmlFetch.impl }),
  )
  assert.equal(htmlParsed.bytes, maxBodyBytes)
  assert.equal(htmlParsed.truncated, true)
  assert.equal(htmlParsed.text, 'Short' + SUFFIX)
})

test('webfetch times out when the fetch hangs', { timeout: 5000 }, async () => {
  const { impl, calls } = fakeFetch(hangUntilAborted)
  const started = Date.now()
  const raw = await webFetchTool({ url: 'https://example.com/slow' }, { fetchImpl: impl, timeoutMs: 50 })
  const elapsed = Date.now() - started
  assert.equal(parseError(raw), 'Web fetch timed out.')
  assert.equal(calls.length, 1)
  assert.ok(calls[0].init?.signal instanceof AbortSignal)
  assert.ok(elapsed < 2000, 'timeout took too long: ' + elapsed + 'ms')

  const ignoring = fakeFetch(() => new Promise<Response>(() => {}))
  const ignoredRaw = await webFetchTool(
    { url: 'https://example.com/ignores-signal' },
    { fetchImpl: ignoring.impl, timeoutMs: 30 },
  )
  assert.equal(parseError(ignoredRaw), 'Web fetch timed out.')

  const hangingBody = fakeFetch(
    () =>
      new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        headers: { 'Content-Type': 'text/plain' },
      }),
  )
  const bodyStarted = Date.now()
  const bodyRaw = await webFetchTool(
    { url: 'https://example.com/slow-body' },
    { fetchImpl: hangingBody.impl, timeoutMs: 30 },
  )
  const bodyElapsed = Date.now() - bodyStarted
  assert.equal(parseError(bodyRaw), 'Web fetch timed out.')
  assert.ok(bodyElapsed < 2000, 'body timeout took too long: ' + bodyElapsed + 'ms')
})

test('webfetch reports cancellation when the signal aborts', { timeout: 5000 }, async () => {
  const pre = new AbortController()
  pre.abort()
  const preFetch = fakeFetch(hangUntilAborted)
  const preRaw = await webFetchTool(
    { url: 'https://example.com/already-cancelled' },
    { fetchImpl: preFetch.impl, signal: pre.signal },
  )
  assert.equal(parseError(preRaw), 'Web fetch was cancelled.')
  assert.equal(preFetch.calls.length, 0)

  const controller = new AbortController()
  const { impl, calls } = fakeFetch(hangUntilAborted)
  const timer = setTimeout(() => controller.abort(), 25)
  const started = Date.now()
  try {
    const raw = await webFetchTool(
      { url: 'https://example.com/slow' },
      { fetchImpl: impl, signal: controller.signal, timeoutMs: 5000 },
    )
    const elapsed = Date.now() - started
    assert.equal(parseError(raw), 'Web fetch was cancelled.')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].init?.signal?.aborted, true)
    assert.ok(elapsed < 2000, 'abort took too long: ' + elapsed + 'ms')
  } finally {
    clearTimeout(timer)
  }

  const bodyController = new AbortController()
  const hanging = fakeFetch(
    () =>
      new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        headers: { 'Content-Type': 'text/plain' },
      }),
  )
  const bodyTimer = setTimeout(() => bodyController.abort(), 25)
  const bodyStarted = Date.now()
  try {
    const raw = await webFetchTool(
      { url: 'https://example.com/slow-body' },
      { fetchImpl: hanging.impl, signal: bodyController.signal, timeoutMs: 5000 },
    )
    const elapsed = Date.now() - bodyStarted
    assert.equal(parseError(raw), 'Web fetch was cancelled.')
    assert.equal(hanging.calls.length, 1)
    assert.ok(elapsed < 2000, 'body abort took too long: ' + elapsed + 'ms')
  } finally {
    clearTimeout(bodyTimer)
  }
})

test('webfetch maps fetch and stream failures to safe errors', async () => {
  const throwing = fakeFetch(() => {
    throw new TypeError('fetch failed for https://secret.example/internal-token')
  })
  const throwingRaw = await webFetchTool({ url: 'https://example.com/fail' }, { fetchImpl: throwing.impl })
  assert.equal(parseError(throwingRaw), 'Could not reach this URL.')
  assert.ok(!throwingRaw.includes('secret.example'))
  assert.ok(!throwingRaw.includes('internal-token'))
  assert.ok(!throwingRaw.includes('fetch failed'))

  const rejecting = fakeFetch(() => Promise.reject(new Error('socket hang up')))
  const rejectingRaw = await webFetchTool(
    { url: 'https://example.com/reject' },
    { fetchImpl: rejecting.impl },
  )
  assert.equal(parseError(rejectingRaw), 'Could not reach this URL.')
  assert.ok(!rejectingRaw.includes('socket hang up'))

  const streamFailure = fakeFetch(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('partial secret body'))
            controller.error(new Error('stream exploded secret'))
          },
        }),
        { headers: { 'Content-Type': 'text/plain' } },
      ),
  )
  const streamRaw = await webFetchTool(
    { url: 'https://example.com/stream' },
    { fetchImpl: streamFailure.impl },
  )
  assert.equal(parseError(streamRaw), 'Could not reach this URL.')
  assert.ok(!streamRaw.includes('stream exploded secret'))
  assert.ok(!streamRaw.includes('partial secret body'))

  const nameFailure =
    (name: string): typeof fetch =>
    async () => {
      throw new DOMException('upstream detail', name)
    }
  const abortRaw = await webFetchTool(
    { url: 'https://example.com/abort' },
    { fetchImpl: nameFailure('AbortError') },
  )
  assert.equal(parseError(abortRaw), 'Web fetch was cancelled.')
  const timeoutRaw = await webFetchTool(
    { url: 'https://example.com/timeout' },
    { fetchImpl: nameFailure('TimeoutError') },
  )
  assert.equal(parseError(timeoutRaw), 'Web fetch timed out.')
})
