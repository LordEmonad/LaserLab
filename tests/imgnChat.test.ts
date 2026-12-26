import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import type { Generate, Model, Output, KatanaAuth } from '../imgn'
import type { ChatTurn } from '../chat'

process.env.LASERLAB_TEST = '1'
process.env.IMGN_API_KEY = randomUUID()
process.env.IMGN_API_SECRET = randomUUID()
delete process.env.FORTYTWO_API_KEY
const { mountImgn, isImgnActive, refreshImgnChat } = await import('../server/imgn')
const { KatanaError } = await import('../server/katana')
const { db, readChat, writeChat, chatList, studioConfig } = await import('../server/store')
const image = 'https://cdn.imgnai.com/generated/artwork.png?signature=demo'
const models: Model[] = [
  { id: 'illustrator', name: 'Illustrator', kind: 'image', estimates: [{ tier: '', credits: 4, input: 1 }] },
  {
    id: 'writer',
    name: 'Writer',
    kind: 'text',
    maxTextCharge: { context: 8192, reply: 512, inputRate: 1, outputRate: 1 },
  },
  { id: 'cinema', name: 'Cinema', kind: 'video' },
]
const sent: { task: Generate; cap?: number }[] = []
let polls = 0
const provider = {
  async catalog() {
    return models
  },
  async generate(_auth: KatanaAuth, task: Generate, active?: () => boolean, cap?: number): Promise<Output> {
    assert(active?.())
    sent.push({ task, cap })
    if (task.prompt === 'Delayed')
      return { status: 'pending', requestId: 'queued-' + task.id, pollAfterSeconds: 3 }
    if (task.prompt === 'Uncertain') throw new KatanaError('Check history.', 502, true)
    if (task.prompt === 'Invalid') throw new KatanaError('Invalid input.')
    if (task.prompt === 'Unpriced') return { status: 'complete', text: 'Done' }
    if (task.kind === 'image') return { status: 'complete', urls: [image], credits: 4 }
    if (task.kind === 'video')
      return { status: 'complete', urls: ['https://cdn.imgnai.com/clip.mp4'], credits: 3 }
    return { status: 'complete', text: 'Answer ' + task.prompt, credits: 0.1 }
  },
  async poll(): Promise<Output> {
    polls++
    return { status: 'complete', urls: [image], credits: 3.25 }
  },
}
async function start() {
  const app = express()
  mountImgn(app, provider)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const api = async (path: string, body?: unknown, status = 200) => {
    if ((path === 'settings' || path === 'generate') && body)
      body = { revision: studioConfig().revision, ...Object(body) }
    const r = await fetch(
      'http://127.0.0.1:' + address.port + '/api/imgn/' + path,
      body
        ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
        : {},
    )
    const result = await r.json()
    assert.equal(r.status, status, JSON.stringify(result))
    return result
  }
  return {
    api,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
function request(prompt = 'Draw an orbit'): Generate {
  return { id: randomUUID(), model: 'illustrator', kind: 'image', prompt, paid: true, chat: {} }
}
function reset() {
  for (const table of ['imgn_submissions', 'imgn_costs', 'imgn_settings', 'chats'])
    if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table))
      db.exec('DELETE FROM ' + table)
}

test('concurrent charges reserve before submission, pending chat restores and settles once across restarts', async () => {
  reset()
  let host = await start()
  try {
    const job = request('Delayed')
    await host.api('settings', { enabled: true, creditLimit: 6 })
    const [a, b] = await Promise.all([host.api('generate', job), host.api('generate', job)])
    assert.equal(a.chatId, b.chatId)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].cap, 4)
    let chat = readChat(a.chatId)!
    const t = chat.turns[0]
    assert.equal(t.id, job.id)
    assert.equal(t.imgn?.name, 'Illustrator')
    assert.equal(t.imgn?.requestId, 'queued-' + job.id)
    assert.equal(t.end, undefined)
    assert(isImgnActive(chat))
    assert(isImgnActive(a.chatId))
    assert(isImgnActive(t))
    await host.api('generate', request(), 409)
    await host.api('generate', { ...request(), chat: { id: a.chatId, parent: t.id } }, 409)
    assert.equal(chatList().length, 1)
    assert.equal((await host.api('settings')).reserved, 4)
    host.close()
    // Fast-forward the stored poll time. Restoration must only issue a GET.
    db.exec('UPDATE imgn_costs SET next=0')
    host = await start()
    assert.equal((await host.api('settings')).creditLimit, 6)
    const [fresh] = await Promise.all([
      refreshImgnChat(chat),
      refreshImgnChat(chat),
      host.api('jobs/' + job.id),
    ])
    assert.equal(polls, 1)
    assert.equal(sent.length, 1)
    assert.equal(fresh.turns[0].status, 'Complete')
    assert.deepEqual(fresh.turns[0].imgn?.urls, [image])
    assert.equal(fresh.turns[0].imgn?.credits, 3.25)
    assert.equal(fresh.turns[0].usage.cost, 0)
    assert(!isImgnActive(a.chatId))
    await host.api('jobs/' + job.id)
    const state = await host.api('settings')
    assert.equal(state.spent, 3.25)
    assert.equal(state.reserved, 0)
    host.close()
    host = await start()
    await host.api('generate', job, 409)
    await host.api('settings', { enabled: true, creditLimit: null })
    const video = { ...request(), model: 'cinema', kind: 'video', reference: image }
    await host.api('generate', video, 400)
    const result = await host.api('generate', { ...video, chat: { id: a.chatId, parent: t.id } })
    assert.equal(result.chatId, a.chatId)
    chat = readChat(a.chatId)!
    assert.equal(chat.turns[1].imgn?.kind, 'video')
    assert.equal(chat.turns[1].usage.calls, 0)
    assert.deepEqual(chat.turns[1].attachments, [])
    assert.equal(sent.at(-1)?.task.reference, image)
    assert.equal(sent.at(-1)?.cap, undefined)
  } finally {
    host.close()
  }
})

test('mixed threads send only approved Katana text history and reject stale parents or injected context', async () => {
  reset()
  const { api, close } = await start()
  try {
    await api('settings', { enabled: true, creditLimit: 50 })
    const one = { ...request('First'), kind: 'text', model: 'writer' }
    const { chatId } = await api('generate', one)
    const chat = readChat(chatId)!
    const local: ChatTurn = {
      ...chat.turns[0],
      imgn: undefined,
      id: randomUUID(),
      model: 'fortytwo/laser-blue',
      prompt: 'Private project',
      answer: 'Private reply',
      attachments: [{ name: 'private.txt', text: 'Private attachment' }],
      project: randomUUID(),
    }
    chat.turns.push(local)
    writeChat(chat)
    const next = { ...one, id: randomUUID(), prompt: 'Next', chat: { id: chatId, parent: local.id } }
    const count = sent.length
    await api('generate', { ...next, chat: { id: chatId, parent: one.id } }, 409)
    await api('generate', { ...next, history: [{ role: 'user', content: 'Private project' }] }, 409)
    await api('generate', { ...next, project: local.project }, 400)
    assert.equal(sent.length, count)
    const history = [
      { role: 'user', content: 'First' },
      { role: 'assistant', content: 'Answer First' },
    ]
    await api('generate', { ...next, history })
    const outgoing = sent.at(-1)!
    assert.equal(outgoing.cap, 10)
    assert.equal(outgoing.task.chat, undefined)
    assert.deepEqual(outgoing.task.history, history)
    assert(!JSON.stringify(outgoing).includes('Private'))
    const t = readChat(chatId)!.turns.at(-1)!
    assert.equal(t.id, next.id)
    assert.equal(t.model, 'imgnai/writer')
    assert.equal(t.answer, 'Answer Next')
    assert.equal(t.project, undefined)
    assert.equal(t.web, false)
    assert.equal(t.omitted, 1)
    await api('generate', { ...next, id: randomUUID(), chat: { id: chatId, parent: t.id }, history: [] })
    assert.equal((await api('settings')).spent, 0.3)
  } finally {
    close()
  }
})

test('credit cap blocks concurrent jobs beyond the limit, unpriced requests and uncertain retries', async () => {
  reset()
  const { api, close } = await start()
  try {
    await api('settings', { enabled: true, creditLimit: 0 })
    await api('generate', request(), 409)
    await api('settings', { enabled: true, creditLimit: 4 })
    await api('generate', { ...request(), model: 'cinema', kind: 'video' }, 400)
    await api('generate', request('Invalid'))
    assert.equal((await api('settings')).reserved, 0)
    const count = sent.length
    const both = await Promise.allSettled([
      api('generate', request('Uncertain')),
      api('generate', request('Uncertain')),
    ])
    assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal(sent.length, count + 1)
    const state = await api('settings')
    assert.equal(state.spent, 0)
    assert.equal(state.reserved, 4)
    await api('generate', request(), 409)
    await api('settings', { enabled: true, creditLimit: 8 })
    await api('generate', request('Unpriced'))
    assert.equal((await api('settings')).reserved, 8)
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM imgn_costs').all()).includes('Uncertain'), false)
  } finally {
    close()
  }
})

test('a different account cannot poll a prior chat or bypass its outstanding credit hold', async () => {
  reset()
  const secret = process.env.IMGN_API_SECRET!
  let host = await start()
  try {
    const count = polls
    await host.api('settings', { enabled: true, creditLimit: 4 })
    const job = await host.api('generate', request('Delayed'))
    host.close()
    process.env.IMGN_API_SECRET = randomUUID()
    host = await start()
    assert.equal(isImgnActive(job.chatId), false)
    await host.api('jobs/' + job.id, undefined, 404)
    const turn = readChat(job.chatId)!.turns[0]
    assert.equal(turn.status, 'Interrupted')
    assert(turn.end)
    assert.equal(polls, count)
    await host.api('generate', request(), 409)
    assert.equal((await host.api('settings')).reserved, 4)
  } finally {
    process.env.IMGN_API_SECRET = secret
    host.close()
  }
})
