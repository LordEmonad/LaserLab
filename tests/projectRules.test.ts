import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test, { after } from 'node:test'
import { projectRules } from '../server/projectRules'

const fixtures = path.resolve('tests', 'fixtures')
const temps: string[] = []

async function tempProject() {
  await mkdir(fixtures, { recursive: true })
  const base = await mkdtemp(path.resolve(fixtures, 'rules-'))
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

test('project AGENTS.md wins over CLAUDE.md and CLAUDE.md is the fallback', async () => {
  const preferred = await tempProject()
  await put(path.join(preferred.project, 'AGENTS.md'), 'Use AGENTS rules.\n')
  await put(path.join(preferred.project, 'CLAUDE.md'), 'Use CLAUDE rules.\n')
  const preferredRules = await projectRules(preferred.project, preferred.home)
  assert.equal(preferredRules.instructions, '# Instructions from AGENTS.md\n\nUse AGENTS rules.')
  assert.deepEqual(preferredRules.sources, ['AGENTS.md'])

  const fallback = await tempProject()
  await put(path.join(fallback.project, 'CLAUDE.md'), 'Use CLAUDE rules.\n')
  const fallbackRules = await projectRules(fallback.project, fallback.home)
  assert.equal(fallbackRules.instructions, '# Instructions from CLAUDE.md\n\nUse CLAUDE rules.')
  assert.deepEqual(fallbackRules.sources, ['CLAUDE.md'])
})

test('global instructions come before project instructions', async () => {
  const { project, home } = await tempProject()
  await put(path.join(home, '.config', 'opencode', 'AGENTS.md'), 'Global OpenCode rules.\n')
  await put(path.join(home, '.claude', 'CLAUDE.md'), 'Global Claude rules.\n')
  await put(path.join(project, 'AGENTS.md'), 'Project rules.\n')
  const rules = await projectRules(project, home)
  assert.equal(
    rules.instructions,
    [
      '# Instructions from ~/.config/opencode/AGENTS.md',
      '',
      'Global OpenCode rules.',
      '',
      '---',
      '',
      '# Instructions from AGENTS.md',
      '',
      'Project rules.',
    ].join('\n'),
  )
  assert.deepEqual(rules.sources, ['~/.config/opencode/AGENTS.md', 'AGENTS.md'])
})

test('global CLAUDE.md is used when OpenCode AGENTS.md is absent', async () => {
  const { project, home } = await tempProject()
  await put(path.join(home, '.claude', 'CLAUDE.md'), 'Claude home rules.\n')
  await put(path.join(project, 'CLAUDE.md'), 'Claude project rules.\n')
  const rules = await projectRules(project, home)
  assert.deepEqual(rules.sources, ['~/.claude/CLAUDE.md', 'CLAUDE.md'])
  assert.equal(
    rules.instructions,
    [
      '# Instructions from ~/.claude/CLAUDE.md',
      '',
      'Claude home rules.',
      '',
      '---',
      '',
      '# Instructions from CLAUDE.md',
      '',
      'Claude project rules.',
    ].join('\n'),
  )
})

test('unsafe instruction files are skipped silently', async () => {
  const { project, home } = await tempProject()
  await put(path.join(home, '.config', 'opencode', 'AGENTS.md'), 'Safe home rules.\n')
  await put(path.join(project, 'AGENTS.md'), 'api_key: "sk-' + 'a'.repeat(36) + '"\n')
  const partial = await projectRules(project, home)
  assert.equal(partial.instructions, '# Instructions from ~/.config/opencode/AGENTS.md\n\nSafe home rules.')
  assert.deepEqual(partial.sources, ['~/.config/opencode/AGENTS.md'])

  const unsafeInputs: (string | Uint8Array)[] = [
    'A'.repeat(64 * 1024 + 1),
    Buffer.from([0x23, 0x00, 0x41]),
    Buffer.from([0xff, 0xfe, 0xfd]),
  ]
  for (const content of unsafeInputs) {
    const fixture = await tempProject()
    await put(path.join(fixture.project, 'AGENTS.md'), content)
    const result = await projectRules(fixture.project, fixture.home)
    assert.equal(result.instructions, '')
    assert.deepEqual(result.sources, [])
  }
})

test('combined instructions stop at 24000 characters', async () => {
  const { project, home } = await tempProject()
  await put(path.join(project, 'AGENTS.md'), 'x'.repeat(30000))
  const rules = await projectRules(project, home)
  assert.ok(rules.instructions.endsWith('\n…[truncated]'))
  assert.equal(rules.instructions.length, 24000 + '\n…[truncated]'.length)
  assert.deepEqual(rules.sources, ['AGENTS.md'])
})

test('commands load frontmatter, nested names, project overrides and global fallbacks', async () => {
  const { project, home } = await tempProject()
  await put(
    path.join(project, '.opencode', 'commands', 'review.md'),
    line(
      '---',
      'description: "Project review"',
      "agent: 'code-reviewer'",
      'model: fortytwo/laser-blue',
      '---',
      '',
      'Review the diff carefully.',
      '',
    ),
  )
  await put(
    path.join(project, '.opencode', 'commands', 'team', 'deploy.md'),
    'Deploy the service.\n\nCheck health afterwards.\n',
  )
  await put(path.join(project, '.opencode', 'commands', 'leaky.md'), 'token = "ghp_' + 'b'.repeat(36) + '"\n')
  await put(path.join(project, '.opencode', 'command', 'project-legacy.md'), 'Project legacy command.\n')
  await put(
    path.join(home, '.config', 'opencode', 'commands', 'review.md'),
    line('---', 'description: Global review', '---', 'Global review body.', ''),
  )
  await put(
    path.join(home, '.config', 'opencode', 'commands', 'explain.md'),
    line('---', 'description: Explain code', 'agent: explainer', '---', 'Explain this.', ''),
  )
  await put(path.join(home, '.config', 'opencode', 'command', 'legacy.md'), 'Legacy global command.\n')

  const rules = await projectRules(project, home)
  assert.deepEqual(
    rules.commands.map((command) => command.name),
    ['explain', 'legacy', 'project-legacy', 'review', 'team/deploy'],
  )
  assert.deepEqual(
    rules.commands.find((command) => command.name === 'review'),
    {
      name: 'review',
      description: 'Project review',
      template: 'Review the diff carefully.',
      agent: 'code-reviewer',
      model: 'fortytwo/laser-blue',
    },
  )
  assert.deepEqual(
    rules.commands.find((command) => command.name === 'team/deploy'),
    {
      name: 'team/deploy',
      description: 'Deploy the service. Check health afterwards.',
      template: 'Deploy the service.\n\nCheck health afterwards.',
    },
  )
  assert.deepEqual(
    rules.commands.find((command) => command.name === 'explain'),
    { name: 'explain', description: 'Explain code', template: 'Explain this.', agent: 'explainer' },
  )
  assert.deepEqual(
    rules.commands.find((command) => command.name === 'legacy'),
    { name: 'legacy', description: 'Legacy global command.', template: 'Legacy global command.' },
  )
  assert.deepEqual(
    rules.commands.find((command) => command.name === 'project-legacy'),
    {
      name: 'project-legacy',
      description: 'Project legacy command.',
      template: 'Project legacy command.',
    },
  )
})

test('commands are capped at 50 and skip unsafe files', async () => {
  const { project, home } = await tempProject()
  for (let i = 0; i < 55; i++) {
    const name = `cmd-${String(i).padStart(2, '0')}`
    await put(path.join(project, '.opencode', 'commands', `${name}.md`), `Body for ${name}.\n`)
  }
  await put(path.join(project, '.opencode', 'commands', 'binary.md'), Buffer.from([0x41, 0x00, 0x42]))
  const rules = await projectRules(project, home)
  assert.equal(rules.commands.length, 50)
  assert.equal(rules.commands[0].name, 'cmd-00')
  assert.equal(rules.commands[49].name, 'cmd-49')
  assert.ok(!rules.commands.some((command) => command.name === 'binary'))
})

test('skills load from SKILL.md directories and root markdown files with project overrides', async () => {
  const { project, home } = await tempProject()
  const skills = path.join(project, '.opencode', 'skills')
  await put(
    path.join(skills, 'git-release', 'SKILL.md'),
    line('---', 'name: git-release', 'description: Release helper', '---', '', 'Project release body.', ''),
  )
  await put(
    path.join(skills, 'loose.md'),
    line('---', 'description: "Loose skill"', '---', '', 'Loose body.', ''),
  )
  await put(
    path.join(skills, 'group', 'nested', 'SKILL.md'),
    line('---', 'description: Nested skill', '---', '', 'Nested body.', ''),
  )
  await put(
    path.join(skills, 'missing-desc', 'SKILL.md'),
    line('---', 'name: missing-desc', '---', '', 'No description here.', ''),
  )
  await put(
    path.join(skills, 'missing-desc', 'child', 'SKILL.md'),
    line('---', 'description: Child skill', '---', '', 'Child body.', ''),
  )
  await put(
    path.join(skills, 'leaky', 'SKILL.md'),
    line('---', 'description: Leaky skill', '---', '', 'sk-' + 'a'.repeat(36), ''),
  )
  await put(
    path.join(home, '.config', 'opencode', 'skills', 'git-release', 'SKILL.md'),
    line('---', 'description: Global release', '---', '', 'Global release body.', ''),
  )
  await put(
    path.join(home, '.config', 'opencode', 'skills', 'global-skill.md'),
    line('---', 'description: Global loose', '---', '', 'Global loose body.', ''),
  )
  const rules = await projectRules(project, home)
  assert.deepEqual(rules.skills, [
    {
      name: 'git-release',
      description: 'Release helper',
      body: 'Project release body.',
      path: '.opencode/skills/git-release/SKILL.md',
    },
    {
      name: 'global-skill',
      description: 'Global loose',
      body: 'Global loose body.',
      path: '~/.config/opencode/skills/global-skill.md',
    },
    {
      name: 'loose',
      description: 'Loose skill',
      body: 'Loose body.',
      path: '.opencode/skills/loose.md',
    },
    {
      name: 'nested',
      description: 'Nested skill',
      body: 'Nested body.',
      path: '.opencode/skills/group/nested/SKILL.md',
    },
  ])
})

test('skill bodies are capped at 8000 characters and grouping depth at 6', async () => {
  const { project, home } = await tempProject()
  const skills = path.join(project, '.opencode', 'skills')
  await put(path.join(skills, 'big', 'SKILL.md'), '---\ndescription: Big skill\n---\n' + 'b'.repeat(9000))
  await put(
    path.join(skills, 'one', 'two', 'three', 'four', 'five', 'six', 'SKILL.md'),
    '---\ndescription: Depth six\n---\nSix deep.\n',
  )
  await put(
    path.join(skills, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'SKILL.md'),
    '---\ndescription: Depth seven\n---\nToo deep.\n',
  )
  const rules = await projectRules(project, home)
  assert.deepEqual(
    rules.skills.map((skill) => skill.name),
    ['big', 'six'],
  )
  const big = rules.skills.find((skill) => skill.name === 'big')
  assert.equal(big?.body.length, 8000)
  assert.equal(rules.skills.find((skill) => skill.name === 'six')?.body, 'Six deep.')
  assert.equal(
    rules.skills.find((skill) => skill.name === 'six')?.path,
    '.opencode/skills/one/two/three/four/five/six/SKILL.md',
  )
})

test('skills are capped at 50', async () => {
  const { project, home } = await tempProject()
  const skills = path.join(project, '.opencode', 'skills')
  for (let i = 0; i < 55; i++) {
    const name = `skill-${String(i).padStart(2, '0')}`
    await put(path.join(skills, `${name}.md`), `---\ndescription: ${name}\n---\nBody ${name}.\n`)
  }
  const rules = await projectRules(project, home)
  assert.equal(rules.skills.length, 50)
  assert.equal(rules.skills[0].name, 'skill-00')
  assert.equal(rules.skills[49].name, 'skill-49')
})

test('missing roots and empty folders resolve with empty results', async () => {
  const { project, home } = await tempProject()
  assert.deepEqual(await projectRules(project, home), {
    instructions: '',
    sources: [],
    commands: [],
    skills: [],
  })
  assert.deepEqual(await projectRules(path.join(project, 'missing'), path.join(home, 'missing')), {
    instructions: '',
    sources: [],
    commands: [],
    skills: [],
  })
  assert.deepEqual(await projectRules('', ''), { instructions: '', sources: [], commands: [], skills: [] })
  await assert.rejects(projectRules(undefined as unknown as string, home), TypeError)
})
