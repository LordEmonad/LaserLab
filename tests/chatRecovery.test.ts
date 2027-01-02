import test from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { AgentRun, Conversation, ChatTurn } from '../chat'
import { testWorkspace } from './testWorkspace'

test('project checkpoints survive reopening without replaying provider calls or file writes', async (suite) => {
  process.env.LASERLAB_TEST = '1'
  for (const name of [
    'FORTYTWO_API_KEY',
    'IMGN_API_KEY',
    'IMGN_API_SECRET',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
  ])
    delete process.env[name]
  const network = suite.mock.method(globalThis, 'fetch', async () => {
    throw Error('No provider access')
  })
  const store = await import('../server/store')
  const root = testWorkspace(store.data)
  suite.after(() => {
    store.close()
    rmSync(testWorkspace(root), { recursive: true, force: true, maxRetries: 4 })
  })
  const { preparePatch, commitPatch } = await import('../server/chatCode')
  const folder = join(root, 'tower')
  const filename = 'index.html'
  const file = join(folder, filename)
  const original = '<!DOCTYPE html><title>Tower</title><p>White</p>\n'
  mkdirSync(folder)
  writeFileSync(file, original)
  const proposal = await preparePatch(
    folder,
    new Map([[filename, original]]),
    { edits: [{ file: filename, before: 'White', after: 'Blue' }] },
    AbortSignal.timeout(15000),
  )
  assert.equal(proposal.blocked, undefined)
  const project = randomUUID()
  store.saveProject({
    id: project,
    target: folder,
    name: 'Fixture',
    kind: 'repository',
    adapter: 'web',
    goals: '',
    environment: 'test',
  })

  function start(extra: Partial<ChatTurn> = {}) {
    const t: ChatTurn = {
      id: randomUUID(),
      model: 'codex/chatgpt',
      effort: 'medium',
      prompt: 'Change the tower color',
      project,
      answer: '',
      start: Date.now(),
      status: 'Preparing response',
      attachments: [],
      web: false,
      actions: [],
      sources: [],
      omitted: 0,
      usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 1 },
      ...extra,
    }
    const chat: Conversation = { id: randomUUID(), title: 'Test', turns: [t], updated: Date.now() }
    store.writeChat(chat)
    return { chat, t }
  }
  // Drop every in-memory turn reference used by recovery. The only input is SQLite.
  function reopen(id: string) {
    store.db.close()
    store.db.open()
    store.recover()
    return store.readChat(id)!.turns.at(-1)!
  }
  const progress = (id: string) => store.db.prepare('SELECT body FROM chat_progress WHERE chat=?').get(id)
  await suite.test('a restart leaves an unfinished YOLO review stopped, with no new provider request', () => {
    const { chat, t } = start({
      model: 'fortytwo/laser-blue',
      allowAgentEdits: true,
      allowAgentShell: true,
      job: {
        yolo: true,
        persistent: true,
        round: 2,
        wakeAt: Date.now() + 12000,
        state: 'resting',
      },
    })
    assert(store.checkpointChat(chat, 'draft'))
    const saved = reopen(chat.id)
    assert.equal(saved.status, 'Interrupted')
    assert.equal(saved.job?.state, 'stopped')
    assert.equal(saved.job.round, 2)
    assert.equal(saved.job.wakeAt, undefined)
    assert.equal(saved.usage.calls, t.usage.calls)
    assert.equal(network.mock.callCount(), 0)
  })
  await suite.test('manual approval after an interrupted summary uses the last complete draft only', () => {
    const { chat, t } = start()
    t.usage.hold = 0.3
    assert(store.checkpointChat(chat))
    t.patch = structuredClone(proposal)
    t.usage.cost = 0.08
    t.usage.hold = 0
    assert(store.checkpointChat(chat, 'draft'))
    const obsolete = structuredClone(chat)
    t.usage.calls++
    t.usage.hold = 0.13
    assert(store.checkpointChat(chat))
    t.answer = 'I checked the new color'
    t.responseBytes = 4096
    t.lastOutput = Date.now()
    Object.assign(t, { reasoning: 'PRIVATE_TRACE', toolArguments: 'UNVALIDATED_ARGUMENT' })
    assert(store.checkpointChat(chat, 'progress'))
    assert.doesNotMatch(String(progress(chat.id)?.body), /PRIVATE_TRACE|UNVALIDATED_ARGUMENT|patch|files/)
    assert(!store.checkpointChat(obsolete, 'draft'))
    const saved = reopen(chat.id)
    assert.equal(saved.status, 'Draft saved for review')
    assert.equal(saved.answer, t.answer)
    assert.equal(saved.responseBytes, 4096)
    assert.equal(saved.prompt, t.prompt)
    assert(saved.end && saved.error)
    assert.equal(saved.patch?.state, 'pending')
    assert.equal(saved.patch?.diff, proposal.diff)
    assert.equal(progress(chat.id), undefined)
    assert.equal(readFileSync(file, 'utf8'), original)
    assert.deepEqual(store.spending(), { spent: 0.08, reserved: 0.13 })
    assert(!store.checkpointChat(chat))
    assert.deepEqual(reopen(chat.id), saved)
    const reviewed = store.readChat(chat.id)!
    commitPatch(folder, reviewed.turns[0].patch!, 'apply')
    store.writeChat(reviewed)
    assert.equal(reopen(chat.id).patch?.state, 'applied')
    assert.equal(readFileSync(file, 'utf8'), original.replace('White', 'Blue'))
    commitPatch(folder, reviewed.turns[0].patch!, 'undo')
    store.writeChat(reviewed)
    assert.equal(reopen(chat.id).patch?.state, 'undone')
    assert.equal(readFileSync(file, 'utf8'), original)
    assert.deepEqual(store.spending(), { spent: 0.08, reserved: 0.13 })
  })

  await suite.test(
    'automatic mode never resumes on restart and preserves an already applied undo payload',
    () => {
      const { chat, t } = start({ auto: { kind: 'edit', stage: 'planning' } })
      t.patch = structuredClone(proposal)
      store.checkpointChat(chat, 'draft')
      const pending = reopen(chat.id)
      assert.equal(pending.auto?.stage, 'interrupted')
      assert.equal(pending.patch?.state, 'pending')
      assert.equal(readFileSync(file, 'utf8'), original)
      const applied = start({ auto: { kind: 'edit', stage: 'checking' }, patch: structuredClone(proposal) })
      commitPatch(folder, applied.t.patch!, 'apply')
      store.writeChat(applied.chat)
      const checked = reopen(applied.chat.id)
      assert.equal(checked.patch?.state, 'applied')
      assert.equal(checked.auto?.stage, 'interrupted')
      assert.equal(readFileSync(file, 'utf8'), original.replace('White', 'Blue'))
      commitPatch(folder, checked.patch!, 'undo')
      assert.equal(readFileSync(file, 'utf8'), original)
    },
  )

  await suite.test('unaccepted or uncertain changes cannot restore the old proposal', () => {
    for (const state of [{}, { sending: true }, { uncertain: true }]) {
      const { chat, t } = start({ patch: structuredClone(proposal) })
      const stale = structuredClone(chat)
      t.steering = [{ id: randomUUID(), text: 'Use green', at: Date.now(), ...state }]
      store.writeChat(chat)
      assert(!store.checkpointChat(stale, 'draft'))
      const saved = reopen(chat.id)
      assert.equal(saved.patch, undefined)
      assert.equal(saved.priorDrafts?.[0].diff, proposal.diff)
      assert.deepEqual(Object.keys(saved.priorDrafts![0]).sort(), ['diff', 'paths'])
      assert.equal(saved.steering?.[0].sending, undefined)
      if ('sending' in state) assert.equal(saved.steering?.[0].uncertain, true)
      assert.equal(saved.status, 'Interrupted')
    }
    const { chat, t } = start({ patch: structuredClone(proposal) })
    store.checkpointChat(chat, 'draft')
    const old = structuredClone(chat)
    t.priorDrafts = [{ diff: proposal.diff, paths: proposal.paths }]
    delete t.patch
    t.steering = [
      { id: randomUUID(), text: 'Use green', at: Date.now(), picked: Date.now(), live: true, call: 1 },
    ]
    store.writeChat(chat)
    assert(!store.checkpointChat(old, 'draft'))
    assert.equal(reopen(chat.id).patch, undefined)
  })

  await suite.test('failed output keeps the draft but incomplete proposals never become applicable', () => {
    const { chat, t } = start({ patch: structuredClone(proposal) })
    t.status = 'Failed'
    t.error = 'Output limit reached.'
    store.checkpointChat(chat, 'failure')
    assert.equal(t.status, 'Draft saved for review')
    assert.equal(reopen(chat.id).error, 'Output limit reached.')
    const broken = start({ patch: { ...proposal, files: [] } })
    assert.equal(reopen(broken.chat.id).patch, undefined)
    const blocked = start({ patch: { ...proposal, blocked: 'Check failed' } })
    const result = reopen(blocked.chat.id)
    assert.equal(result.status, 'Interrupted')
    assert.equal(result.patch?.blocked, 'Check failed')
  })

  await suite.test(
    'a failed billing write rolls back the draft, and repeated settlement stays idempotent',
    () => {
      const { chat, t } = start()
      const before = store.spending()
      t.usage.hold = 0.12
      store.checkpointChat(chat)
      t.answer = 'First draft'
      store.checkpointChat(chat, 'progress')
      t.usage.cost = 0.03
      t.usage.hold = 0
      t.patch = structuredClone(proposal)
      store.db.exec(
        "CREATE TEMP TRIGGER fail_charge BEFORE INSERT ON chat_usage BEGIN SELECT RAISE(ABORT,'write failed'); END;",
      )
      try {
        assert.throws(() => store.checkpointChat(chat, 'draft'), /write failed/)
        assert.equal(store.readChat(chat.id)?.turns[0].patch, undefined)
        assert(progress(chat.id))
        assert.equal(store.spending().reserved, before.reserved + 0.12)
      } finally {
        store.db.exec('DROP TRIGGER fail_charge')
      }
      assert(store.checkpointChat(chat, 'draft'))
      assert(store.checkpointChat(chat, 'draft'))
      assert.equal(progress(chat.id), undefined)
      const after = store.spending()
      assert.equal(after.spent, before.spent + 0.03)
      assert.equal(after.reserved, before.reserved)
      store.checkpointChat(chat, 'progress')
      store.deleteChat(chat.id)
      assert.equal(progress(chat.id), undefined)
      assert(!store.checkpointChat(chat))
      store.recover()
      assert.equal(store.readChat(chat.id), undefined)
      assert.deepEqual(store.spending(), after)
    },
  )
  await suite.test('abrupt worker exit keeps committed progress and rolls back an uncommitted change', () => {
    const { chat } = start()
    store.deleteChat(chat.id)
    // Use a separate worker and its own random test workspace. Exit with a
    // transaction still open, before the normal finally/close path can run.
    const worker = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `import { readFileSync, writeSync } from 'node:fs'
      import * as store from './server/store.ts'
      import { testWorkspace } from './tests/testWorkspace.ts'
      writeSync(1, testWorkspace(store.data))
      const {chat, proposal} = JSON.parse(readFileSync(0, 'utf8'))
      const t = chat.turns[0]
      store.writeChat(chat)
      t.patch = proposal
      t.usage.hold = 0.03
      store.checkpointChat(chat, 'draft')
      t.answer = 'Visible summary'
      t.reasoning = 'MUST_NOT_BE_SAVED'
      store.checkpointChat(chat, 'progress')
      store.db.exec("BEGIN IMMEDIATE; DELETE FROM chats; DELETE FROM chat_usage")
      process.exit(71)`,
      ],
      {
        input: JSON.stringify({ chat, proposal }),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
      },
    )
    const dir = worker.stdout.trim()
    assert.equal(dirname(dir), resolve('.data'))
    assert.match(basename(dir), new RegExp('^test-' + worker.pid + '-[A-Za-z0-9]{6}$'))
    try {
      assert.equal(worker.status, 71, worker.stderr)
      // SQLite replays the crashed database's WAL when it is attached.
      store.db.prepare('ATTACH DATABASE ? AS interrupted').run(join(dir, 'lab.sqlite'))
      try {
        store.db.exec(`INSERT INTO chats SELECT * FROM interrupted.chats;
          INSERT INTO chat_progress SELECT * FROM interrupted.chat_progress;
          INSERT INTO chat_usage SELECT * FROM interrupted.chat_usage;`)
      } finally {
        store.db.exec('DETACH DATABASE interrupted')
      }
      const restored = reopen(chat.id)
      assert.equal(restored.status, 'Draft saved for review')
      assert.equal(restored.patch?.state, 'pending')
      assert.equal(restored.answer, 'Visible summary')
      assert.equal(restored.usage.hold, 0.03)
      assert.doesNotMatch(JSON.stringify(restored), /MUST_NOT_BE_SAVED/)
      assert.equal(readFileSync(file, 'utf8'), original)
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
    }
  })
  await suite.test('restart stops nested work and open tools without replaying or rebilling them', () => {
    const { chat, t } = start()
    const at = t.start
    const terminal = ['done', 'failed', 'stopped'] as const
    const unfinished = ['waiting', 'running', 'queued', 'pausing', 'paused'] as const
    t.agents = [...unfinished, ...terminal].map((status, i): AgentRun => {
      const ended = i >= unfinished.length
      return {
        id: String(i),
        ...(i ? { parent: '0' } : {}),
        depth: i ? 2 : 1,
        description: 'Inspect ' + i,
        prompt: 'Read the fixture',
        agent: 'research',
        model: t.model,
        status,
        start: at,
        ...(ended ? { end: at } : {}),
        ...(status === 'failed' ? { error: 'Provider unavailable' } : {}),
        answer: status === 'running' ? 'Partial response' : '',
        activity: ended
          ? [{ at, label: 'Read', tool: 'read_file', end: at, result: 'Complete' }]
          : status === 'running'
            ? [{ at, label: 'Read', tool: 'read_file', detail: filename }]
            : [],
        usage: { calls: i, cost: i / 1000, input: i * 10, output: i, cached: 0, searches: 0 },
      }
    })
    t.activity = [
      { at, label: 'Prepared message' },
      { at, label: 'Delegate', tool: 'task' },
      { at, label: 'Read', tool: 'read_file', end: at, result: 'Complete' },
    ]
    t.usage.cost = 0.05
    t.usage.hold = 0.1
    assert(store.checkpointChat(chat))
    const spending = store.spending()
    assert(store.checkpointChat(chat, 'progress'))
    assert.doesNotMatch(String(progress(chat.id)?.body), /agents|activity|Partial response/)
    const saved = reopen(chat.id)
    assert.equal(saved.status, 'Interrupted')
    assert.deepEqual(saved.usage, t.usage)
    assert.deepEqual(
      saved.agents?.map((a) => a.usage),
      t.agents.map((a) => a.usage),
    )
    assert.deepEqual(saved.agents?.slice(unfinished.length), t.agents.slice(unfinished.length))
    for (const agent of saved.agents!.slice(0, unfinished.length)) {
      assert.equal(agent.status, 'stopped')
      assert.equal(agent.end, saved.end)
      assert.match(agent.error!, /server stopped/)
    }
    const child = saved.agents![1]
    assert.equal(child.parent, '0')
    assert.equal(child.answer, 'Partial response')
    assert.match(child.activity[0].detail!, /index\.html/)
    for (const event of [saved.activity![1], child.activity[0]]) {
      assert.equal(event.end, saved.end)
      assert.equal(event.problem, true)
      assert.match(event.detail!, /Interrupted/)
      assert.equal(event.result, undefined)
    }
    assert.deepEqual(saved.activity![0], t.activity[0])
    assert.deepEqual(saved.activity![2], t.activity[2])
    assert.deepEqual(reopen(chat.id), saved)
    assert.deepEqual(store.spending(), spending)
  })
  assert.equal(network.mock.callCount(), 0)
})
