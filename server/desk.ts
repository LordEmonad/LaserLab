import { randomUUID } from 'node:crypto'
import { db, projects } from './store'
import { noteKinds, type Note, type Task, type Job, type Routine } from '../work'
import { ModelError } from './modelStream'
import { sensitiveText } from './repoSource'
import { providerKey } from './credential'
type Rows = { routine: Routine; note: Note & { target: string }; task: Task; job: Job }
export function put<K extends keyof Rows>(kind: K, row: Rows[K]) {
  // A stale tab must never authorize different inputs, limits or remaining runs.
  if (kind === 'routine') row = { ...row, revision: randomUUID() }
  db.prepare(
    'INSERT INTO desk VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE desk.kind=excluded.kind',
  ).run(row.id, kind, JSON.stringify(row))
  return row
}
export function rows<K extends keyof Rows>(kind: K): Rows[K][] {
  return db
    .prepare('SELECT body FROM desk WHERE kind=? ORDER BY rowid DESC')
    .all(kind)
    .map((r) => JSON.parse(String(r.body)))
}
export function item<K extends keyof Rows>(kind: K, id: string): Rows[K] {
  const row = db.prepare('SELECT body FROM desk WHERE id=? AND kind=?').get(id, kind)
  if (!row) throw new ModelError('This item is no longer available.')
  return JSON.parse(String(row.body))
}
export function repository(id: string) {
  const p = projects().find((p) => p.id === id && p.kind === 'repository')
  if (!p) throw new ModelError('Choose a connected folder.')
  return p
}
export function safeNote(text: string) {
  const key = providerKey()
  return (
    !!text.trim() &&
    text.length <= 2000 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/.test(text) &&
    !sensitiveText(text) &&
    !(key && text.includes(key))
  )
}
export function notesFor(project: string | undefined, ids: string[]) {
  if (!ids.length) return ''
  if (!project) throw new ModelError('Project notes need a connected folder.')
  const { target } = repository(project)
  return [...new Set(ids)]
    .map((id) => {
      const n = item('note', id)
      if (n.project !== project || target !== n.target || !noteKinds.includes(n.kind) || !safeNote(n.text))
        throw new ModelError('Review project notes again before sending.')
      return '[' + n.kind + '] ' + n.text
    })
    .join('\n')
}
export function recoverJobs() {
  const scheduled = new Map(rows('routine').map((r) => [r.id, r]))
  for (const job of rows('job'))
    if (['queued', 'running'].includes(job.status)) {
      job.status = 'interrupted'
      job.end = Date.now()
      job.log += '\nServer stopped. Review inputs before retrying.'
      put('job', job)
      const r = job.routine ? scheduled.get(job.routine) : undefined
      if (r && (r.mode === 'prompt' || r.failureReview || r.mode === 'local-media')) {
        // An interrupted provider or GPU job might have completed outside the server.
        put('routine', {
          ...r,
          enabled: false,
          missedAt: undefined,
          reason: 'Interrupted by a server restart. Check the last result before starting another run.',
        })
      }
    }
}
