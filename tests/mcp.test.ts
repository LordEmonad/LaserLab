import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { McpHub, loadMcpConfig, type McpServerConfig, type McpTool } from '../server/mcp'

type JsonRecord = Record<string, unknown>

const FAKE_SERVER = `import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const pidArg = args.find((arg) => arg.startsWith('--pid-file='))
const pidFile = pidArg ? pidArg.slice('--pid-file='.length) : ''
const hangInit = args.includes('--hang-init')
const mixed = args.includes('--mixed')
if (pidFile) writeFileSync(pidFile, String(process.pid))

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}

const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    return
  }
  if (!message || typeof message !== 'object') return
  if (message.method === 'initialize') {
    if (hangInit) return
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp', version: '1.0.0' },
      },
    })
    return
  }
  if (message.method === 'notifications/initialized') return
  if (message.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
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
    })
    return
  }
  if (message.method === 'tools/call') {
    const params = message.params || {}
    const callArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    const delay = Number(process.env.FAKE_MCP_DELAY_MS || '0')
    const respond = () => {
      if (params.name === 'echo') {
        const content = [
          { type: 'text', text: 'echo:' + String(callArgs.text === undefined ? '' : callArgs.text) },
        ]
        if (mixed) content.push({ type: 'image', data: 'AAAA', mimeType: 'image/png' })
        send({ jsonrpc: '2.0', id: message.id, result: { content } })
      } else if (params.name === 'fail') {
        const secret = process.env.FAKE_TOKEN ? ' ' + process.env.FAKE_TOKEN : ''
        send({
          jsonrpc: '2.0',
          id: message.id,
          result: { isError: true, content: [{ type: 'text', text: 'fail:boom' + secret }] },
        })
      } else {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unknown tool' } })
      }
    }
    if (delay > 0) setTimeout(respond, delay)
    else respond()
    return
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
  }
})
`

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

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    if (Date.now() >= deadline) return false
    await new Promise<void>((done) => {
      setTimeout(() => done(), 50)
    })
  }
}

let base = ''
let script = ''

function fakeConfig(extraArgs: string[] = [], environment?: Record<string, string>): McpServerConfig {
  const config: McpServerConfig = { type: 'local', command: [process.execPath, script, ...extraArgs] }
  if (environment) config.environment = environment
  return config
}

before(async () => {
  await mkdir(resolve('tests/fixtures'), { recursive: true })
  base = await mkdtemp(join(resolve('tests/fixtures'), 'mcp-'))
  script = join(base, 'fake-mcp.mjs')
  await writeFile(script, FAKE_SERVER)
})

after(async () => {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('loadMcpConfig merges config files in order, strips JSONC and drops invalid servers', async () => {
  const home = join(base, 'config-home')
  const root = join(base, 'config-root')
  await mkdir(join(home, '.config', 'opencode'), { recursive: true })
  await mkdir(join(root, '.opencode'), { recursive: true })
  await writeFile(
    join(home, '.config', 'opencode', 'opencode.json'),
    `{
  // global servers
  "mcp": {
    "servers": {
      "shared": { "type": "local", "command": ["node", "global.js"], "environment": { "A": "1" } },
      "globalOnly": { "type": "local", "command": ["node", "g.js", "http://example.com//keep"], "cwd": "/tmp" },
      "disabledOne": { "type": "local", "command": ["node", "d.js"], "enabled": false },
      "badOne": { "type": "local", "command": [] },
    },
  },
}`,
  )
  await writeFile(
    join(home, '.config', 'opencode', 'opencode.jsonc'),
    `{
  /* home jsonc */
  "mcp": {
    "servers": {
      "homeJsonc": { "type": "local", "command": ["node", "h.js"], },
    },
  },
}`,
  )
  await writeFile(join(root, 'opencode.json'), '{ this is not json')
  await writeFile(
    join(root, 'opencode.jsonc'),
    `{
  /* project overrides */
  "mcp": {
    "servers": {
      "shared": { "type": "local", "command": ["node", "project.js"], "enabled": true },
      "badOne": { "type": "remote", "url": "ftp://example.com" },
      "badName!": { "type": "local", "command": ["node", "x.js"] },
      "badCwd": { "type": "local", "command": ["node", "x.js"], "cwd": 5 },
      "badEnv": { "type": "local", "command": ["node", "x.js"], "environment": { "A": 1 } },
    },
  },
}`,
  )
  await writeFile(
    join(root, '.opencode', 'opencode.json'),
    `{
  "mcp": {
    "legacy": { "type": "local", "command": ["node", "legacy.js"] },
  },
}`,
  )

  const config = await loadMcpConfig(root, home)
  assert.deepEqual(config.sources, [
    '~/.config/opencode/opencode.json',
    '~/.config/opencode/opencode.jsonc',
    'opencode.jsonc',
    '.opencode/opencode.json',
  ])
  assert.deepEqual(Object.keys(config.servers).sort(), ['globalOnly', 'homeJsonc', 'legacy', 'shared'])
  assert.deepEqual(config.servers.shared, {
    type: 'local',
    command: ['node', 'project.js'],
    enabled: true,
  })
  assert.deepEqual(config.servers.globalOnly, {
    type: 'local',
    command: ['node', 'g.js', 'http://example.com//keep'],
    cwd: '/tmp',
  })
  assert.deepEqual(config.servers.homeJsonc, { type: 'local', command: ['node', 'h.js'] })
  assert.deepEqual(config.servers.legacy, { type: 'local', command: ['node', 'legacy.js'] })

  const empty = await loadMcpConfig(join(base, 'no-such-root'), join(base, 'no-such-home'))
  assert.deepEqual(empty, { servers: {}, sources: [] })
})

test('McpHub lists tools, builds definitions and calls tools over stdio', { timeout: 20000 }, async () => {
  const hub = new McpHub({ fake: fakeConfig() }, { cwd: base, timeoutMs: 5000 })
  try {
    const tools = await hub.listTools()
    assert.equal(tools.length, 2)
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['echo', 'fail'],
    )
    assert.ok(tools.every((tool) => tool.server === 'fake'))
    assert.equal(tools[0].description, 'Echo text')
    assert.deepEqual(tools[0].inputSchema, { type: 'object', properties: { text: { type: 'string' } } })

    const defs = hub.toolDefinitions(tools)
    assert.equal(defs.length, 2)
    assert.equal(defs[0].type, 'function')
    assert.equal(defs[0].function.name, 'mcp_fake_echo')
    assert.equal(defs[0].function.description, 'Echo text\n(Server: fake)')
    assert.deepEqual(defs[0].function.parameters, {
      type: 'object',
      properties: { text: { type: 'string' } },
    })
    assert.equal(defs[1].function.name, 'mcp_fake_fail')
    assert.equal(defs[1].function.description, 'Always fail\n(Server: fake)')
    assert.deepEqual(defs[1].function.parameters, { type: 'object', properties: {} })

    const echo = parseJson(await hub.call(defs[0].function.name, { text: 'hello' }))
    assert.deepEqual(echo, { text: 'echo:hello', server: 'fake', tool: 'echo' })

    const fail = parseJson(await hub.call('mcp_fake_fail', {}))
    assert.equal(fail.error, 'fail:boom')
    assert.equal('text' in fail, false)

    const unknown = parseJson(await hub.call('mcp_fake_missing', {}))
    assert.deepEqual(unknown, { error: 'Unknown MCP tool.' })
  } finally {
    hub.close()
  }
})

test(
  'McpHub resolves tools on first call, notes omitted content and redacts env secrets',
  { timeout: 20000 },
  async () => {
    const hub = new McpHub(
      { fake: fakeConfig(['--mixed'], { FAKE_TOKEN: 'super-secret-token-123' }) },
      { cwd: base, timeoutMs: 5000 },
    )
    try {
      const echo = parseJson(await hub.call('mcp_fake_echo', { text: 'direct' }))
      assert.deepEqual(echo, { text: 'echo:direct\n[image omitted]', server: 'fake', tool: 'echo' })

      const noArgs = parseJson(await hub.call('mcp_fake_echo', undefined))
      assert.deepEqual(noArgs, { text: 'echo:\n[image omitted]', server: 'fake', tool: 'echo' })

      const raw = await hub.call('mcp_fake_fail', {})
      const message = stringField(parseJson(raw), 'error')
      assert.equal(raw.includes('super-secret-token-123'), false, 'env secret leaked: ' + raw)
      assert.match(message, /^fail:boom/)
      assert.match(message, /\[redacted\]/)
    } finally {
      hub.close()
    }
  },
)

test('toolDefinitions sanitizes names, keeps long and colliding names unique and fills defaults', () => {
  const hub = new McpHub({})
  try {
    const long = 'x'.repeat(80)
    const tools: McpTool[] = [
      { server: 'my server', name: 'a.b', description: '', inputSchema: {} },
      { server: 'my server', name: 'a b', description: 'Second tool', inputSchema: { type: 'string' } },
      {
        server: 's',
        name: long + '1',
        description: 'Long one',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        server: 's',
        name: long + '2',
        description: 'Long two',
        inputSchema: { type: 'object', properties: {} },
      },
    ]
    const defs = hub.toolDefinitions(tools)
    const names = defs.map((def) => def.function.name)
    assert.equal(names[0], 'mcp_my_server_a_b')
    assert.equal(names[1].startsWith('mcp_my_server_a_b_'), true)
    for (const name of names) assert.match(name, /^[A-Za-z0-9_-]{1,64}$/)
    assert.equal(new Set(names).size, names.length)
    assert.equal(defs[0].function.description, 'MCP tool a.b from my server\n(Server: my server)')
    assert.deepEqual(defs[0].function.parameters, { type: 'object', properties: {} })
    assert.equal(defs[1].function.description, 'Second tool\n(Server: my server)')
    assert.deepEqual(defs[1].function.parameters, { type: 'object', properties: {} })
    assert.deepEqual(
      hub.toolDefinitions(tools).map((def) => def.function.name),
      names,
    )
  } finally {
    hub.close()
  }
})

test('McpHub keeps working when one server cannot start', { timeout: 20000 }, async () => {
  const hub = new McpHub(
    {
      broken: { type: 'local', command: ['laserlab-definitely-missing-mcp-command'] },
      fake: fakeConfig(),
    },
    { cwd: base, timeoutMs: 5000 },
  )
  try {
    const started = Date.now()
    const tools = await hub.listTools()
    assert.ok(Date.now() - started < 4500, 'missing command should fail fast')
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['echo', 'fail'],
    )
    assert.ok(tools.every((tool) => tool.server === 'fake'))

    const echo = parseJson(await hub.call('mcp_fake_echo', { text: 'still-works' }))
    assert.equal(stringField(echo, 'text'), 'echo:still-works')

    const unknown = parseJson(await hub.call('mcp_broken_echo', {}))
    assert.deepEqual(unknown, { error: 'Unknown MCP tool.' })
    assert.deepEqual(
      hub.toolDefinitions(tools).map((def) => def.function.name),
      ['mcp_fake_echo', 'mcp_fake_fail'],
    )
  } finally {
    hub.close()
  }
})

test(
  'McpHub returns no tools quickly when a server never answers initialize',
  { timeout: 10000 },
  async () => {
    const hub = new McpHub({ hung: fakeConfig(['--hang-init']) }, { cwd: base, timeoutMs: 300 })
    try {
      const started = Date.now()
      const tools = await hub.listTools()
      const elapsed = Date.now() - started
      assert.deepEqual(tools, [])
      assert.ok(elapsed < 3000, 'timeout took too long: ' + elapsed + 'ms')
      const call = parseJson(await hub.call('mcp_hung_echo', {}))
      assert.equal(stringField(call, 'error'), 'Unknown MCP tool.')
    } finally {
      hub.close()
    }
  },
)

test('McpHub enforces per-call timeouts and abort signals', { timeout: 20000 }, async () => {
  const slowServers = { slow: fakeConfig([], { FAKE_MCP_DELAY_MS: '5000' }) }

  const timeoutHub = new McpHub(slowServers, { cwd: base, timeoutMs: 300 })
  try {
    const tools = await timeoutHub.listTools()
    assert.equal(tools.length, 2)
    const started = Date.now()
    const timedOut = parseJson(await timeoutHub.call('mcp_slow_echo', { text: 'late' }))
    assert.deepEqual(timedOut, { error: 'MCP server timed out.' })
    assert.ok(Date.now() - started < 3000, 'call timeout took too long')
  } finally {
    timeoutHub.close()
  }

  const abortHub = new McpHub(slowServers, { cwd: base, timeoutMs: 5000 })
  try {
    const tools = await abortHub.listTools()
    assert.equal(tools.length, 2)

    const pre = new AbortController()
    pre.abort()
    const preAborted = parseJson(await abortHub.call('mcp_slow_echo', { text: 'nope' }, pre.signal))
    assert.deepEqual(preAborted, { error: 'MCP call was cancelled.' })

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 100)
    const started = Date.now()
    try {
      const cancelled = parseJson(await abortHub.call('mcp_slow_echo', { text: 'wait' }, controller.signal))
      assert.deepEqual(cancelled, { error: 'MCP call was cancelled.' })
      assert.ok(Date.now() - started < 3000, 'abort should resolve quickly')
    } finally {
      clearTimeout(timer)
    }
  } finally {
    abortHub.close()
  }
})

test('McpHub close terminates child processes and resolves pending calls', { timeout: 20000 }, async () => {
  const pidFile = join(base, 'fake-server.pid')
  const hub = new McpHub(
    { fake: fakeConfig(['--pid-file=' + pidFile], { FAKE_MCP_DELAY_MS: '5000' }) },
    { cwd: base, timeoutMs: 5000 },
  )
  try {
    const tools = await hub.listTools()
    assert.equal(tools.length, 2)
    const pid = Number((await readFile(pidFile, 'utf8')).trim())
    assert.ok(Number.isInteger(pid) && pid > 0, 'expected a child pid, got ' + pid)
    assert.doesNotThrow(() => process.kill(pid, 0))

    const pending = hub.call('mcp_fake_echo', { text: 'pending' })
    await new Promise<void>((done) => {
      setTimeout(() => done(), 50)
    })
    const closeStarted = Date.now()
    hub.close()
    hub.close()
    const pendingResult = parseJson(await pending)
    assert.equal(typeof pendingResult.error, 'string')
    assert.ok(Date.now() - closeStarted < 3000, 'pending call did not resolve promptly')

    const gone = await waitForExit(pid, 5000)
    assert.equal(gone, true, 'child process ' + pid + ' is still running after close()')

    const afterClose = parseJson(await hub.call('mcp_fake_echo', { text: 'after' }))
    assert.equal(typeof afterClose.error, 'string')
    assert.deepEqual(await hub.listTools(), [])
  } finally {
    hub.close()
  }
})
