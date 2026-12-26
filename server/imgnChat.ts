import { directorMessage, privateBrief, type MediaTarget } from '../mediaPlan'
import { acceptBrief } from './mediaDirector'
import { randomUUID } from 'node:crypto'
import type { ChatTurn, Conversation } from '../chat'
import type { Generate, ImgnJob } from '../imgn'
import { readChat, writeChat } from './store'

export class ImgnProblem extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const running = new Map<string, { id: string; refresh: () => Promise<void> }>()

export function isImgnActive(chat: Conversation | ChatTurn | string) {
  const id = typeof chat === 'string' ? chat : chat.id
  return running.has(id) || [...running.values()].some((job) => job.id === id)
}

export async function refreshImgnChat(chat: Conversation) {
  const job = running.get(chat.id)
  if (!job || job.id !== chat.turns.at(-1)?.id) return chat
  await job.refresh()
  return readChat(chat.id) ?? chat
}

export function trackChat(job: ImgnJob, refresh: () => Promise<void>) {
  if (job.chatId) running.set(job.chatId, { id: job.id, refresh })
}

export function prepareChat(
  task: Generate,
  target: { id?: string; parent?: string; direction?: { request: string; target: MediaTarget } },
  name: string,
) {
  const d = target.direction
  if (
    d &&
    (task.kind !== 'text' || privateBrief(d.request) || task.prompt !== directorMessage(d.request, d.target))
  )
    throw new ImgnProblem('Review the creative request before sending.')
  const prompt = d?.request ?? task.prompt
  const chat: Conversation | undefined = target.id
    ? readChat(target.id)
    : {
        id: randomUUID(),
        title: prompt.replace(/\s+/g, ' ').slice(0, 80),
        turns: [],
        updated: Date.now(),
      }
  const last = chat?.turns.at(-1)
  if (
    !chat ||
    (target.id && (!last || !target.parent)) ||
    last?.id !== target.parent ||
    (last && !last.end) ||
    chat.turns.some((t) => t.id === task.id) ||
    isImgnActive(chat)
  )
    throw new ImgnProblem('This conversation changed or is still running. Reopen it before sending.', 409)

  // A mixed chat can contain code, uploads, project notes, audit evidence and
  // replies from other providers. Only prior successful Katana text pairs qualify.
  const history = task.history ?? []
  if (history.length) {
    const expected = chat.turns
      .filter((turn) => turn.imgn?.kind === 'text' && turn.end && turn.answer && !turn.error)
      .slice(-20)
      .flatMap((turn) => [
        { role: 'user', content: turn.prompt },
        { role: 'assistant', content: turn.answer },
      ])
    if (
      task.kind !== 'text' ||
      history.length !== expected.length ||
      history.some((entry, i) => entry.role !== expected[i].role || entry.content !== expected[i].content)
    )
      throw new ImgnProblem('Conversation history changed. Reopen this chat before sending.', 409)
  }
  const start = Date.now()
  chat.turns.push({
    id: task.id,
    prompt,
    mediaTarget: d?.target,
    answer: '',
    model: 'imgnai/' + task.model,
    effort: 'none',
    imgn: { kind: task.kind, name, job: task.id },
    start,
    status: 'Submitting to imgnAI',
    web: false,
    attachments: [],
    actions: [],
    sources: [],
    omitted: chat.turns.length - history.length / 2,
    activity: [{ at: start, label: 'Submitting to imgnAI', detail: name }],
    usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, calls: 0, searches: 0 },
  })
  if (Buffer.byteLength(JSON.stringify(chat)) > 48 * 1024 * 1024)
    throw new ImgnProblem('Start a new conversation to add more material.')
  return chat
}

export function recordChat(job: ImgnJob, interrupted = false) {
  if (!job.chatId) return
  const chat = readChat(job.chatId)
  const turn = chat?.turns.at(-1)
  const done = job.status !== 'pending' || interrupted
  if (done && running.get(job.chatId)?.id === job.id) running.delete(job.chatId)
  // A late poll must never recreate deleted chats or replace a newer reply.
  if (!chat || !turn?.imgn || turn.id !== job.id || turn.imgn.job !== job.id || turn.end) return
  const now = Date.now()
  if (job.requestId) turn.imgn.requestId = job.requestId
  if (job.credits !== undefined) turn.imgn.credits = job.credits
  if (job.urls?.length) turn.imgn.urls = job.urls
  turn.answer = job.text ?? ''
  const status = interrupted
    ? 'Interrupted'
    : job.status === 'failed'
      ? 'Failed'
      : done
        ? 'Complete'
        : 'Waiting for imgnAI'
  if (interrupted)
    turn.error = 'The imgnAI connection ended. Check your provider history before starting a new request.'
  else if (job.error) turn.error = job.error
  if (turn.status !== status)
    turn.activity?.push({ at: now, label: status, detail: turn.error, problem: !!turn.error })
  if (done && !turn.error && status === 'Complete' && turn.mediaTarget) {
    try {
      acceptBrief(chat, turn.answer)
    } catch {
      turn.status = 'No brief created'
      turn.error = 'No valid brief returned. No media was submitted. Review imgnAI usage before retrying.'
    }
  } else turn.status = status
  turn.lastPacket = now
  if (done) turn.end = now
  writeChat(chat)
}
