import { sameFile } from './fileIdentity.ts'
import { hasProviderSecret } from './providerPrivacy.ts'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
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
    if (allowEmpty && count === 0) return root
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

type Options = {
  signal: AbortSignal
  maxBytes: number
  allowEmpty?: boolean
  chat?: { masked: Set<string>; assets: string[]; omitted: string[] }
}
export async function readRepository(
  target: string,
  { signal, maxBytes, allowEmpty, chat }: Options,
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
  const errorLimit =
    'Repository exceeds the source limit. Choose a smaller project or raise the configured limit up to 32 MiB.'
  const changed = 'Repository changed during the scan. Retry on a stable local checkout.'

  async function visit(folder: string, prefix: string, depth: number) {
    signal.throwIfAborted()
    if (depth > limits.depth || !(await plainDirectory(folder)))
      throw Error('Excessive nesting or unexpected directory link.')
    for await (const item of await fs.opendir(folder)) {
      signal.throwIfAborted()
      if (++seen > limits.entries) throw Error('Repository exceeds 30,000 entries. Select a smaller project.')
      const file = prefix + item.name
      const absolute = path.join(folder, item.name)
      if (
        !validSegment(item.name) ||
        file.length > 512 ||
        item.isSymbolicLink() ||
        !within(root, absolute) ||
        (item.isDirectory() && generated.test(item.name))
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
        await visit(absolute, file + '/', depth + 1)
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
      if (sources.size >= limits.files)
        throw Error('Repository exceeds 4,000 source files. Select a smaller project.')
      if (read + info.size > budget) throw Error(errorLimit)
      read += info.size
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
        if (buffer.includes(0) || !isUtf8(buffer)) {
          map.excluded++
          continue
        }
        let text = buffer.toString('utf8')
        if (sensitiveText(text)) {
          const safe = chat && /\.(?:[mc]?jsx?|tsx?|html?)$/i.test(file) ? maskBrowserSource(text) : undefined
          if (!safe) {
            chat?.omitted.push(file)
            map.excluded++
            continue
          }
          chat!.masked.add(file)
          text = safe
        }
        sources.set(file, text)
      } finally {
        await fd.close()
      }
    }
  }
  try {
    await visit(root, '', 0)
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
  return { map, files }
}
