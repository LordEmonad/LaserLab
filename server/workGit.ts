import { randomUUID, createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { diffLines } from 'diff'
import { data, saveProject, settings } from './store'
import { readRepository, validateRepository, sensitiveText, validSegment } from './repoSource'
import { put, repository } from './desk'
import type { Task, Review, Hunk } from '../work'
import { ModelError } from './modelStream'

const git =
  process.platform === 'win32'
    ? join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe')
    : '/usr/bin/git'
const hooks = join(data, 'no-hooks')
const sha = (v: string) => createHash('sha256').update(v).digest('hex')
function fail(msg: string): never {
  throw new ModelError(msg)
}
function run(root: string, args: string[], input?: string, index?: string) {
  const result = spawnSync(
    git,
    [
      '-c',
      'safe.directory=' + root.replaceAll('\\', '/'),
      '-c',
      'core.hooksPath=' + hooks,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'maintenance.auto=false',
      '-c',
      'protocol.allow=never',
      '-c',
      'submodule.recurse=false',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=LaserLab',
      '-c',
      'user.email=local@laserlab.invalid',
      ...args,
    ],
    {
      cwd: root,
      windowsHide: true,
      shell: false,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_NO_LAZY_FETCH: '1',
        GIT_LITERAL_PATHSPECS: '1',
        ...(index ? { GIT_INDEX_FILE: index } : {}),
      },
      timeout: 30000,
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      input,
    },
  )
  if (result.error || result.status !== 0)
    fail('Git could not complete ' + args[0] + '. Check Git, the working tree and local permissions.')
  return result.stdout
}
const head = (root: string) => run(root, ['rev-parse', '--verify', 'HEAD']).trim()
const branch = (root: string) => run(root, ['symbolic-ref', '--short', 'HEAD']).trim()
const status = (root: string) =>
  run(root, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z'])
    .split('\0')
    .filter(Boolean)
export async function createTask(project: string, title: string, brief: string) {
  const p = repository(project),
    root = await validateRepository(p.target)
  if (
    !existsSync(git) ||
    !existsSync(join(root, '.git')) ||
    !lstatSync(join(root, '.git')).isDirectory() ||
    relative(root, run(root, ['rev-parse', '--show-toplevel']).trim())
  )
    fail('Select the top level of a trusted Git repository with a commit.')
  const original = branch(root),
    base = head(root),
    id = randomUUID()
  const parent =
    process.env.LASERLAB_TEST === '1' ? resolve('tests/fixtures') : join(homedir(), 'LaserLab Worktrees')
  if (!existsSync(parent)) mkdirSync(parent)
  if (
    relative(realpathSync(parent), parent) ||
    lstatSync(parent).isSymbolicLink() ||
    !relative(root, parent).startsWith('..')
  )
    fail('Choose a repository outside LaserLab Worktrees.')
  const name = 'codex/laserlab-' + id.slice(0, 10),
    folder = join(parent, 'task-' + id)
  run(root, ['worktree', 'add', '-b', name, folder, base])
  saveProject({ ...p, id, target: folder, name: title.slice(0, 80), browserBuild: undefined, goals: '' })
  return put('task', {
    id,
    title,
    brief,
    project,
    root,
    source: id,
    folder,
    original,
    branch: name,
    base,
    head: base,
    created: Date.now(),
    marks: [],
  })
}
function verify(t: Task) {
  if (
    repository(t.project).target !== t.root ||
    repository(t.id).target !== t.folder ||
    head(t.folder) !== t.head ||
    branch(t.folder) !== t.branch
  )
    fail('The task branch or project changed outside LaserLab. Review it in Git.')
  if (run(t.folder, ['diff', '--cached', '--name-only', '--no-ext-diff']))
    fail('The task has staged changes. Review them in Git first.')
}
export async function inspect(t: Task) {
  const { files, map } = await readRepository(t.folder, {
    maxBytes: settings().maxMB * 1024 * 1024,
    signal: AbortSignal.timeout(25000),
    allowEmpty: true,
  })
  await validateRepository(t.root)
  verify(t)
  const hunks: Hunk[] = [],
    current = status(t.folder),
    plans = new Map<string, { mode: string; parts: { text: string; id?: string; old?: string }[] }>()
  let skipped = 0,
    chars = 0
  for (const row of current) {
    const file = row.slice(3),
      after = files.get(file)
    if (
      after === undefined ||
      !['??', ' M'].includes(row.slice(0, 2)) ||
      !file.split('/').every(validSegment) ||
      file.includes(',') ||
      after.length > 150000 ||
      plans.size >= 60
    ) {
      skipped++
      continue
    }
    const added = row.startsWith('??')
    let before = added ? '' : run(t.folder, ['show', 'HEAD:' + file])
    if (
      sensitiveText(before) ||
      before.includes('\0') ||
      before.length > 150000 ||
      chars + after.length + before.length > 600000
    ) {
      skipped++
      continue
    }
    chars += before.length + after.length
    const mode = added ? '100644' : run(t.folder, ['ls-tree', 'HEAD', '--', file]).slice(0, 6)
    if (!['100644', '100755'].includes(mode)) {
      skipped++
      continue
    }
    const eol = before.includes('\r\n') ? '\r\n' : '\n'
    before = before.replace(/\r\n/g, eol)
    const changes = diffLines(before, after.replace(/\r\n/g, added ? '\n' : eol), { timeout: 300 })
    if (!changes) {
      skipped++
      continue
    }
    const parts: { text: string; id?: string; old?: string }[] = []
    let line = 1
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i]
      if (!c.added && !c.removed) {
        parts.push({ text: c.value })
        line += c.count
        continue
      }
      const old = c.removed ? c.value : ''
      const text = c.added ? c.value : changes[i + 1]?.added ? changes[++i].value : ''
      const id = sha(JSON.stringify([file, line, old, text, i]))
      const prefix = (s: string, p: string) =>
        s
          ? s
              .replace(/\n$/, '')
              .split('\n')
              .map((l) => p + l)
              .join('\n') + '\n'
          : ''
      hunks.push({ file, id, diff: '@@ line ' + line + ' @@\n' + prefix(old, '- ') + prefix(text, '+ ') })
      parts.push({ text, id, old })
      if (c.removed) line += c.count
      if (hunks.length > 400) fail('Split this change into fewer than 400 edits.')
    }
    if (parts.some((p) => p.id)) plans.set(file, { mode, parts })
    else skipped++
  }
  const stamp = sha(JSON.stringify([t.head, map.hash, current, hunks]))
  const summary = run(t.folder, ['diff', '--no-ext-diff', '--no-textconv', t.base, t.head, '--'])
  const block = t.merged
    ? 'Already merged'
    : head(t.root) !== t.base || branch(t.root) !== t.original
      ? 'The original branch advanced. Review in Git.'
      : status(t.root).length
        ? 'Original folder has changes. Commit or move them before merging.'
        : current.length
          ? 'Checkpoint remaining edits before merging.'
          : t.head === t.base
            ? 'Create a checkpoint first.'
            : undefined
  const review: Review = { hunks, stamp, skipped, summary, block }
  return { review, plans }
}
export async function checkpoint(t: Task, stamp: string, ids: string[], name: string) {
  const { review, plans } = await inspect(t)
  if (
    t.merged ||
    review.stamp !== stamp ||
    !ids.length ||
    ids.some((id) => !review.hunks.some((h) => h.id === id))
  )
    fail('The task changed. Reload and select edits again.')
  const selected = [...plans].filter(([, v]) => v.parts.some((p) => p.id && ids.includes(p.id)))
  const index = join(data, 'stage-' + randomUUID())
  try {
    run(t.folder, ['read-tree', t.head], undefined, index)
    for (const [file, v] of selected) {
      const content = v.parts.map((p) => (p.id && !ids.includes(p.id) ? p.old : p.text)).join('')
      const oid = run(t.folder, ['hash-object', '-w', '--stdin'], content).trim()
      run(
        t.folder,
        ['update-index', '--add', '--cacheinfo', v.mode + ',' + oid + ',' + file],
        undefined,
        index,
      )
    }
    const tree = run(t.folder, ['write-tree'], undefined, index).trim()
    const hash = run(t.folder, ['commit-tree', tree, '-p', t.head], name + '\n').trim()
    verify(t)
    run(t.folder, ['update-ref', 'refs/heads/' + t.branch, hash, t.head])
    t.marks.push({ name, hash, files: selected.map(([f]) => f), at: Date.now() })
    t.head = hash
    put('task', t)
    run(t.folder, ['read-tree', hash])
    return t
  } finally {
    rmSync(index, { force: true })
  }
}
export async function merge(t: Task, stamp: string) {
  const { review } = await inspect(t)
  if (review.block || review.stamp !== stamp) fail(review.block || 'The task changed. Review again.')
  run(t.root, ['merge', '--ff-only', '--no-edit', t.head])
  t.merged = Date.now()
  return put('task', t)
}
