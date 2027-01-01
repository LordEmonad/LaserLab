import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import { interruptChat, retainCheckedDraft, visibleProgress } from './chatRecovery'
import { forgetChat, observeChat } from './activity'
import type { Conversation, ChatTurn } from '../chat'
import {
  charges,
  completedStatus,
  issues,
  type Run,
  studioDefaults,
  type StudioConfig,
  type StudioPreferences,
  type Summary,
  type Project,
  type Settings,
} from '../shared'

// Operating systems reuse PIDs. Never reopen a prior test's workspace.
const testing = process.env.LASERLAB_TEST === '1'
const dataRoot = testing ? resolve('.data') : resolve('.data', 'workspace')
mkdirSync(dataRoot, { recursive: true })
export const data = testing ? mkdtempSync(join(dataRoot, 'test-' + process.pid + '-')) : dataRoot
export const db = new DatabaseSync(join(data, 'lab.sqlite'))
db.exec(`PRAGMA busy_timeout=3000;
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS desk (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_progress (
  chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  turn TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS clear_chat_progress AFTER UPDATE ON chats
BEGIN DELETE FROM chat_progress WHERE chat=new.id; END;
CREATE TABLE IF NOT EXISTS chat_usage (id TEXT PRIMARY KEY, cost REAL NOT NULL, hold REAL NOT NULL);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, summary TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS portfolios (id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS links (token TEXT PRIMARY KEY, id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS launch_tickets (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
DELETE FROM launch_tickets WHERE expires <= unixepoch()*1000;
DELETE FROM links WHERE expires < unixepoch()*1000;`)
if (testing) {
  // Test workspaces are disposable. Remove them after a clean exit so runs do not pile up;
  // crashed or aborted workers keep their files (and WAL) for recovery.
  process.once('exit', (code) => {
    if (code !== 0) return
    try {
      db.close()
    } catch {
      /* already closed */
    }
    try {
      rmSync(data, { recursive: true, force: true })
    } catch {
      /* Windows may still hold a file; a stale workspace can be pruned later. */
    }
  })
}
// A second double-click can sign in to the existing worker. Only the local
// launcher can issue a ticket. No HTTP route issues them or returns a secret.
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
export function issueTicket() {
  const token = randomBytes(32).toString('hex')
  db.prepare('INSERT INTO launch_tickets VALUES (?, ?)').run(digest(token), Date.now() + 60000)
  return token
}
export function useTicket(token: string) {
  return (
    db.prepare('DELETE FROM launch_tickets WHERE digest=? AND expires>?').run(digest(token), Date.now())
      .changes === 1
  )
}
export const stream = new EventEmitter()
stream.setMaxListeners(64)
const notify = () => stream.emit('update')
const config = { budget: 0, perRun: null, timeout: 60, maxRequests: 300, maxMB: 512, revision: 0 }
export function settings(): Settings & { revision: number } {
  const row = db.prepare('SELECT body FROM config WHERE id=1').get()
  return row ? { ...config, ...JSON.parse(String(row.body)) } : config
}
export function configure(c: Settings) {
  const next = { ...c, revision: settings().revision + 1 }
  db.prepare('INSERT OR REPLACE INTO config VALUES (1,?)').run(JSON.stringify(next))
  notify()
  return next
}
// Stable, non-secret scope for in-memory drafts when the worker restarts.
export function workspaceId(): string {
  db.prepare('INSERT OR IGNORE INTO config VALUES(3,?)').run(JSON.stringify(randomUUID()))
  return JSON.parse(String(db.prepare('SELECT body FROM config WHERE id=3').get()!.body))
}
// Separate from audit limits so older clients cannot reset model choices.
export function studioConfig(): StudioConfig {
  const row = db.prepare('SELECT body FROM config WHERE id=2').get()
  if (!row) return { values: studioDefaults, revision: 0 }
  const saved: StudioConfig = JSON.parse(String(row.body))
  return { ...saved, values: { ...studioDefaults, ...saved.values } }
}
export function saveStudioConfig(values: StudioPreferences, customized = true) {
  const next = { values, revision: studioConfig().revision + 1, customized }
  db.prepare('INSERT OR REPLACE INTO config VALUES(2,?)').run(JSON.stringify(next))
  return next
}
export const projects = (): Project[] =>
  db
    .prepare("SELECT body FROM projects WHERE json_extract(body,'$.archived') IS NOT 1 ORDER BY rowid DESC")
    .all()
    .map((row) => JSON.parse(String(row.body)))
export function saveProject(p: Project) {
  db.prepare('INSERT OR REPLACE INTO projects VALUES (?,?)').run(p.id, JSON.stringify(p))
  notify()
}
export function savePortfolio(row: import('./portfolio').PortfolioRecord) {
  db.prepare('INSERT INTO portfolios VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(
    row.id,
    JSON.stringify(row),
  )
  notify()
}
export function portfolios(): import('./portfolio').PortfolioRecord[] {
  return db
    .prepare("SELECT body FROM portfolios WHERE json_extract(body,'$.archived') IS NOT 1 ORDER BY rowid DESC")
    .all()
    .map((r) => JSON.parse(String(r.body)))
}
// Archived batches stay private and billable. They must never seed a new audit.
type StoredSummary = Summary & { archived?: boolean }
const ledger = (): StoredSummary[] =>
  db
    .prepare('SELECT summary FROM runs ORDER BY rowid DESC')
    .all()
    .map((row) => JSON.parse(String(row.summary)))
export const history = (): Summary[] => ledger().filter((r) => !r.archived)
export function recentRequests(model: string) {
  const since = Date.now() - 3_600_000
  return ledger().flatMap((s) => {
    if ((s.end ?? Date.now()) < since || !s.plan.models.includes(model)) return []
    return (
      read(s.id, true)
        ?.results.filter((r) => r.model === model)
        .flatMap((r) => (r.requests ?? []).filter((q) => q.start > since).map((q) => q.start)) ?? []
    )
  })
}
export function read(id: string, includeArchived = false): Run | undefined {
  const row = db
    .prepare("SELECT body FROM runs WHERE id=? AND (? OR json_extract(summary,'$.archived') IS NOT 1)")
    .get(id, Number(includeArchived))
  if (row) return JSON.parse(String(row.body))
}

// Local maintenance only. Keep the immutable usage records and make archived
// results unavailable to the dashboard, reports, and shared links.
export function archiveCancelled(id: string) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const batch = portfolios().find((p) => p.id === id)
    if (
      batch?.status !== 'cancelled' ||
      history().some((r) => r.status === 'running' || r.status === 'queued')
    ) {
      throw Error('Only cancelled batches can be archived in an idle workspace.')
    }
    const children = history().filter((s) => s.plan.portfolioId === id)
    const childIds = new Set([...batch.rows.map((r) => r.runId), batch.synthesisRun].filter(Boolean))
    if (children.length !== childIds.size || children.some((s) => !childIds.has(s.id)))
      throw Error('Unexpected batch membership')
    for (const child of children) {
      unlink(child.id)
      db.prepare("UPDATE runs SET summary=json_set(summary,'$.archived',1) WHERE id=?").run(child.id)
    }
    const used = new Set(history().map((s) => s.project.id))
    for (const child of children) {
      if (!used.has(child.project.id))
        db.prepare("UPDATE projects SET body=json_set(body,'$.archived',1) WHERE id=? AND body=?").run(
          child.project.id,
          JSON.stringify(child.project),
        )
    }
    db.prepare("UPDATE portfolios SET body=json_set(body,'$.archived',1) WHERE id=?").run(id)
    db.exec('COMMIT')
    return children.length
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
export function save(run: Run) {
  const { id, project, plan, status, start, end, hash } = run
  const summary: Summary = {
    id,
    project,
    plan,
    status,
    start,
    end,
    hash,
    issues: issues(run.baseline).length + (run.repository?.findings.length ?? 0),
    verified: run.proposals.filter((p) => p.verdict?.verified).length,
    ...charges(run.results),
  }
  db.prepare(
    'INSERT INTO runs VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, summary=excluded.summary',
  ).run(id, JSON.stringify(summary), JSON.stringify(run))
  notify()
}
export function spending() {
  const totals = db
    .prepare('SELECT coalesce(sum(cost),0) AS spent, coalesce(sum(hold),0) AS reserved FROM chat_usage')
    .get()!
  return ledger().reduce((a, b) => ({ spent: a.spent + b.cost, reserved: a.reserved + b.reserved }), {
    spent: Number(totals.spent),
    reserved: Number(totals.reserved),
  })
}
export function link(id: string) {
  unlink(id)
  const token = randomBytes(32).toString('hex')
  db.prepare('INSERT INTO links VALUES (?,?,?)').run(token, id, Date.now() + 86400000)
  return token
}
export function unlink(id: string) {
  db.prepare('DELETE FROM links WHERE id=?').run(id)
}
export function linked(token: string) {
  const row = db.prepare('SELECT id FROM links WHERE token=? AND expires>?').get(token, Date.now())
  return row ? read(String(row.id)) : undefined
}
export function recover() {
  // The worker owns the lease. Keep sidebar order, billing holds and resumable Katana jobs.
  for (const { id } of chatList()) {
    const chat = readChat(String(id))
    const turn = chat?.turns.at(-1)
    if (!chat) continue
    if (!turn || turn.end || turn.imgn) {
      observeChat(chat)
      continue
    }
    const latest = db
      .prepare('SELECT at,body FROM chat_progress WHERE chat=? AND turn=? AND revision=?')
      .get(chat.id, turn.id, chat.updated)
    // Older workers could settle billing just before saving their final
    // answer. The ledger remains authoritative. Recovery never rebills it.
    const charge = db.prepare('SELECT cost,hold FROM chat_usage WHERE id=?').get(turn.id)
    if (charge) {
      turn.usage.cost = Number(charge.cost)
      turn.usage.hold = Number(charge.hold)
    }
    interruptChat(
      turn,
      chat.updated,
      latest && { at: Number(latest.at), value: JSON.parse(String(latest.body)) },
    )
    db.prepare('UPDATE chats SET body=? WHERE id=?').run(JSON.stringify(chat), id)
    observeChat(chat)
  }
  for (const row of portfolios()) {
    if (row.status !== 'running' && row.status !== 'cancelling') continue
    row.status = row.status === 'cancelling' ? 'cancelled' : 'interrupted'
    row.end = Date.now()
    row.error = 'The worker stopped. Completed evidence has been kept.'
    savePortfolio(row)
  }
  for (const summary of history()) {
    if (summary.status === 'completed' && summary.plan.models.length) {
      const run = read(summary.id)!
      if (completedStatus(run) === 'partial') {
        run.status = 'partial'
        save(run)
      }
    }
    if (summary.status === 'running' || summary.status === 'queued') {
      const run = read(summary.id)!
      run.status = run.cancelRequestedAt ? 'cancelled' : 'interrupted'
      run.end = Date.now()
      if (run.cancelRequestedAt)
        run.events.push({ time: run.end, message: 'Cancellation confirmed after restart' })
      else run.error = 'Server restarted. Evidence was retained. Start a new audit to retry.'
      if (/^[a-f0-9-]{36}$/.test(run.id)) {
        try {
          rmSync(join(data, run.id, 'copies'), { recursive: true, force: true, maxRetries: 2 })
        } catch {
          run.error = (run.error ?? '') + ' Could not clear the interrupted snapshot.'
        }
      }
      save(run)
    }
  }
}

export function close() {
  db.close()
}

export function chatList() {
  return db.prepare('SELECT id,title,updated FROM chats ORDER BY updated DESC').all()
}
export function readChat(id: string): Conversation | undefined {
  const row = db.prepare('SELECT body FROM chats WHERE id=?').get(id)
  if (row) return JSON.parse(String(row.body))
}
// Case-insensitive search across conversation titles, prompts and replies.
export function searchChats(query: string) {
  const needle = query.trim().toLowerCase()
  if (needle.length < 2) return []
  const rows = db.prepare('SELECT id,title,updated,body FROM chats ORDER BY updated DESC').all()
  const hits: { id: string; title: string; updated: number; matches: number; snippet: string }[] = []
  for (const row of rows) {
    let chat: Conversation
    try {
      chat = JSON.parse(String(row.body))
    } catch {
      continue
    }
    const title = String(row.title)
    let matches = title.toLowerCase().includes(needle) ? 1 : 0
    let snippet = ''
    const scan = (text: string) => {
      if (!text) return
      const lower = text.toLowerCase()
      for (
        let at = lower.indexOf(needle);
        at >= 0 && matches < 100;
        at = lower.indexOf(needle, at + needle.length)
      ) {
        matches++
        if (!snippet) {
          const start = Math.max(0, at - 60)
          const end = Math.min(text.length, at + needle.length + 80)
          snippet =
            (start ? '…' : '') +
            text.slice(start, end).replace(/\s+/g, ' ').trim() +
            (end < text.length ? '…' : '')
        }
      }
    }
    for (const turn of chat.turns ?? []) {
      scan(turn.prompt ?? '')
      scan(turn.answer ?? '')
    }
    if (matches) hits.push({ id: String(row.id), title, updated: Number(row.updated), matches, snippet })
    if (hits.length >= 30) break
  }
  return hits
}
export function recordChatUsage(id: string, cost: number, hold = 0) {
  db.prepare('INSERT OR REPLACE INTO chat_usage VALUES(?,?,?)').run(id, cost, hold)
  notify()
}
export function writeChat(chat: Conversation) {
  // Also serves as a revision for in-flight writes in the same millisecond.
  chat.updated = Math.max(Date.now(), chat.updated + 1)
  db.prepare('INSERT OR REPLACE INTO chats VALUES(?,?,?,?)').run(
    chat.id,
    chat.title,
    chat.updated,
    JSON.stringify(chat),
  )
  observeChat(chat)
}
export function deleteChat(id: string) {
  db.prepare('DELETE FROM chats WHERE id=?').run(id)
  forgetChat(id)
}
// Usage survives conversation deletion. No message text or filenames in the ledger.
export function chatCharge(turn: ChatTurn) {
  saveCharge(turn)
  notify()
}
function saveCharge(turn: ChatTurn) {
  db.prepare('INSERT OR REPLACE INTO chat_usage VALUES(?,?,?)').run(turn.id, turn.usage.cost, turn.usage.hold)
}

const lastProgress = new WeakMap<ChatTurn, { at: number; text: boolean; bytes: boolean }>()

// Initial submission already owns a row in chats. A checkpoint may advance
// that turn only. Never insert a missing conversation or revive a closed one.
export function checkpointChat(chat: Conversation, mode?: 'progress' | 'draft' | 'failure') {
  const turn = chat.turns.at(-1)
  if (!turn || turn.imgn) return false
  const now = Date.now()
  if (mode === 'progress') {
    if (turn.end) return false
    const previous = lastProgress.get(turn)
    const text = !!turn.answer
    const bytes = !!turn.responseBytes
    if (previous && now - previous.at < 2000 && (!text || previous.text) && (!bytes || previous.bytes))
      return false
    // A narrow row avoids serializing every attachment and full draft on
    // each heartbeat. The next durable write invalidates it in SQLite.
    const result = db
      .prepare(
        `
      INSERT OR REPLACE INTO chat_progress(chat,turn,revision,at,body)
      SELECT id, ?, updated, ?, ? FROM chats WHERE id=? AND updated=?
    `,
      )
      .run(turn.id, now, JSON.stringify(visibleProgress(turn)), chat.id, chat.updated)
    if (!result.changes) return false
    lastProgress.set(turn, { at: now, text, bytes })
    return true
  }
  if (mode === 'failure' || (turn.error && turn.end)) retainCheckedDraft(turn)
  const updated = Math.max(now, chat.updated + 1)
  const body = JSON.stringify({ ...chat, updated })
  // Match both identity and revision. A delayed callback must not overwrite
  // an approval, a withdrawn draft, a newer message, or a restart decision.
  db.exec('BEGIN IMMEDIATE')
  try {
    const saved = db
      .prepare(
        `
      UPDATE chats SET updated=?, body=? WHERE id=? AND updated=?
        AND json_extract(body,'$.turns[#-1].id')=?
        AND json_extract(body,'$.turns[#-1].end') IS NULL
    `,
      )
      .run(updated, body, chat.id, chat.updated, turn.id)
    if (!saved.changes) {
      db.exec('ROLLBACK')
      return false
    }
    saveCharge(turn)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  chat.updated = updated
  lastProgress.delete(turn)
  observeChat(chat)
  notify()
  return true
}
