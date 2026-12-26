import type { Express } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import type { Conversation } from '../chat'

// A status feed must never become a second transcript. Only fixed labels,
// timestamps and navigation IDs cross this boundary. Chat titles already live
// in the signed-in sidebar. Logs, prompts, paths and errors stay at the source.
export type WorkState =
  'Running' | 'Queued' | 'Complete' | 'Stopped' | 'Failed' | 'Interrupted' | 'Review' | 'Skipped'
export type WorkItem = {
  source: 'chat' | 'media' | 'task' | 'audit'
  id: string
  chat?: string
  kind:
    | 'Reply'
    | 'Team'
    | 'Draft'
    | 'Image'
    | 'Video'
    | 'Music'
    | 'ChatGPT image'
    | 'imgnAI image'
    | 'imgnAI video'
    | 'Routine'
    | 'Checks'
    | 'Replay'
    | 'Audit'
  start: number
  end?: number
  status: WorkState
}
export type WorkSnapshot = { at: number; items: WorkItem[] }

const chats = new Map<string, WorkItem>()

// Startup recovery already visits the last turn. Track that same projection
// on write, so idle polling never parses a chat's attachments or large diffs.
export function forgetChat(id: string) {
  chats.delete(id)
}

export function observeChat(chat: Conversation) {
  const t = chat.turns.at(-1)
  if (!t || t.localOnly || t.localDraft) return forgetChat(chat.id)
  const kind = t.team
    ? 'Team'
    : t.imgn?.kind === 'image'
      ? 'imgnAI image'
      : t.imgn?.kind === 'video'
        ? 'imgnAI video'
        : t.patch
          ? 'Draft'
          : 'Reply'
  const status: WorkState = !t.end
    ? 'Running'
    : t.status === 'Stopped'
      ? 'Stopped'
      : t.status === 'Interrupted'
        ? 'Interrupted'
        : t.patch?.state === 'pending'
          ? 'Review'
          : t.error
            ? 'Failed'
            : 'Complete'
  chats.set(chat.id, { source: 'chat', id: t.id, chat: chat.id, start: t.start, end: t.end, kind, status })
}

function state(s: unknown): WorkState {
  switch (s) {
    case 'running':
      return 'Running'
    case 'queued':
      return 'Queued'
    case 'passed':
    case 'complete':
      return 'Complete'
    case 'cancelled':
    case 'stopped':
      return 'Stopped'
    case 'skipped':
      return 'Skipped'
    case 'interrupted':
      return 'Interrupted'
    case 'inconclusive':
      return 'Review'
    default:
      return 'Failed'
  }
}

export function activitySnapshot(db: DatabaseSync): WorkSnapshot {
  const items: WorkItem[] = []
  const associated = new Set<string>()
  const routineOutputs = new Set<string>()
  // History deep links in Task studio are limited to its most recent 40 jobs.
  for (const row of db
    .prepare(
      `SELECT id, json_extract(body,'$.status') AS status,
    json_extract(body,'$.created') AS created, json_extract(body,'$.end') AS end,
    json_extract(body,'$.routine') AS routine, json_type(body,'$.scenario') AS replay,
    json_extract(body,'$.conversation') AS chat, json_extract(body,'$.media.id') AS media
    FROM desk WHERE kind='job' ORDER BY rowid DESC LIMIT 40`,
    )
    .all()) {
    const job: WorkItem = {
      source: 'task',
      id: String(row.id),
      kind: row.routine ? 'Routine' : row.replay ? 'Replay' : 'Checks',
      start: Number(row.created),
      end: Number(row.end) || undefined,
      status: state(row.status),
    }
    items.push(job)
    if (row.media) routineOutputs.add(String(row.media))
    const linked = row.chat && chats.get(String(row.chat))
    if (linked && linked.start >= job.start && (!job.end || linked.start <= job.end))
      associated.add(String(row.chat))
  }
  for (const [id, item] of chats) if (!associated.has(id)) items.push(item)
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_media_jobs'").get()) {
    for (const row of db
      .prepare(
        `SELECT id, status, json_extract(body,'$.kind') AS kind,
      json_extract(body,'$.provider') AS provider, json_extract(body,'$.chatId') AS chat,
      json_extract(body,'$.created') AS created, json_extract(body,'$.updated') AS updated
      FROM local_media_jobs WHERE body IS NOT NULL AND
        (status IN ('running','queued') OR rowid IN
         (SELECT rowid FROM local_media_jobs WHERE body IS NOT NULL ORDER BY rowid DESC LIMIT 24))`,
      )
      .all()) {
      if (routineOutputs.has(String(row.id))) continue
      items.push({
        source: 'media',
        id: String(row.id),
        chat: row.chat ? String(row.chat) : undefined,
        kind:
          row.provider === 'codex'
            ? 'ChatGPT image'
            : row.kind === 'video'
              ? 'Video'
              : row.kind === 'music'
                ? 'Music'
                : 'Image',
        start: Number(row.created),
        end: row.status === 'running' || row.status === 'queued' ? undefined : Number(row.updated),
        status: state(row.status),
      })
    }
  }
  const ongoing = items.filter((item) => !item.end)
  const recent = items
    .filter((item) => item.end)
    .sort((a, b) => b.end! - a.end!)
    .slice(0, 24)
  return { at: Date.now(), items: [...ongoing, ...recent] }
}

export function mountActivity(app: Express) {
  app.get('/api/activity', async (_, res) => {
    const { db } = await import('./store')
    res.set('Cache-Control', 'no-store').json(activitySnapshot(db))
  })
}
