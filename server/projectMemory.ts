import { createHash, randomUUID } from 'node:crypto'
import type express from 'express'
import { z } from 'zod'
import { noteKinds, type Note } from '../work'
import { db, history } from './store'
import { repository, put, rows, safeNote } from './desk'
import { ModelError } from './modelStream'

type Outcome = { at: number; text: string; next?: string }
export type Handoff = { outcomes: Outcome[]; draft: string }
const changed = 'Project notes changed. Reload notes before continuing.'
const finished = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= Date.now()
const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
// A project can be reconnected to a new directory. Match both identifiers
// without adding a machine path to ordinary job records.
export const checkScope = (project: string, folder: string) =>
  createHash('sha256')
    .update(JSON.stringify([project, folder]))
    .digest('hex')

// Only structured facts cross this boundary. Never stitch prompts, replies,
// filenames, logs, diffs, test names, commands or untrusted issue text into a note.
export function projectHandoff(project: string): Handoff {
  const { target } = repository(project)
  const outcomes: Outcome[] = []
  const drafts = db
    .prepare(
      `
    WITH recent AS (SELECT id FROM chats ORDER BY updated DESC LIMIT 24)
    SELECT t.value ->> '$.end' AS at, t.value ->> '$.patch.state' AS state,
      (t.value ->> '$.patch.blocked') IS NOT NULL AS blocked,
      json_array_length(t.value,'$.patch.paths') AS count,
      (SELECT group_concat(DISTINCT CASE
        WHEN lower(path.value) GLOB '*.test.*' OR lower(path.value) GLOB '*.spec.*' THEN 'tests'
        WHEN lower(path.value) GLOB '*.tsx' OR lower(path.value) GLOB '*.jsx' THEN 'components'
        WHEN lower(path.value) GLOB '*.ts' THEN 'TypeScript'
        WHEN lower(path.value) GLOB '*.js' THEN 'JavaScript'
        WHEN lower(path.value) GLOB '*.html' THEN 'pages'
        WHEN lower(path.value) GLOB '*.css' THEN 'styles'
        WHEN lower(path.value) GLOB '*.md' THEN 'documentation'
      END) FROM json_each(t.value,'$.patch.paths') AS path) AS areas,
      t.value ->> '$.patch.baseline' AS baseline, t.value ->> '$.patch.candidate' AS candidate,
      (SELECT count(*) FROM json_each(t.value,'$.patch.checks') AS checkRow
        WHERE checkRow.value ->> '$.after'='failed') AS failed
    FROM recent JOIN chats c ON c.id=recent.id, json_each(c.body,'$.turns') t
    WHERE instr(c.body,?)>0 AND t.value ->> '$.project'=? AND t.value ->> '$.patch.root'=?
      AND json_type(t.value,'$.patch.copy') IS NULL AND t.value ->> '$.localOnly' IS NOT 1
      AND json_type(t.value,'$.end')='integer'
    ORDER BY at DESC LIMIT 3`,
    )
    .all(project, project, target)
  for (const row of drafts) {
    if (!finished(row.at) || typeof row.count !== 'number' || row.count < 1 || row.count > 32) continue
    const n =
      count(row.count, 'file') +
      (typeof row.areas === 'string' ? ' (' + row.areas.replaceAll(',', ', ') + ')' : '')
    const issueCount =
      typeof row.candidate === 'number' &&
      typeof row.baseline === 'number' &&
      Number.isSafeInteger(row.baseline) &&
      Number.isSafeInteger(row.candidate) &&
      row.baseline >= 0 &&
      row.candidate >= 0
        ? ' Diagnostics went from ' + row.baseline + ' to ' + row.candidate + '.'
        : ''
    const failed = Number(row.failed) > 0 ? ' ' + count(Number(row.failed), 'check') + ' failed.' : ''
    if (row.state === 'applied')
      outcomes.push({
        at: row.at,
        text: 'Applied changes to ' + n + '.' + issueCount + failed,
        next: failed
          ? 'Recheck the failing diagnostics.'
          : row.candidate
            ? 'Review remaining diagnostics.'
            : 'Verify the changed behavior in the running project.',
      })
    if (row.state === 'undone') outcomes.push({ at: row.at, text: 'Undid changes to ' + n + '.' })
    if (row.state === 'pending')
      outcomes.push({
        at: row.at,
        text:
          (row.blocked ? 'Checks blocked a draft for ' : 'A draft awaits review for ') +
          n +
          '.' +
          issueCount +
          failed,
        next: row.blocked
          ? 'Resolve the blocked draft before applying changes.'
          : 'Review the pending diff against the current source.',
      })
  }
  const audit = history().find(
    (a) =>
      a.project.id === project &&
      a.project.target === target &&
      finished(a.end) &&
      ['completed', 'partial', 'failed'].includes(a.status),
  )
  if (audit?.end && Number.isSafeInteger(audit.issues) && audit.issues >= 0)
    outcomes.push({
      at: audit.end,
      text:
        audit.status === 'failed'
          ? 'The last project audit failed.'
          : (audit.status === 'partial' ? 'A partial audit' : 'The last audit') +
            ' reported ' +
            count(audit.issues, 'issue') +
            '.',
      next:
        audit.status !== 'completed'
          ? 'Run the incomplete audit again.'
          : audit.issues
            ? 'Verify which audit findings still reproduce.'
            : undefined,
    })
  const check = db
    .prepare(
      `SELECT body ->> '$.end' AS at, body ->> '$.checkSummary.findings' AS findings,
    body ->> '$.checkSummary.failed' AS failed, body ->> '$.checkSummary.incomplete' AS incomplete
    FROM desk WHERE kind='job' AND body ->> '$.project'=? AND body ->> '$.checkSummary.scope'=?
      AND body ->> '$.status' IN ('passed','failed','inconclusive')
    ORDER BY at DESC LIMIT 1`,
    )
    .get(project, checkScope(project, target))
  if (check && finished(check.at) && typeof check.findings === 'number' && typeof check.failed === 'number')
    outcomes.push({
      at: check.at,
      text:
        (check.failed
          ? count(check.failed, 'local check') + ' failed'
          : check.incomplete
            ? 'Local checks were partial'
            : 'Local checks passed') +
        ' with ' +
        count(check.findings, 'finding') +
        '.',
      next: check.failed
        ? 'Review failed checks in History and rerun them after fixing the issue.'
        : check.incomplete
          ? 'Check which tests were skipped.'
          : undefined,
    })
  const job = db
    .prepare(
      `SELECT body ->> '$.end' AS at, body ->> '$.status' AS status
    FROM desk WHERE kind='job' AND body ->> '$.project'=? AND body ->> '$.command.trusted.folder'=?
      AND body ->> '$.status' IN ('passed','failed','inconclusive','interrupted','stopped')
    ORDER BY at DESC LIMIT 1`,
    )
    .get(project, target)
  if (job && finished(job.at))
    outcomes.push({
      at: job.at,
      text:
        job.status === 'passed'
          ? 'The last project script passed.'
          : job.status === 'failed'
            ? 'The last project script failed.'
            : 'The last project script did not finish conclusively.',
      next: job.status !== 'passed' ? 'Check the script result in History.' : undefined,
    })
  const tasks = rows('task').filter((task) => task.project === project && task.root === target)
  const latest = tasks
    .flatMap((task) => [
      ...(task.merged ? [{ at: task.merged, text: 'Merged a branch into the project.' }] : []),
      ...task.marks.map((m) => ({ at: m.at, text: 'Saved a branch checkpoint.' })),
    ])
    .filter((item) => finished(item.at))
    .sort((a, b) => b.at - a.at)[0]
  if (latest) outcomes.push(latest)
  outcomes.sort((a, b) => b.at - a.at)
  const lines = outcomes.map((item) => new Date(item.at).toISOString().slice(0, 10) + ' · ' + item.text)
  const next = [...new Set(outcomes.map((item) => item.next).filter(Boolean))]
  if (next.length) lines.push('', 'Follow up', ...next.map((item) => '• ' + item))
  return { outcomes, draft: lines.join('\n') }
}

const scope = { project: z.uuid(), target: z.string().max(32768).optional() }
function scoped({ project, target }: { project: string; target?: string }) {
  const p = repository(project)
  if (target !== undefined && target !== p.target)
    throw new ModelError('The folder changed. Reopen project notes.')
  return rows('note').filter((n) => n.project === project && n.target === p.target)
}
export function mountProjectMemory(api: express.Router) {
  api.get('/handoff/:id', (req, res) =>
    res.set('Cache-Control', 'no-store').json(projectHandoff(z.uuid().parse(req.params.id))),
  )
  api.get('/notes/:id', (req, res) => {
    const list = scoped({ project: z.uuid().parse(req.params.id) })
    res
      .set('Cache-Control', 'no-store')
      .json(
        list.map(({ target, ...n }) =>
          safeNote(n.text)
            ? n
            : { ...n, text: 'Protected content. Remove this note or replace it.', protected: true },
        ),
      )
  })
  api.post('/note', (req, res) => {
    const input = z
      .strictObject({
        ...scope,
        kind: z.enum(noteKinds),
        text: z.string().trim().min(1).max(2000),
        replace: z.uuid().optional(),
      })
      .parse(req.body)
    if (!safeNote(input.text)) throw new ModelError('Remove credentials or invisible controls before saving.')
    const notes = scoped(input)
    const n: Note & { target: string } = {
      id: randomUUID(),
      project: input.project,
      kind: input.kind,
      text: input.text,
      target: repository(input.project).target,
    }
    if (input.replace) {
      if (!notes.some((note) => note.id === input.replace)) throw new ModelError(changed)
      // Consent refers to immutable content. A new id invalidates all previous
      // pins and unsent selections, including ones on another device.
      const result = db
        .prepare("UPDATE desk SET id=?, body=? WHERE kind='note' AND id=?")
        .run(n.id, JSON.stringify(n), input.replace)
      if (result.changes !== 1) throw new ModelError(changed)
    } else {
      if (notes.length >= 20)
        throw new ModelError('Remove an old note first. Each folder holds up to 20 notes.')
      put('note', n)
    }
    res.json({ ok: true, id: n.id })
  })
  api.post('/remove', (req, res) => {
    const input = z
      .strictObject({ id: z.uuid(), project: z.uuid().optional(), target: scope.target })
      .parse(req.body)
    const project = input.project ?? rows('note').find((n) => n.id === input.id)?.project
    if (!project || !scoped({ ...input, project }).some((n) => n.id === input.id))
      throw new ModelError(changed)
    db.prepare("DELETE FROM desk WHERE kind='note' AND id=?").run(input.id)
    res.json({ ok: true })
  })
  api.post('/notes/clear', (req, res) => {
    const input = z.strictObject({ ...scope, ids: z.array(z.uuid()).min(1).max(20) }).parse(req.body)
    const notes = scoped(input)
    if (notes.length !== input.ids.length || notes.some((n) => !input.ids.includes(n.id)))
      throw new ModelError(changed)
    db.prepare("DELETE FROM desk WHERE kind='note' AND id IN (SELECT value FROM json_each(?))").run(
      JSON.stringify(input.ids),
    )
    res.json({ ok: true })
  })
}
