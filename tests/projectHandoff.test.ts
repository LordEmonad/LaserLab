import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { testWorkspace } from './testWorkspace'
import type { Project } from '../shared'

process.env.LASERLAB_TEST = '1'
for (const name of [
  'FORTYTWO_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'IMGN_API_KEY',
  'IMGN_API_SECRET',
])
  delete process.env[name]
const store = await import('../server/store')
testWorkspace(store.data)
const { checkScope, mountProjectMemory, projectHandoff } = await import('../server/projectMemory')
const { put, notesFor } = await import('../server/desk')
const { mountChat } = await import('../server/chat')
function fixture() {
  const project: Project = {
    id: randomUUID(),
    name: 'Private name',
    kind: 'repository',
    target: 'private-folder-' + randomUUID(),
    adapter: 'web',
    environment: 'test',
    goals: '',
  }
  store.saveProject(project)
  return project
}
const privateText = 'private-marker-111'
function saveRow(kind: 'job' | 'task', row: object) {
  const id = randomUUID()
  store.db.prepare('INSERT INTO desk VALUES(?,?,?)').run(id, kind, JSON.stringify({ id, ...row }))
}

test('on-demand handoff includes only fixed outcomes in this exact project and folder', () => {
  const p = fixture(),
    other = fixture()
  const now = Date.now()
  const patch = {
    root: p.target,
    state: 'applied',
    paths: [privateText + '.tsx'],
    baseline: 4,
    candidate: 1,
    checks: [{ after: 'failed', detail: privateText }],
    diff: privateText,
  }
  const turn = {
    project: p.id,
    end: now - 3000,
    prompt: privateText,
    answer: privateText,
    notes: privateText,
    attachments: [{ name: privateText }],
    patch,
  }
  const hidden = { ...patch, paths: Array(18).fill(privateText), candidate: 54321 }
  const turns = [
    turn,
    { ...turn, end: now - 2000, patch: { ...patch, state: 'pending', blocked: privateText } },
    { ...turn, end: now - 1000, patch: { ...patch, state: 'undone' } },
    { ...turn, end: now, patch: { ...hidden, root: other.target } },
    { ...turn, end: now, project: other.id, patch: hidden },
    { ...turn, end: now, patch: { ...hidden, copy: { name: privateText } } },
    { ...turn, end: now, patch: hidden, localOnly: true },
    { ...turn, patch: hidden, end: undefined },
  ]
  store.db
    .prepare('INSERT INTO chats VALUES (?,?,?,?)')
    .run(randomUUID(), privateText, now, JSON.stringify({ turns }))
  saveRow('job', {
    project: p.id,
    end: now,
    status: 'failed',
    log: privateText,
    command: { trusted: { folder: p.target } },
  })
  saveRow('job', {
    project: p.id,
    end: now,
    status: 'passed',
    command: { trusted: { folder: other.target } },
  })
  saveRow('task', {
    project: p.id,
    root: p.target,
    marks: [{ at: now, name: privateText }],
    brief: privateText,
  })
  for (const folder of [p.target, other.target])
    saveRow('job', {
      project: p.id,
      end: now,
      status: 'failed',
      log: privateText,
      checkSummary: {
        scope: checkScope(p.id, folder),
        findings: folder === p.target ? 2 : 54321,
        failed: 1,
        incomplete: true,
      },
    })
  for (const [project, issues] of [
    [p, 7],
    [{ ...p, target: other.target }, 54321],
  ] as const)
    store.db
      .prepare('INSERT INTO runs VALUES(?,?,?)')
      .run(
        randomUUID(),
        JSON.stringify({ project, issues, status: 'completed', end: now, cost: 0, reserved: 0 }),
        '{}',
      )
  const result = projectHandoff(p.id)
  assert.match(result.draft, /Applied changes to 1 file.*4 to 1.*1 check failed/)
  assert.match(result.draft, /blocked a draft/)
  assert.match(result.draft, /Undid/)
  assert.match(result.draft, /7 issues/)
  assert.match(result.draft, /script failed/)
  assert.match(result.draft, /components/)
  assert.match(result.draft, /1 local check failed with 2 findings/)
  assert.match(result.draft, /branch checkpoint/)
  assert.match(result.draft, /Follow up/)
  assert.doesNotMatch(JSON.stringify(result), /private|54321|18 files|passed/i)
  assert.deepEqual(projectHandoff(other.id), { outcomes: [], draft: '' })
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM desk WHERE kind='note'").get()?.n, 0)
  store.saveProject({ ...p, target: 'another-folder' })
  assert.equal(projectHandoff(p.id).draft, '')
})

test('edits invalidate old selections, credentials never share, and stale clears or provider changes fail safely', async (t) => {
  const p = fixture(),
    other = fixture()
  const fetchLocal = globalThis.fetch
  const external = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected outbound request'))
  const app = express()
  const api = express.Router()
  api.use(express.json())
  mountProjectMemory(api)
  app.use('/api/work', api)
  mountChat(app)
  app.use(((_e, _req, res, _next) =>
    res.status(400).json({ error: 'invalid' })) as express.ErrorRequestHandler)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address !== 'string')
  const call = async (path: string, body?: object, expected = 200) => {
    const response = await fetchLocal(
      'http://127.0.0.1:' + address.port + '/api/' + path,
      body
        ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : undefined,
    )
    const data = await response.json()
    assert.equal(response.status, expected, path)
    return data
  }
  const scope = { project: p.id, target: p.target }
  const save = { ...scope, kind: 'Preference', text: 'Use concise descriptions.' }
  const { id } = await call('work/note', save)
  assert.match(notesFor(p.id, [id]), /concise/)
  for (const noteModel of [undefined, 'openai/gpt-4.1']) {
    const result = await call(
      'chat/send',
      {
        prompt: 'Explain',
        effort: 'low',
        model: 'fortytwo/laser-blue',
        attachments: [],
        web: false,
        notes: [id],
        noteModel,
        project: p.id,
      },
      400,
    )
    assert.match(result.error, /Review selected project notes/)
  }
  const edit = { ...save, replace: id, kind: 'Decision', text: 'Agreed on the keyboard layout.' }
  await call('work/note', { ...edit, project: other.id, target: other.target }, 400)
  await call('work/note', { ...edit, target: 'changed' }, 400)
  const changed = await call('work/note', edit)
  assert.notEqual(changed.id, id)
  assert.throws(() => notesFor(p.id, [id]))
  assert.match(notesFor(p.id, [changed.id]), /keyboard/)
  await call('work/note', edit, 400)
  const fakeHeader = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
  await call('work/note', { ...save, text: fakeHeader }, 400)
  await call('work/note', { ...save, text: 'invisible\u202e' }, 400)
  const protectedId = randomUUID()
  put('note', { ...scope, id: protectedId, kind: 'Decision', text: fakeHeader })
  assert.throws(() => notesFor(p.id, [protectedId]))
  const list = await call('work/notes/' + p.id)
  assert.equal(list.find((n: { id: string }) => n.id === protectedId).protected, true)
  assert.doesNotMatch(JSON.stringify(list), /BEGIN|private-folder|target/)
  const otherNote = await call('work/note', { ...save, project: other.id, target: other.target })
  await call('work/remove', { ...scope, id: otherNote.id }, 400)
  await call('work/notes/clear', { ...scope, ids: [changed.id] }, 400)
  const ids = [changed.id, protectedId]
  await call('work/notes/clear', { ...scope, ids })
  assert.deepEqual(await call('work/notes/' + p.id), [])
  assert.match(notesFor(other.id, [otherNote.id]), /concise/)
  assert.equal(external.mock.callCount(), 0)
  assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
})

test(
  'a real local source check contributes counts without its log or filename',
  { timeout: 30000 },
  async (t) => {
    const request = globalThis.fetch
    const external = t.mock.method(globalThis, 'fetch', async () => assert.fail('External call blocked'))
    const { mountWork } = await import('../server/work')
    const { item } = await import('../server/desk')
    const target = mkdtempSync(resolve('tests/fixtures', 'localqa-'))
    const path = join(target, 'regression-marker.ts')
    writeFileSync(path, 'export const broken = ;\n')
    t.after(() => {
      unlinkSync(path)
      rmdirSync(target)
    })
    const p = { ...fixture(), target }
    store.saveProject(p)
    const app = express()
    app.use(express.json())
    mountWork(app)
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert(address && typeof address !== 'string')
    const base = 'http://127.0.0.1:' + address.port + '/api/work/'
    const [command] = await (await request(base + 'commands/' + p.id)).json()
    assert.equal(command.task, 'local:verify')
    const start = await request(base + 'run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: p.id, task: command.task, hash: command.hash, approve: true }),
    })
    assert.equal(start.status, 200)
    const { id } = await start.json()
    const deadline = Date.now() + 20000
    while (!item('job', id).end && Date.now() < deadline) await wait(80)
    const result = item('job', id)
    assert.equal(result.status, 'failed')
    assert.match(result.log, /regression-marker/)
    assert(result.checkSummary && result.checkSummary.failed > 0)
    const response = await request(base + 'handoff/' + p.id)
    assert.equal(response.status, 200)
    const handoff = await response.json()
    assert.match(handoff.draft, /local checks? failed with \d+ finding/)
    assert.doesNotMatch(JSON.stringify(handoff), /regression-marker|broken|localqa-|private|TS\d{4}/i)
    assert.equal(external.mock.callCount(), 0)
  },
)
