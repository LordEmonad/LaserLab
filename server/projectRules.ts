import { isUtf8 } from 'node:buffer'
import { constants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { hasProviderSecret } from './providerPrivacy'
import { sensitiveText } from './repoSource'

export type ProjectCommand = {
  name: string
  description: string
  template: string
  agent?: string
  model?: string
}
export type ProjectSkill = { name: string; description: string; body: string; path: string }
export type ProjectRules = {
  instructions: string
  sources: string[]
  commands: ProjectCommand[]
  skills: ProjectSkill[]
}

const maxFileBytes = 64 * 1024
const maxInstructionChars = 24000
const maxSkillBodyChars = 8000
const maxCommands = 50
const maxSkills = 50
const maxSkillDepth = 6
const maxCommandDepth = 8
const maxEntries = 5000

type Budget = { entries: number }
type LabeledFile = { file: string; label: string }

async function lstatSafe(file: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(file)
  } catch {
    return
  }
}

async function plainDirectory(dir: string) {
  const info = await lstatSafe(dir)
  return !!info && info.isDirectory() && !info.isSymbolicLink()
}

async function listDir(dir: string): Promise<string[]> {
  if (!(await plainDirectory(dir))) return []
  try {
    const names = await fs.readdir(dir)
    return names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  } catch {
    return []
  }
}

// Only regular, non-link UTF-8 text without sensitive material is returned.
async function readTextFile(file: string): Promise<string | undefined> {
  try {
    const info = await fs.lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxFileBytes) return
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > maxFileBytes) return
      const buffer = Buffer.allocUnsafe(stat.size)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) return
        offset += bytesRead
      }
      if (buffer.includes(0) || !isUtf8(buffer)) return
      const text = buffer.toString('utf8')
      if (sensitiveText(text) || hasProviderSecret(text)) return
      return text
    } finally {
      await handle.close()
    }
  } catch {
    return
  }
}

function unquote(value: string) {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    (trimmed[0] === '"' || trimmed[0] === "'") &&
    trimmed[trimmed.length - 1] === trimmed[0]
  )
    return trimmed.slice(1, -1)
  return trimmed
}

function splitFrontmatter(text: string): { fields: Map<string, string>; body: string } {
  const source = text.replace(/^\uFEFF/, '')
  const fields = new Map<string, string>()
  const open = /^---\r?\n/.exec(source)
  if (!open) return { fields, body: source }
  const rest = source.slice(open[0].length)
  const close = /(?:^|\r?\n)---[ \t]*(?=\r?\n|$)/.exec(rest)
  if (!close) return { fields, body: source }
  for (const line of rest.slice(0, close.index).split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (match) fields.set(match[1].toLowerCase(), unquote(match[2]))
  }
  const body = rest.slice(close.index + close[0].length).replace(/^\r?\n/, '')
  return { fields, body }
}

async function firstExistingFile(candidates: LabeledFile[]) {
  for (const candidate of candidates) {
    const info = await lstatSafe(candidate.file)
    if (info && info.isFile() && !info.isSymbolicLink()) return candidate
  }
  return
}

async function loadInstructions(
  rootDir: string,
  homeDir: string,
): Promise<{ instructions: string; sources: string[] }> {
  const groups: LabeledFile[][] = []
  if (homeDir)
    groups.push([
      { file: path.join(homeDir, '.config', 'opencode', 'AGENTS.md'), label: '~/.config/opencode/AGENTS.md' },
      { file: path.join(homeDir, '.claude', 'CLAUDE.md'), label: '~/.claude/CLAUDE.md' },
    ])
  if (rootDir)
    groups.push([
      { file: path.join(rootDir, 'AGENTS.md'), label: 'AGENTS.md' },
      { file: path.join(rootDir, 'CLAUDE.md'), label: 'CLAUDE.md' },
    ])
  const parts: string[] = []
  const sources: string[] = []
  for (const group of groups) {
    const chosen = await firstExistingFile(group)
    if (!chosen) continue
    const text = await readTextFile(chosen.file)
    const content = text?.trim()
    if (!content) continue
    parts.push(`# Instructions from ${chosen.label}\n\n${content}`)
    sources.push(chosen.label)
  }
  let instructions = parts.join('\n\n---\n\n')
  if (instructions.length > maxInstructionChars)
    instructions = instructions.slice(0, maxInstructionChars) + '\n…[truncated]'
  return { instructions, sources }
}

async function collectCommands(
  dir: string,
  rel: string[],
  into: Map<string, ProjectCommand>,
  budget: Budget,
) {
  if (rel.length > maxCommandDepth || budget.entries <= 0) return
  for (const entry of await listDir(dir)) {
    if (budget.entries-- <= 0) return
    if (entry.startsWith('.') || entry === 'node_modules') continue
    const absolute = path.join(dir, entry)
    const info = await lstatSafe(absolute)
    if (!info || info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      await collectCommands(absolute, [...rel, entry], into, budget)
      continue
    }
    if (!info.isFile() || !/\.md$/i.test(entry)) continue
    const name = [...rel, entry.replace(/\.md$/i, '')].join('/')
    if (!name || into.has(name)) continue
    const text = await readTextFile(absolute)
    if (text === undefined) continue
    const { fields, body } = splitFrontmatter(text)
    const template = body.trim()
    const description =
      fields.get('description')?.trim() || template.replace(/\s*\r?\n\s*/g, ' ').slice(0, 100)
    const command: ProjectCommand = { name, description, template }
    const agent = fields.get('agent')?.trim()
    const model = fields.get('model')?.trim()
    if (agent) command.agent = agent
    if (model) command.model = model
    into.set(name, command)
  }
}

async function readSkill(
  file: string,
  fallbackName: string,
  pathLabel: string,
  useFrontmatterName: boolean,
): Promise<ProjectSkill | undefined> {
  const text = await readTextFile(file)
  if (text === undefined) return
  const { fields, body } = splitFrontmatter(text)
  const description = fields.get('description')?.trim()
  if (!description) return
  const frontmatterName = fields.get('name')?.trim()
  const name = (useFrontmatterName && frontmatterName) || fallbackName
  if (!name) return
  return { name, description, body: body.trim().slice(0, maxSkillBodyChars), path: pathLabel }
}

async function walkSkillDir(
  dir: string,
  rel: string[],
  depth: number,
  label: string,
  into: Map<string, ProjectSkill>,
  budget: Budget,
) {
  if (depth > maxSkillDepth || budget.entries <= 0) return
  const skillFile = path.join(dir, 'SKILL.md')
  const skillInfo = await lstatSafe(skillFile)
  if (skillInfo) {
    if (skillInfo.isFile() && !skillInfo.isSymbolicLink()) {
      const skill = await readSkill(
        skillFile,
        rel[rel.length - 1],
        `${label}/${rel.join('/')}/SKILL.md`,
        true,
      )
      if (skill && !into.has(skill.name)) into.set(skill.name, skill)
    }
    return
  }
  for (const entry of await listDir(dir)) {
    if (budget.entries-- <= 0) return
    if (entry.startsWith('.') || entry === 'node_modules') continue
    const absolute = path.join(dir, entry)
    const info = await lstatSafe(absolute)
    if (!info || !info.isDirectory() || info.isSymbolicLink()) continue
    await walkSkillDir(absolute, [...rel, entry], depth + 1, label, into, budget)
  }
}

async function collectSkills(
  sourceRoot: string,
  label: string,
  into: Map<string, ProjectSkill>,
  budget: Budget,
) {
  for (const entry of await listDir(sourceRoot)) {
    if (budget.entries-- <= 0) return
    if (entry.startsWith('.')) continue
    const absolute = path.join(sourceRoot, entry)
    const info = await lstatSafe(absolute)
    if (!info || info.isSymbolicLink()) continue
    if (info.isFile() && /\.md$/i.test(entry)) {
      const name = entry.replace(/\.md$/i, '')
      if (!name || into.has(name)) continue
      const skill = await readSkill(absolute, name, `${label}/${entry}`, false)
      if (skill && !into.has(skill.name)) into.set(skill.name, skill)
    } else if (info.isDirectory() && entry !== 'node_modules') {
      await walkSkillDir(absolute, [entry], 1, label, into, budget)
    }
  }
}

export async function projectRules(root: string, home: string): Promise<ProjectRules> {
  if (typeof root !== 'string') throw new TypeError('root must be a string')
  const rules: ProjectRules = { instructions: '', sources: [], commands: [], skills: [] }
  const rootDir = root ? path.resolve(root) : ''
  const homeDir = typeof home === 'string' && home ? path.resolve(home) : ''

  try {
    const loaded = await loadInstructions(rootDir, homeDir)
    rules.instructions = loaded.instructions
    rules.sources = loaded.sources
  } catch {
    // Unreadable instruction paths leave the defaults in place.
  }

  try {
    const commands = new Map<string, ProjectCommand>()
    const budget: Budget = { entries: maxEntries }
    if (rootDir) {
      await collectCommands(path.join(rootDir, '.opencode', 'commands'), [], commands, budget)
      await collectCommands(path.join(rootDir, '.opencode', 'command'), [], commands, budget)
    }
    if (homeDir) {
      await collectCommands(path.join(homeDir, '.config', 'opencode', 'commands'), [], commands, budget)
      await collectCommands(path.join(homeDir, '.config', 'opencode', 'command'), [], commands, budget)
    }
    rules.commands = [...commands.values()]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .slice(0, maxCommands)
  } catch {
    // Unreadable command paths leave the defaults in place.
  }

  try {
    const skills = new Map<string, ProjectSkill>()
    const budget: Budget = { entries: maxEntries }
    if (rootDir)
      await collectSkills(path.join(rootDir, '.opencode', 'skills'), '.opencode/skills', skills, budget)
    if (homeDir)
      await collectSkills(
        path.join(homeDir, '.config', 'opencode', 'skills'),
        '~/.config/opencode/skills',
        skills,
        budget,
      )
    rules.skills = [...skills.values()]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .slice(0, maxSkills)
  } catch {
    // Unreadable skill paths leave the defaults in place.
  }

  return rules
}
