import { sameFile } from './fileIdentity.ts'
import { hasProviderSecret } from './providerPrivacy.ts'
import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isUtf8 } from 'node:buffer'
import type { RepoMap } from '../repository.ts'

const lab = fileURLToPath(new URL('../', import.meta.url))
const fixtures = path.resolve(lab, 'tests', 'fixtures')
const MiB = 1024 * 1024
const limits = { bytes: 32 * MiB, perFile: 2 * MiB, files: 4000, entries: 30000, depth: 24 }
const languages = new Map<string, string>()
for (const [language, extensions] of Object.entries({
  TypeScript: 'ts tsx cts mts',
  JavaScript: 'js jsx cjs mjs',
  Vue: 'vue',
  Svelte: 'svelte',
  Astro: 'astro',
  HTML: 'html htm',
  CSS: 'css scss sass less',
  Python: 'py pyi pyw',
  Go: 'go',
  Rust: 'rs',
  Blood: 'blood',
  Java: 'java',
  Kotlin: 'kt kts',
  Swift: 'swift',
  Dart: 'dart',
  Ruby: 'rb',
  PHP: 'php',
  Scala: 'scala',
  Elixir: 'ex exs',
  C: 'c h',
  'C++': 'cc cpp cxx hpp hxx hh inl',
  'C#': 'cs csx',
  'F#': 'fs fsx',
  'Objective-C': 'm mm',
  Lua: 'lua luau',
  GDScript: 'gd',
  Zig: 'zig',
  Haskell: 'hs',
  Perl: 'pl pm',
  R: 'r',
  SQL: 'sql',
  Shell: 'sh bash zsh',
  PowerShell: 'ps1 psm1',
  GLSL: 'glsl vert frag',
  WGSL: 'wgsl',
  GraphQL: 'graphql gql',
  'Protocol Buffers': 'proto',
  XML: 'csproj fsproj vbproj',
}))
  for (const ext of extensions.split(' ')) languages.set('.' + ext, language)

const manifests = new Map(
  Object.entries({
    'package.json': 'JSON',
    'composer.json': 'JSON',
    'deno.json': 'JSON',
    'deno.jsonc': 'JSON',
    'pyproject.toml': 'TOML',
    'cargo.toml': 'TOML',
    'go.mod': 'Go module',
    'pom.xml': 'XML',
    'build.gradle': 'Gradle',
    'requirements.txt': 'Python requirements',
    gemfile: 'Ruby',
    'cmakelists.txt': 'CMake',
    makefile: 'Makefile',
    'pubspec.yaml': 'YAML',
  }),
)
export function classify(name: string) {
  const lower = name.toLowerCase()
  if (/^(?:ts|js)config[\w.-]*\.json$/.test(lower)) return 'JSON'
  return manifests.get(lower) ?? languages.get(path.extname(lower))
}
export function chatSource(name: string) {
  if (/^(?:package-lock|npm-shrinkwrap)\.json$/i.test(name)) return
  return (
    classify(name) ??
    (/\.(?:md|mdx|json|jsonc|toml|ya?ml|ini|txt|svg|webmanifest)$/i.test(name) ? 'Project text' : undefined)
  )
}
export const generated =
  /^(?:node_modules|bower_components|vendor|third[_-]?party|venv|env|virtualenv|__pycache__|site-packages|dist|out|target|bin|obj|build|generated|coverage|reports?|test-results|playwright-report|cache|tmp|backups?|logs?|dumps?|archive|logs|lab-runtime|data|database|db|uploads|temp|artifacts|release|debug|pods|packages-cache|deriveddata)(?:$|[-_ ](?:old|backup|before|pre|copy|[0-9]).*)/i
const sensitiveName =
  /(?:^|[_. -])(?:secrets?|passwords?|passwd|credentials?|cookies?|api[_-]?keys?|private|private[_-]?keys?|service[_-]?account|keychain|id_rsa|id_ed25519|auth[_-]?tokens?|tokens?|wallets?|sessions?|oauth|dotenv|env|ssh|keystore|certificates?|access[_-]?keys?|seeds?|mnemonics?|vault|customers?|contacts?|payments?|users?[_-]?data)(?:[_. -]|$)/i
const tokenPattern =
  /\b(?:github_pat_[\w-]{20,}|gh[pousr]_[\w-]{24,}|sk-[\w-]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{10,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|AIza[\w-]{30,}|Bearer [\w.+/=-]{12,})\b/i
const literalSecret =
  /\b(?:[\w-]{0,64}[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|pwd|private[_-]?key|secret|secret[_-]?key|authorization|auth[_-]?token|token|session[_-]?id|cookie)["']?\s{0,16}[:=]\s{0,16}["'\x60][^"'\x60\r\n]{1,}/i
export function sensitiveText(text: string) {
  return (
    hasProviderSecret(text) ||
    tokenPattern.test(text) ||
    literalSecret.test(text) ||
    /-----BEGIN (?:[A-Za-z0-9 ]{1,48} )?PRIVATE KEY-----|(?:https?|postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis):\/\/[^/\s@:]{1,160}:[^/\s@]{1,256}@|(?:[?&](?:api[_-]?key|access_token|token|password)=)[^\s&]{4,}/i.test(
      text,
    )
  )
}

// Only allow the narrow browser case of a complete, quoted token and
// a concatenated Bearer header. Other sensitive code stays excluded.
function maskBrowserSource(text: string) {
  if (/PRIVATE KEY/i.test(text)) return
  const clean = text
    .split('\n')
    .map((line) => {
      if (!sensitiveText(line)) return line
      const safe = line.replace(/(["'])([A-Za-z0-9._=-]{12,})\1/g, (m, q, s) =>
        tokenPattern.test(s) ? q + 'REDACTED' + q : m,
      )
      return safe.replace(
        /(["']Authorization["']\s*:\s*)["']Bearer\s*["']\s*\+\s*([a-z_$][\w$]*)\s*(?=,?\s*$)/i,
        '$1String($2)',
      )
    })
    .join('\n')
  if (!sensitiveText(clean)) return clean
}
export function validSegment(s: string) {
  if (/^(?:vite|next|react-app)-env\.d\.ts$/i.test(s)) return true
  return (
    !!s &&
    s.length <= 200 &&
    !s.startsWith('.') &&
    !/[ .]$/.test(s) &&
    !/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) &&
    !sensitiveName.test(s) &&
    !tokenPattern.test(s)
  )
}
function within(parent: string, child: string) {
  const rel = path.relative(parent, child)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
async function plainDirectory(folder: string) {
  const info = await fs.lstat(folder)
  return (
    info.isDirectory() && !info.isSymbolicLink() && path.relative(await fs.realpath(folder), folder) === ''
  )
}
const noSources =
  'No eligible source files found. Choose a repository containing supported, non-generated code.'
const protectedRoot = 'Choose an individual project outside system, personal-data and LaserLab folders.'

async function validate(target: string, signal?: AbortSignal, allowEmpty = false) {
  if (
    !target ||
    target.length > 2048 ||
    !path.isAbsolute(target) ||
    /^[\\/]{2}/.test(target) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(target)) ||
    target.split(/[\\/]/).some((s) => s === '..' || s === '.')
  )
    throw Error('Use the absolute path of a local repository folder.')
  const root = path.resolve(target)
  const drive = path.parse(root).root
  const parts = root.slice(drive.length).split(path.sep)
  const home = homedir()
  if (
    root === drive ||
    within(root, home) ||
    within(root, lab) ||
    (within(lab, root) && (!within(fixtures, root) || path.relative(fixtures, root) === '')) ||
    (process.env.LASERLAB_TEST === '1' && within(fixtures, root)
      ? path.relative(fixtures, root).split(path.sep)
      : parts
    ).some(
      (p) =>
        !validSegment(p) ||
        /^(?:appdata|programdata|windows|windowsapps|program files(?: \(x86\))?|system volume information|node_modules|\$recycle.bin|__pycache__|\.ssh)$/i.test(
          p,
        ),
    ) ||
    /^(?:desktop|documents|downloads|music|pictures|videos|onedrive|users|home|root|system|system32|library)$/i.test(
      path.basename(root),
    ) ||
    generated.test(path.basename(root)) ||
    (process.platform !== 'win32' && /^\/(?:etc|var|usr|proc|dev|sys|boot|run|root)(?:\/|$)/.test(root))
  )
    throw Error(protectedRoot)
  try {
    let folder = drive
    for (const part of parts) {
      signal?.throwIfAborted()
      folder = path.join(folder, part)
      if (!(await plainDirectory(folder))) throw Error()
    }
    let count = 0
    for await (const item of await fs.opendir(root)) {
      signal?.throwIfAborted()
      if (++count > limits.entries) break
      if (item.isSymbolicLink()) continue
      if (item.name === '.git' && (item.isDirectory() || item.isFile())) return root
      if (!validSegment(item.name)) continue
      if (
        (item.isDirectory() &&
          /^(?:src|source|lib|app|packages|apps|crates|tests?|cmd|internal|web)$/i.test(item.name)) ||
        (item.isFile() && chatSource(item.name))
      )
        return root
    }
    if (allowEmpty) return root
  } catch {
    signal?.throwIfAborted()
    throw Error('Cannot open this repository. Check local access and avoid symlinks, aliases and junctions.')
  }
  throw Error(noSources)
}

export async function validateRepository(target: string, allowEmpty = false): Promise<string> {
  return validate(target, undefined, allowEmpty)
}

function records(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
function packageMetadata(file: string, text: string): RepoMap['packages'][number] | undefined {
  if (path.posix.basename(file) !== 'package.json') return
  try {
    const parsed = records(JSON.parse(text.replace(/^\uFEFF/, '')))
    const scripts = Object.keys(records(parsed.scripts))
      .filter(
        (name) => /^[\w][\w:.-]{0,79}$/.test(name) && !tokenPattern.test(name) && !sensitiveName.test(name),
      )
      .sort()
      .slice(0, 100)
    const dependencies = new Set(
      ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((group) =>
        Object.keys(records(parsed[group])),
      ),
    )
    return { file, scripts, dependencies: dependencies.size }
  } catch {
    return
  }
}

function testFile(file: string, text: string) {
  const name = path.posix.basename(file)
  return (
    /(?:^|\/)(?:tests?|specs?|__tests__)\//i.test(file) ||
    /(?:^|[._-])(?:tests?|specs?)(?:[._-]|$)/i.test(name) ||
    /(?:^(?:Test|Spec)[A-Z]|(?:Tests?|Specs?)\.(?:cs|kt|java|swift|cpp)$)/.test(name) ||
    (file.endsWith('.rs') && /#\[test\]/.test(text))
  )
}
function countLines(text: string) {
  let n = 0
  for (let i = 0; i < text.length; i++)
    if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) n++
  return n + (text && !/[\n\r]$/.test(text) ? 1 : 0)
}

// Only locally authored messages from this class may be shown in chat.
export class RepositoryLimitError extends Error {}

const folderKey = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)

async function readStable(absolute: string, info: Stats, signal: AbortSignal) {
  const changed = 'Repository changed during the scan. Retry on a stable local checkout.'
  const fd = await fs.open(
    absolute,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const before = await fd.stat()
    if (
      !before.isFile() ||
      before.nlink > 1 ||
      before.ino !== info.ino ||
      !(await sameFile(absolute, fd)) ||
      before.size !== info.size
    )
      throw Error(changed)
    const buffer = Buffer.allocUnsafe(before.size)
    for (let offset = 0; offset < buffer.length;) {
      signal.throwIfAborted()
      const { bytesRead } = await fd.read(buffer, offset, Math.min(65536, buffer.length - offset), offset)
      if (!bytesRead) throw Error(changed)
      offset += bytesRead
    }
    const after = await fd.stat()
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.nlink > 1)
      throw Error(changed)
    return buffer
  } finally {
    await fd.close()
  }
}

// A small, exclusion-only subset. Never run Git, resolve paths from the
// file, or put its contents in the project map or a model request.
async function ignoredRootFolders(root: string, signal: AbortSignal) {
  const dirs = new Set<string>()
  const file = path.join(root, '.gitignore')
  const info = await fs.lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!info || !info.isFile() || info.nlink !== 1 || info.size > 64 * 1024) return dirs
  const bytes = await readStable(file, info, signal)
  if (!isUtf8(bytes) || bytes.includes(0)) return dirs
  for (const line of bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)) {
    const folder = /^\/?([\w -][\w. -]*)\/$/.exec(line)?.[1]
    if (folder && validSegment(folder)) dirs.add(folderKey(folder))
  }
  return dirs
}

export type ChatScan = {
  masked: Set<string>
  assets: string[]
  omitted: string[]
  notice?: string
}

// Rank paths only after enumeration and filtering. A prompt can reorder the
// snapshot, never supply a filesystem path or bypass a privacy check.
function priority(file: string, size: number, focus: string) {
  const name = path.posix.basename(file)
  if (focus.includes(file.toLowerCase())) return -4
  if (focus.includes(name.toLowerCase())) return -3
  if (
    /^(readme|agents|contributing)\.md$/i.test(file) ||
    /^(?:index\.html|package\.json|workspace\.blood)$/i.test(file)
  )
    return -2
  if (/^docs\/.*\.md$/i.test(file)) return -1
  if (!classify(name) && /\.(jsonc?|txt|svg)$/i.test(name)) return 6
  if (size > 512 * 1024) return 5
  if (/^(qa|benchmarks?|examples?|fixtures?|samples?)\//i.test(file)) return 4
  if (!file.includes('/') || /^(src|source|app|lib|packages|engine)\//i.test(file)) return 1
  const version = /^v(\d{1,6})\//i.exec(file)
  return version ? 1 / (1 + Number(version[1])) : 2
}

type Options = {
  signal: AbortSignal
  maxBytes: number
  allowEmpty?: boolean
  chat?: ChatScan
  focus?: string
}
export async function readRepository(
  target: string,
  { signal, maxBytes, allowEmpty, chat, focus = '' }: Options,
): Promise<{ map: RepoMap; files: Map<string, string> }> {
  signal.throwIfAborted()
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw Error('Invalid repository byte limit.')
  const budget = Math.min(maxBytes, limits.bytes)
  const root = await validate(target, signal, allowEmpty)
  const map: RepoMap = {
    files: 0,
    bytes: 0,
    lines: 0,
    excluded: 0,
    languages: [],
    packages: [],
    tests: 0,
    hash: '',
  }
  const sources = new Map<string, string>()
  let seen = 0,
    read = 0
  const candidates: { file: string; absolute: string; info: Stats; rank: number }[] = []
  const request = focus.slice(0, 50000).replaceAll('\\', '/').toLowerCase()
  const folders = [{ folder: root, prefix: '', depth: 0 }]
  let incomplete = false
  let skipped = 0
  let ignored: Set<string>

  async function include(file: string, absolute: string, info: Stats) {
    signal.throwIfAborted()
    if (chat && (sources.size >= limits.files || read + info.size > budget)) {
      skipped++
      return
    }
    if (sources.size >= limits.files)
      throw new RepositoryLimitError('Repository exceeds 4,000 source files. Select a smaller project.')
    if (read + info.size > budget)
      throw new RepositoryLimitError(
        'Repository exceeds the source limit of ' +
          budget / MiB +
          ' MiB. Exclude build folders or select a smaller project.',
      )
    read += info.size
    const buffer = await readStable(absolute, info, signal)
    if (buffer.includes(0) || !isUtf8(buffer)) {
      map.excluded++
      return
    }
    let text = buffer.toString('utf8')
    if (sensitiveText(text)) {
      const safe = chat && /\.(?:[mc]?jsx?|tsx?|html?)$/i.test(file) ? maskBrowserSource(text) : undefined
      if (!safe) {
        chat?.omitted.push(file)
        map.excluded++
        return
      }
      chat!.masked.add(file)
      text = safe
    }
    sources.set(file, text)
  }

  async function visit(folder: string, prefix: string, depth: number) {
    signal.throwIfAborted()
    if (chat && depth > limits.depth) {
      incomplete = true
      return
    }
    if (depth > limits.depth || !(await plainDirectory(folder)))
      throw Error('Excessive nesting or unexpected directory link.')
    for await (const item of await fs.opendir(folder)) {
      signal.throwIfAborted()
      if (++seen > limits.entries) {
        if (!chat)
          throw new RepositoryLimitError('Repository exceeds 30,000 entries. Select a smaller project.')
        incomplete = true
        return
      }
      const file = prefix + item.name
      const absolute = path.join(folder, item.name)
      if (
        !validSegment(item.name) ||
        file.length > 512 ||
        item.isSymbolicLink() ||
        !within(root, absolute) ||
        (item.isDirectory() && (generated.test(item.name) || (!depth && ignored.has(folderKey(item.name)))))
      ) {
        map.excluded++
        continue
      }
      if (item.isDirectory()) {
        // Static copies are independent projects. Including a nested copy here
        // would double-count its tests and send its files with parent audits.
        if (await fs.lstat(path.join(absolute, '.laserlab-copy')).catch(() => undefined)) {
          map.excluded++
          continue
        }
        folders.push({ folder: absolute, prefix: file + '/', depth: depth + 1 })
        continue
      }
      if (
        chat &&
        item.isFile() &&
        /\.(?:png|webp|jpe?g|gif|avif|ico|woff2?|ttf|otf|wav|mp3|ogg|m4a|webm|mp4)$/i.test(file)
      ) {
        const stat = await fs.lstat(absolute)
        if (stat.isFile() && stat.nlink === 1 && stat.size <= 32 * MiB && chat.assets.length < 1500)
          chat.assets.push(file)
      }
      if (
        !item.isFile() ||
        !(chat ? chatSource : classify)(item.name) ||
        /\.(?:min|bundle|generated|g|designer|pb)\.[^.]+$/i.test(item.name)
      ) {
        map.excluded++
        continue
      }
      const info = await fs.lstat(absolute)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink > 1 ||
        info.size > limits.perFile ||
        path.relative(await fs.realpath(absolute), absolute) !== ''
      ) {
        map.excluded++
        continue
      }
      if (chat) candidates.push({ file, absolute, info, rank: priority(file, info.size, request) })
      else await include(file, absolute, info)
    }
  }
  try {
    ignored = await ignoredRootFolders(root, signal)
    // Visit siblings before deep subtrees so output churn in one folder
    // doesn't hide top-level source in another. Audits remain all-or-error.
    for (const { folder, prefix, depth } of folders) {
      await visit(folder, prefix, depth)
      if (seen > limits.entries) break
    }
    if (chat) {
      delete chat.notice
      const total = candidates.reduce((n, c) => n + c.info.size, 0)
      const large = total > budget || candidates.length > limits.files || incomplete
      if (large || total > 2_000_000 || candidates.length > 1000)
        candidates.sort((a, b) => a.rank - b.rank || a.info.size - b.info.size || (a.file < b.file ? -1 : 1))
      const hasSource = candidates.some((c) => c.rank < 6 && c.info.size <= budget)
      for (const { file, absolute, info, rank } of candidates) {
        // Keep a coherent code snapshot instead of a random prefix of a
        // large collection of benchmark results. Named files still win.
        if (large && hasSource && sources.size && rank === 6 && /^(qa|benchmarks?)\/.*\.json$/i.test(file)) {
          skipped++
          continue
        }
        await include(file, absolute, info)
      }
      if (incomplete || skipped) {
        map.excluded += skipped
        if (!sources.size)
          throw new RepositoryLimitError(
            'No eligible source fit within the project scan limits. Select a source folder.',
          )
        chat.notice = [
          'Partial project scan.',
          skipped ? skipped + ' files left out to fit the source limits.' : '',
          incomplete ? 'Directory scan limit reached.' : '',
          'Mention a filename or relative path in your message to prioritize it.',
        ]
          .filter(Boolean)
          .join(' ')
      }
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && !('code' in error)) throw error
    throw Error(
      'A source file could not be read safely. Check permissions and retry on a stable local checkout.',
    )
  }
  if (!sources.size && !allowEmpty) throw Error(noSources)
  const files = new Map<string, string>()
  const byLanguage = new Map<string, RepoMap['languages'][number]>()
  const hash = createHash('sha256')
  // Fingerprints and static copy order must not depend on the chat prompt.
  for (const file of [...sources.keys()].sort()) {
    signal.throwIfAborted()
    const text = sources.get(file)!
    files.set(file, text)
    const name = (chat ? chatSource : classify)(path.posix.basename(file))!
    const group = byLanguage.get(name) ?? { name, files: 0, lines: 0 }
    const lines = countLines(text)
    group.files++
    group.lines += lines
    byLanguage.set(name, group)
    const bytes = Buffer.byteLength(text)
    map.files++
    map.bytes += bytes
    map.lines += lines
    if (testFile(file, text)) map.tests++
    const pkg = packageMetadata(file, text)
    if (pkg) map.packages.push(pkg)
    hash.update(JSON.stringify([file, bytes]) + '\n').update(text)
  }
  map.languages = [...byLanguage.values()].sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name))
  map.hash = hash.digest('hex')
  return { map, files: chat && (read > 2_000_000 || files.size > 1000 || chat.notice) ? sources : files }
}
