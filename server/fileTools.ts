// Confined project file operations offered to models with tool support.
// Every path is resolved inside the active project root; operations are
// immediate, logged in Activity and withheld in Plan mode / deny-edit agents.
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'

const fail = (error: string) => JSON.stringify({ error })

const pathArgs = z.strictObject({
  path: z.string().trim().min(1).max(512),
})
const moveArgs = z.strictObject({
  from: z.string().trim().min(1).max(512),
  to: z.string().trim().min(1).max(512),
})
const deleteArgs = z.strictObject({
  paths: z.array(z.string().trim().min(1).max(512)).min(1).max(100),
})

export const FILE_TOOL_NAMES = ['create_folder', 'move_path', 'delete_path'] as const
export type FileToolName = (typeof FILE_TOOL_NAMES)[number]

export const fileToolDefs: Array<{
  type: 'function'
  function: { name: FileToolName; description: string; parameters: Record<string, unknown> }
}> = [
  {
    type: 'function',
    function: {
      name: 'create_folder',
      description:
        'Create a folder (including missing parents) inside the active project. Use for empty folders; propose_edits creates parent folders automatically when adding files. path is relative to the project root with forward slashes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder path relative to the project root.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_path',
      description:
        'Move or rename a file or folder inside the active project. from and to are project-relative paths with forward slashes. Refuses to overwrite an existing destination; creates missing parent folders for the destination.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Existing path relative to the project root.' },
          to: { type: 'string', description: 'New path relative to the project root.' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_path',
      description:
        'Delete files or folders inside the active project. Folder paths delete their contents recursively. Use "." as the only path to delete everything inside the project folder while keeping the folder itself. Deletion is immediate and logged in Activity; there is no undo. Never use for temporary drafts when a reviewed change is enough.',
      parameters: {
        type: 'object',
        properties: {
          paths: {
            type: 'array',
            description:
              'Project-relative paths to delete (1-100). Use ["."] to clear everything inside the project folder.',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 100,
          },
        },
        required: ['paths'],
        additionalProperties: false,
      },
    },
  },
]

type Resolved = { abs: string; parts: string[]; rel: string }

function underRoot(root: string, input: string, allowRoot = false): Resolved | { error: string } {
  if (typeof input !== 'string') return { error: 'Provide a project-relative path.' }
  const raw = input.trim().replaceAll('\\', '/')
  if (!raw || raw.length > 512) return { error: 'Provide a project-relative path (1-512 characters).' }
  if (raw.includes('\0') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw))
    return {
      error:
        'Use a project-relative path with forward slashes. Omit drive letters, leading slashes and NUL characters.',
    }
  const wildcard = raw === '.' || raw === './' || raw === '*' || raw === './*'
  const parts = wildcard ? [] : raw.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.some((part) => part === '..' || part === ''))
    return { error: 'Path must stay inside the project folder; remove .. segments.' }
  if (!parts.length && !allowRoot) return { error: 'Choose a path inside the project folder.' }
  const abs = parts.length ? resolve(root, ...parts) : resolve(root)
  const rel = relative(resolve(root), abs)
  if (rel.startsWith('..') || isAbsolute(rel)) return { error: 'Path must stay inside the project folder.' }
  return { abs, parts, rel: parts.join('/') }
}

// Existing parent components must be ordinary folders, never symlinks that
// could redirect a write or delete outside the project root.
function safeAncestors(root: string, parts: string[], includeLast = false): string | undefined {
  let current = resolve(root)
  const upto = includeLast ? parts.length : parts.length - 1
  for (let i = 0; i < upto; i++) {
    current = join(current, parts[i])
    let info
    try {
      info = lstatSync(current)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      return 'A parent path could not be read.'
    }
    if (info.isSymbolicLink()) return 'Path crosses a symbolic link. Choose a real folder inside the project.'
    if (!info.isDirectory()) return 'A parent path is not a folder.'
  }
  return undefined
}

function protectedHit(abs: string, protectedPaths: string[]): boolean {
  const target = resolve(abs)
  return protectedPaths.some((entry) => {
    const guarded = resolve(entry)
    if (target === guarded) return true
    const rel = relative(target, guarded)
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
  })
}

function insideProtected(abs: string, protectedPaths: string[]): boolean {
  const target = resolve(abs)
  return protectedPaths.some((entry) => {
    const guarded = resolve(entry)
    if (target === guarded) return true
    const rel = relative(guarded, target)
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
  })
}

export async function createFolderTool(root: string, args: unknown): Promise<string> {
  const parsed = pathArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments. Provide a project-relative folder path.')
  const target = underRoot(root, parsed.data.path)
  if ('error' in target) return fail(target.error)
  const ancestorProblem = safeAncestors(root, target.parts)
  if (ancestorProblem) return fail(ancestorProblem)
  const existing = lstatSync(target.abs, { throwIfNoEntry: false })
  if (existing) {
    if (existing.isSymbolicLink())
      return fail('That path is a symbolic link. Choose a real folder inside the project.')
    if (!existing.isDirectory()) return fail('That path already exists and is not a folder.')
    return JSON.stringify({ ok: true, path: target.rel, created: false })
  }
  try {
    mkdirSync(target.abs, { recursive: true })
  } catch {
    return fail('Could not create that folder. Check the path and local file permissions.')
  }
  return JSON.stringify({ ok: true, path: target.rel, created: true })
}

export async function movePathTool(root: string, args: unknown): Promise<string> {
  const parsed = moveArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments. Provide project-relative from and to paths.')
  const from = underRoot(root, parsed.data.from, true)
  if ('error' in from) return fail(from.error)
  const to = underRoot(root, parsed.data.to)
  if ('error' in to) return fail(to.error)
  if (!from.parts.length) return fail('The project root cannot be moved. Choose a file or folder inside it.')
  if (from.rel === to.rel) return fail('Source and destination are the same path.')
  const source = lstatSync(from.abs, { throwIfNoEntry: false })
  if (!source) return fail('Source path was not found in the project folder.')
  if (safeAncestors(root, from.parts)) return fail('Source path crosses a symbolic link.')
  const destinationAncestor = safeAncestors(root, to.parts)
  if (destinationAncestor) return fail(destinationAncestor)
  if (lstatSync(to.abs, { throwIfNoEntry: false }))
    return fail('Destination already exists. Choose a new path or delete it first.')
  try {
    mkdirSync(dirname(to.abs), { recursive: true })
    renameSync(from.abs, to.abs)
  } catch {
    return fail('Could not move that path. Check local file permissions and try again.')
  }
  return JSON.stringify({ ok: true, from: from.rel, to: to.rel })
}

export async function deletePathTool(
  root: string,
  args: unknown,
  opts: { protected?: string[] } = {},
): Promise<string> {
  const parsed = deleteArgs.safeParse(args)
  if (!parsed.success) return fail('Invalid arguments. Provide 1-100 project-relative paths to delete.')
  const guarded = (opts.protected ?? []).map((entry) => resolve(entry))
  const deleted: string[] = []
  const missing: string[] = []
  const skippedProtected: string[] = []
  const refuse = (error: string) => fail(error)
  function remove(abs: string, rel: string) {
    if (protectedHit(abs, guarded)) {
      skippedProtected.push(rel)
      return
    }
    const info = lstatSync(abs, { throwIfNoEntry: false })
    if (!info) {
      missing.push(rel)
      return
    }
    try {
      if (info.isSymbolicLink() || info.isFile()) unlinkSync(abs)
      else if (info.isDirectory()) rmSync(abs, { recursive: true, force: true, maxRetries: 2 })
      else return refuse('Unsupported path type: ' + rel)
      deleted.push(rel)
    } catch {
      throw Error('Could not delete ' + rel + '. Check file permissions and try again.')
    }
  }
  try {
    for (const raw of parsed.data.paths) {
      const target = underRoot(root, raw, true)
      if ('error' in target) return refuse(target.error)
      if (!target.parts.length) {
        if (insideProtected(target.abs, guarded)) return refuse('Refusing to delete LaserLab workspace data.')
        for (const entry of readdirSync(root)) {
          const child = join(target.abs, entry)
          const rel = entry
          if (protectedHit(child, guarded)) {
            skippedProtected.push(rel)
            continue
          }
          remove(child, rel)
        }
        continue
      }
      if (target.parts.at(-1) === '..') return refuse('Path must stay inside the project folder.')
      const source = lstatSync(target.abs, { throwIfNoEntry: false })
      if (!source) {
        missing.push(target.rel)
        continue
      }
      // An intermediate symlink could point outside the project; only the
      // final component may be a symlink (it is unlinked itself, not followed).
      const ancestorProblem = safeAncestors(root, target.parts)
      if (ancestorProblem) return refuse(ancestorProblem)
      remove(target.abs, target.rel)
    }
  } catch (e) {
    return refuse(e instanceof Error ? e.message : 'Could not delete that path.')
  }
  return JSON.stringify({
    ok: true,
    deleted,
    missing,
    ...(skippedProtected.length ? { skippedProtected } : {}),
  })
}
