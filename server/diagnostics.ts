import type { Dirent, Stats } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { z } from 'zod'

export type Diagnostic = {
  file: string
  line: number
  column: number
  severity: 'error' | 'warning'
  code: string
  message: string
}

export const diagnosticToolDef: {
  type: 'function'
  function: { name: 'diagnose_project'; description: string; parameters: Record<string, unknown> }
} = {
  type: 'function',
  function: {
    name: 'diagnose_project',
    description:
      'Report TypeScript/JavaScript diagnostics (type errors and warnings) for the saved project on disk; unsaved drafts are not included. Prefer calling this after changing code or when debugging. Optionally narrow results to a project-relative file or folder and cap how many diagnostics are returned (default 30, max 100).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description: 'Optional project-relative file or folder to narrow diagnostics',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum diagnostics to return (default 30)',
        },
      },
    },
  },
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.data',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '__pycache__',
  '.venv',
])
const DEFAULT_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts'])
const JS_EXTENSIONS = new Set(['.js', '.jsx'])
const DECLARATION_FILE = /\.d\.[cm]?ts$/i
const MAX_FILES = 60
const MAX_FILE_BYTES = 400 * 1024
const MAX_WALK_DEPTH = 32
const MAX_PATH_INPUT = 1024
const DEFAULT_LIMIT = 30
const MAX_LIMIT = 100
const MAX_MESSAGE_LENGTH = 400
const CANCELLED = 'Diagnostics were cancelled.'
const GENERIC_FAILURE = 'Diagnostics could not run for this project.'

const diagnoseArgs = z.strictObject({
  path: z.string().optional(),
  limit: z.number().int().optional(),
})

type DiscoveredFile = { abs: string; rel: string }
type Discovery = { files: DiscoveredFile[]; truncated: boolean }
type Scope = { kind: 'file' | 'directory'; rel: string }

function json(value: unknown): string {
  return JSON.stringify(value)
}

function fail(message: string): string {
  return json({ error: message })
}

// Reject absolute paths, drive-relative paths, NUL bytes and '..' segments.
function safeSegments(input: string): string[] | null {
  if (input.length > MAX_PATH_INPUT || input.includes('\0')) return null
  if (isAbsolute(input) || /^[a-zA-Z]:/.test(input) || input.startsWith('/') || input.startsWith('\\'))
    return null
  const segments: string[] = []
  for (const part of input.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return null
    segments.push(part)
  }
  return segments
}

function within(rootReal: string, target: string): boolean {
  const rel = relative(rootReal, target)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

function isSkippedRel(rel: string): boolean {
  const parts = rel.split('/')
  const name = parts[parts.length - 1] ?? ''
  if (!name || DECLARATION_FILE.test(name)) return true
  for (const part of parts) {
    if (part.startsWith('.')) return true
    if (SKIP_DIRS.has(part)) return true
  }
  return false
}

async function rootPath(root: string): Promise<string | null> {
  try {
    return await realpath(root)
  } catch {
    return null
  }
}

async function loadTsConfig(rootReal: string): Promise<ts.ParsedCommandLine | null> {
  const configPath = join(rootReal, 'tsconfig.json')
  try {
    const info = await lstat(configPath)
    if (!info.isFile() || info.isSymbolicLink()) return null
    const read = ts.readConfigFile(configPath, ts.sys.readFile)
    if (read.error || !read.config || typeof read.config !== 'object') return null
    return ts.parseJsonConfigFileContent(read.config, ts.sys, rootReal, undefined, configPath)
  } catch {
    return null
  }
}

// Accept a file only when it is a real, reasonably sized file inside the root
// whose relative path survives the ignore rules.
async function inspectFile(rootReal: string, input: string): Promise<DiscoveredFile | null> {
  const full = resolve(input)
  if (!within(rootReal, full)) return null
  if (isSkippedRel(toPosix(relative(rootReal, full)))) return null
  try {
    const info = await lstat(full)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES) return null
    const real = await realpath(full)
    if (!within(rootReal, real)) return null
    const rel = toPosix(relative(rootReal, real))
    if (isSkippedRel(rel)) return null
    return { abs: real, rel }
  } catch {
    return null
  }
}

function byRel(a: DiscoveredFile, b: DiscoveredFile): number {
  return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0
}

async function discoverFromConfig(rootReal: string, config: ts.ParsedCommandLine): Promise<Discovery> {
  const unique = new Map<string, DiscoveredFile>()
  for (const fileName of config.fileNames) {
    const found = await inspectFile(rootReal, fileName)
    if (found && !unique.has(found.rel)) unique.set(found.rel, found)
  }
  const files = [...unique.values()].sort(byRel)
  const truncated = files.length > MAX_FILES
  return { files: truncated ? files.slice(0, MAX_FILES) : files, truncated }
}

async function walkProject(rootReal: string, allowJs: boolean): Promise<Discovery> {
  const extensions = allowJs ? new Set([...DEFAULT_EXTENSIONS, ...JS_EXTENSIONS]) : DEFAULT_EXTENSIONS
  const found: DiscoveredFile[] = []

  const walk = async (dirAbs: string, dirRel: string, depth: number): Promise<void> => {
    if (depth > MAX_WALK_DEPTH) return
    let entries: Dirent[]
    try {
      entries = await readdir(dirAbs, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const name = entry.name
      if (name.startsWith('.') || entry.isSymbolicLink()) continue
      const abs = join(dirAbs, name)
      const rel = dirRel ? dirRel + '/' + name : name
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        await walk(abs, rel, depth + 1)
      } else if (entry.isFile()) {
        if (!extensions.has(extname(name).toLowerCase())) continue
        if (DECLARATION_FILE.test(name)) continue
        try {
          const info = await lstat(abs)
          if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES) continue
        } catch {
          continue
        }
        found.push({ abs, rel })
      }
    }
  }

  await walk(rootReal, '', 0)
  found.sort(byRel)
  const truncated = found.length > MAX_FILES
  return { files: truncated ? found.slice(0, MAX_FILES) : found, truncated }
}

async function discoverFiles(rootReal: string, config: ts.ParsedCommandLine | null): Promise<Discovery> {
  if (config && config.fileNames.length > 0) return discoverFromConfig(rootReal, config)
  return walkProject(rootReal, config?.options.allowJs === true)
}

function compilerOptions(config: ts.ParsedCommandLine | null): ts.CompilerOptions {
  const defaults: ts.CompilerOptions = {
    noEmit: true,
    skipLibCheck: true,
    allowJs: config?.options.allowJs ?? false,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    strict: true,
  }
  if (!config) return defaults
  return {
    ...defaults,
    ...config.options,
    allowJs: config.options.allowJs ?? false,
    noEmit: true,
    skipLibCheck: true,
  }
}

async function resolveScope(
  rootReal: string,
  input: string,
): Promise<{ ok: true; scope: Scope } | { ok: false; error: string }> {
  const segments = safeSegments(input)
  if (!segments) return { ok: false, error: 'Path must be relative to the project folder.' }
  const full = resolve(rootReal, ...segments)
  if (!within(rootReal, full)) return { ok: false, error: 'Path not found in this project.' }
  try {
    const real = await realpath(full)
    if (!within(rootReal, real)) return { ok: false, error: 'Path not found in this project.' }
    const info: Stats = await stat(real)
    if (!info.isFile() && !info.isDirectory()) return { ok: false, error: 'Path not found in this project.' }
    return {
      ok: true,
      scope: { kind: info.isDirectory() ? 'directory' : 'file', rel: toPosix(relative(rootReal, real)) },
    }
  } catch {
    return { ok: false, error: 'Path not found in this project.' }
  }
}

function inScope(scope: Scope | null, rel: string): boolean {
  if (!scope) return true
  if (scope.kind === 'file') return rel === scope.rel
  return scope.rel === '' || rel === scope.rel || rel.startsWith(scope.rel + '/')
}

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1
  if (a.file !== b.file) return a.file < b.file ? -1 : 1
  if (a.line !== b.line) return a.line - b.line
  if (a.column !== b.column) return a.column - b.column
  if (a.code !== b.code) return a.code < b.code ? -1 : 1
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0
}

export async function diagnoseProject(root: string, args: unknown, signal?: AbortSignal): Promise<string> {
  try {
    const parsed = diagnoseArgs.safeParse(args)
    if (!parsed.success) return fail('Invalid arguments.')
    if (signal?.aborted) return fail(CANCELLED)

    const rootReal = await rootPath(root)
    if (!rootReal) return fail('Project folder is not accessible.')

    let scope: Scope | null = null
    if (parsed.data.path !== undefined) {
      const resolved = await resolveScope(rootReal, parsed.data.path)
      if (!resolved.ok) return fail(resolved.error)
      scope = resolved.scope
    }

    const limit = Math.min(MAX_LIMIT, Math.max(1, parsed.data.limit ?? DEFAULT_LIMIT))
    const config = await loadTsConfig(rootReal)
    const discovery = await discoverFiles(rootReal, config)
    if (signal?.aborted) return fail(CANCELLED)
    if (!discovery.files.length) {
      return json({ errors: [], errorsCount: 0, warnings: 0, filesChecked: 0, truncated: false })
    }

    const program = ts.createProgram(
      discovery.files.map((file) => file.abs),
      compilerOptions(config),
    )
    if (signal?.aborted) return fail(CANCELLED)

    const collected: Diagnostic[] = []
    for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
      const category = diagnostic.category
      if (category !== ts.DiagnosticCategory.Error && category !== ts.DiagnosticCategory.Warning) continue
      const source = diagnostic.file
      if (!source) continue
      const abs = resolve(source.fileName)
      if (!within(rootReal, abs)) continue
      const rel = toPosix(relative(rootReal, abs))
      if (!inScope(scope, rel)) continue
      const position = ts.getLineAndCharacterOfPosition(source, diagnostic.start ?? 0)
      collected.push({
        file: rel,
        line: position.line + 1,
        column: position.character + 1,
        severity: category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
        code: 'TS' + diagnostic.code,
        message: ts
          .flattenDiagnosticMessageText(diagnostic.messageText, ' ')
          .trim()
          .slice(0, MAX_MESSAGE_LENGTH),
      })
    }
    if (signal?.aborted) return fail(CANCELLED)

    collected.sort(compareDiagnostics)
    let errorsCount = 0
    for (const diagnostic of collected) {
      if (diagnostic.severity === 'error') errorsCount++
    }
    const warnings = collected.length - errorsCount
    const truncated = discovery.truncated || collected.length > limit
    return json({
      errors: collected.slice(0, limit),
      errorsCount,
      warnings,
      filesChecked: discovery.files.length,
      truncated,
    })
  } catch {
    return fail(GENERIC_FAILURE)
  }
}
