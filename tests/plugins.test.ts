import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadPluginTools, pluginToolDefs, runPluginTool, type PluginTool } from '../server/plugins'

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
  await mkdir(resolve('tests/fixtures'), { recursive: true })
  const base = await mkdtemp(resolve('tests/fixtures', 'plugins-'))
  try {
    await fn(base)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

async function addPlugin(
  root: string,
  dir: '.laserlab' | '.opencode',
  file: string,
  source: string | Buffer,
): Promise<void> {
  const plugins = join(root, dir, 'plugins')
  await mkdir(plugins, { recursive: true })
  await writeFile(join(plugins, file), source)
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}

function parseError(value: string): string {
  const parsed = parseJson<{ error?: unknown }>(value)
  assert.equal(typeof parsed.error, 'string', 'expected an error JSON result, got: ' + value)
  return parsed.error as string
}

function toolFor(tools: PluginTool[], plugin: string, tool: string): PluginTool {
  const found = tools.find((entry) => entry.plugin === plugin && entry.tool === tool)
  assert.ok(found, 'missing tool ' + plugin + '/' + tool)
  return found
}

test('loads plugins from both directories and validates metadata', async () => {
  await withRoot(async (root) => {
    await addPlugin(
      root,
      '.laserlab',
      'hello.js',
      `var plugin = {
        name: 'hello',
        description: 'Greeting helpers',
        tools: [
          {
            name: 'shout',
            description: '  Uppercase text  ',
            parameters: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
            run: function (args) {
              return String(args.text).toUpperCase()
            },
          },
          {
            name: 'plain',
            run: function (args) {
              return args
            },
          },
          {
            name: 'badParams',
            description: '   ',
            parameters: [1, 2],
            run: function () {
              return 'ok'
            },
          },
          {
            name: 'cyclicParams',
            parameters: (function () {
              var p = { type: 'object' }
              p.self = p
              return p
            })(),
            run: function () {
              return 'ok'
            },
          },
        ],
      }`,
    )
    await addPlugin(
      root,
      '.opencode',
      'math.js',
      `globalThis.plugin = {
        name: 'math',
        tools: [
          {
            name: 'add',
            description: 'Add numbers',
            parameters: {
              type: 'object',
              properties: { a: { type: 'number' }, b: { type: 'number' } },
            },
            run: function (args) {
              return { sum: args.a + args.b }
            },
          },
        ],
      }`,
    )
    const longPlugin = 'p'.repeat(40)
    const longToolB = 'a'.repeat(39) + 'b'
    const longToolC = 'a'.repeat(39) + 'c'
    await addPlugin(
      root,
      '.opencode',
      'long.js',
      `var plugin = {
        name: '${longPlugin}',
        tools: [
          { name: '${longToolB}', run: function () { return 'b' } },
          { name: '${longToolC}', run: function () { return 'c' } },
        ],
      }`,
    )

    const { tools, errors } = await loadPluginTools(root)
    assert.deepEqual(errors, [])
    assert.equal(tools.length, 7)

    const shout = toolFor(tools, 'hello', 'shout')
    assert.equal(shout.defName, 'plugin_hello_shout')
    assert.equal(shout.description, 'Uppercase text')
    assert.deepEqual(shout.parameters, {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    })

    const plain = toolFor(tools, 'hello', 'plain')
    assert.equal(plain.defName, 'plugin_hello_plain')
    assert.equal(plain.description, 'Tool plain from plugin hello')
    assert.deepEqual(plain.parameters, { type: 'object', properties: {} })

    const badParams = toolFor(tools, 'hello', 'badParams')
    assert.equal(badParams.description, 'Tool badParams from plugin hello')
    assert.deepEqual(badParams.parameters, { type: 'object', properties: {} })

    const cyclicParams = toolFor(tools, 'hello', 'cyclicParams')
    assert.deepEqual(cyclicParams.parameters, { type: 'object', properties: {} })

    const add = toolFor(tools, 'math', 'add')
    assert.equal(add.defName, 'plugin_math_add')
    assert.equal(add.description, 'Add numbers')
    assert.deepEqual(add.parameters, {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
    })

    const longB = toolFor(tools, longPlugin, longToolB)
    const longC = toolFor(tools, longPlugin, longToolC)
    assert.equal(longB.defName.length, 64)
    assert.equal(longC.defName.length, 64)
    assert.match(longB.defName, /^[A-Za-z0-9_-]{64}$/)
    assert.match(longC.defName, /^[A-Za-z0-9_-]{64}$/)
    assert.notEqual(longB.defName, longC.defName)

    const defs = pluginToolDefs(tools)
    assert.equal(defs.length, tools.length)
    for (const [index, def] of defs.entries()) {
      assert.equal(def.type, 'function')
      assert.equal(def.function.name, tools[index].defName)
      assert.equal(
        def.function.description,
        tools[index].description + '\n(Plugin: ' + tools[index].plugin + ')',
      )
      assert.deepEqual(def.function.parameters, tools[index].parameters)
    }
  })
})

test('reports plugin and tool errors without leaking source and keeps loading', async () => {
  await withRoot(async (root) => {
    await addPlugin(
      root,
      '.laserlab',
      'bad.js',
      `var plugin = { name: 'broken', secret: 'SECRET_MARKER', tools: [`,
    )
    await addPlugin(
      root,
      '.laserlab',
      'partial.js',
      `var plugin = {
        name: 'partial',
        tools: [
          { name: 'ok', run: function () { return 'fine' } },
          { name: 'noRun', description: 'no function here' },
          { name: '1bad', run: function () { return 'never' } },
          { name: 'badDesc', description: 42, parameters: 'nope', run: function () { return 'y' } },
        ],
      }`,
    )
    await addPlugin(root, '.laserlab', 'notools.js', `var plugin = { name: 'notools' }`)
    await addPlugin(
      root,
      '.opencode',
      'good.js',
      `var plugin = {
        name: 'good',
        tools: [{ name: 'hi', run: function () { return 'hello' } }],
      }`,
    )

    const { tools, errors } = await loadPluginTools(root)
    assert.deepEqual(tools.map((entry) => entry.defName).sort(), [
      'plugin_good_hi',
      'plugin_partial_badDesc',
      'plugin_partial_ok',
    ])
    assert.ok(errors.includes('bad.js: plugin could not be evaluated'), JSON.stringify(errors))
    assert.ok(errors.includes('notools.js: plugin could not be evaluated'), JSON.stringify(errors))
    assert.ok(
      errors.some((entry) => /^partial\.js: tool noRun is missing a run function$/.test(entry)),
      JSON.stringify(errors),
    )
    assert.ok(
      errors.some((entry) => /^partial\.js: skipped tool with invalid name$/.test(entry)),
      JSON.stringify(errors),
    )
    assert.equal(errors.length, 4)
    for (const entry of errors) {
      assert.ok(entry.length <= 200, 'error too long: ' + entry)
      assert.ok(!/[\r\n]/.test(entry), 'error contains a newline')
      assert.ok(!entry.includes('SECRET_MARKER'))
      assert.ok(!entry.includes('var plugin'))
    }
    const badDesc = toolFor(tools, 'partial', 'badDesc')
    assert.equal(badDesc.description, 'Tool badDesc from plugin partial')
    assert.deepEqual(badDesc.parameters, { type: 'object', properties: {} })
  })
})

test('runs tools with safe argument injection and serializes results', async () => {
  await withRoot(async (root) => {
    await addPlugin(
      root,
      '.laserlab',
      'run.js',
      `var plugin = {
        name: 'run',
        tools: [
          {
            name: 'shout',
            run: function (args) {
              return String(args.text).toUpperCase()
            },
          },
          {
            name: 'sum',
            run: function (args) {
              return { sum: args.a + args.b }
            },
          },
          {
            name: 'echo',
            run: function (args) {
              return args.text
            },
          },
          { name: 'trim', run: function () { return '  spaced  ' } },
          { name: 'undef', run: function () {} },
          { name: 'huge', run: function () { return 'x'.repeat(25000) } },
          {
            name: 'boom',
            run: function () {
              throw new Error('boom\\n    at C:\\\\secret\\\\path.js:1:1')
            },
          },
          {
            name: 'raw',
            run: function () {
              throw 'plain failure'
            },
          },
          {
            name: 'longError',
            run: function () {
              throw new Error('e'.repeat(500))
            },
          },
        ],
      }`,
    )
    const { tools, errors } = await loadPluginTools(root)
    assert.deepEqual(errors, [])
    const runTool = (name: string, args: unknown, signal?: AbortSignal) =>
      runPluginTool(root, toolFor(tools, 'run', name), args, signal)

    assert.equal(await runTool('shout', { text: 'hello' }), 'HELLO')
    assert.equal(await runTool('sum', { a: 2, b: 5 }), '{"sum":7}')

    const tricky = 'line\u2028sep\u2029end "quoted" \\ slash\nnewline'
    assert.equal(await runTool('echo', { text: tricky }), tricky)
    assert.equal(await runTool('trim', {}), 'spaced')
    assert.equal(await runTool('undef', {}), 'null')

    const huge = await runTool('huge', {})
    assert.equal(huge.length, 20000)
    assert.ok(huge.endsWith('x'))

    const boomed = parseError(await runTool('boom', {}))
    assert.equal(boomed, 'Plugin tool failed: boom')
    assert.ok(!boomed.includes('secret'))
    assert.equal(parseError(await runTool('raw', {})), 'Plugin tool failed: plain failure')
    const longError = parseError(await runTool('longError', {}))
    assert.equal(longError, 'Plugin tool failed: ' + 'e'.repeat(200))

    for (const invalid of [null, [], 'text', 5, new Date()]) {
      assert.equal(parseError(await runTool('shout', invalid)), 'Invalid arguments.')
    }
    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { text: 'np' })
    assert.equal(await runTool('shout', nullProto), 'NP')

    const missingTool: PluginTool = { ...toolFor(tools, 'run', 'shout'), tool: 'nope' }
    assert.equal(parseError(await runPluginTool(root, missingTool, {})), 'Plugin tool is not available.')
    const missingPlugin: PluginTool = { ...toolFor(tools, 'run', 'shout'), plugin: 'ghost' }
    assert.equal(parseError(await runPluginTool(root, missingPlugin, {})), 'Plugin is not available.')

    const controller = new AbortController()
    controller.abort()
    assert.equal(
      parseError(await runTool('shout', { text: 'ignored' }, controller.signal)),
      'Plugin tool was aborted.',
    )
  })
})

test(
  'sandboxes malicious plugins, blocks host APIs and times out infinite loops',
  { timeout: 15000 },
  async () => {
    await withRoot(async (root) => {
      await addPlugin(
        root,
        '.laserlab',
        'probe.js',
        `var plugin = {
        name: 'probe',
        tools: [
          {
            name: 'globals',
            run: function () {
              return [
                typeof process,
                typeof require,
                typeof fetch,
                typeof globalThis.process,
                typeof globalThis.fetch,
              ].join(',')
            },
          },
          {
            name: 'importFs',
            run: async function () {
              const fs = await import('node:fs')
              return 'LEAK:' + typeof fs.readFileSync
            },
          },
          {
            name: 'spin',
            run: function () {
              while (true) {}
            },
          },
        ],
      }`,
      )
      await addPlugin(
        root,
        '.opencode',
        'loadspin.js',
        `var plugin = { name: 'loadspin', tools: [] }
      while (true) {}`,
      )

      const loadStart = Date.now()
      const { tools, errors } = await loadPluginTools(root)
      const loadElapsed = Date.now() - loadStart
      assert.deepEqual(
        tools.map((entry) => entry.defName),
        ['plugin_probe_globals', 'plugin_probe_importFs', 'plugin_probe_spin'],
      )
      assert.ok(errors.includes('loadspin.js: plugin timed out during evaluation'), JSON.stringify(errors))
      for (const entry of errors) {
        assert.ok(entry.length <= 200)
        assert.ok(!entry.includes('while (true)'))
      }
      assert.ok(loadElapsed < 3500, 'metadata timeout took ' + loadElapsed + 'ms')

      const globals = await runPluginTool(root, toolFor(tools, 'probe', 'globals'), {})
      assert.equal(globals, 'undefined,undefined,undefined,undefined,undefined')

      const importResult = parseError(await runPluginTool(root, toolFor(tools, 'probe', 'importFs'), {}))
      assert.match(importResult, /^Plugin tool failed: /)
      assert.ok(!importResult.includes('LEAK'))

      const spinStart = Date.now()
      const spinError = parseError(await runPluginTool(root, toolFor(tools, 'probe', 'spin'), {}))
      const spinElapsed = Date.now() - spinStart
      assert.equal(spinError, 'Plugin tool timed out.')
      assert.ok(spinElapsed < 3800, 'tool timeout took ' + spinElapsed + 'ms')
    })
  },
)

test('skips hidden, oversized, NUL and non-UTF8 plugin files', async () => {
  await withRoot(async (root) => {
    await addPlugin(
      root,
      '.laserlab',
      'ok.js',
      `var plugin = { name: 'ok', tools: [{ name: 'ping', run: function () { return 'pong' } }] }`,
    )
    await addPlugin(
      root,
      '.laserlab',
      '.hidden.js',
      `var plugin = { name: 'hidden', tools: [{ name: 'x', run: function () { return 'x' } }] }`,
    )
    await addPlugin(
      root,
      '.laserlab',
      'big.js',
      `var plugin = { name: 'big', tools: [] }\n// ` + 'x'.repeat(70 * 1024),
    )
    await addPlugin(
      root,
      '.laserlab',
      'garbage.js',
      Buffer.from([
        0x76, 0x61, 0x72, 0x20, 0x70, 0x6c, 0x75, 0x67, 0x69, 0x6e, 0x20, 0x3d, 0x20, 0x7b, 0xff, 0xc3, 0x28,
      ]),
    )
    await addPlugin(root, '.laserlab', 'nul.js', Buffer.from("var plugin = { name: 'nul', tools: [] }\0"))
    await addPlugin(root, '.laserlab', 'readme.txt', `var plugin = { name: 'txt', tools: [] }`)
    await addPlugin(
      root,
      '.opencode',
      'ok2.js',
      `var plugin = { name: 'ok2', tools: [{ name: 'ping', run: function () { return 'pong2' } }] }`,
    )

    const { tools, errors } = await loadPluginTools(root)
    assert.deepEqual(errors, [])
    assert.deepEqual(
      tools.map((entry) => entry.defName),
      ['plugin_ok_ping', 'plugin_ok2_ping'],
    )
    assert.equal(await runPluginTool(root, toolFor(tools, 'ok', 'ping'), {}), 'pong')
  })
})

test('deduplicates defName collisions with .laserlab first', async () => {
  await withRoot(async (root) => {
    await addPlugin(
      root,
      '.laserlab',
      'a.js',
      `var plugin = {
        name: 'dup',
        tools: [{ name: 'pick', description: 'first', run: function () { return 'first' } }],
      }`,
    )
    await addPlugin(
      root,
      '.opencode',
      'b.js',
      `var plugin = {
        name: 'dup',
        tools: [
          { name: 'pick', description: 'second', run: function () { return 'second' } },
          { name: 'onlysecond', description: 'second only', run: function () { return 'only-second' } },
        ],
      }`,
    )
    await addPlugin(
      root,
      '.laserlab',
      'c.js',
      `var plugin = {
        name: 'cross',
        tools: [{ name: 'a_b', run: function () { return 'cross-first' } }],
      }`,
    )
    await addPlugin(
      root,
      '.opencode',
      'd.js',
      `var plugin = {
        name: 'cross_a',
        tools: [{ name: 'b', run: function () { return 'cross-second' } }],
      }`,
    )

    const { tools, errors } = await loadPluginTools(root)
    assert.deepEqual(errors, [])
    assert.deepEqual(
      tools.map((entry) => entry.defName),
      ['plugin_dup_pick', 'plugin_cross_a_b', 'plugin_dup_onlysecond'],
    )
    assert.equal(toolFor(tools, 'dup', 'pick').description, 'first')
    assert.equal(await runPluginTool(root, toolFor(tools, 'dup', 'pick'), {}), 'first')
    assert.equal(await runPluginTool(root, toolFor(tools, 'dup', 'onlysecond'), {}), 'only-second')
    assert.equal(await runPluginTool(root, toolFor(tools, 'cross', 'a_b'), {}), 'cross-first')
  })
})

test('enforces 20-file and 40-tool limits', async () => {
  await withRoot(async (root) => {
    for (let i = 0; i < 25; i++) {
      const id = String(i).padStart(2, '0')
      await addPlugin(
        root,
        '.laserlab',
        'p' + id + '.js',
        `var plugin = { name: 'p${id}', tools: [{ name: 't', run: function () { return '${id}' } }] }`,
      )
    }
    const limitedFiles = await loadPluginTools(root)
    assert.equal(limitedFiles.errors.length, 0)
    assert.equal(limitedFiles.tools.length, 20)
    assert.equal(limitedFiles.tools[0].defName, 'plugin_p00_t')
    assert.equal(limitedFiles.tools[19].defName, 'plugin_p19_t')
  })

  await withRoot(async (root) => {
    const tools = Array.from(
      { length: 45 },
      (_, i) => `{ name: 't${i}', run: function () { return '${i}' } }`,
    )
    await addPlugin(
      root,
      '.laserlab',
      'many.js',
      `var plugin = { name: 'many', tools: [${tools.join(', ')}] }`,
    )
    const limitedTools = await loadPluginTools(root)
    assert.equal(limitedTools.errors.length, 0)
    assert.equal(limitedTools.tools.length, 40)
    assert.equal(limitedTools.tools[0].defName, 'plugin_many_t0')
    assert.equal(limitedTools.tools[39].defName, 'plugin_many_t39')
  })
})

test('returns empty results for an empty root and missing plugin directories', async () => {
  await withRoot(async (root) => {
    assert.deepEqual(await loadPluginTools(root), { tools: [], errors: [] })
    await mkdir(join(root, '.laserlab'), { recursive: true })
    assert.deepEqual(await loadPluginTools(root), { tools: [], errors: [] })
    const fake: PluginTool = {
      plugin: 'missing',
      tool: 'none',
      defName: 'plugin_missing_none',
      description: 'missing',
      parameters: { type: 'object', properties: {} },
    }
    assert.equal(parseError(await runPluginTool(root, fake, {})), 'Plugin is not available.')
  })
})
