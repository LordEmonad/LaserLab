import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runShellTool } from '../server/agentTools'
import { startOpenCodeMcp } from '../server/openCodeMcp'

type Bridge = Awaited<ReturnType<typeof startOpenCodeMcp>>
type Handler = Parameters<typeof startOpenCodeMcp>[0]['call']
const tools = [
  {
    name: 'read_file',
    description: 'Read a file',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { path: { type: 'string' }, __ll_call: { type: 'string' } },
      required: ['path', '__ll_call'],
    },
  },
]
const params = { name: 'read_file', arguments: { path: 'example.md', __ll_call: 'local-invocation' } }
const invoke = { jsonrpc: '2.0', id: 0, method: 'tools/call', params }

async function fixture(t: TestContext, call: Handler) {
  const controller = new AbortController()
  const bridge = await startOpenCodeMcp({ tools, signal: controller.signal, call })
  t.after(bridge.close)
  return { bridge, controller }
}

function post(
  bridge: Bridge,
  data: unknown,
  headers: Record<string, string | string[]> = {},
  signal?: AbortSignal,
) {
  return new Promise<{ status: number; raw: string }>((resolve, reject) => {
    const req = request(
      bridge.url,
      {
        method: 'POST',
        agent: false,
        signal,
        headers: { ...bridge.headers, 'Content-Type': 'application/json', ...headers },
      },
      (res) => {
        let raw = ''
        res.setEncoding('utf8')
        res.on('data', (part) => {
          raw += part
        })
        res.on('end', () => resolve({ status: res.statusCode!, raw }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end(typeof data === 'string' ? data : JSON.stringify(data))
  })
}

test('the private MCP bridge rejects other servers, browser origins, wrong Host, duplicate credentials and non-JSON requests', async (t) => {
  let calls = 0
  const call = async () => String(++calls)
  const { bridge } = await fixture(t, call)
  const other = await fixture(t, call)
  assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  const auth = bridge.headers.Authorization
  assert.ok(/^Bearer [\w-]{43}$/.test(auth))
  assert.ok(auth !== other.bridge.headers.Authorization)
  for (const headers of [
    { Authorization: '' },
    other.bridge.headers,
    { Authorization: auth.replace('Bearer', 'bearer') },
    { Authorization: [auth, auth] },
    { Origin: 'null' },
    { Origin: new URL(bridge.url).origin },
    { Host: 'localhost' },
    { Host: '127.0.0.1:1' },
  ] as Record<string, string | string[]>[]) {
    const response = await post(bridge, invoke, headers)
    assert.equal(response.status, 403)
    assert.equal(response.raw, '')
  }
  assert.equal((await post(bridge, invoke, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await post(bridge, invoke, { 'Content-Length': String(3 * 1024 * 1024) })).status, 413)
  assert.equal((await post({ ...bridge, url: bridge.url + '?extra=1' }, invoke)).status, 404)
  const get = await fetch(bridge.url, { headers: bridge.headers, redirect: 'error' })
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal(get.headers.get('access-control-allow-origin'), null)
  await get.body?.cancel()
  assert.equal(calls, 0)
})

test('stateless MCP preserves schemas and invocation tokens and only dispatches advertised calls with request IDs', async (t) => {
  const calls: unknown[] = []
  const { bridge } = await fixture(t, async (name, args) => {
    calls.push([name, args])
    if (calls.length === 2) return JSON.stringify({ error: 'Action denied.' })
    if (calls.length === 3) throw Error('sensitive internal error')
    return '{"content":"synthetic data"}'
  })
  const rpc = async (data: unknown) => {
    const { raw, status } = await post(bridge, data)
    assert.equal(status, 200)
    return JSON.parse(raw)
  }
  const hello = await rpc({ ...invoke, method: 'initialize', id: 'a' })
  assert.equal(hello.id, 'a')
  assert.deepEqual(hello.result.capabilities, { tools: {} })
  assert.equal(hello.result.protocolVersion, '2025-11-25')
  assert.equal((await post(bridge, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
  assert.deepEqual((await rpc({ ...invoke, method: 'tools/list' })).result.tools, tools)
  assert.deepEqual((await rpc({ ...invoke, method: 'ping' })).result, {})
  assert.equal((await rpc('{')).error.code, -32700)
  assert.equal((await rpc([invoke])).error.code, -32600)
  assert.equal((await rpc({ ...invoke, method: 'resources/list' })).error.code, -32601)
  for (const input of [
    { name: 'run_shell' },
    { name: 'laserlab_read_file' },
    { name: 'read_file', arguments: [] },
  ]) {
    assert.equal((await rpc({ ...invoke, params: input })).error.code, -32602)
  }
  assert.equal((await post(bridge, { ...invoke, id: undefined })).status, 202)
  assert.deepEqual(calls, [])
  assert.deepEqual(await rpc(invoke), {
    jsonrpc: '2.0',
    id: 0,
    result: { content: [{ type: 'text', text: '{"content":"synthetic data"}' }] },
  })
  assert.deepEqual(calls, [[params.name, params.arguments]])
  const denied = await rpc({ ...invoke, id: 1 })
  assert.equal(denied.result.isError, true)
  assert.equal(denied.result.content[0].text, '{"error":"Action denied."}')
  const failure = await rpc({ ...invoke, id: 2 })
  assert.equal(failure.result.isError, true)
  assert.doesNotMatch(JSON.stringify(failure), /sensitive|local-invocation|Bearer/)
})

test(
  'a disconnected MCP request stops its action without closing sibling requests',
  { timeout: 10000 },
  async (t) => {
    const request = new AbortController()
    let ready!: () => void, stopped!: () => void
    const started = new Promise<void>((resolve) => {
      ready = resolve
    })
    const cancelled = new Promise<void>((resolve) => {
      stopped = resolve
    })
    const { bridge } = await fixture(t, async (_name, _args, signal) => {
      ready()
      await once(signal, 'abort')
      stopped()
      return 'stopped'
    })
    const client = assert.rejects(post(bridge, invoke, {}, request.signal))
    await started
    request.abort()
    await Promise.all([client, cancelled])
    assert.equal((await post(bridge, { ...invoke, method: 'ping' })).status, 200)
  },
)

test(
  'MCP shutdown waits for a real command to release its process tree and finish cleanup',
  { timeout: 20000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'laserlab-mcp-'))
    await writeFile(join(folder, 'wait.cjs'), "console.log('ready',process.pid); setTimeout(()=>{},12000)")
    let ready!: (pid: number) => void
    const started = new Promise<number>((resolve) => {
      ready = resolve
    })
    let cleaned = false
    const controller = new AbortController()
    const bridge = await startOpenCodeMcp({
      tools: [{ ...tools[0], name: 'run_shell' }],
      signal: controller.signal,
      async call(_name, _args, signal) {
        const raw = await runShellTool(
          folder,
          { command: 'node wait.cjs', timeoutSeconds: 10 },
          {
            allowed: true,
            signal,
            onOutput(text) {
              const pid = /ready (\d+)/.exec(text)
              if (pid) ready(Number(pid[1]))
            },
          },
        )
        await delay(30)
        cleaned = JSON.parse(raw).aborted === true
        return raw
      },
    })
    t.after(async () => {
      await bridge.close()
      await rm(folder, { recursive: true, force: true, maxRetries: 4 })
    })
    const client = assert.rejects(post(bridge, { ...invoke, params: { name: 'run_shell', arguments: {} } }))
    const pid = await started
    controller.abort()
    await Promise.all([bridge.close(), bridge.close(), client])
    assert.equal(cleaned, true)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    await assert.rejects(post(bridge, invoke))
  },
)

test('the MCP bridge cannot start after abort or with ambiguous names', async () => {
  const call = async () => 'unused'
  await assert.rejects(startOpenCodeMcp({ tools, signal: AbortSignal.abort(), call }), { name: 'AbortError' })
  for (const catalog of [[...tools, ...tools], [{ ...tools[0], name: 'invalid.tool' }]]) {
    await assert.rejects(
      startOpenCodeMcp({ tools: catalog, signal: new AbortController().signal, call }),
      /Invalid LaserLab MCP tool name/,
    )
  }
})
