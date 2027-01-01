import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import {
  lstatSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
} from 'node:fs'
import { openPreview } from './preview'
import { z } from 'zod'
import { ModelError } from './modelStream'
import { generated, readRepository, validSegment, type ChatScan } from './repoSource'
import { saveProject, settings } from './store'
import { preparePatch } from './chatCode'
import type { CodePatch } from '../chat'
import type { Project } from '../shared'
import { imagePart } from './model'

export async function contextFiles(root: string, signal: AbortSignal, focus = '') {
  const chat: ChatScan = { masked: new Set(), assets: [], omitted: [] }
  const { files, map } = await readRepository(root, {
    signal,
    maxBytes: settings().maxMB * 1024 * 1024,
    allowEmpty: true,
    chat,
    focus,
  })
  return { files, map, ...chat }
}
type Folder = Awaited<ReturnType<typeof contextFiles>>
function fail(s: string): never {
  throw new ModelError(s)
}
const browser =
  /^(?!.*(?:^|\/)(?:package(?:-lock)?|tsconfig|config|manifest\.private)\.json$).*\.(?:html?|css|[mc]?js|svg|json|webmanifest)$/i
function binary(root: string, file: string) {
  if (!file.split('/').every(validSegment)) fail('Unsupported path.')
  const path = join(root, file),
    s = lstatSync(path)
  if (!s.isFile() || s.nlink !== 1 || s.size > 32 * 1024 * 1024 || relative(path, realpathSync.native(path)))
    fail('Asset changed.')
  return readFileSync(path)
}
export function sprite(root: string, file: string, ctx: Folder) {
  if (!ctx.assets.includes(file)) fail('Choose an available image.')
  return imagePart(binary(root, file)).image_url.url
}
export function bundle(root: string, ctx: Folder, patch?: CodePatch) {
  if (ctx.notice)
    fail(
      'This project was only partly scanned. Select the complete static site folder for previews or copies.',
    )
  const items = new Map<string, Buffer>()
  for (const file of [...ctx.files.keys()].sort())
    if (browser.test(file)) items.set(file, Buffer.from(ctx.files.get(file)!))
  for (const f of patch?.files ?? []) {
    if (!browser.test(f.file)) fail('Use HTML, CSS or JavaScript for test copy edits.')
    if (
      !f.file.split('/').every(validSegment) ||
      (ctx.files.get(f.file) ?? null) !== f.before ||
      (f.before === null && lstatSync(join(root, f.file), { throwIfNoEntry: false }))
    )
      fail('Source changed. Review a new draft.')
    items.set(f.file, Buffer.from(f.after))
  }
  let bytes = [...items.values()].reduce((n, x) => n + x.length, 0)
  const limit = Math.min(settings().maxMB, 128) * 1024 * 1024
  if (bytes > limit) fail('Test copy exceeds the local size limit.')
  for (const file of ctx.assets.sort()) {
    const data = binary(root, file)
    bytes += data.length
    if (bytes > limit) fail('Test copy exceeds the local size limit.')
    items.set(file, data)
  }
  if (!items.has('index.html'))
    fail(
      'Previews and test copies need a readable index.html at the project root. Use regular edits for other projects.',
    )
  const h = createHash('sha256')
  for (const [file, buf] of items) h.update(JSON.stringify([file, buf.length])).update(buf)
  return { hash: h.digest('hex'), items, bytes }
}
export async function proposeCopy(root: string, ctx: Folder, args: unknown, signal: AbortSignal) {
  const { name, edits } = z
    .strictObject({ name: z.string().trim().min(1).max(80), edits: z.array(z.unknown()).max(32) })
    .parse(args)
  if (!validSegment(name) || generated.test(name) || lstatSync(join(root, name), { throwIfNoEntry: false }))
    fail('Choose a new, unused folder name without slashes.')
  const draft: CodePatch = edits.length
    ? await preparePatch(root, ctx.files, { edits }, signal, true)
    : {
        state: 'pending',
        paths: [],
        files: [],
        root,
        diff: 'Copy eligible static files without code edits.',
        checks: [],
        notes: [],
        baseline: 0,
        candidate: 0,
      }
  const { items, bytes, hash } = bundle(root, ctx, draft)
  draft.copy = {
    name,
    hash,
    count: items.size,
    bytes,
    assets: ctx.assets.length,
    masked: [...ctx.masked],
    omitted: [...ctx.omitted, ...[...ctx.files.keys()].filter((f) => !browser.test(f))].slice(0, 50),
  }
  return draft
}
export function applyCopy(p: Project, ctx: Folder, patch: CodePatch) {
  const copy = patch.copy
  if (
    !copy ||
    patch.state !== 'pending' ||
    patch.blocked ||
    patch.root !== p.target ||
    !validSegment(copy.name)
  )
    fail('Review a new test copy.')
  const { items, hash } = bundle(p.target, ctx, patch)
  if (hash !== copy.hash) fail('Source changed. Review a new test copy.')
  const target = join(p.target, copy.name),
    id = randomUUID()
  if (relative(realpathSync.native(p.target), p.target)) fail('Folder changed.')
  mkdirSync(target)
  const made = [target],
    written: string[] = []
  try {
    items.set('.laserlab-copy', Buffer.from(id))
    for (const [file, buf] of items) {
      const path = join(target, file)
      let dir = target
      for (const part of file.split('/').slice(0, -1)) {
        dir = join(dir, part)
        if (!made.includes(dir)) {
          mkdirSync(dir)
          made.push(dir)
        }
      }
      if (relative(dirname(path), realpathSync.native(dirname(path)))) fail('Destination changed.')
      writeFileSync(path, buf, { flag: 'wx', mode: 0o600 })
      written.push(path)
    }
    saveProject({ ...p, target, id, name: copy.name, goals: '', browserBuild: undefined })
    patch.state = 'applied'
    copy.project = id
  } catch (e) {
    for (const path of written.reverse())
      try {
        if (!relative(path, realpathSync.native(path))) unlinkSync(path)
      } catch {}
    for (const dir of made.reverse())
      try {
        if (!relative(dir, realpathSync.native(dir))) rmdirSync(dir)
      } catch {}
    throw e
  }
}

export { closePreview } from './preview'

export async function preview(p: Project) {
  const { original } = await openPreview(async () => {
    const ctx = await contextFiles(p.target, AbortSignal.timeout(15000))
    return { original: bundle(p.target, ctx).items }
  })
  return { url: original }
}

export async function embeddedPreview(p: Project, port: number, patch?: CodePatch) {
  if (p.kind !== 'repository' || !port) fail('Select a local folder to preview.')
  if (
    patch &&
    (patch.state !== 'pending' ||
      patch.blocked ||
      patch.root !== p.target ||
      !patch.files ||
      (!patch.files.length && !patch.copy))
  )
    fail('Select a current draft that is ready for review.')
  return openPreview(async () => {
    const ctx = await contextFiles(p.target, AbortSignal.timeout(15000))
    const { items, hash } = bundle(p.target, ctx, patch)
    if (!patch) return { original: items }
    if (patch.copy && patch.copy.hash !== hash) fail('Source changed. Review a new test copy.')
    // Both sides use the same immutable asset bytes, even if the folder changes
    // after this snapshot. Overlaying a draft never writes to the project.
    const original = new Map(items)
    for (const { file, before } of patch.files!) {
      if (before === null) original.delete(file)
      else original.set(file, Buffer.from(before))
    }
    if (!original.has('index.html'))
      original.set(
        'index.html',
        Buffer.from(
          '<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;padding:2rem;background:#14151e;color:white}</style>This draft adds the first index.html. Switch to Draft to play it.',
        ),
      )
    return { original, draft: items }
  }, port)
}
