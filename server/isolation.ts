import { buildSource, collectBuild } from './ecosystemMap.ts'
export { ecosystem, hubPages } from './ecosystemMap.ts'
import { sameFile } from './fileIdentity.ts'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { isSafePatch } from './modelPatch.ts'

const lab = fileURLToPath(new URL('../', import.meta.url))
const data = path.resolve(lab, '.data')
const fixtures = path.resolve(lab, 'tests', 'fixtures')
const marker = '.laserlab-files'
const MiB = 1024 ** 2

const same = (a: string, b: string) => path.relative(a, b) === ''
function inside(parent: string, child: string) {
  const rel = path.relative(parent, child)
  return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
function isSegment(name: string) {
  return (
    name.length > 0 &&
    !/[\\/:*?"<>|\x00-\x1f]/.test(name) &&
    !/[ .]$/.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  )
}
const excluded =
  /^(?:node_modules|venv|__pycache__|coverage|build-cache|logs?|secrets?|private|backups?|credentials?|tmp|temp|db|database|server|api|worker|tools|reports|research_notes|tests?|lab-runtime)$/i
const secretName =
  /(?:^|[._-])(?:passwords?|passwd|credentials?|cookies?|private|secrets?|token|auth|keys?|api[_-]?key|config|env|session|wallet|backup|settings|package(?:-lock)?|tsconfig|worker|server|service[_-]?account)(?:[._-]|$)/i
const asset =
  /\.(?:html?|css|m?js|wasm|json|webmanifest|ico|svg|webp|jpe?g|png|gif|avif|bmp|mp[34]|webm|mov|ogg|oga|opus|wav|m4a|aac|flac|vtt|woff2?|eot|[ot]tf|glb|gltf|bin|emap|ktx2|obj|hdr|basis|xml|txt|zip|pdf)$/i
function publicFile(file: string) {
  // The Snake client imports this browser preference module on startup.
  if (file === 'src/settings.js') return true
  if (/^assets\/bake-(?:sfx|music)\.worker-[A-Za-z0-9_-]{8}\.js$/.test(file)) return true
  const names = file.split('/')
  return (
    file.length <= 512 &&
    asset.test(file) &&
    names.every(
      (name) => isSegment(name) && !name.startsWith('.') && !excluded.test(name) && !secretName.test(name),
    )
  )
}

// Fail closed on common embedded credential formats before serving a single
// response. This complements the filename filters, not a full secrets audit.
const credential =
  /-----BEGIN (?:[A-Za-z0-9 ]+ )?PRIVATE KEY-----|\b(?:github_pat_[\w-]{20,}|gh[pousr]_[\w-]{30,}|sk-[\w-]{24,}|AKIA[A-Z0-9]{16})\b|\b(api[_-]?key|access[_-]?token|client[_-]?secret|password|private[_-]?key|fortytwo_api_key)["']?\s{0,16}[:=]\s{0,16}["'`](?!\1\b)[\w./+=-]{12,}["'`]|\bBearer [\w./+=-]{24,}/i

// Check each ancestor, including Windows junctions. Never follow a symlink into
// a different project, even when a user explicitly pastes a symlink path.
async function directory(dir: string, create = false) {
  let base = path.parse(dir).root
  for (const name of dir.slice(base.length).split(path.sep).filter(Boolean)) {
    if (!isSegment(name)) throw new Error('Unsupported folder name.')
    base = path.join(base, name)
    if (create && (same(data, base) || inside(data, base))) {
      await fs.mkdir(base).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
    }
    const info = await fs.lstat(base)
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Choose a regular folder without links or junctions.')
  }
  if (!same(await fs.realpath(dir), dir)) throw new Error('Choose the canonical folder path.')
}
async function regular(file: string) {
  const info = await fs.lstat(file)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 || !same(await fs.realpath(file), file))
    throw new Error('Only ordinary, unlinked files are allowed.')
  return info
}

export async function validateSource(source: string) {
  if (
    !path.isAbsolute(source) ||
    /^[\\/]{2}/.test(source) ||
    (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(source))
  )
    throw new Error('Choose an absolute local static build folder.')
  const { root, base, file } = buildSource(source)
  if (
    same(root, lab) ||
    inside(root, lab) ||
    (inside(lab, root) && !inside(fixtures, root) && !same(fixtures, root))
  )
    throw new Error('Choose a project outside LaserLab or a dedicated test fixture.')
  if (root === path.parse(root).root || root.split(path.sep).some((s) => /^(\.|node_modules$)/i.test(s)))
    throw new Error('Choose a public site folder, not a hidden or dependency directory.')
  await directory(base).catch(() => {
    throw new Error('Cannot open this folder. Check the local path and avoid links or junctions.')
  })
  await directory(path.dirname(file))
    .then(() => regular(file))
    .catch(() => {
      throw new Error('Missing static entry page. Choose a built folder containing index.html.')
    })
  return root
}

async function manifest(root: string) {
  if (!inside(data, root)) throw new Error('Snapshot must be inside LaserLab data.')
  await directory(root)
  const file = path.join(root, marker)
  if ((await regular(file)).size > 8 * MiB) throw new Error('Snapshot manifest too large.')
  const names = (await fs.readFile(file, 'utf8')).split('\n')
  if (!names.includes('index.html') || !names.every(publicFile)) throw new Error('Invalid snapshot manifest.')
  return new Set(names)
}

type Options = { signal?: AbortSignal; maxBytes?: number; maxFiles?: number }
type Input = { absolute: string; name: string; size: number }
async function collect(root: string, options: Options) {
  const maxFiles = options.maxFiles ?? 4096
  const maxBytes = options.maxBytes ?? 512 * MiB
  if (
    !Number.isSafeInteger(maxFiles) ||
    maxFiles < 1 ||
    maxFiles > 10000 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 2 * 1024 * MiB
  )
    throw new Error('Invalid snapshot resource limit.')
  const files: Input[] = []
  let bytes = 0,
    items = 0
  async function add(absolute: string, name: string) {
    if (!publicFile(name)) return
    const { size } = await regular(absolute)
    if (++items > maxFiles * 4 + 1000 || files.length >= maxFiles)
      throw new Error('Snapshot exceeds file limit.')
    bytes += size
    if (bytes > maxBytes || size > 256 * MiB)
      throw new Error('Snapshot exceeds byte limit. Choose a smaller static build.')
    files.push({ absolute, name, size })
  }
  async function walk(folder: string, relative = '', depth = 0, include?: RegExp) {
    await directory(folder)
    if (depth > 20) throw new Error('Snapshot exceeds directory depth limit.')
    for await (const item of await fs.opendir(folder)) {
      options.signal?.throwIfAborted()
      if (++items > maxFiles * 4 + 1000) throw new Error('Too many directory entries in snapshot.')
      if (
        item.isSymbolicLink() ||
        item.name.startsWith('.') ||
        !isSegment(item.name) ||
        (include && !include.test(item.name))
      )
        continue
      const absolute = path.join(folder, item.name)
      const name = relative + item.name
      if (item.isDirectory()) {
        if (!excluded.test(item.name) && !secretName.test(item.name))
          await walk(absolute, name + '/', depth + 1)
      } else if (item.isFile() && publicFile(name) && (await fs.lstat(absolute)).nlink <= 1) {
        await add(absolute, name)
      }
    }
  }

  // Deployment-specific adapters use positive lists. In particular, never walk
  // private runtime directories, backend bundles or a project .env file.
  if (inside(data, root)) {
    for (const name of await manifest(root)) {
      options.signal?.throwIfAborted()
      await add(path.join(root, name), name)
    }
  } else await collectBuild(root, walk, add)
  if (!files.some((f) => f.name === 'index.html')) throw new Error('No static index.html found.')
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { files, bytes }
}

export async function snapshot(source: string, dest: string, options: Options = {}) {
  options.signal?.throwIfAborted()
  const root = path.resolve(dest)
  if (!inside(data, root)) throw new Error('New snapshots must be inside LaserLab data.')
  const origin = inside(data, source) ? path.resolve(source) : await validateSource(source)
  if (same(origin, root) || inside(origin, root)) throw new Error('Snapshots cannot overlap.')
  const { files, bytes } = await collect(origin, options)
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(MiB)
  await directory(path.dirname(root), true)
  await fs.mkdir(root) // Never merge into an existing copy.
  try {
    const folders = new Set([root])
    for (const { absolute, name, size } of files) {
      options.signal?.throwIfAborted()
      const target = path.join(root, name)
      const folder = path.dirname(target)
      if (!folders.has(folder)) {
        await fs.mkdir(folder, { recursive: true })
        folders.add(folder)
      }
      const info = await regular(absolute)
      const src = await fs.open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const actual = await src.stat()
        if (
          !actual.isFile() ||
          actual.ino !== info.ino ||
          !(await sameFile(absolute, src)) ||
          actual.size !== size ||
          actual.nlink > 1
        )
          throw new Error('Source changed during snapshot.')
        const out = await fs.open(target, 'wx')
        try {
          hash.update(JSON.stringify([name, size]) + '\n')
          const scan = /\.(?:html?|css|m?js|json|xml|svg|webmanifest|txt)$/i.test(name)
          let tail = ''
          for (let left = size; left > 0;) {
            options.signal?.throwIfAborted()
            const { bytesRead } = await src.read(buffer, 0, Math.min(left, buffer.length), null)
            if (!bytesRead) throw new Error('Source changed during snapshot.')
            const chunk = buffer.subarray(0, bytesRead)
            if (scan) {
              const text = tail + chunk.toString('latin1')
              if (credential.test(text))
                throw new Error('Possible embedded credential. Use a clean public build.')
              tail = text.slice(-1024)
            }
            hash.update(chunk)
            await out.writeFile(chunk)
            left -= bytesRead
          }
        } finally {
          await out.close()
        }
      } finally {
        await src.close()
      }
    }
    const list = files.map((f) => f.name).join('\n')
    if (Buffer.byteLength(list) > 8 * MiB) throw new Error('Snapshot manifest too large.')
    await fs.writeFile(path.join(root, marker), list, { flag: 'wx' })
    return { root, hash: hash.digest('hex'), files: files.length, bytes }
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true })
    throw error
  }
}
/** A transient read-only host for the worker's loopback proxy. No directory
 * listing, wildcard file fallback, cross-origin fetch or project code on Node. */
export async function serveSnapshot(root: string) {
  const names = await manifest(root)
  const app = express()
  app.disable('x-powered-by')
  app.use(async (req, res) => {
    const expected = '127.0.0.1:' + req.socket.localPort
    if (req.headers.host !== expected || req.headers.origin || req.headers['sec-fetch-site']) {
      res.status(403).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.set('Allow', 'GET, HEAD').status(405).end()
      return
    }
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "base-uri 'self'; form-action 'none'; object-src 'none'; frame-ancestors 'none'; frame-src 'none'",
    })
    try {
      if (!req.url.startsWith('/')) throw new Error()
      let file = decodeURIComponent(req.url.slice(1).split('?')[0])
      if (!file || file.endsWith('/')) file += 'index.html'
      if (!names.has(file)) throw new Error()
      await regular(path.join(root, file))
      res.sendFile(
        file,
        { root, dotfiles: 'deny', lastModified: false, cacheControl: false, acceptRanges: true },
        (error) => {
          if (!error || res.destroyed) return
          if (res.headersSent) res.destroy()
          else res.status((error as { status?: number }).status === 416 ? 416 : 404).end()
        },
      )
    } catch {
      if (!res.headersSent) res.status(404).end()
    }
  })
  const server = app.listen(0, '127.0.0.1')
  server.maxConnections = 64
  server.requestTimeout = 15000
  server.headersTimeout = 5000
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Unable to start a loopback snapshot server.')
  }
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  return { url: 'http://127.0.0.1:' + address.port + '/', close }
}

export type Patch = { file: string; before: string; after: string }
export type Proposal = Patch & { title: string; reason: string }
const maxSource = 2 * MiB
export async function readSource(root: string, file = 'index.html', limit = 32000) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > maxSource ||
    !/\.(?:html?|css|m?js)$/i.test(file) ||
    !(await manifest(root)).has(file)
  )
    throw new Error('Choose an available snapshot source file within the source limit.')
  const absolute = path.join(root, file)
  if ((await regular(absolute)).size > maxSource) throw new Error('Source exceeds the 2 MiB review limit.')
  const bytes = await fs.readFile(absolute)
  const source = bytes.toString('utf8')
  if (!Buffer.from(source).equals(bytes)) throw new Error('Only UTF-8 source is supported.')
  return source.slice(0, limit)
}

export async function applyPatch(root: string, patch: Patch) {
  const source = await readSource(root, 'index.html', maxSource)
  if (!isSafePatch(patch, source))
    throw new Error('Patch must change one allowed attribute on a unique HTML start tag.')
  const value = source.replace(patch.before, () => patch.after)
  const pending = path.join(root, '.' + randomUUID())
  await fs.writeFile(pending, value, { flag: 'wx' })
  // Rename instead of overwriting a possible alias of a file outside the copy.
  await fs.rename(pending, path.join(root, 'index.html')).catch(async (error) => {
    await fs.unlink(pending).catch(() => {})
    throw error
  })
}

// Only exact, existing browser assets in a fresh, manifest-bound job copy.
// A build step or a path translation would invalidate the source comparison.
export async function stageBrowserEdits(
  root: string,
  changes: { file: string; original: string; updated: string }[],
) {
  for (const { file, original, updated } of changes) {
    if (
      !publicFile(file) ||
      credential.test(updated) ||
      Buffer.byteLength(updated) > maxSource ||
      (await readSource(root, file, maxSource)) !== original ||
      updated === original
    )
      throw Error('Source does not match an eligible browser asset.')
  }
  for (const { file, updated } of changes) {
    const pending = path.join(root, '.' + randomUUID())
    await fs.writeFile(pending, updated, { flag: 'wx' })
    await fs.rename(pending, path.join(root, file))
  }
}

// A conservative source heuristic. Only the browser rerun can establish
// whether the live accessibility tree actually improved.
function buttonLabel(source: string): Proposal | null {
  if (!/aria-label\s*=/i.test(source)) return null
  const tree = parse(source, { sourceCodeLocationInfo: true })
  const stack: DefaultTreeAdapterMap['node'][] = [tree]
  while (stack.length) {
    const node = stack.pop()!
    if (!('tagName' in node) || node.tagName !== 'button') {
      if ('childNodes' in node)
        for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
      continue
    }
    const location = node.sourceCodeLocation?.startTag
    const label = node.attrs.find((a) => a.name === 'aria-label')?.value
    if (
      !location ||
      !label ||
      node.attrs.some((a) => ['aria-labelledby', 'hidden', 'aria-hidden'].includes(a.name))
    )
      continue
    const texts: string[] = []
    const children = node.childNodes.slice().reverse()
    while (children.length) {
      const child = children.pop()!
      if ('value' in child) texts.push(child.value)
      if (
        !('tagName' in child) ||
        ['script', 'style', 'svg'].includes(child.tagName) ||
        child.attrs.some((a) => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'))
      )
        continue
      for (let i = child.childNodes.length - 1; i >= 0; i--) children.push(child.childNodes[i])
    }
    const visible = texts.join(' ').trim().replace(/\s+/g, ' ')
    if (
      !/^\p{L}[\p{L}\p{N}\p{M} ,.!?()'‘’–—:/-]{1,80}$/u.test(visible) ||
      label.toLowerCase().includes(visible.toLowerCase())
    )
      continue
    const before = source.slice(location.startOffset, location.endOffset)
    const trailer = /^Watch trailer \d+:\d{2}$/i.test(visible)
      ? label.match(/^Watch (.+?) trailer(?:, .+)?$/i)?.[1]
      : undefined
    const replacement = visible + ' — ' + (trailer || label)
    const after = before.replace(/(\saria-label\s*=\s*")([^"]*)"/i, (literal, prefix, value) =>
      value === label ? prefix + replacement + '"' : literal,
    )
    const change = {
      file: 'index.html',
      before,
      after,
      title: 'Match the button’s accessible name to its visible label',
      reason:
        'Start the accessible name with the displayed words so speech input users can say them. Keep descriptive context and confirm pronunciation with a screen reader.',
    }
    return isSafePatch(change, source) ? change : null
  }
  return null
}

export async function suggestPatch(root: string): Promise<Proposal | null> {
  const source = await readSource(root, 'index.html', maxSource)
  const add = (before: string, attr: string, title: string, reason: string) => {
    const change = {
      file: 'index.html',
      before,
      after: before.replace(/(\s*\/?>)$/, ' ' + attr + '$1'),
      title,
      reason,
    }
    return isSafePatch(change, source) ? change : null
  }
  const matched = buttonLabel(source)
  if (matched) return matched
  const page = source.match(/<html(?:\s[^<>]{1,400})?>/i)?.[0]
  if (page && !/\slang\s*=/i.test(page)) {
    return add(
      page,
      'lang="en"',
      'Declare the document language',
      'The root element has no language. Confirm the page is in English before using this change.',
    )
  }
  // Only target images with evidence they are secondary, never arbitrary hero art.
  const images = [...source.matchAll(/<img\s[^<>]{1,1100}>/gi)]
  const later = images.find(([s]) => /\shidden\b/i.test(s) && !/\sloading\s*=/i.test(s))
  if (later && !/\s(?:loading|fetchpriority)\s*=/i.test(later[0])) {
    return add(
      later[0],
      'loading="lazy"',
      'Defer a secondary image',
      'Native lazy loading can reduce initial transfer. Check the image still appears on scroll or reveal.',
    )
  }
  return null
}
