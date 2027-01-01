import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test, { after } from 'node:test'
import { projectAgents } from '../server/agents'

const fixtures = path.resolve('tests', 'fixtures')
const temps: string[] = []

async function tempWorkspace() {
  await mkdir(fixtures, { recursive: true })
  const base = await mkdtemp(path.resolve(fixtures, 'agents-'))
  temps.push(base)
  const project = path.join(base, 'project')
  const home = path.join(base, 'home')
  await mkdir(project, { recursive: true })
  await mkdir(home, { recursive: true })
  return { base, project, home }
}

async function put(file: string, content: string | Uint8Array) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content)
}

after(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true })
})

const line = (...parts: string[]) => parts.join('\n')

const builtinExplainer = {
  name: 'explainer',
  description: 'Explains code without changing it',
  mode: 'all',
  system:
    'Explain the relevant code clearly and concisely with short examples. Do not edit files or run commands.',
  permissions: [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
  ],
  source: 'built-in',
}

const builtinReviewer = {
  name: 'reviewer',
  description: 'Read-only code reviewer',
  mode: 'subagent',
  system:
    'Review the requested code or changes for correctness, regressions, security issues and missing tests. Report findings in severity order with file paths. Do not edit files or run commands.',
  permissions: [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
  ],
  source: 'built-in',
}

const builtins = [builtinExplainer, builtinReviewer]

test('markdown agents parse frontmatter, nested names and defaults', async () => {
  const { project, home } = await tempWorkspace()
  const agents = path.join(project, '.opencode', 'agents')
  await put(
    path.join(agents, 'reviewer.md'),
    line(
      '---',
      'name: code-reviewer',
      'description: "Reviews code changes"',
      'mode: subagent',
      "model: 'fortytwo/laser-blue#fast'",
      '---',
      '',
      'Review the diff carefully.',
      '',
    ),
  )
  await put(
    path.join(agents, 'team', 'nested', 'planner.md'),
    line('---', 'mode: primary', '---', 'Plan   the work', 'across lines.', ''),
  )
  await put(path.join(agents, 'defaults.md'), '  First   line\n  second line\n  third line\n')

  const found = await projectAgents(project, home)
  assert.deepEqual(found, [
    {
      name: 'code-reviewer',
      description: 'Reviews code changes',
      mode: 'subagent',
      model: 'fortytwo/laser-blue#fast',
      system: 'Review the diff carefully.',
      permissions: [],
      source: '.opencode/agents/reviewer.md',
    },
    {
      name: 'defaults',
      description: 'First line second line third line',
      mode: 'all',
      system: 'First   line\n  second line\n  third line',
      permissions: [],
      source: '.opencode/agents/defaults.md',
    },
    builtinExplainer,
    builtinReviewer,
    {
      name: 'team/nested/planner',
      description: 'Plan the work across lines.',
      mode: 'primary',
      system: 'Plan   the work\nacross lines.',
      permissions: [],
      source: '.opencode/agents/team/nested/planner.md',
    },
  ])
  assert.ok(!('model' in found[1]))
})

test('invalid frontmatter values fall back to defaults', async () => {
  const { project, home } = await tempWorkspace()
  const agents = path.join(project, '.opencode', 'agents')
  await put(
    path.join(agents, 'helper.md'),
    line('---', 'name: "bad name!"', 'mode: turbo', 'model: "   "', '---', '', 'Do the helpful thing.', ''),
  )
  const longBody = 'word '.repeat(40).trim()
  await put(path.join(agents, 'long.md'), `---\nmode: PRIMARY\n---\n${longBody}\n`)

  const found = await projectAgents(project, home)
  assert.deepEqual(found, [
    builtinExplainer,
    {
      name: 'helper',
      description: 'Do the helpful thing.',
      mode: 'all',
      system: 'Do the helpful thing.',
      permissions: [],
      source: '.opencode/agents/helper.md',
    },
    {
      name: 'long',
      description: longBody.slice(0, 100),
      mode: 'all',
      system: longBody,
      permissions: [],
      source: '.opencode/agents/long.md',
    },
    builtinReviewer,
  ])
})

test('project agents override global agents with the same name', async () => {
  const { project, home } = await tempWorkspace()
  await put(path.join(project, '.opencode', 'agents', 'shared.md'), 'Project version.\n')
  await put(path.join(home, '.config', 'opencode', 'agents', 'shared.md'), 'Global version.\n')
  await put(path.join(home, '.config', 'opencode', 'agents', 'global-only.md'), 'Global only.\n')
  await put(
    path.join(home, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({
      agents: {
        shared: { system: 'Global config version.' },
        'global-config': { system: 'From global config.' },
      },
    }),
  )
  await put(
    path.join(project, 'opencode.json'),
    JSON.stringify({
      agents: {
        'global-config': { system: 'Project config overrides global config.' },
      },
    }),
  )

  const found = await projectAgents(project, home)
  assert.deepEqual(found, [
    builtinExplainer,
    {
      name: 'global-config',
      description: 'Project config overrides global config.',
      mode: 'all',
      system: 'Project config overrides global config.',
      permissions: [],
      source: 'opencode.json',
    },
    {
      name: 'global-only',
      description: 'Global only.',
      mode: 'all',
      system: 'Global only.',
      permissions: [],
      source: '~/.config/opencode/agents/global-only.md',
    },
    builtinReviewer,
    {
      name: 'shared',
      description: 'Project version.',
      mode: 'all',
      system: 'Project version.',
      permissions: [],
      source: '.opencode/agents/shared.md',
    },
  ])
})

test('config agents load from JSONC with comments, permissions and prompt alias', async () => {
  const { project, home } = await tempWorkspace()
  await put(
    path.join(project, 'opencode.json'),
    line(
      '{',
      '  // Line comment',
      '  "agents": {',
      '    "planner": {',
      '      "description": "Plans work",',
      '      "mode": "primary",',
      '      "model": " fortytwo/laser-blue ",',
      '      /* block comment */',
      '      "system": "Plan carefully.",',
      '      "permissions": [',
      '        { "action": "read", "resource": "src/**", "effect": "allow" },',
      '        { "action": " bash ", "resource": "*", "effect": "deny" },',
      '        { "action": "edit", "resource": "docs/**", "effect": "ask" },',
      '        { "action": "", "resource": "x", "effect": "allow" },',
      '        { "action": "write", "resource": "", "effect": "allow" },',
      '        { "action": "write", "resource": "x", "effect": "maybe" },',
      '        { "action": "write", "resource": "x" },',
      '        { "action": 5, "resource": "x", "effect": "allow" },',
      `        { "action": "${'a'.repeat(121)}", "resource": "x", "effect": "allow" },`,
      '        "not-an-object",',
      '      ],',
      '    },',
      '    "prompt-only": {',
      '      "prompt": "Use the prompt alias.",',
      '      "permissions": { "action": "read", "resource": "x", "effect": "allow" },',
      '    },',
      '    "both": {',
      '      "system": "From system.",',
      '      "prompt": "From prompt.",',
      '    },',
      '    "description-only": {',
      '      "description": " Kept by description ",',
      '    },',
      '    "empty": { "description": "   ", "system": "   " },',
      '  },',
      '}',
    ),
  )

  const found = await projectAgents(project, home)
  assert.deepEqual(found, [
    {
      name: 'both',
      description: 'From system.',
      mode: 'all',
      system: 'From system.',
      permissions: [],
      source: 'opencode.json',
    },
    {
      name: 'description-only',
      description: 'Kept by description',
      mode: 'all',
      system: '',
      permissions: [],
      source: 'opencode.json',
    },
    builtinExplainer,
    {
      name: 'planner',
      description: 'Plans work',
      mode: 'primary',
      model: 'fortytwo/laser-blue',
      system: 'Plan carefully.',
      permissions: [
        { action: 'read', resource: 'src/**', effect: 'allow' },
        { action: 'bash', resource: '*', effect: 'deny' },
        { action: 'edit', resource: 'docs/**', effect: 'ask' },
      ],
      source: 'opencode.json',
    },
    {
      name: 'prompt-only',
      description: 'Use the prompt alias.',
      mode: 'all',
      system: 'Use the prompt alias.',
      permissions: [],
      source: 'opencode.json',
    },
    builtinReviewer,
  ])
})

test('home config, .opencode JSONC config and system cap are honored', async () => {
  const { project, home } = await tempWorkspace()
  await put(
    path.join(home, '.config', 'opencode', 'opencode.jsonc'),
    line(
      '{',
      '  // home config',
      '  "agents": {',
      '    "global-jsonc": { "prompt": "Global jsonc prompt." }',
      '  }',
      '}',
    ),
  )
  await put(
    path.join(project, 'opencode.json'),
    JSON.stringify({ agents: { 'root-json': { description: 'Root json agent' } } }),
  )
  await put(
    path.join(project, '.opencode', 'opencode.jsonc'),
    line('{', '  "agents": {', `    "huge": { "system": "${'s'.repeat(25000)}" },`, '  },', '}'),
  )

  const found = await projectAgents(project, home)
  assert.deepEqual(
    found.map((agent) => agent.name),
    ['explainer', 'global-jsonc', 'huge', 'reviewer', 'root-json'],
  )
  const huge = found.find((agent) => agent.name === 'huge')
  assert.equal(huge?.system.length, 24000)
  assert.equal(huge?.description, 's'.repeat(100))
  assert.equal(huge?.source, '.opencode/opencode.jsonc')
  assert.equal(
    found.find((agent) => agent.name === 'global-jsonc')?.source,
    '~/.config/opencode/opencode.jsonc',
  )
  assert.equal(found.find((agent) => agent.name === 'root-json')?.source, 'opencode.json')
})

test('unsafe markdown files and secret config entries are skipped', async () => {
  const { project, home } = await tempWorkspace()
  const dir = path.join(project, '.opencode', 'agents')
  await put(path.join(dir, 'safe.md'), 'Safe agent.\n')
  await put(path.join(dir, 'token-leak.md'), 'api_key: "sk-' + 'a'.repeat(36) + '"\n')
  await put(path.join(dir, 'empty.md'), line('---', 'description: Empty body', '---', '', '   ', ''))
  await put(path.join(dir, 'oversized.md'), 'x'.repeat(64 * 1024 + 1))
  await put(path.join(dir, 'binary.md'), Buffer.from([0x23, 0x00, 0x41]))
  await put(path.join(dir, 'invalid-utf8.md'), Buffer.from([0xff, 0xfe, 0xfd]))

  const envKey = 'OPENAI_API_KEY'
  const previous = process.env[envKey]
  const secret = 'agents-test-provider-secret-value'
  process.env[envKey] = secret
  try {
    await put(path.join(dir, 'provider-secret.md'), `Never mention ${secret}.\n`)
    await put(
      path.join(project, 'opencode.json'),
      JSON.stringify({
        agents: {
          'env-secret': { system: `Never mention ${secret}.` },
          'config-safe': { system: 'Config safe agent.' },
        },
      }),
    )
    const found = await projectAgents(project, home)
    assert.deepEqual(
      found.map((agent) => agent.name),
      ['config-safe', 'explainer', 'reviewer', 'safe'],
    )
    assert.equal(found.find((agent) => agent.name === 'safe')?.system, 'Safe agent.')
  } finally {
    if (previous === undefined) delete process.env[envKey]
    else process.env[envKey] = previous
  }
})

test('hidden folders, node_modules and overly deep markdown are skipped', async () => {
  const { project, home } = await tempWorkspace()
  const dir = path.join(project, '.opencode', 'agents')
  await put(path.join(dir, 'visible.md'), 'Visible.\n')
  await put(path.join(dir, '.hidden', 'secret.md'), 'Hidden dir.\n')
  await put(path.join(dir, '.hidden.md'), 'Hidden file.\n')
  await put(path.join(dir, 'node_modules', 'pkg.md'), 'Dependency.\n')
  await put(path.join(dir, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'deep.md'), 'Depth six.\n')
  await put(path.join(dir, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'too-deep.md'), 'Depth seven.\n')

  const found = await projectAgents(project, home)
  assert.deepEqual(
    found.map((agent) => agent.name),
    ['d1/d2/d3/d4/d5/d6/deep', 'explainer', 'reviewer', 'visible'],
  )
})

test('missing roots, empty inputs and invalid configs resolve to built-ins', async () => {
  const { project, home } = await tempWorkspace()
  assert.deepEqual(await projectAgents(project, home), builtins)
  assert.deepEqual(await projectAgents(path.join(project, 'missing'), path.join(home, 'missing')), builtins)
  assert.deepEqual(await projectAgents('', ''), builtins)

  await put(path.join(project, 'opencode.json'), '{ not valid json')
  await put(path.join(home, '.config', 'opencode', 'opencode.json'), '{"agents": []}')
  assert.deepEqual(await projectAgents(project, home), builtins)

  await assert.rejects(projectAgents(undefined as unknown as string, home), TypeError)
})

test('config agent name validation rejects bad keys and empty entries', async () => {
  const { project, home } = await tempWorkspace()
  await put(
    path.join(project, 'opencode.json'),
    JSON.stringify({
      agents: {
        'good-name_1': { description: 'Valid' },
        'team/reviewer': { prompt: 'Nested config name.' },
        'bad name': { prompt: 'Space is invalid.' },
        'bad.name': { prompt: 'Dot is invalid.' },
        '': { prompt: 'Empty key is invalid.' },
        ['a'.repeat(81)]: { prompt: 'Too long.' },
        'bad!key': { prompt: 'Punctuation is invalid.' },
        'not-object': 'text',
        'empty-agent': { description: '  ', system: '   ' },
      },
    }),
  )

  const found = await projectAgents(project, home)
  assert.deepEqual(
    found.map((agent) => agent.name),
    ['explainer', 'good-name_1', 'reviewer', 'team/reviewer'],
  )
})

test('agents are sorted by name and capped at 50', async () => {
  const { project, home } = await tempWorkspace()
  const dir = path.join(project, '.opencode', 'agents')
  for (let i = 0; i < 55; i++) {
    const name = `agent-${String(i).padStart(2, '0')}`
    await put(path.join(dir, `${name}.md`), `Body for ${name}.\n`)
  }
  const found = await projectAgents(project, home)
  assert.equal(found.length, 50)
  assert.equal(found[0].name, 'agent-00')
  assert.equal(found[49].name, 'agent-49')

  const mixed = await tempWorkspace()
  await put(path.join(mixed.project, '.opencode', 'agents', 'middle.md'), 'Middle.\n')
  await put(
    path.join(mixed.project, 'opencode.json'),
    JSON.stringify({ agents: { zeta: { description: 'Last' }, alpha: { description: 'First' } } }),
  )
  const sorted = await projectAgents(mixed.project, mixed.home)
  assert.deepEqual(
    sorted.map((agent) => agent.name),
    ['alpha', 'explainer', 'middle', 'reviewer', 'zeta'],
  )

  const priority = await tempWorkspace()
  const priorityDir = path.join(priority.project, '.opencode', 'agents')
  for (let i = 0; i < 50; i++) {
    const name = `zed-${String(i).padStart(2, '0')}`
    await put(path.join(priorityDir, `${name}.md`), `Body for ${name}.\n`)
  }
  const customOnly = await projectAgents(priority.project, priority.home)
  assert.equal(customOnly.length, 50)
  assert.equal(customOnly[0].name, 'zed-00')
  assert.equal(customOnly[49].name, 'zed-49')
})

test('built-in read-only agents are available without agent files', async () => {
  const { project, home } = await tempWorkspace()
  const found = await projectAgents(project, home)
  assert.deepEqual(found, builtins)
  const explainer = found.find((agent) => agent.name === 'explainer')
  assert.equal(explainer?.mode, 'all')
  assert.equal(explainer?.source, 'built-in')
  assert.deepEqual(explainer?.permissions, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
  ])
  assert.ok(explainer && !('model' in explainer))
  const reviewer = found.find((agent) => agent.name === 'reviewer')
  assert.equal(reviewer?.mode, 'subagent')
  assert.equal(reviewer?.source, 'built-in')
  assert.deepEqual(reviewer?.permissions, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
  ])
  assert.ok(reviewer && !('model' in reviewer))
})

test('custom agents override built-ins completely', async () => {
  const { project, home } = await tempWorkspace()
  await put(
    path.join(project, '.opencode', 'agents', 'reviewer.md'),
    line('---', 'description: Custom reviewer', 'mode: primary', '---', 'Review only the custom way.', ''),
  )
  const found = await projectAgents(project, home)
  assert.deepEqual(
    found.map((agent) => agent.name),
    ['explainer', 'reviewer'],
  )
  const reviewers = found.filter((agent) => agent.name === 'reviewer')
  assert.equal(reviewers.length, 1)
  assert.deepEqual(reviewers[0], {
    name: 'reviewer',
    description: 'Custom reviewer',
    mode: 'primary',
    system: 'Review only the custom way.',
    permissions: [],
    source: '.opencode/agents/reviewer.md',
  })
})
