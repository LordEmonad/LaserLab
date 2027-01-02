import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve, join } from 'node:path'
import { openCodeConfig } from '../server/openCodeConfig'
import { verifyOpenCodeConfig } from '../server/openCodeSession'

test('OpenCode configuration denies every action except approved draft tools', () => {
  for (const depth of [1, 2, 3]) {
    for (const edits of [false, true]) {
      const config = openCodeConfig('http://127.0.0.1:5000/v1', 'ephemeral', depth, edits)
      const allowed = ['read', 'glob', 'grep', ...(edits ? ['edit'] : []), ...(depth > 1 ? ['subagent'] : [])]
      assert.deepEqual(config.permissions, [
        { action: '*', resource: '*', effect: 'deny' },
        ...allowed.map((action) => ({ action, resource: '*', effect: 'allow' })),
      ])
      assert.equal(config.experimental.subagent_depth, depth - 1)
      assert.equal(config.plugins.includes('opencode.tool.write'), edits)
      const rules = config.policies.filter((p) => p.action === 'tool.use')
      assert.deepEqual(rules[0], { action: 'tool.use', resource: '*', effect: 'deny' })
      assert.deepEqual(
        rules.slice(1).map((p) => p.resource),
        allowed.map((a) => a + ':*'),
      )
      assert.equal(config.lsp, false)
      assert.equal(config.formatter, false)
      assert.equal(config.share, 'disabled')
      assert.equal(config.automations, false)
    }
  }
})

test('direct OpenCode jobs expose only the private LaserLab MCP server and permitted subagents', () => {
  const home = resolve('private-home')
  const bridge = { url: 'http://127.0.0.1:5001/mcp', headers: { Authorization: 'Bearer synthetic' } }
  for (const depth of [1, 2, 3])
    for (const edits of [false, true]) {
      const config = openCodeConfig('http://127.0.0.1:5000/v1', 'ephemeral', depth, edits, bridge)
      const subagent = depth > 1 ? ['subagent'] : []
      assert.deepEqual(
        config.permissions.filter((r) => r.effect === 'allow').map((r) => r.action),
        ['laserlab_*', ...subagent],
      )
      assert.deepEqual(
        config.policies.filter((r) => r.action === 'tool.use' && r.effect === 'allow').map((r) => r.resource),
        ['laserlab_*:*', ...subagent.map((s) => s + ':*')],
      )
      assert.deepEqual(
        config.policies.filter((r) => r.action === 'mcp.use'),
        [
          { action: 'mcp.use', resource: '*', effect: 'deny' },
          { action: 'mcp.use', resource: 'laserlab', effect: 'allow' },
        ],
      )
      assert.deepEqual(
        config.plugins.filter((p) => !p.startsWith('-')),
        subagent.map((s) => 'opencode.tool.' + s),
      )
      assert(!config.plugins.includes('-opencode.config.mcp'))
      const servers = config.mcp.servers!
      assert.deepEqual(Object.keys(servers), ['laserlab'])
      assert.deepEqual(servers.laserlab, {
        type: 'remote',
        ...bridge,
        protocol: 'legacy',
        oauth: false,
        codemode: false,
        timeout: { startup: 5000, catalog: 5000, execution: 630000 },
      })
      const info = { ...config, model: { providerID: 'fortytwo', model: 'laser-blue' } }
      verifyOpenCodeConfig([{ type: 'document', info }], config, home)
      assert.throws(
        () => verifyOpenCodeConfig([{ type: 'document', info: { ...info, mcp: {} } }], config, home),
        /unexpected settings/,
      )
    }
  for (const url of [
    'http://localhost:5001/mcp',
    'http://127.0.0.1:5001/mcp?extra',
    'https://external.example/mcp',
  ]) {
    assert.throws(
      () => openCodeConfig('http://127.0.0.1:5000/v1', 'ephemeral', 2, true, { ...bridge, url }),
      /private loopback/,
    )
  }
})
test('unexpected managed settings or misunderstood configuration fail before prompt admission', () => {
  const home = resolve('private-home')
  const config = openCodeConfig('http://127.0.0.1:5000/v1', 'ephemeral', 3, true)
  const doc = {
    type: 'document',
    info: { ...config, model: { providerID: 'fortytwo', model: 'laser-blue' } },
  }
  const own = { type: 'directory', path: join(home, 'profile', 'settings') }
  verifyOpenCodeConfig([own, doc], config, home)
  for (const entries of [
    [],
    [doc, doc],
    [{ ...doc, path: join(home, 'extra') }],
    [doc, { ...own, path: home + '-extra' }],
    [doc, { ...own, path: 'relative' }],
    [{ ...doc, info: { ...doc.info, permissions: [] } }],
    [{ ...doc, info: { ...doc.info, formatter: true } }],
    [{ ...doc, info: { ...doc.info, plugins: [] } }],
    [{ ...doc, info: { ...doc.info, providers: {} } }],
  ])
    assert.throws(() => verifyOpenCodeConfig(entries, config, home), /unexpected settings/)
})
