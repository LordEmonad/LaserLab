import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { McpHub, loadMcpConfig } from '../server/mcp'

type JsonRecord = Record<string, unknown>
type RecordedRequest = {
  rpcMethod: string
  id: unknown
  sessionId: string | undefined
  authorization: string | undefined
}
type FakeRemote = {
  url: string
  requests: RecordedRequest[]
  close: () => Promise<void>
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(value: string): JsonRecord {
  const parsed: unknown = JSON.parse(value)
  assert.equal(typeof parsed, 'object')
  assert.notEqual(parsed, null)
  assert.equal(Array.isArray(parsed), false)
  return parsed as JsonRecord
}

function stringField(record: JsonRecord, key: string): string {
  const value = record[key]
  assert.equal(typeof value, 'string', 'expected string field ' + key + ' in ' + JSON.stringify(record))
  return value as string
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    req.on('end', () => {
      resolvePromise(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => {
      rejectPromise(error)
    })
  })
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extra?: Record<string, string>,
): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...(extra ?? {}) })
  res.end(JSON.stringify(payload))
}

async function handleRemote(
  req: IncomingMessage,
  res: ServerResponse,
  requests: RecordedRequest[],
): Promise<void> {
  let text: string
  try {
    text = await readBody(req)
  } catch {
    res.writeHead(400)
    res.end()
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  if (!isRecord(parsed)) {
    sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid request' } })
    return
  }
  const rpcMethod = typeof parsed.method === 'string' ? parsed.method : ''
  const id = parsed.id
  const rawSession = req.headers['mcp-session-id']
  const sessionId = Array.isArray(rawSession) ? rawSession[0] : rawSession
  const rawAuth = req.headers.authorization
  const authorization = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth
  requests.push({ rpcMethod, id, sessionId, authorization })

  if (rpcMethod === 'initialize') {
    sendJson(
      res,
      200,
      {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-remote', version: '1.0.0' },
        },
      },
      { 'mcp-session-id': 'sess-123' },
    )
    return
  }
  // Every request after initialize must present the session id handed out above.
  if (sessionId !== 'sess-123') {
    sendJson(res, 400, {
      jsonrpc: '2.0',
      ...(id === undefined ? {} : { id }),
      error: { code: -32000, message: 'Missing or invalid session' },
    })
    return
  }
  if (rpcMethod === 'notifications/initialized') {
    res.writeHead(202)
    res.end()
    return
  }
  if (rpcMethod === 'tools/list') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(': keepalive\n\n')
    res.write(
      'event: message\ndata: ' +
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } }) +
        '\n\n',
    )
    const reply =
      'data: ' +
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'echo',
              description: 'Echo text',
              inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
            },
            { name: 'fail', description: 'Always fail' },
          ],
        },
      }) +
      '\n\n'
    // Split the response mid-line to exercise SSE buffering across chunks.
    res.write(reply.slice(0, 16))
    setImmediate(() => {
      if (!res.destroyed && !res.writableEnded) res.end(reply.slice(16))
    })
    return
  }
  if (rpcMethod === 'tools/call') {
    const params = isRecord(parsed.params) ? parsed.params : {}
    const callArgs = isRecord(params.arguments) ? params.arguments : {}
    const name = typeof params.name === 'string' ? params.name : ''
    const delayMs =
      typeof callArgs.delayMs === 'number' && Number.isFinite(callArgs.delayMs) && callArgs.delayMs > 0
        ? callArgs.delayMs
        : 0
    const send = (): void => {
      if (res.destroyed || res.writableEnded) return
      if (name === 'echo') {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              { type: 'text', text: 'remote:' + String(callArgs.text === undefined ? '' : callArgs.text) },
            ],
          },
        })
      } else if (name === 'fail') {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: 'fail:remote' }] },
        })
      } else {
        sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown tool' } })
      }
    }
    if (delayMs > 0) {
      const timer = setTimeout(send, delayMs)
      timer.unref()
      res.once('close', () => clearTimeout(timer))
    } else {
      send()
    }
    return
  }
  if (id === undefined) {
    res.writeHead(202)
    res.end()
    return
  }
  sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectPromise)
      resolvePromise()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server has no listening address')
  return address.port
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections()
  await new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise())
  })
}

async function startFakeRemote(): Promise<FakeRemote> {
  const requests: RecordedRequest[] = []
  const server = createServer((req, res) => {
    void handleRemote(req, res, requests).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      if (!res.writableEnded) res.end()
    })
  })
  const port = await listen(server)
  return {
    url: 'http://127.0.0.1:' + String(port) + '/mcp',
    requests,
    close: () => closeServer(server),
  }
}

async function deadRemoteUrl(): Promise<string> {
  const server = createServer()
  const port = await listen(server)
  await closeServer(server)
  return 'http://127.0.0.1:' + String(port) + '/mcp'
}

let base = ''

before(async () => {
  await mkdir(resolve('tests/fixtures'), { recursive: true })
  base = await mkdtemp(join(resolve('tests/fixtures'), 'mcp-remote-'))
})

after(async () => {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('loadMcpConfig parses remote entries, expands env headers and rejects invalid remote servers', async () => {
  const missingKey = 'TEST_MCP_MISSING_XYZ'
  const tokenKey = 'TEST_MCP_TOKEN'
  const previousToken = process.env[tokenKey]
  const previousMissing = process.env[missingKey]
  delete process.env[missingKey]

  const tooManyHeaders: Record<string, string> = {}
  for (let i = 0; i < 33; i++) tooManyHeaders['X-H' + String(i)] = 'v'
  const root = join(base, 'remote-config-root')
  await mkdir(root, { recursive: true })
  const document = {
    mcp: {
      servers: {
        local: { type: 'local', command: ['node', 'server.js'] },
        remote: {
          type: 'remote',
          url: 'https://mcp.example.com/rpc',
          headers: {
            Authorization: 'Bearer {env:TEST_MCP_TOKEN}',
            'X-Static': 'yes',
            'X-Missing': '{env:' + missingKey + '}',
          },
        },
        disabled: { type: 'remote', url: 'https://disabled.example.com/mcp', enabled: false },
        ftp: { type: 'remote', url: 'ftp://example.com/mcp' },
        creds: { type: 'remote', url: 'https://user:pass@example.com/mcp' },
        credsUserOnly: { type: 'remote', url: 'https://user@example.com/mcp' },
        tooLong: { type: 'remote', url: 'https://example.com/' + 'a'.repeat(2050) },
        notUrl: { type: 'remote', url: 'not a url' },
        badHeaderName: { type: 'remote', url: 'https://example.com/mcp', headers: { 'Bad Header': 'x' } },
        badHeaderValue: { type: 'remote', url: 'https://example.com/mcp', headers: { 'X-Bad': 5 } },
        tooManyHeaders: { type: 'remote', url: 'https://example.com/mcp', headers: tooManyHeaders },
      },
    },
  }
  await writeFile(join(root, 'opencode.json'), JSON.stringify(document, null, 2))
  await mkdir(join(root, '.opencode'), { recursive: true })
  await writeFile(
    join(root, '.opencode', 'opencode.json'),
    JSON.stringify({
      mcp: { servers: { invalidOnly: { type: 'remote', url: 'ftp://invalid.example.com/mcp' } } },
    }),
  )

  try {
    process.env[tokenKey] = 'tok-123456'
    const withEnv = await loadMcpConfig(root, join(base, 'no-such-home'))
    assert.deepEqual(withEnv.sources, ['opencode.json'])
    assert.deepEqual(Object.keys(withEnv.servers).sort(), ['local', 'remote'])
    assert.deepEqual(withEnv.servers.local, { type: 'local', command: ['node', 'server.js'] })
    assert.deepEqual(withEnv.servers.remote, {
      type: 'remote',
      url: 'https://mcp.example.com/rpc',
      headers: { Authorization: 'Bearer tok-123456', 'X-Static': 'yes' },
    })

    delete process.env[tokenKey]
    const withoutEnv = await loadMcpConfig(root, join(base, 'no-such-home'))
    assert.deepEqual(withoutEnv.servers.remote, {
      type: 'remote',
      url: 'https://mcp.example.com/rpc',
      headers: { 'X-Static': 'yes' },
    })
    for (const name of [
      'disabled',
      'ftp',
      'creds',
      'credsUserOnly',
      'tooLong',
      'notUrl',
      'badHeaderName',
      'badHeaderValue',
      'tooManyHeaders',
    ]) {
      assert.equal(name in withEnv.servers, false, name + ' should have been rejected')
    }
  } finally {
    if (previousToken === undefined) delete process.env[tokenKey]
    else process.env[tokenKey] = previousToken
    if (previousMissing === undefined) delete process.env[missingKey]
    else process.env[missingKey] = previousMissing
  }
})

test(
  'McpHub lists and calls remote tools over Streamable HTTP with SSE and session header',
  { timeout: 10000 },
  async () => {
    const server = await startFakeRemote()
    const hub = new McpHub(
      { remote: { type: 'remote', url: server.url, headers: { Authorization: 'Bearer remote-token-123' } } },
      { timeoutMs: 5000 },
    )
    try {
      const tools = await hub.listTools()
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ['echo', 'fail'],
      )
      assert.ok(tools.every((tool) => tool.server === 'remote'))
      assert.equal(tools[0].description, 'Echo text')
      assert.deepEqual(tools[0].inputSchema, { type: 'object', properties: { text: { type: 'string' } } })

      const defs = hub.toolDefinitions(tools)
      assert.equal(defs.length, 2)
      assert.deepEqual(
        defs.map((def) => def.function.name),
        ['mcp_remote_echo', 'mcp_remote_fail'],
      )
      assert.equal(defs[0].function.description, 'Echo text\n(Server: remote)')
      assert.deepEqual(defs[0].function.parameters, {
        type: 'object',
        properties: { text: { type: 'string' } },
      })
      assert.equal(defs[1].function.description, 'Always fail\n(Server: remote)')
      assert.deepEqual(defs[1].function.parameters, { type: 'object', properties: {} })

      const echo = parseJson(await hub.call(defs[0].function.name, { text: 'hello' }))
      assert.deepEqual(echo, { text: 'remote:hello', server: 'remote', tool: 'echo' })

      const fail = parseJson(await hub.call('mcp_remote_fail', {}))
      assert.equal(fail.error, 'fail:remote')
      assert.equal('text' in fail, false)

      const unknown = parseJson(await hub.call('mcp_remote_missing', {}))
      assert.deepEqual(unknown, { error: 'Unknown MCP tool.' })

      assert.deepEqual(
        server.requests.map((request) => request.rpcMethod),
        ['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call'],
      )
      assert.equal(server.requests[0].sessionId, undefined)
      assert.ok(server.requests.every((request) => request.authorization === 'Bearer remote-token-123'))
      for (const request of server.requests.slice(1)) {
        assert.equal(request.sessionId, 'sess-123')
      }
    } finally {
      hub.close()
      await server.close()
    }
  },
)

test(
  'McpHub skips a dead remote URL while a working remote server still lists tools',
  { timeout: 10000 },
  async () => {
    const server = await startFakeRemote()
    const deadUrl = await deadRemoteUrl()
    const hub = new McpHub(
      {
        dead: { type: 'remote', url: deadUrl },
        remote: { type: 'remote', url: server.url },
      },
      { timeoutMs: 3000 },
    )
    try {
      const started = Date.now()
      const tools = await hub.listTools()
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ['echo', 'fail'],
      )
      assert.ok(tools.every((tool) => tool.server === 'remote'))
      assert.ok(Date.now() - started < 2500, 'dead remote should fail fast')

      const echo = parseJson(await hub.call('mcp_remote_echo', { text: 'still-works' }))
      assert.equal(stringField(echo, 'text'), 'remote:still-works')
      assert.deepEqual(parseJson(await hub.call('mcp_dead_echo', {})), { error: 'Unknown MCP tool.' })
      assert.deepEqual(
        (await hub.listTools()).map((tool) => tool.name),
        ['echo', 'fail'],
      )
    } finally {
      hub.close()
      await server.close()
    }
  },
)

test(
  'McpHub contributes no tools from remote servers that return garbage or HTTP errors',
  { timeout: 10000 },
  async () => {
    const garbage = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{not-json')
    })
    const failing = createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.end('server error')
    })
    const garbagePort = await listen(garbage)
    const failingPort = await listen(failing)
    const hub = new McpHub(
      {
        garbage: { type: 'remote', url: 'http://127.0.0.1:' + String(garbagePort) + '/mcp' },
        failing: { type: 'remote', url: 'http://127.0.0.1:' + String(failingPort) + '/mcp' },
      },
      { timeoutMs: 2000 },
    )
    try {
      assert.deepEqual(await hub.listTools(), [])
      assert.deepEqual(parseJson(await hub.call('mcp_garbage_echo', {})), { error: 'Unknown MCP tool.' })
      assert.deepEqual(parseJson(await hub.call('mcp_failing_echo', {})), { error: 'Unknown MCP tool.' })
    } finally {
      hub.close()
      await closeServer(garbage)
      await closeServer(failing)
    }
  },
)

test(
  'McpHub enforces remote timeouts, abort signals and close() for in-flight calls',
  { timeout: 15000 },
  async () => {
    const server = await startFakeRemote()
    try {
      const timeoutHub = new McpHub({ remote: { type: 'remote', url: server.url } }, { timeoutMs: 300 })
      try {
        assert.equal((await timeoutHub.listTools()).length, 2)
        const started = Date.now()
        const timedOut = parseJson(await timeoutHub.call('mcp_remote_echo', { text: 'late', delayMs: 5000 }))
        assert.deepEqual(timedOut, { error: 'MCP server timed out.' })
        assert.ok(Date.now() - started < 3000, 'remote timeout took too long')
      } finally {
        timeoutHub.close()
      }

      const abortHub = new McpHub({ remote: { type: 'remote', url: server.url } }, { timeoutMs: 5000 })
      try {
        assert.equal((await abortHub.listTools()).length, 2)
        const pre = new AbortController()
        pre.abort()
        assert.deepEqual(parseJson(await abortHub.call('mcp_remote_echo', { text: 'nope' }, pre.signal)), {
          error: 'MCP call was cancelled.',
        })
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 100)
        const started = Date.now()
        try {
          const cancelled = parseJson(
            await abortHub.call('mcp_remote_echo', { text: 'wait', delayMs: 5000 }, controller.signal),
          )
          assert.deepEqual(cancelled, { error: 'MCP call was cancelled.' })
          assert.ok(Date.now() - started < 3000, 'remote abort should resolve quickly')
        } finally {
          clearTimeout(timer)
        }
      } finally {
        abortHub.close()
      }

      const closeHub = new McpHub({ remote: { type: 'remote', url: server.url } }, { timeoutMs: 5000 })
      try {
        assert.equal((await closeHub.listTools()).length, 2)
        const pending = closeHub.call('mcp_remote_echo', { text: 'pending', delayMs: 5000 })
        await new Promise<void>((done) => {
          setTimeout(() => done(), 50)
        })
        const closeStarted = Date.now()
        closeHub.close()
        closeHub.close()
        const pendingResult = parseJson(await pending)
        assert.equal(typeof pendingResult.error, 'string')
        assert.ok(Date.now() - closeStarted < 3000, 'pending remote call did not resolve promptly')
        const afterClose = parseJson(await closeHub.call('mcp_remote_echo', { text: 'after' }))
        assert.equal(typeof afterClose.error, 'string')
        assert.deepEqual(await closeHub.listTools(), [])
      } finally {
        closeHub.close()
      }
    } finally {
      await server.close()
    }
  },
)
