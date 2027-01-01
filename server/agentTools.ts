import { spawn } from 'node:child_process'
import { isUtf8 } from 'node:buffer'
import type { Dirent } from 'node:fs'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'

export const AGENT_TOOL_NAMES = ['run_shell', 'read_file', 'glob_files', 'grep_files'] as const

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number]

export const agentToolDefs: Array<{
  type: 'function'
  function: { name: AgentToolName; description: string; parameters: Record<string, unknown> }
}> = [
  {
    type: 'function',
    function: {
      name: 'run_shell',
      description:
        'Run a shell command in the project folder. Prefer read_file, glob_files or grep_files for inspecting files instead of shell commands. Commands time out after 60 seconds by default (clamped to 1-180) and each output stream is capped at 16000 characters.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to run (max 4000 characters).' },
          timeoutSeconds: {
            type: 'number',
            description: 'Timeout in seconds (default 60, clamped to 1-180).',
            minimum: 1,
            maximum: 180,
          },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read a UTF-8 text file from the project folder with numbered lines. Prefer glob_files or grep_files to locate paths rather than guessing. Returns at most 400 lines by default (limit max 2000); files are capped at 2 MiB. Use offset to page through long files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the project root.' },
          offset: { type: 'integer', description: '1-based first line to return (default 1).', minimum: 1 },
          limit: {
            type: 'integer',
            description: 'Maximum lines to return (default 400, max 2000).',
            minimum: 1,
            maximum: 2000,
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'glob_files',
      description:
        'Find files by path pattern relative to the project folder. ** matches across folders, * matches within one segment, ? matches one character, and {a,b} matches alternatives. Skips node_modules, build output, hidden files and binaries. Use this instead of guessing file names. Returns up to 100 files by default (max 1000).',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Glob pattern such as **/*.ts or src/{app,lib}/*.ts.' },
          path: { type: 'string', description: 'Optional folder relative to the project root to search in.' },
          limit: {
            type: 'integer',
            description: 'Maximum files to return (default 100, max 1000).',
            minimum: 1,
            maximum: 1000,
          },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_files',
      description:
        'Search file contents in the project folder. The pattern is a JavaScript regular expression unless literal is true. Skips node_modules, build output, hidden files and binaries. Returns up to 100 matches by default (max 1000) and stops scanning after 30 seconds or 5000 files.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Regular expression, or literal text when literal is true.',
          },
          path: {
            type: 'string',
            description: 'Optional file or folder relative to the project root to narrow the search.',
          },
          include: {
            type: 'string',
            description: 'Optional glob filter on file name or path, for example *.ts.',
          },
          literal: {
            type: 'boolean',
            description: 'Treat pattern as literal text instead of a regular expression.',
          },
          caseSensitive: { type: 'boolean', description: 'Match case sensitively (default false).' },
          limit: {
            type: 'integer',
            description: 'Maximum matches to return (default 100, max 1000).',
            minimum: 1,
            maximum: 1000,
          },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
]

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
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_PATH_INPUT = 1024
const MAX_GLOB_LENGTH = 500
const MAX_WALK_DEPTH = 32
const GREP_TIMEOUT_MS = 30_000
const GREP_MAX_FILES = 5000
const GREP_TEXT_LIMIT = 400
const STREAM_LIMIT = 16000
const SHELL_TIMEOUT_MAX = 180
const SHELL_TIMEOUT_DEFAULT = 60
const SECRET_ENV =
  /(API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|FORTYTWO|OPENAI|ANTHROPIC|IMGN|CODEX|EXA_|TAVILY)/i
const WIN = process.platform === 'win32'

function json(value: unknown): string {
  return JSON.stringify(value)
}

function fail(message: string): string {
  return json({ error: message })
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isBinary(data: Buffer): boolean {
  return data.includes(0) || !isUtf8(data)
}

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split(/\r\n|\r|\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

// Reject absolute paths, drive-relative paths, NUL bytes and '..' segments.
// Returns normalized forward-slash segments, or null when the path is unsafe.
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

async function rootPath(root: string): Promise<string | null> {
  try {
    return await realpath(root)
  } catch {
    return null
  }
}

async function resolveTarget(rootReal: string, segments: string[]) {
  const full = resolve(rootReal, ...segments)
  if (!within(rootReal, full)) return null
  try {
    const info = await lstat(full)
    if (info.isSymbolicLink()) return null
    const real = await realpath(full)
    if (!within(rootReal, real)) return null
    return { full, rel: segments.join('/'), info }
  } catch {
    return null
  }
}

async function resolveDirectory(rootReal: string, input: string | undefined) {
  const segments = safeSegments(input ?? '')
  if (!segments) return null
  const target = await resolveTarget(rootReal, segments)
  if (!target || !target.info.isDirectory()) return null
  return target
}

// Walk real files only, skipping symlinks, ignored folders and hidden names.
// The visitor returns false to stop the walk early.
async function walkFiles(
  dirAbs: string,
  dirRel: string,
  allowHidden: boolean,
  visit: (rel: string, abs: string) => Promise<boolean> | boolean,
  depth = 0,
): Promise<boolean> {
  if (depth > MAX_WALK_DEPTH) return true
  let entries: Dirent[]
  try {
    entries = await readdir(dirAbs, { withFileTypes: true })
  } catch {
    return true
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    const name = entry.name
    if (!allowHidden && name.startsWith('.')) continue
    if (entry.isSymbolicLink()) continue
    const abs = join(dirAbs, name)
    const rel = dirRel ? dirRel + '/' + name : name
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue
      if (!(await walkFiles(abs, rel, allowHidden, visit, depth + 1))) return false
    } else if (entry.isFile()) {
      if (!(await visit(rel, abs))) return false
    }
  }
  return true
}

function normalizePattern(input: string): string | null {
  if (input.length > MAX_GLOB_LENGTH || input.includes('\0')) return null
  const raw = input.replace(/\\/g, '/')
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.')
  if (!parts.length || parts.some((part) => part === '..')) return null
  return parts.join('/')
}

function splitAlternatives(body: string): string[] | null {
  const parts: string[] = []
  let level = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (char === '{') level++
    else if (char === '}') {
      if (level === 0) return null
      level--
    } else if (char === ',' && level === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  if (level !== 0) return null
  parts.push(body.slice(start))
  return parts
}

function globSource(glob: string, depth = 0): string | null {
  if (depth > 4) return null
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*') {
      if (glob[i + 1] === '*') {
        while (glob[i + 1] === '*') i++
        if (glob[i + 1] === '/') {
          i++
          out += '(?:[^/]+/)*'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (char === '?') {
      out += '[^/]'
    } else if (char === '{') {
      let level = 0
      let end = -1
      for (let j = i; j < glob.length; j++) {
        if (glob[j] === '{') level++
        else if (glob[j] === '}') {
          level--
          if (level === 0) {
            end = j
            break
          }
        }
      }
      if (end < 0) return null
      const alternatives = splitAlternatives(glob.slice(i + 1, end))
      if (!alternatives) return null
      const parts: string[] = []
      for (const alternative of alternatives) {
        const source = globSource(alternative, depth + 1)
        if (source === null) return null
        parts.push(source)
      }
      out += '(?:' + parts.join('|') + ')'
      i = end
    } else if (char === '}') {
      return null
    } else {
      out += /[.+^$()|[\]\\]/.test(char) ? '\\' + char : char
    }
  }
  return out
}

function compileGlob(pattern: string): RegExp | null {
  const source = globSource(pattern)
  if (source === null) return null
  try {
    return new RegExp('^' + source + '$')
  } catch {
    return null
  }
}

const readArgs = z.strictObject({
  path: z.string(),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).optional(),
})

export async function readFileTool(
  root: string,
  args: { path: string; offset?: number; limit?: number },
): Promise<string> {
  const parsed = readArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments.')
  const segments = safeSegments(parsed.data.path)
  if (!segments || !segments.length)
    return fail('Path must be a relative path to a file in the project folder.')
  const rootReal = await rootPath(root)
  if (!rootReal) return fail('Project folder is not accessible.')
  const target = await resolveTarget(rootReal, segments)
  if (!target) return fail('File not found or not readable.')
  if (target.info.isDirectory())
    return fail('This path is a directory. Use path without a file name or glob_files.')
  if (!target.info.isFile()) return fail('File not found or not readable.')
  if (target.info.size > MAX_FILE_BYTES) return fail('File is larger than 2 MiB.')
  let data: Buffer
  try {
    data = await readFile(target.full)
  } catch {
    return fail('File not found or not readable.')
  }
  if (isBinary(data)) return fail('Binary file is not readable as text.')
  const lines = splitLines(data.toString('utf8'))
  const totalLines = lines.length
  const offset = parsed.data.offset ?? 1
  const limit = Math.min(parsed.data.limit ?? 400, 2000)
  const start = offset - 1
  const slice = lines.slice(start, start + limit)
  const startLine = offset
  const endLine = slice.length ? startLine + slice.length - 1 : offset - 1
  const content = slice.map((line, index) => `${String(startLine + index).padStart(4)}| ${line}`).join('\n')
  return json({
    path: target.rel,
    content,
    startLine,
    endLine,
    totalLines,
    truncated: start + slice.length < totalLines,
  })
}

const globArgs = z.strictObject({
  pattern: z.string(),
  path: z.string().optional(),
  limit: z.number().int().min(1).optional(),
})

export async function globFilesTool(
  root: string,
  args: { pattern: string; path?: string; limit?: number },
): Promise<string> {
  const parsed = globArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments.')
  const pattern = normalizePattern(parsed.data.pattern)
  if (!pattern) return fail('Invalid pattern.')
  const regex = compileGlob(pattern)
  if (!regex) return fail('Invalid pattern.')
  const rootReal = await rootPath(root)
  if (!rootReal) return fail('Project folder is not accessible.')
  const base = await resolveDirectory(rootReal, parsed.data.path)
  if (!base) return fail('Folder not found or not accessible.')
  const allowHidden = pattern.split('/').some((part) => part.startsWith('.'))
  const limit = Math.min(parsed.data.limit ?? 100, 1000)
  const files: string[] = []
  await walkFiles(base.full, base.rel, allowHidden, (rel) => {
    const inner = base.rel ? rel.slice(base.rel.length + 1) : rel
    if (regex.test(inner)) files.push(rel)
    return true
  })
  files.sort()
  const truncated = files.length > limit
  return json({ files: truncated ? files.slice(0, limit) : files, truncated })
}

const grepArgs = z.strictObject({
  pattern: z.string().min(1),
  path: z.string().optional(),
  include: z.string().optional(),
  literal: z.boolean().optional(),
  caseSensitive: z.boolean().optional(),
  limit: z.number().int().min(1).optional(),
})

type GrepMatch = { file: string; line: number; text: string }

export async function grepFilesTool(
  root: string,
  args: {
    pattern: string
    path?: string
    include?: string
    literal?: boolean
    caseSensitive?: boolean
    limit?: number
  },
): Promise<string> {
  const parsed = grepArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments.')
  const { pattern, literal, caseSensitive } = parsed.data
  let regex: RegExp
  try {
    regex = new RegExp(literal ? escapeRegExp(pattern) : pattern, caseSensitive ? '' : 'i')
  } catch {
    return fail('Invalid pattern.')
  }
  let includeRe: RegExp | null = null
  let allowHidden = false
  if (parsed.data.include) {
    const include = normalizePattern(parsed.data.include)
    if (!include) return fail('Invalid include pattern.')
    includeRe = compileGlob(include)
    if (!includeRe) return fail('Invalid include pattern.')
    allowHidden = include.split('/').some((part) => part.startsWith('.'))
  }
  const rootReal = await rootPath(root)
  if (!rootReal) return fail('Project folder is not accessible.')
  const segments = safeSegments(parsed.data.path ?? '')
  if (!segments) return fail('Path must be relative to the project folder.')
  const target = await resolveTarget(rootReal, segments)
  if (!target) return fail('Path not found or not readable.')
  if (!target.info.isDirectory() && !target.info.isFile()) return fail('Path not found or not readable.')
  const limit = Math.min(parsed.data.limit ?? 100, 1000)
  const matches: GrepMatch[] = []
  let truncated = false
  let filesScanned = 0
  const deadline = Date.now() + GREP_TIMEOUT_MS

  const scanFile = async (rel: string, abs: string): Promise<boolean> => {
    if (filesScanned >= GREP_MAX_FILES || Date.now() > deadline) {
      truncated = true
      return false
    }
    filesScanned++
    let data: Buffer
    try {
      const info = await lstat(abs)
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE_BYTES) return true
      data = await readFile(abs)
    } catch {
      return true
    }
    if (isBinary(data)) return true
    const lines = splitLines(data.toString('utf8'))
    for (let index = 0; index < lines.length; index++) {
      if (!regex.test(lines[index])) continue
      if (matches.length >= limit) {
        truncated = true
        return false
      }
      matches.push({ file: rel, line: index + 1, text: lines[index].trim().slice(0, GREP_TEXT_LIMIT) })
    }
    return true
  }

  const wanted = (rel: string): boolean => {
    if (!includeRe) return true
    const name = rel.slice(rel.lastIndexOf('/') + 1)
    return includeRe.test(rel) || includeRe.test(name)
  }

  if (target.info.isDirectory()) {
    await walkFiles(target.full, target.rel, allowHidden, async (rel, abs) => {
      if (!wanted(rel)) return true
      return scanFile(rel, abs)
    })
  } else if (wanted(target.rel)) {
    await scanFile(target.rel, target.full)
  }
  return json({ matches, truncated })
}

const shellArgs = z.strictObject({
  command: z.string().min(1).max(4000),
  timeoutSeconds: z.number().optional(),
})

function shellEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || SECRET_ENV.test(key)) continue
    env[key] = value
  }
  return env
}

function streamCollector() {
  let text = ''
  let truncated = false
  return {
    add(chunk: string) {
      if (truncated) return
      if (text.length + chunk.length > STREAM_LIMIT) {
        text += chunk.slice(0, STREAM_LIMIT - text.length)
        truncated = true
      } else {
        text += chunk
      }
    },
    value() {
      return truncated ? text + '\n…[truncated]' : text
    },
  }
}

export async function runShellTool(
  root: string,
  args: { command: string; timeoutSeconds?: number },
  opts: { allowed: boolean; signal?: AbortSignal },
): Promise<string> {
  if (!opts.allowed)
    return fail('Shell access was not granted for this turn. Ask the user to enable command permission.')
  const parsed = shellArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments.')
  const command = parsed.data.command
  if (command.includes('\0')) return fail('Invalid arguments.')
  const rawTimeout = parsed.data.timeoutSeconds ?? SHELL_TIMEOUT_DEFAULT
  const seconds = Number.isFinite(rawTimeout)
    ? Math.min(SHELL_TIMEOUT_MAX, Math.max(1, Math.floor(rawTimeout)))
    : SHELL_TIMEOUT_DEFAULT
  if (opts.signal?.aborted)
    return json({ exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true })

  let child: ReturnType<typeof spawn>
  try {
    child = spawn(WIN ? 'cmd.exe' : '/bin/sh', WIN ? ['/d', '/s', '/c', command] : ['-c', command], {
      cwd: root,
      windowsHide: true,
      env: shellEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    return fail('Unable to start shell: ' + (error instanceof Error ? error.message : String(error)))
  }

  return await new Promise<string>((resolvePromise) => {
    const stdout = streamCollector()
    const stderr = streamCollector()
    let timedOut = false
    let aborted = false
    let finished = false
    let timer: NodeJS.Timeout | undefined

    const finish = (result: unknown) => {
      if (finished) return
      finished = true
      if (timer) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolvePromise(json(result))
    }

    const killTree = () => {
      const pid = child.pid
      if (!pid) return
      if (WIN) {
        let killed = false
        const fallback = () => {
          if (killed) return
          killed = true
          try {
            child.kill()
          } catch {
            /* already exited */
          }
        }
        try {
          const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          })
          killer.once('error', fallback)
          killer.once('close', fallback)
        } catch {
          fallback()
        }
      } else {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already exited */
        }
      }
    }

    const onAbort = () => {
      if (finished) return
      aborted = true
      killTree()
    }

    opts.signal?.addEventListener('abort', onAbort, { once: true })
    if (child.stdout) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => stdout.add(chunk))
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => stderr.add(chunk))
    }
    child.once('error', (error) => finish({ error: 'Unable to start shell: ' + error.message }))
    child.once('close', (code) => {
      finish({
        exitCode: code,
        stdout: stdout.value(),
        stderr: stderr.value(),
        timedOut,
        ...(aborted ? { aborted: true } : {}),
      })
    })
    timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, seconds * 1000)
  })
}
