import { isUtf8 } from 'node:buffer'
import { constants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { hasProviderSecret } from './providerPrivacy'
import { sensitiveText } from './repoSource'

export type AgentPermission = { action: string; resource: string; effect: 'allow' | 'deny' | 'ask' }
export type ProjectAgent = {
  name: string
  description: string
  mode: 'primary' | 'subagent' | 'all'
  model?: string
  system: string
  permissions: AgentPermission[]
  source: string
}

type AgentMode = ProjectAgent['mode']
type Budget = { entries: number }
type ConfigCandidate = { file: string; label: string }
type JsonObject = Record<string, unknown>

const maxFileBytes = 64 * 1024
const maxConfigBytes = 1024 * 1024
const maxSystemChars = 24000
const maxModelChars = 120
const maxAgents = 50
const maxAgentDepth = 6
const maxEntries = 5000
const maxPermissionFieldChars = 120
const agentNamePattern = /^[A-Za-z0-9_/-]{1,80}$/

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

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function containsSecret(...parts: Array<string | undefined>): boolean {
  for (const part of parts) {
    if (!part) continue
    if (sensitiveText(part) || hasProviderSecret(part)) return true
  }
  return false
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

function agentMode(value: string | undefined): AgentMode {
  const mode = value?.trim()
  return mode === 'primary' || mode === 'subagent' || mode === 'all' ? mode : 'all'
}

function defaultDescription(system: string): string {
  return system.replace(/\s+/g, ' ').trim().slice(0, 100)
}

function normalizeModel(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const model = value.trim().slice(0, maxModelChars)
  return model || undefined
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

// Strip // and /* */ comments and trailing commas without touching string literals.
function stripJsonc(text: string): string {
  const source = text.replace(/^\uFEFF/, '')
  let commentsRemoved = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '"') {
      let j = i + 1
      while (j < source.length) {
        const c = source[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '"') {
          j++
          break
        }
        j++
      }
      commentsRemoved += source.slice(i, j)
      i = j
    } else if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++
    } else if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      commentsRemoved += ' '
    } else {
      commentsRemoved += ch
      i++
    }
  }

  let out = ''
  i = 0
  while (i < commentsRemoved.length) {
    const ch = commentsRemoved[i]
    if (ch === '"') {
      let j = i + 1
      while (j < commentsRemoved.length) {
        const c = commentsRemoved[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '"') {
          j++
          break
        }
        j++
      }
      out += commentsRemoved.slice(i, j)
      i = j
    } else if (ch === ',') {
      let j = i + 1
      while (j < commentsRemoved.length && /\s/.test(commentsRemoved[j])) j++
      if (commentsRemoved[j] === '}' || commentsRemoved[j] === ']') {
        i++
      } else {
        out += ch
        i++
      }
    } else {
      out += ch
      i++
    }
  }
  return out
}

function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(stripJsonc(text))
  } catch {
    return undefined
  }
}

async function readConfigFile(file: string): Promise<unknown> {
  try {
    const info = await fs.lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxConfigBytes) return
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > maxConfigBytes) return
      const buffer = Buffer.allocUnsafe(stat.size)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) return
        offset += bytesRead
      }
      if (buffer.includes(0) || !isUtf8(buffer)) return
      return parseJsonc(buffer.toString('utf8'))
    } finally {
      await handle.close()
    }
  } catch {
    return
  }
}

function parsePermissions(value: unknown): AgentPermission[] {
  if (!Array.isArray(value)) return []
  const permissions: AgentPermission[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    if (
      typeof item.action !== 'string' ||
      typeof item.resource !== 'string' ||
      typeof item.effect !== 'string'
    )
      continue
    const action = item.action.trim()
    const resource = item.resource.trim()
    const effect = item.effect
    if (!action || action.length > maxPermissionFieldChars) continue
    if (!resource || resource.length > maxPermissionFieldChars) continue
    if (effect !== 'allow' && effect !== 'deny' && effect !== 'ask') continue
    permissions.push({ action, resource, effect })
  }
  return permissions
}

function configAgent(name: string, value: unknown, source: string): ProjectAgent | undefined {
  if (!agentNamePattern.test(name) || !isRecord(value)) return
  const rawSystem = value.system ?? value.prompt
  const system = (typeof rawSystem === 'string' ? rawSystem.trim() : '').slice(0, maxSystemChars)
  const explicitDescription = typeof value.description === 'string' ? value.description.trim() : ''
  if (!system && !explicitDescription) return
  const description = explicitDescription || defaultDescription(system)
  const permissions = parsePermissions(value.permissions)
  const agent: ProjectAgent = {
    name,
    description,
    mode: agentMode(typeof value.mode === 'string' ? value.mode : undefined),
    system,
    permissions,
    source,
  }
  const model = normalizeModel(value.model)
  if (model) agent.model = model
  const secret = containsSecret(
    name,
    description,
    system,
    model,
    ...permissions.flatMap((permission) => [permission.action, permission.resource]),
  )
  if (secret) return
  return agent
}

async function readMarkdownAgent(
  file: string,
  fallbackName: string,
  source: string,
): Promise<ProjectAgent | undefined> {
  const text = await readTextFile(file)
  if (text === undefined) return
  const { fields, body } = splitFrontmatter(text)
  const system = body.trim()
  if (!system) return
  const override = fields.get('name')?.trim()
  const name = override && agentNamePattern.test(override) ? override : fallbackName
  const description = fields.get('description')?.trim() || defaultDescription(system)
  const agent: ProjectAgent = {
    name,
    description,
    mode: agentMode(fields.get('mode')),
    system,
    permissions: [],
    source,
  }
  const model = normalizeModel(fields.get('model'))
  if (model) agent.model = model
  return agent
}

async function collectMarkdownAgents(
  dir: string,
  label: string,
  rel: string[],
  depth: number,
  into: Map<string, ProjectAgent>,
  budget: Budget,
): Promise<void> {
  if (depth > maxAgentDepth || budget.entries <= 0) return
  for (const entry of await listDir(dir)) {
    if (budget.entries-- <= 0) return
    if (entry.startsWith('.') || entry === 'node_modules') continue
    const absolute = path.join(dir, entry)
    const info = await lstatSafe(absolute)
    if (!info || info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      await collectMarkdownAgents(absolute, label, [...rel, entry], depth + 1, into, budget)
      continue
    }
    if (!info.isFile() || !/\.md$/i.test(entry)) continue
    const fallbackName = [...rel, entry.replace(/\.md$/i, '')].join('/')
    if (!fallbackName) continue
    const source = [label, ...rel, entry].join('/')
    const agent = await readMarkdownAgent(absolute, fallbackName, source)
    if (!agent || into.has(agent.name)) continue
    into.set(agent.name, agent)
  }
}

async function collectConfigAgents(
  candidates: ConfigCandidate[],
  into: Map<string, ProjectAgent>,
): Promise<void> {
  for (const candidate of candidates) {
    const parsed = await readConfigFile(candidate.file)
    if (!isRecord(parsed) || !isRecord(parsed.agents)) continue
    for (const [name, value] of Object.entries(parsed.agents)) {
      const agent = configAgent(name, value, candidate.label)
      if (agent) into.set(agent.name, agent)
    }
  }
}

async function collectAgentsLayer(
  agentsDir: string,
  agentsLabel: string,
  configs: ConfigCandidate[],
): Promise<Map<string, ProjectAgent>> {
  const agents = new Map<string, ProjectAgent>()
  const budget: Budget = { entries: maxEntries }
  await collectMarkdownAgents(agentsDir, agentsLabel, [], 0, agents, budget)
  await collectConfigAgents(configs, agents)
  return agents
}

function builtInAgents(): ProjectAgent[] {
  const readOnly = (): AgentPermission[] => [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'deny' },
  ]
  return [
    {
      name: 'explainer',
      description: 'Explains code without changing it',
      mode: 'all',
      system:
        'Explain the relevant code clearly and concisely with short examples. Do not edit files or run commands.',
      permissions: readOnly(),
      source: 'built-in',
    },
    {
      name: 'reviewer',
      description: 'Read-only code reviewer',
      mode: 'subagent',
      system:
        'Review the requested code or changes for correctness, regressions, security issues and missing tests. Report findings in severity order with file paths. Do not edit files or run commands.',
      permissions: readOnly(),
      source: 'built-in',
    },
  ]
}

function byName(a: ProjectAgent, b: ProjectAgent): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

function homeConfigCandidates(homeDir: string): ConfigCandidate[] {
  const dir = path.join(homeDir, '.config', 'opencode')
  return [
    { file: path.join(dir, 'opencode.json'), label: '~/.config/opencode/opencode.json' },
    { file: path.join(dir, 'opencode.jsonc'), label: '~/.config/opencode/opencode.jsonc' },
  ]
}

function projectConfigCandidates(rootDir: string): ConfigCandidate[] {
  return [
    { file: path.join(rootDir, 'opencode.json'), label: 'opencode.json' },
    { file: path.join(rootDir, 'opencode.jsonc'), label: 'opencode.jsonc' },
    { file: path.join(rootDir, '.opencode', 'opencode.json'), label: '.opencode/opencode.json' },
    { file: path.join(rootDir, '.opencode', 'opencode.jsonc'), label: '.opencode/opencode.jsonc' },
  ]
}

export async function projectAgents(root: string, home: string): Promise<ProjectAgent[]> {
  if (typeof root !== 'string') throw new TypeError('root must be a string')
  const rootDir = root ? path.resolve(root) : ''
  const homeDir = typeof home === 'string' && home ? path.resolve(home) : ''
  const merged = new Map<string, ProjectAgent>()

  if (homeDir) {
    try {
      const globalAgents = await collectAgentsLayer(
        path.join(homeDir, '.config', 'opencode', 'agents'),
        '~/.config/opencode/agents',
        homeConfigCandidates(homeDir),
      )
      for (const [name, agent] of globalAgents) merged.set(name, agent)
    } catch {
      // Unreadable global agent paths leave the defaults in place.
    }
  }

  if (rootDir) {
    try {
      const projectLayer = await collectAgentsLayer(
        path.join(rootDir, '.opencode', 'agents'),
        '.opencode/agents',
        projectConfigCandidates(rootDir),
      )
      for (const [name, agent] of projectLayer) merged.set(name, agent)
    } catch {
      // Unreadable project agent paths leave the defaults in place.
    }
  }

  // Custom agents take priority: apply the cap to them first, then add
  // built-ins only where they are not overridden and still fit.
  const selected = new Map<string, ProjectAgent>()
  for (const agent of [...merged.values()].sort(byName).slice(0, maxAgents)) {
    selected.set(agent.name, agent)
  }
  for (const agent of builtInAgents()) {
    if (selected.has(agent.name)) continue
    if (selected.size >= maxAgents) break
    selected.set(agent.name, agent)
  }

  return [...selected.values()].sort(byName)
}
