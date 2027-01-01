import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import express from 'express'
import type { LocalBackend } from '../server/routines'
import type { LocalKind } from '../localMedia'
import type { Routine } from '../work'

process.env.LASERLAB_TEST = '1'
delete process.env.FORTYTWO_API_KEY
delete process.env.IMGN_API_KEY
delete process.env.IMGN_API_SECRET
const { mountWork, dispatchRoutines } = await import('../server/work')
const { runScheduledMedia } = await import('../server/routines')
const { rows, item } = await import('../server/desk')
const { db, spending, chatList } = await import('../server/store')
const start = Date.now() + 3600000
const schedule = (mediaKind: LocalKind) => ({
  title: 'Synthetic ' + mediaKind,
  mediaKind,
  mode: 'local-media',
  prompt: 'Synthetic test input',
  allowGpu: true,
  remaining: 2,
  next: start,
  rate: 'hourly',
})

async function setup() {
  db.exec("DELETE FROM desk WHERE kind IN ('job','routine')")
  const calls: string[] = []
  const status = { image: true, video: true, music: true }
  const backend: LocalBackend = {
    localMediaStatus: () => status,
    async runLocalMedia(kind, prompt, signal, progress) {
      calls.push(kind)
      progress('Synthetic work')
      if (prompt === 'Wait')
        await new Promise<void>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
      if (prompt === 'Cancel in library') throw new DOMException('Cancelled', 'AbortError')
      if (prompt === 'Fail') throw Error('C:\\private\\example')
      const id = randomUUID(),
        url = '/api/local-media/download/' + id
      return {
        id,
        kind,
        url,
        download: url + '?download=1',
        mime: kind === 'image' ? 'image/png' : kind === 'music' ? 'audio/flac' : 'video/mp4',
        bytes: 1024,
      }
    },
  }
  const app = express()
  app.use(express.json())
  mountWork(app, backend)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  const port = addr.port
  async function api(path: string, body: unknown, code = 200) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/work/' + path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    })
    const result = await response.json()
    assert.equal(response.status, code, JSON.stringify(result))
    return result
  }
  return {
    calls,
    status,
    backend,
    api,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
async function settled() {
  for (let i = 0; i < 100; i++) {
    if (rows('job').every((j) => j.end !== undefined)) return
    await wait(10)
  }
  assert.fail('Jobs did not settle')
}

test('local schedule requires explicit permission, local availability and finite inputs', async () => {
  const { api, calls, status, close } = await setup()
  try {
    const valid = schedule('image')
    for (const bad of [
      { allowGpu: undefined },
      { mediaKind: undefined },
      { budget: 1 },
      { paid: true },
      { project: randomUUID() },
      { remaining: 31 },
      { prompt: 'x'.repeat(4001) },
      { prompt: 'sk-' + 'a'.repeat(30) },
      { mode: 'verify' },
    ]) {
      await api('routine', { ...valid, ...bad }, 400)
    }
    status.image = false
    await api('routine', valid, 400)
    status.image = true
    const { id, revision } = await api('routine', valid)
    await api('routine-action', { id, revision, action: 'run' }, 400)
    const paused = await api('routine-action', { id, revision, action: 'pause' })
    await api('routine-action', { id, revision: paused.revision, action: 'resume' }, 400)
    const resumed = await api('routine-action', {
      id,
      revision: paused.revision,
      action: 'resume',
      allowGpu: true,
    })
    status.image = false
    await api('routine-action', { id, revision: resumed.revision, action: 'run', allowGpu: true }, 400)
    dispatchRoutines(start, {
      localMediaStatus: () => status,
      runLocalMedia: async () => {
        throw Error('must never run')
      },
    })
    await settled()
    assert.equal(rows('job')[0].status, 'failed')
    assert.equal(item('routine', id).enabled, false)
    assert.equal(calls.length, 0)
  } finally {
    close()
  }
})

test('all local media modes dispatch once per occurrence and retain only local results with no charges', async () => {
  const { api, backend, calls, close } = await setup()
  try {
    const kinds: LocalKind[] = ['image', 'video', 'music']
    for (const kind of kinds) await api('routine', { ...schedule(kind), rate: 'once' })
    dispatchRoutines(start, backend)
    dispatchRoutines(start, backend)
    await settled()
    assert.deepEqual(calls.sort(), kinds.sort())
    assert(rows('routine').every((r) => !r.enabled && r.remaining === 0))
    const jobs = rows('job')
    assert.equal(jobs.length, 3)
    for (const job of jobs) {
      assert.equal(job.status, 'passed')
      assert.equal(job.manual, false)
      assert.equal(job.mediaKind, job.media?.kind)
      assert.equal(job.media?.url, '/api/local-media/download/' + job.media?.id)
      assert.match(job.log, /Synthetic work/)
      assert(!job.conversation)
    }
    assert.deepEqual(spending(), { spent: 0, reserved: 0 })
    assert.equal(chatList().length, 0)
  } finally {
    close()
  }
})

test('manual local jobs cancel in queue and in progress, avoid overlap and suppress provider errors', async () => {
  const { api, backend, calls, close } = await setup()
  try {
    const active: Routine = await api('routine', { ...schedule('video'), prompt: 'Wait' })
    const queued: Routine = await api('routine', schedule('image'))
    const run = (id: string, code = 200) =>
      api(
        'routine-action',
        { id, revision: item('routine', id).revision, action: 'run', allowGpu: true },
        code,
      )
    const job = await run(active.id)
    await run(active.id, 400)
    const second = await run(queued.id)
    assert.equal(second.status, 'queued')
    await api('stop', { id: second.id })
    await api('stop', { id: job.id })
    await settled()
    assert.deepEqual(calls, ['video'])
    assert(rows('job').every((j) => j.status === 'stopped' && j.manual))
    assert.equal(item('routine', active.id).remaining, 2)
    await assert.rejects(
      runScheduledMedia(queued, Date.now() - 46 * 60 * 1000, new AbortController().signal, () => {}, backend),
      /45-minute/,
    )
    await assert.rejects(
      runScheduledMedia(
        { ...queued, allowGpu: undefined },
        Date.now(),
        new AbortController().signal,
        () => {},
        backend,
      ),
      /permission/,
    )
    const library = await api('routine', { ...schedule('video'), prompt: 'Cancel in library' })
    const cancelled = await run(library.id)
    await settled()
    await api(
      'routine-action',
      {
        id: library.id,
        revision: library.revision,
        action: 'run',
        allowGpu: true,
      },
      400,
    )
    assert.equal(rows('job').filter((job) => job.routine === library.id).length, 1)
    assert.equal(item('job', cancelled.id).status, 'stopped')
    assert.equal(item('routine', library.id).enabled, true)
    const broken = await api('routine', { ...schedule('music'), prompt: 'Fail' })
    const failed = await run(broken.id)
    await settled()
    assert.equal(item('job', failed.id).status, 'failed')
    assert.doesNotMatch(item('job', failed.id).log, /private|example/)
    assert.equal(item('routine', broken.id).enabled, false)
  } finally {
    close()
  }
})

test('a stale tab cannot edit, resume, run or remove a different paid schedule', async () => {
  const { api, close } = await setup()
  try {
    const input = {
      title: 'Brief',
      mode: 'prompt',
      model: 'fortytwo/laser-blue',
      budget: 0.4,
      prompt: 'Initial brief',
      paid: true,
      remaining: 1,
      next: start,
      rate: 'once',
    }
    const { id, revision } = await api('routine', input)
    const changed = await api('routine', { ...input, id, revision, budget: 0.7, prompt: 'Updated brief' })
    assert(changed.revision && changed.revision !== revision)
    await api('routine-action', { id, revision: changed.revision, action: 'pause' })
    for (const action of ['resume', 'run', 'remove']) {
      await api('routine-action', { id, revision, action }, 400)
      await api('routine-action', { id, action }, 400)
    }
    await api('routine', { ...input, id, revision }, 400)
    const saved = item('routine', id)
    assert.equal(saved.prompt, 'Updated brief')
    assert.equal(saved.enabled, false)
    assert.equal(rows('job').length, 0)
    assert.equal(chatList().length, 0)
  } finally {
    close()
  }
})
