import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { AgentRun, ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
process.env.FORTYTWO_API_KEY = 'test-only-never-send'
const { createApp, pass } = await import('../server/app')
const store = await import('../server/store')
testWorkspace(store.data)

// The marker is outside the four-line diff context and only appears in full file copies.
const original = '// outside-patch-marker\n' + '\n'.repeat(6) + 'export const ready = false\n'
const updated = original.replace('false', 'true')
const edits = { edits: [{ file: 'app.ts', before: 'ready = false', after: 'ready = true' }] }
const marker = { command: 'echo ran > denied.txt' }
const both = { allowAgentEdits: true, allowAgentShell: true }
const work = { description: 'Implementation', prompt: 'Update app.ts and check the change.', mode: 'work' }
type Options = {
  projectless?: boolean
  allowAgentEdits?: boolean
  allowAgentShell?: boolean
  allowShell?: boolean
  planMode?: boolean
  prompt?: string
  agent?: string
  auto?: 'edit'
  voice?: boolean
}
type Request = {
  tools: string[]
  last: string
  text: (answer: string) => void
  call: (name: string, args: object) => void
}

async function until<T>(check: () => T | Promise<T>, label: string) {
  const start = Date.now()
  do {
    const value = await check()
    if (value) return value
    await wait(15)
  } while (Date.now() - start < 12000)
  assert.fail('Timed out waiting for ' + label)
}

// Actual routes, permission checks, child process, project files and undo ledger.
// Only the Fortytwo provider is replaced, including when a test exits early.
async function fixture(
  t: TestContext,
  { projectless, ...options }: Options = {},
  permission?: { action: string; effect: 'ask' | 'deny' },
) {
  store.configure({ ...store.settings(), budget: 10, perRun: null })
  const dir = await mkdtemp(resolve('tests/fixtures', 'agent-execution-'))
  const file = (name: string) => resolve(dir, name)
  const read = () => readFile(file('app.ts'), 'utf8')
  const noWrites = async () => {
    assert.equal(await read(), original)
    await assert.rejects(readFile(file('denied.txt')), { code: 'ENOENT' })
  }
  const real = global.fetch
  const server = createApp().listen(0, '127.0.0.1')
  let stop: (() => Promise<void>) | undefined
  t.after(async () => {
    try {
      await stop?.()
    } finally {
      server.closeAllConnections()
      server.close()
      global.fetch = real
      await rm(dir, { recursive: true, force: true })
    }
  })
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const login = await real(origin + '/session', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: pass() }),
  })
  const headers = {
    origin,
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    'Content-Type': 'application/json',
  }
  const api = async (path: string, body?: object, ok = true) => {
    const r = await real(origin + '/api/' + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
    const value = await r.json()
    if (ok) assert.equal(r.status, 200, value.error)
    else assert(r.status >= 400 && r.status < 500, 'expected a refused action')
    return value
  }

  const calls: Request[] = []
  let sequence = 0
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const body = JSON.parse(String(init!.body))
    const signal = init!.signal!
    signal.throwIfAborted()
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      const send = (delta: object, finish_reason: string) => {
        signal.removeEventListener('abort', abort)
        const frames = [
          { choices: [{ delta, finish_reason }] },
          { choices: [], usage: { prompt_tokens: 100, completion_tokens: 25 } },
        ].map((data) => 'data: ' + JSON.stringify(data) + '\n\n')
        resolve(
          new Response(frames.join('') + 'data: [DONE]\n\n', {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
        )
      }
      calls.push({
        tools: (body.tools ?? []).map((tool: { function?: { name: string } }) => tool.function?.name),
        last: String(body.messages.at(-1).content),
        text: (content) => send({ content }, 'stop'),
        call: (name, args) =>
          send(
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_' + ++sequence,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
            'tool_calls',
          ),
      })
    })
  }
  await writeFile(file('app.ts'), original)
  if (permission) {
    const specialist = {
      mode: 'all',
      description: 'Project specialist',
      permissions: [{ ...permission, resource: '*' }],
    }
    await writeFile(file('opencode.json'), JSON.stringify({ agents: { specialist } }))
  }
  const project = await api('project', {
    kind: 'repository',
    name: 'Agent execution',
    target: dir,
    adapter: 'web',
    goals: '',
    environment: 'test',
    authorized: true,
  })
  const request = {
    model: 'fortytwo/laser-blue',
    effort: 'medium',
    web: false,
    attachments: [],
    project: projectless ? undefined : project.id,
  }
  const chat: Conversation = await api('chat/send', {
    ...request,
    prompt: 'Use a subagent to update app.ts and run the requested checks.',
    ...options,
  })
  const id = chat.id
  const turn = chat.turns.at(-1)!.id
  const path = 'chat/' + id
  const live = (): Promise<ChatTurn> => api(path + '/live')
  const finished = () =>
    until(async () => {
      const current = await live()
      return current.end ? current : undefined
    }, 'completed turn')
  stop = async () => {
    const latest = store.readChat(id)?.turns.at(-1)
    if (!latest || latest.end) return
    await api(path + '/stop', { turn: latest.id })
    await finished()
  }
  const next = () =>
    until(() => {
      const current = calls.shift()
      if (!current && store.readChat(id)?.turns.at(-1)?.end)
        assert.fail('Turn ended before expected request: ' + store.readChat(id)?.turns.at(-1)?.error)
      return current
    }, 'next model request')
  const branch = (run: AgentRun) => ({ chat: id, turn, id: run.id })
  const undo = (run: AgentRun, ok = true, { chat = id, index = 0 } = {}) =>
    api('chat/agent/undo', { ...branch(run), chat, index }, ok)
  const fork = (): Promise<Conversation> => api(path + '/fork', { turn })
  const rewind = () => api(path + '/rewind', { turn })
  const again = (ok = true): Promise<Conversation> =>
    api('chat/send', { ...request, id, parent: turn, prompt: 'Continue the same task.' }, ok)
  const cancel = (run: AgentRun) => api('chat/agent', { ...branch(run), action: 'stop' })
  const history = async (): Promise<ChatTurn> => (await api(path)).turns.at(-1)
  const watch = async () => {
    const stream = await real(origin + '/api/' + path + '/stream', { headers })
    assert.equal(stream.status, 200)
    const done = stream.text()
    void done.catch(() => {})
    return async () =>
      (await done)
        .split('\n\n')
        .filter((frame) => frame.startsWith('event: update\ndata: '))
        .map((frame) => JSON.parse(frame.split('\ndata: ')[1]) as ChatTurn)
  }
  return { file, read, noWrites, live, finished, next, undo, cancel, history, watch, fork, again, rewind }
}

test(
  'a worker applies an authorized edit, refreshes reads and retains safe undo after the turn',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t, { allowAgentEdits: true })
    const snapshots = await h.watch()
    ;(await h.next()).call('task', work)
    const child = await h.next()
    assert(child.tools.includes('apply_edits'), 'opted-in child must receive apply_edits')
    assert.equal(child.tools.includes('run_shell'), false)
    child.call('apply_edits', edits)
    const applied = await h.next()
    assert.equal(await h.read(), updated, applied.last)
    const run = (await h.live()).agents![0]
    const change = run.changes![0]
    assert.equal(change.state, 'applied')
    assert.deepEqual(change.paths, ['app.ts'])
    assert.match(change.diff, /ready = true/)
    assert.equal(change.files, undefined)
    assert.equal(change.root, undefined)
    assert(run.activity.some((e) => e.tool === 'apply_edits' && e.end && !e.problem))
    await h.undo(run, false)
    applied.call('read_source', { file: 'app.ts', line: 1 })
    const verify = await h.next()
    assert.match(verify.last, /ready = true/)
    verify.text('Confirmed the change.')
    const parent = await h.next()
    assert.match(parent.last, /Confirmed the change/)
    parent.text('The check passed.')
    const last = await h.finished()
    assert.equal(last.error, undefined)
    assert.equal(last.patch, undefined)
    assert.deepEqual((await h.history()).agents![0].changes, [change])
    const changes = (await snapshots()).flatMap((turn) => turn.agents?.[0]?.changes ?? [])
    assert(changes.length > 0, 'the edit should be visible on the stream')
    for (const item of changes) {
      assert.equal(item.root, undefined)
      assert.equal(item.files, undefined)
    }
    const fork = await h.fork()
    assert.equal(fork.turns[0].agents![0].changes, undefined)
    await h.undo(run, false, { chat: fork.id })
    assert.equal(await h.read(), updated)
    const followup = await h.again()
    assert.deepEqual(followup.turns[0].agents![0].changes, [change])
    assert.equal(followup.turns[1].allowAgentEdits, undefined)
    ;(await h.next()).call('task', work)
    const denied = await h.next()
    assert.match(denied.last, /denied|disabled/i)
    denied.text('No new edits.')
    assert.equal((await h.finished()).agents?.length ?? 0, 0)
    await h.again(false) // stale parent cannot restart a completed request
    await writeFile(h.file('app.ts'), '// independent change\n' + updated)
    await h.undo(run, false)
    assert.equal(await h.read(), '// independent change\n' + updated)
    await writeFile(h.file('app.ts'), updated)
    const { conversation } = await h.undo(run)
    assert.equal(await h.read(), original)
    assert.deepEqual(conversation.turns[0].agents[0].changes, [{ ...change, state: 'undone' }])
    await h.undo(run, false)
  },
)

test(
  'nested work records the edit under its actual author and refreshes parent source reads',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t, { allowAgentEdits: true })
    ;(await h.next()).call('task', work)
    ;(await h.next()).call('task', { ...work, description: 'Flag edit' })
    const leaf = await h.next()
    assert(leaf.tools.includes('apply_edits'), 'nested work requires inherited edit permission')
    leaf.call('apply_edits', edits)
    const result = await h.next()
    assert.equal(await h.read(), updated, result.last)
    result.text('Updated flag.')
    for (let level = 1; level >= 0; level--) {
      const parent = await h.next()
      parent.call('read_source', { file: 'app.ts', line: 1 })
      const refreshed = await h.next()
      assert.match(refreshed.last, /ready = true/, 'stale source at depth ' + level)
      refreshed.text('Verified the change.')
    }
    const last = await h.finished()
    assert.equal(last.agents?.length, 2)
    const [parent, worker] = last.agents
    assert.equal(worker.parent, parent.id)
    assert.equal(worker.changes?.[0].state, 'applied')
    assert.equal(parent.changes?.length ?? 0, 0)
    await h.undo(parent, false)
    await h.rewind()
    assert.equal(await h.read(), original)
    await h.undo(worker, false)
  },
)

test('a parent can refine a completed child edit and undo both versions in order', async (t) => {
  const h = await fixture(t, { allowAgentEdits: true })
  ;(await h.next()).call('task', work)
  ;(await h.next()).call('task', { ...work, description: 'Initial edit' })
  ;(await h.next()).call('apply_edits', edits)
  ;(await h.next()).text('Changed app.ts')
  ;(await h.next()).call('read_file', { path: 'app.ts' })
  const parent = await h.next()
  assert.match(parent.last, /ready = true/)
  parent.call('apply_edits', {
    edits: [{ file: 'app.ts', before: 'ready = true', after: 'ready = Boolean(1)' }],
  })
  const result = await h.next()
  assert.equal(await h.read(), updated.replace('true', 'Boolean(1)'), result.last)
  result.text('Integrated the refinement.')
  ;(await h.next()).text('Done.')
  const [lead, child] = (await h.finished()).agents!
  assert.equal(child.changes?.[0].appliedOrder, 1)
  assert.equal(lead.changes?.[0].appliedOrder, 2)
  await h.undo(child, false)
  await h.undo(lead)
  assert.equal(await h.read(), updated)
  await h.undo(child)
  assert.equal(await h.read(), original)
})

test(
  'successive changes stay individually reviewable and undo refuses an older conflicting index',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t, { allowAgentEdits: true })
    ;(await h.next()).call('task', work)
    ;(await h.next()).call('apply_edits', edits)
    const next = await h.next()
    assert.equal(await h.read(), updated, next.last)
    next.call('apply_edits', {
      edits: [{ file: 'app.ts', before: 'ready = true', after: 'ready = Boolean(1)' }],
    })
    const after = await h.next()
    const final = updated.replace('true', 'Boolean(1)')
    assert.equal(await h.read(), final, after.last)
    after.text('Two updates complete.')
    ;(await h.next()).text('Done.')
    const last = await h.finished()
    const run = last.agents![0]
    assert.equal(run.changes?.length, 2)
    assert.doesNotMatch(JSON.stringify(run.changes), /outside-patch-marker|"files":|"root":/)
    assert.deepEqual((await h.history()).agents![0].changes, run.changes)
    await h.undo(run, false)
    assert.equal(await h.read(), final)
    const { conversation } = await h.undo(run, true, { index: 1 })
    assert.equal(await h.read(), updated)
    const history = conversation.turns[0].agents[0].changes
    assert.deepEqual(history, [run.changes[0], { ...run.changes[1], state: 'undone' }])
    await h.undo(run)
    assert.equal(await h.read(), original)
  },
)

test(
  'primary shell permission alone cannot authorize a child or a forged work task',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, { allowShell: true })
    const root = await h.next()
    assert(root.tools.includes('run_shell'), 'primary shell opt-in should be independent')
    root.call('task', work)
    const retry = await h.next()
    assert.match(retry.last, /error|denied|unavailable/i)
    retry.call('task', { description: 'Research', prompt: 'Inspect app.ts.' })
    const child = await h.next()
    assert.equal(child.tools.includes('run_shell'), false)
    assert.equal(child.tools.includes('apply_edits'), false)
    child.call('run_shell', marker)
    const first = await h.next()
    assert.match(first.last, /not available|denied/i)
    first.call('apply_edits', edits)
    const second = await h.next()
    assert.match(second.last, /not available|denied/i)
    second.text('Read only.')
    ;(await h.next()).text('Inspection complete.')
    const last = await h.finished()
    assert.equal(last.agents?.length, 1)
    assert.equal(last.agents[0].changes?.length ?? 0, 0)
    await h.noWrites()
  },
)

test(
  'research remains read only with both grants and cannot escalate through a nested task',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, both)
    ;(await h.next()).call('task', { description: 'Survey', prompt: 'Research the module.' })
    const research = await h.next()
    assert.equal(research.tools.includes('apply_edits'), false)
    assert.equal(research.tools.includes('run_shell'), false)
    research.call('task', work)
    const retry = await h.next()
    assert.match(retry.last, /error|denied|unavailable/i)
    retry.text('Analysis complete.')
    ;(await h.next()).text('No changes.')
    assert.equal((await h.finished()).agents?.length, 1)
    await h.noWrites()
  },
)

for (const [label, options] of [
  ['no project', { projectless: true }],
  ['plan mode', { planMode: true }],
  ['review only', { prompt: 'Show me the changes first. Use a subagent to inspect app.ts.' }],
  ['voice', { voice: true }],
  ['automatic edit mode', { auto: 'edit' }],
] as const) {
  test(label + ' blocks a forced work request even with both grants', { timeout: 30000 }, async (t) => {
    const h = await fixture(t, { ...both, ...options })
    ;(await h.next()).call('task', work)
    const retry = await h.next()
    assert.match(retry.last, /error|denied|unavailable/i)
    retry.text('No action.')
    const last = await h.finished()
    assert.equal(last.agents?.length ?? 0, 0)
    await h.noWrites()
  })
}

for (const effect of ['ask', 'deny'] as const) {
  // A shell command could write a file too, so an edit restriction must
  // suppress both routes to unapproved changes.
  test(
    'primary ' + effect + ' for edits prevents a worker from bypassing it via shell',
    { timeout: 30000 },
    async (t) => {
      const h = await fixture(t, { ...both, agent: 'specialist' }, { action: 'edit', effect })
      ;(await h.next()).call('task', work)
      const retry = await h.next()
      assert.match(retry.last, /disabled|denied|unavailable/i)
      retry.text('No edits.')
      const last = await h.finished()
      assert.equal(last.agents?.length ?? 0, 0)
      await h.noWrites()
    },
  )
  test(
    'nested workers inherit ' + effect + ' for shell even with both grants',
    { timeout: 30000 },
    async (t) => {
      const h = await fixture(t, both, { action: 'shell', effect })
      ;(await h.next()).call('task', { ...work, agent: 'specialist' })
      const first = await h.next()
      assert(first.tools.includes('apply_edits'), 'unrelated granted tool should remain available')
      assert.equal(first.tools.includes('run_shell'), false)
      first.call('task', { ...work, description: 'Nested' })
      const nested = await h.next()
      assert(nested.tools.includes('apply_edits'), 'nested grant should match parent permission')
      assert.equal(nested.tools.includes('run_shell'), false)
      nested.call('run_shell', marker)
      const retry = await h.next()
      assert.match(retry.last, /not available|denied/i)
      retry.text('Stopped at permission boundary.')
      ;(await h.next()).text('No commands or edits.')
      ;(await h.next()).text('Done.')
      const last = await h.finished()
      assert.equal(last.agents?.length, 2)
      assert.equal(last.agents[1].parent, last.agents[0].id)
      await h.noWrites()
    },
  )
}

// The command waits for this test to observe live output before it can finish.
// A dead child or a final-only transcript cannot pass as streaming.
for (const cancel of [false, true]) {
  test(
    cancel
      ? 'stopping a child interrupts its running command'
      : 'an opted-in child streams command output while primary shell stays off',
    { timeout: 40000 },
    async (t) => {
      const h = await fixture(t, { allowAgentShell: true })
      await writeFile(
        h.file('probe.cjs'),
        [
          "const fs=require('node:fs')",
          "console.log('worker-ready '+process.pid)",
          "console.error('worker-warning')",
          "if(process.env.FORTYTWO_API_KEY) console.log('environment leak')",
          "setInterval(()=>{if(fs.existsSync('release')){console.log('worker-finished');process.exit(0)}},25)",
          'setTimeout(()=>process.exit(2),15000)',
        ].join('\n'),
      )
      const root = await h.next()
      assert.equal(root.tools.includes('run_shell'), false)
      root.call('task', work)
      const child = await h.next()
      assert(child.tools.includes('run_shell'), 'opted-in work task should have shell')
      assert.equal(child.tools.includes('apply_edits'), false)
      child.call('run_shell', { command: 'node probe.cjs', timeoutSeconds: 18 })
      const { run, output } = await until(async () => {
        const run = (await h.live()).agents![0]
        const active = run.activity.find((e) => e.tool === 'run_shell' && !e.end)
        if (active?.result?.includes('worker-ready') && active.result.includes('worker-warning'))
          return { run, output: active.result }
      }, 'live output from delegated command')
      assert.doesNotMatch(output, /environment leak|worker-finished/)
      if (cancel) {
        const pid = Number(output.match(/worker-ready (\d+)/)?.[1])
        assert(pid > 0, 'expected live process ID')
        await h.cancel(run)
        const parent = await h.next()
        assert.match(parent.last, /stopped|cancel/i)
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
        parent.text('Stopped the check.')
      } else {
        await writeFile(h.file('release'), 'ready')
        const result = await h.next()
        assert.match(result.last, /worker-finished/)
        assert.doesNotMatch(result.last, /environment leak/)
        result.text('Check passed.')
        ;(await h.next()).text('Complete.')
      }
      const last = await h.finished()
      assert.equal(last.agents![0].status, cancel ? 'stopped' : 'done')
      const event = last.agents![0].activity.find((e) => e.tool === 'run_shell')
      assert(event?.end)
      assert.equal(!!event.problem, cancel)
      if (!cancel) assert.match(event.result!, /worker-finished/)
      await h.noWrites()
    },
  )
}
