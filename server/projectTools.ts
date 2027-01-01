// Open or create a local project folder from chat and switch the conversation
// to it. Paths are validated with the same repository rules used by the app.
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, rmdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { z } from 'zod'
import { validateRepository } from './repoSource'
import * as store from './store'

const fail = (error: string) => JSON.stringify({ error })

const openArgs = z.strictObject({
  path: z.string().trim().min(1).max(1000),
  name: z.string().trim().min(1).max(80).optional(),
  create: z.boolean().optional(),
})

export function openProjectToolDef() {
  return {
    type: 'function' as const,
    function: {
      name: 'open_project',
      description:
        'Open an existing local folder as the active project for this conversation, or create a new folder first with create: true. Use this whenever the user says to work in, switch to, open, or create a project folder (including a folder named in a first message), or asks to make a new folder to work in. The folder becomes the active project immediately and you can continue working in it with project tools. Pass an absolute path or a path starting with ~/ for the user home folder (never a relative name). Resolve folder names mentioned by the user (for example a folder inside their projects directory) from the paths they mention or project instructions. Do not call open_workspace_tool action folder for this; that only opens the picker UI.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'Absolute path or ~/ path of the folder to open or create. Example: ~/projects/my-app or an absolute path such as D:/work/my-app.',
          },
          name: {
            type: 'string',
            description: 'Optional project display name (defaults to the folder name).',
          },
          create: {
            type: 'boolean',
            description:
              'Set true only when the user asks to create or make a new folder that does not exist yet.',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  }
}

function resolveFolder(raw: string, home: string): string | { error: string } {
  let text = raw.trim()
  if (text === '~') text = home
  else if (/^~[\\/]/.test(text)) text = join(home, text.slice(2))
  if (text.includes('\0')) return { error: 'The folder path contains invalid characters.' }
  if (!isAbsolute(text)) return { error: 'Use an absolute folder path or one starting with ~/.' }
  return resolve(text)
}

export async function openProjectTool(args: unknown, opts: { home: string }): Promise<string> {
  const parsed = openArgs.safeParse(args)
  if (!parsed.success)
    return fail('Provide a folder path. Use name for a display name and create true to make a new folder.')
  const resolved = resolveFolder(parsed.data.path, opts.home)
  if (typeof resolved !== 'string') return fail(resolved.error)
  const targetPath = resolved
  const driveRoot = parse(targetPath).root
  if (targetPath === driveRoot) return fail('Choose a folder below a drive root.')
  let created = false
  const createdDirs: string[] = []
  const existing = lstatSync(targetPath, { throwIfNoEntry: false })
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory())
      return fail('That path exists but is not an ordinary folder. Choose a real folder or a new name.')
  } else {
    if (parsed.data.create !== true)
      return fail('That folder does not exist. Pass create: true to create it, or check the path.')
    let cursor = targetPath
    while (cursor && cursor !== dirname(cursor) && !lstatSync(cursor, { throwIfNoEntry: false })) {
      createdDirs.unshift(cursor)
      cursor = dirname(cursor)
    }
    try {
      mkdirSync(targetPath, { recursive: true })
      created = true
    } catch {
      return fail('Could not create that folder. Check the parent path and local folder permissions.')
    }
  }
  let validated: string
  try {
    validated = await validateRepository(targetPath, true)
  } catch (e) {
    if (created)
      for (const dir of [...createdDirs].reverse()) {
        try {
          rmdirSync(dir)
        } catch {
          /* directory not empty or already gone */
        }
      }
    return fail(
      e instanceof Error && e.message
        ? e.message
        : 'Choose a valid local project folder outside system, personal-data and LaserLab folders.',
    )
  }
  const projects = store.projects()
  const same = (a: string, b: string) =>
    process.platform === 'win32'
      ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
      : resolve(a) === resolve(b)
  const found = projects.find((p) => p.kind === 'repository' && same(p.target, validated))
  if (found) {
    return JSON.stringify({
      ok: true,
      created,
      reused: true,
      project: { id: found.id, name: found.name, target: found.target, adapter: found.adapter },
    })
  }
  const name = (parsed.data.name || basename(validated) || 'project').trim().slice(0, 80)
  const project = {
    id: randomUUID(),
    kind: 'repository' as const,
    name,
    target: validated,
    adapter: 'web' as const,
    environment: 'Local',
    goals: '',
  }
  store.saveProject(project)
  return JSON.stringify({
    ok: true,
    created,
    reused: false,
    project: { id: project.id, name: project.name, target: project.target, adapter: project.adapter },
  })
}
