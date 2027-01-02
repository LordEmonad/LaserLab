import { isUtf8 } from 'node:buffer'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { sameFile } from './fileIdentity'
import { ModelError } from './modelStream'
import { chatSource, generated, sensitiveText, validSegment } from './repoSource'

type Change = { file: string; before: string; after: string }
const maxFile = 2 * 1024 * 1024
const maxBytes = 32 * 1024 * 1024
const unsafe = 'OpenCode produced an unsafe or unsupported snapshot. No edits were proposed.'
const limit = 'The OpenCode snapshot exceeds the source limits. Use a smaller project.'
const key = (path: string) => path.normalize('NFKC').toUpperCase()

function refuse(message = unsafe): never {
  throw new ModelError(message)
}

// Keep the same portable policy on all hosts. Do not stage configuration or
// instructions OpenCode could discover before receiving LaserLab's own prompt.
function eligible(file: string, folder = false) {
  if (!file || file.length > 512 || sensitiveText(file)) return false
  const parts = file.split('/')
  if (parts.length > (folder ? 24 : 25)) return false
  for (const part of parts) {
    const normal = part.normalize('NFKC')
    if (
      !validSegment(part) ||
      !validSegment(normal) ||
      generated.test(normal) ||
      /[\p{Cc}\p{Cf}\u2028\u2029\ufffd]/u.test(normal) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d|clock\$|conin\$|conout\$) *(?:\.|$)|~\d+(?:\.|$)/i.test(normal) ||
      /^(?:opencode(?:\.config)?\.jsonc?|(?:agents|claude|gemini|opencode|skill|instructions)\.md|prettier\.config\.[^.]+)$/i.test(
        normal,
      )
    )
      return false
  }
  const name = parts.at(-1)!
  return folder || (!!chatSource(name) && !/\.(?:min|bundle|generated|g|designer|pb)\.[^.]+$/i.test(name))
}

function safeText(text: string) {
  return (
    !/[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u.test(text) &&
    !/["'\x60]REDACTED["'\x60]/.test(text) &&
    !sensitiveText(text)
  )
}

async function directory(path: string) {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, await realpath(path))) refuse()
  return stat.ino
}

// Do not allocate based on an unbounded post-run file. Check the path against
// the handle before and after reading, including on Windows without O_NOFOLLOW.
async function readText(path: string, remaining: number, signal: AbortSignal) {
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1) refuse()
  if (info.size > maxFile || info.size > remaining) refuse(limit)
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const start = await fd.stat()
    if (start.size !== info.size || !(await sameFile(path, fd))) refuse()
    const bytes = Buffer.allocUnsafe(info.size)
    for (let offset = 0; offset < bytes.length;) {
      signal.throwIfAborted()
      const { bytesRead } = await fd.read(bytes, offset, Math.min(65536, bytes.length - offset), offset)
      if (!bytesRead) refuse()
      offset += bytesRead
    }
    const end = await fd.stat()
    if (
      end.size !== start.size ||
      end.mtimeMs !== start.mtimeMs ||
      !(await sameFile(path, fd)) ||
      !isUtf8(bytes)
    )
      refuse()
    const text = bytes.toString('utf8')
    if (!safeText(text)) refuse()
    return text
  } finally {
    await fd.close()
  }
}

export async function createOpenCodeSnapshot(files: ReadonlyMap<string, string>, signal: AbortSignal) {
  signal.throwIfAborted()
  const baseline = new Map<string, string>()
  const excluded = new Set<string>()
  const names = new Map<string, string>()
  const folders = new Set<string>()
  let bytes = 0
  if (files.size > 30000) refuse(limit)
  for (const [file, text] of files) {
    signal.throwIfAborted()
    if (!eligible(file)) continue
    const size = Buffer.byteLength(text)
    if (size > maxFile || !safeText(text)) {
      excluded.add(key(file))
      continue
    }
    bytes += size
    if (baseline.size >= 4000 || bytes > maxBytes) refuse(limit)
    let path = ''
    for (const part of file.split('/')) {
      path = path ? path + '/' + part : part
      const prior = names.get(key(path))
      if (prior && prior !== path) refuse()
      names.set(key(path), path)
      if (path !== file) folders.add(path)
    }
    if (names.size > 30000) refuse(limit)
    baseline.set(file, text)
  }
  for (const name of names.keys()) if (excluded.has(name)) refuse()

  const parent = await realpath(tmpdir()).catch(() => refuse('Cannot open the temporary directory.'))
  const root = await mkdtemp(join(parent, 'laserlab-opencode-')).catch(() =>
    refuse('Cannot create an OpenCode snapshot.'),
  )
  const dir = join(root, 'work')
  const home = join(root, 'home')
  let identity: bigint
  let work: bigint
  let closing: Promise<void> | undefined
  async function remove() {
    try {
      if (dirname(root) !== parent || (await directory(root)) !== identity) refuse()
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      refuse('Could not safely remove the temporary OpenCode snapshot.')
    }
  }
  const close = () => (closing ??= remove())

  try {
    identity = await directory(root)
    signal.throwIfAborted()
    await mkdir(dir, { mode: 0o700 })
    await mkdir(home, { mode: 0o700 })
    work = await directory(dir)
    // Create each directory and file exclusively in the new private tree.
    for (const folder of folders) {
      signal.throwIfAborted()
      await mkdir(join(dir, folder), { mode: 0o700 })
    }
    for (const [file, text] of baseline) {
      signal.throwIfAborted()
      await writeFile(join(dir, file), text, { flag: 'wx', mode: 0o600, signal })
    }
    signal.throwIfAborted()
  } catch {
    await close()
    signal.throwIfAborted()
    refuse('Could not safely prepare the OpenCode snapshot.')
  }

  async function changes(): Promise<Change[]> {
    signal.throwIfAborted()
    if (closing) refuse('The OpenCode snapshot has closed.')
    const changed: Change[] = []
    const present = new Set<string>()
    const seen = new Set<string>()
    let remaining = maxBytes
    async function visit(path: string, prefix: string) {
      const ino = await directory(path)
      if (!prefix && ino !== work) refuse()
      for await (const item of await opendir(path)) {
        signal.throwIfAborted()
        const raw = prefix + item.name
        const name = key(raw)
        if (seen.size >= 30000) refuse(limit)
        if (
          seen.has(name) ||
          excluded.has(name) ||
          item.isSymbolicLink() ||
          !eligible(raw, item.isDirectory())
        )
          refuse()
        seen.add(name)
        // macOS can return a decomposed spelling of a staged Unicode name.
        const file = names.get(name) ?? raw
        if (file.normalize('NFC') !== raw.normalize('NFC')) refuse()
        const pathToItem = join(path, item.name)
        if (item.isDirectory()) {
          await visit(pathToItem, file + '/')
          continue
        }
        if (!item.isFile() || folders.has(file)) refuse()
        if (present.size >= 4000) refuse(limit)
        const after = await readText(pathToItem, remaining, signal)
        remaining -= Buffer.byteLength(after)
        present.add(file)
        const before = baseline.get(file)
        if (before === after) continue
        // The configured credentials can change while the worker is running.
        // Check both sides before returning any source for user review.
        if (before !== undefined && !safeText(before)) refuse()
        if (before === '' || !after.trim()) refuse('OpenCode proposed an empty or unrepresentable file edit.')
        if (changed.length >= 32 || (before?.length ?? 0) > 100000 || after.length > 100000)
          refuse('The proposed OpenCode changes exceed the edit limits. Request a smaller change.')
        changed.push({ file, before: before ?? '', after })
      }
      if ((await directory(path)) !== ino) refuse()
    }
    try {
      if ((await directory(root)) !== identity) refuse()
      await visit(dir, '')
      signal.throwIfAborted()
      for (const file of baseline.keys())
        if (!present.has(file)) refuse('OpenCode removed or renamed a source file. No edits were proposed.')
      return changed.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof ModelError) throw error
      refuse()
    }
  }
  return { dir, home, files: new Map(baseline) as ReadonlyMap<string, string>, changes, close }
}

export { eligible as eligibleOpenCodePath }
