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

type Completion = {
  messages: { role: string; content: unknown; tool_call_id?: string }[]
  tools?: { function?: { name: string } }[]
  parallel_tool_calls?: boolean
}
type Task = string | { description: string; mode: 'draft'; agent?: string }
type Call = {
  body: Completion
  signal: AbortSignal
  finish: (answer: string | Task[] | { name: string; args: object }) => void
  delta: (chunk: object) => void
}
const usage = { prompt_tokens: 2000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 1000 } }
// Laser Blue. 1,000 uncached input + 1,000 cached input + 200 output, in microdollars.
const unitCost = 225 + 4 + 180
const tools = (call: Call) => (call.body.tools ?? []).map((item) => item.function?.name)
const results = (call: Call) => call.body.messages.filter((m) => m.role === 'tool')
const instruction = (name: string) => 'Review the ' + name + ' requirements.'
function task(request: Task, index: number) {
  const args = typeof request === 'string' ? { description: request } : request
  return {
    index,
    id: 'call_' + args.description,
    type: 'function',
    function: { name: 'task', arguments: JSON.stringify({ ...args, prompt: instruction(args.description) }) },
  }
}

async function until<T>(probe: () => T | Promise<T>, description: string) {
  const start = Date.now()
  do {
    const value = await probe()
    if (value) return value
    await wait(10)
  } while (Date.now() - start < 8000)
  assert.fail('Timed out waiting for ' + description)
}

// Keep each provider stream open until the test releases it. A serial executor
// cannot pass the overlap checks by finishing each task a little faster.
async function fixture(
  t: TestContext,
  {
    project,
    agentLimits,
    prompt,
    planMode,
  }: Partial<Pick<ChatTurn, 'project' | 'agentLimits' | 'prompt' | 'planMode'>> = {},
) {
  store.configure({ ...store.settings(), budget: 10, perRun: null })
  const initial = store.spending()
  const server = createApp().listen(0, '127.0.0.1')
  const real = global.fetch
  const pending: Call[] = []
  let active = 0,
    peak = 0,
    requested = 0
  const liveCalls = new Set<() => void>()
  let stopTurn: (() => Promise<void>) | undefined
  t.after(async () => {
    try {
      // Keep the mock installed even when a failed assertion leaves workers queued.
      await stopTurn?.()
    } finally {
      for (const end of [...liveCalls]) end()
      server.closeAllConnections()
      server.close()
      global.fetch = real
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
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const headers = { origin, cookie, 'Content-Type': 'application/json' }
  const api = async (path: string, body?: object, ok = true) => {
    const r = await real(origin + '/api/' + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
    const data = await r.json()
    if (ok) assert.equal(r.status, 200, data.error)
    else assert(r.status >= 400 && r.status < 500, 'unexpected success or server failure')
    return data
  }
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const body = JSON.parse(String(init?.body)) as Completion
    const signal = init?.signal
    assert(signal)
    signal.throwIfAborted()
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        active++
        requested++
        peak = Math.max(active, peak)
        const cleanup = () => {
          if (!liveCalls.delete(abort)) return false
          active--
          signal.removeEventListener('abort', abort)
          return true
        }
        const abort = () => {
          if (cleanup()) c.error(new DOMException('Stopped', 'AbortError'))
        }
        liveCalls.add(abort)
        signal.addEventListener('abort', abort, { once: true })
        const send = (data: unknown) =>
          c.enqueue(
            new TextEncoder().encode(
              'data: ' + (typeof data === 'string' ? data : JSON.stringify(data)) + '\n\n',
            ),
          )
        pending.push({
          body,
          signal,
          delta: (chunk) => send({ choices: [{ delta: chunk, finish_reason: null }] }),
          finish(answer) {
            assert(cleanup(), 'duplicate or canceled response')
            const text = typeof answer === 'string'
            const delta = text
              ? { content: answer }
              : {
                  tool_calls: Array.isArray(answer)
                    ? answer.map(task)
                    : [
                        {
                          index: 0,
                          type: 'function',
                          id: 'call_' + answer.name,
                          function: { name: answer.name, arguments: JSON.stringify(answer.args) },
                        },
                      ],
                }
            send({ choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }] })
            send({ choices: [], usage })
            send('[DONE]')
            c.close()
          },
        })
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const projectId =
    project &&
    (
      await api('project', {
        kind: 'repository',
        name: 'Agent runs',
        target: project,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
        allowEmpty: true,
      })
    ).id
  const chat: Conversation = await api('chat/send', {
    model: 'fortytwo/laser-blue',
    effort: 'medium',
    prompt: prompt ?? 'Use subagents to review independent requirements.',
    attachments: [],
    web: false,
    project: projectId,
    agentLimits,
    planMode,
  })
  const id = chat.id,
    turn = chat.turns.at(-1)!.id
  const live = (): Promise<ChatTurn> => api('chat/' + id + '/live')
  const finished = () =>
    until(async () => {
      const last = await live()
      return last.end ? last : undefined
    }, 'completed turn')
  stopTurn = async () => {
    if (store.readChat(id)?.turns.at(-1)?.end) return
    await api('chat/' + id + '/stop', { turn })
    await finished()
  }
  const next = (name?: string) =>
    until(() => {
      const index = name
        ? pending.findIndex((call) =>
            call.body.messages.some((m) => m.role === 'user' && m.content === instruction(name)),
          )
        : 0
      if (index >= 0) return pending.splice(index, 1)[0]
    }, name ?? 'another model request')
  const control = (run: AgentRun, action: string, text?: string, ok = true) =>
    api('chat/agent', { chat: id, turn, id: run.id, action, text }, ok)
  const named = async (description: string, status?: AgentRun['status']) =>
    until(
      async () => {
        const row = (await live()).agents?.find((a) => a.description === description)
        return row && (!status || row.status === status) ? row : undefined
      },
      description + ' ' + (status ?? 'agent'),
    )
  const events = async () => {
    const r = await real(origin + '/api/chat/' + id + '/stream', { headers })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') ?? '', /text\/event-stream/)
    const done = r.text()
    void done.catch(() => {}) // On early failure the server closes the stream during teardown.
    return { done }
  }
  const counts = () => ({ active, peak, requested })
  const reserved = () => Math.round((store.spending().reserved - initial.reserved) * 1e6) / 1e6
  function billed(last: ChatTurn, calls: number) {
    assert.equal(last.usage.calls, calls)
    assert.equal(last.usage.input, calls * usage.prompt_tokens)
    assert.equal(last.usage.cached, calls * usage.prompt_tokens_details.cached_tokens)
    assert.equal(last.usage.output, calls * usage.completion_tokens)
    assert.equal(last.usage.cost, (calls * unitCost) / 1e6)
    assert.equal(last.usage.hold, 0)
    const final = store.spending()
    assert.equal(Math.round((final.spent - initial.spent) * 1e6), calls * unitCost)
    assert.equal(final.reserved, initial.reserved)
  }
  return { id, api, live, finished, next, control, named, events, counts, billed, reserved, stopTurn }
}

test(
  'ordinary chat delegates in parallel, nests children, streams the tree, and persists exact usage',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t)
    const root = await h.next()
    assert(tools(root).includes('task'), 'the chat request should offer task')
    assert.equal(root.body.parallel_tool_calls, true)
    const stream = await h.events()
    root.finish(['mobile', 'schema'])
    const mobile = await h.next('mobile')
    const schema = await h.next('schema')
    assert.equal(h.counts().active, 2)
    assert(tools(mobile).includes('task'))
    for (const tool of [
      'read_file',
      'read_source',
      'grep_files',
      'diagnose_project',
      'webfetch',
      'run_shell',
      'propose_edits',
      'submit_draft',
      'combine_drafts',
    ]) {
      assert(!tools(mobile).includes(tool), 'chat with no project offered ' + tool)
    }
    mobile.finish(['android', 'ios'])
    const android = await h.next('android')
    const ios = await h.next('ios')
    assert.equal(h.counts().active, 3)
    assert(!tools(android).includes('task'), 'depth limit must also remove the tool from the model request')
    const parent = await h.named('mobile')
    assert.equal(parent.depth, 1)
    assert.equal(parent.parent, undefined)
    assert.equal(parent.prompt, instruction('mobile'))
    const current = await h.live()
    assert.equal(current.agents?.length, 4)
    assert(current.usage.hold > 0)
    assert.equal(current.usage.hold, h.reserved())
    for (const name of ['ios', 'android']) {
      const row = await h.named(name, 'running')
      assert.equal(row.parent, parent.id)
      assert.equal(row.depth, 2)
      assert.equal(row.end, undefined)
    }
    // Reject an invented deeper call even if the provider ignores the tool list.
    ios.finish(['unexpected'])
    const retry = await h.next('ios')
    assert.match(String(results(retry)[0]?.content), /not available|unavailable|depth|denied/i)
    retry.finish('iOS ready.')
    android.delta({ reasoning_content: 'hidden reasoning marker' })
    android.delta({ content: 'Android ' })
    await until(
      async () => (await h.named('android', 'running')).answer.startsWith('Android'),
      'partial answer',
    )
    android.finish('ready.')
    const collect = await h.next('mobile')
    assert.deepEqual(
      results(collect).map((m) => m.tool_call_id),
      ['call_android', 'call_ios'],
    )
    assert.match(String(results(collect)[0].content), /Android ready/)
    assert.match(String(results(collect)[1].content), /iOS ready/)
    schema.finish('Schema ready.')
    collect.finish('Mobile ready.')
    const final = await h.next()
    assert.deepEqual(
      results(final).map((m) => m.tool_call_id),
      ['call_mobile', 'call_schema'],
    )
    assert.match(String(results(final)[0].content), /Mobile ready/)
    assert.match(String(results(final)[1].content), /Schema ready/)
    final.finish('Everything reviewed.')
    const last = await h.finished()
    assert.equal(last.error, undefined)
    assert.equal(last.answer, 'Everything reviewed.')
    assert.equal(last.agents?.length, 4)
    assert.equal(new Set(last.agents!.map((a) => a.id)).size, 4)
    assert(last.agents!.every((a) => a.status === 'done' && a.end! >= a.start))
    assert.equal(last.agents!.find((a) => a.description === 'mobile')!.usage.calls, 2)
    assert.equal(
      last.agents!.reduce((sum, a) => sum + a.usage.calls, 0),
      6,
    )
    assert.equal(last.agents!.find((a) => a.description === 'android')!.usage.cost, unitCost / 1e6)
    h.billed(last, 8)
    const frames = await stream.done
    const snapshots: ChatTurn[] = frames
      .split('\n\n')
      .filter((frame) => frame.startsWith('event: update\ndata: '))
      .map((frame) => JSON.parse(frame.split('\ndata: ')[1]))
    assert(
      snapshots.some(
        (turn) => !turn.end && turn.agents?.some((a) => a.parent === parent.id && a.status === 'running'),
      ),
    )
    assert.deepEqual(snapshots.at(-1)?.agents, last.agents)
    const saved = store.readChat(h.id)?.turns.at(-1)
    assert.deepEqual(saved?.agents, last.agents)
    const history: Conversation = await h.api('chat/' + h.id)
    assert.deepEqual(history.turns.at(-1)?.agents, last.agents)
    for (const text of [frames, JSON.stringify(saved), JSON.stringify(history)]) {
      assert(!text.includes('hidden reasoning marker'))
      assert(!text.includes(process.env.FORTYTWO_API_KEY!))
    }
    await h.control(parent, 'resume', undefined, false)
  },
)

test(
  'the default concurrency and tree limits bound a single batch and still return ordered results',
  { timeout: 45000 },
  async (t) => {
    const h = await fixture(t, { prompt: 'Review these independent requirements.' })
    const names = Array.from({ length: 9 }, (_, i) => 'topic' + i)
    const root = await h.next()
    assert(tools(root).includes('task'), 'delegation should also be available without a keyword')
    root.finish(names)
    const first = await h.next()
    const second = await h.next()
    const third = await h.next()
    assert.equal(h.counts().active, 3)
    for (const child of [first, second, third])
      assert(!tools(child).includes('task'), 'full tree should hide delegation before dispatch')
    first.finish('Reviewed first.')
    second.finish('Reviewed second.')
    third.finish('Reviewed third.')
    for (let i = 3; i < 8; i++) {
      const queued = await h.next()
      assert(!tools(queued).includes('task'), 'queued agent should not see stale capacity')
      queued.finish('Review complete.')
    }
    const summary = await h.next()
    assert.deepEqual(
      results(summary).map((m) => m.tool_call_id),
      names.map((name) => 'call_' + name),
    )
    assert.match(String(results(summary)[8].content), /limit|maximum|budget|cap/i)
    summary.finish('Eight reviews completed.')
    const last = await h.finished()
    assert.equal(last.agents?.length, 8)
    assert.equal(last.error, undefined)
    assert.deepEqual(h.counts(), { active: 0, peak: 3, requested: 10 })
    h.billed(last, 10)
  },
)

test(
  'empty project permits delegation, pause and steering before the next child request',
  { timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(resolve('tests/fixtures', 'empty-agent-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const h = await fixture(t, { project: dir })
    const root = await h.next()
    assert(tools(root).includes('task'), 'an empty project should still offer task')
    root.finish(['layout'])
    const child = await h.next('layout')
    const agent = await h.named('layout', 'running')
    await h.control(agent, 'pause')
    await h.control(agent, 'steer', process.env.FORTYTWO_API_KEY, false)
    child.finish({ name: 'glob_files', args: { pattern: '*.md' } })
    await h.named('layout', 'paused')
    assert.equal(h.counts().requested, 2)
    await h.control(agent, 'steer', 'Also check keyboard navigation.')
    await h.control(agent, 'resume')
    const resumed = await h.next('layout')
    assert(
      resumed.body.messages.some(
        (m) => m.role === 'user' && String(m.content).includes('keyboard navigation'),
      ),
    )
    assert(!JSON.stringify(resumed.body).includes(process.env.FORTYTWO_API_KEY!))
    resumed.finish('Keyboard check complete.')
    ;(await h.next()).finish('Review complete.')
    const last = await h.finished()
    assert.equal(last.agents?.[0].status, 'done')
    assert.equal(last.agents[0].id, agent.id)
    h.billed(last, 4)
  },
)

test(
  'a failed child cannot expose a split provider credential to the parent, live stream or history',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const stream = await h.events()
    ;(await h.next()).finish(['review'])
    const child = await h.next('review')
    const key = process.env.FORTYTWO_API_KEY!
    child.delta({ content: 'Review started. ' + key.slice(0, 12) })
    await until(async () => (await h.named('review')).answer.includes('Review started.'), 'safe prefix')
    child.finish(key.slice(12))
    const summary = await h.next()
    assert.match(String(results(summary)[0]?.content), /credential|blocked/i)
    summary.finish('Review failed.')
    const last = await h.finished()
    assert.equal(last.agents?.[0].status, 'failed')
    h.billed(last, 3)
    for (const text of [
      JSON.stringify(summary.body),
      await stream.done,
      JSON.stringify(store.readChat(h.id)),
    ])
      assert(!text.includes(key.slice(0, 12)), 'even a partial credential must not leak')
  },
)

test(
  'a nested research agent inherits project specialist restrictions and cannot force a denied read',
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(resolve('tests/fixtures', 'restricted-agent-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await writeFile(resolve(dir, 'app.ts'), 'export const marker = "private fixture marker"')
    const permissions = ['read', 'webfetch'].map((action) => ({ action, resource: '*', effect: 'deny' }))
    await writeFile(
      resolve(dir, 'opencode.json'),
      JSON.stringify({ agents: { planner: { description: 'Plan only', mode: 'subagent', permissions } } }),
    )
    const h = await fixture(t, { project: dir })
    const root = await h.next()
    root.finish({
      name: 'task',
      args: { description: 'plan', prompt: instruction('plan'), agent: 'planner' },
    })
    const plan = await h.next('plan')
    assert.deepEqual(tools(plan), ['task'])
    plan.finish(['outline'])
    const nested = await h.next('outline')
    assert.deepEqual(tools(nested), [])
    nested.finish({ name: 'read_file', args: { path: 'app.ts' } })
    const retry = await h.next('outline')
    assert.match(String(results(retry)[0]?.content), /not available|denied/i)
    assert(!JSON.stringify(retry.body).includes('private fixture marker'))
    retry.finish('Outline prepared.')
    ;(await h.next('plan')).finish('Plan ready.')
    ;(await h.next()).finish('Ready.')
    const last = await h.finished()
    assert.equal(last.agents?.length, 2)
    assert(last.agents?.[1].activity.some((e) => e.tool === 'read_file' && e.problem && e.end))
    h.billed(last, 6)
  },
)

const original = 'export const first = 1\nexport const second = 2\n'
async function draftProject(t: TestContext) {
  const project = await mkdtemp(resolve('tests/fixtures', 'draft-agent-'))
  t.after(() => rm(project, { recursive: true, force: true }))
  const paths = ['one.ts', 'two.ts']
  for (const file of paths) await writeFile(resolve(project, file), original)
  const files = () => Promise.all(paths.map((file) => readFile(resolve(project, file), 'utf8')))
  return { project, files, prompt: 'Use subagents to draft both constant changes in the project.' }
}

async function draftPair(t: TestContext, collision: boolean) {
  const { project, files, prompt } = await draftProject(t)
  const h = await fixture(t, { project, prompt })
  const root = await h.next()
  assert(tools(root).includes('task'), 'expected task in an editable project')
  assert.equal(tools(root).includes('combine_drafts'), false)
  root.finish([
    { description: 'first', mode: 'draft' },
    { description: 'second', mode: 'draft' },
  ])
  const first = await h.next('first')
  const second = await h.next('second')
  assert.equal(h.counts().active, 2)
  for (const worker of [first, second]) {
    assert(tools(worker).includes('submit_draft'), 'coding worker must receive submit_draft')
    for (const tool of ['run_shell', 'propose_edits', 'combine_drafts', 'delete_path'])
      assert.equal(tools(worker).includes(tool), false, 'unexpected child tool ' + tool)
  }
  const target = collision ? 'one.ts' : 'two.ts'
  first.finish({
    name: 'submit_draft',
    args: { edits: [{ file: 'one.ts', before: 'first = 1', after: 'first = 10' }] },
  })
  second.finish({
    name: 'submit_draft',
    args: { edits: [{ file: target, before: 'second = 2', after: 'second = 20' }] },
  })
  for (const name of ['first', 'second']) {
    const preview = await h.next(name)
    assert.match(String(results(preview)[0]?.content), /one\.ts|two\.ts/)
    preview.finish('Draft ready for review.')
  }
  const parent = await h.next()
  assert(tools(parent).includes('combine_drafts'), 'parent should be able to select suggested changes')
  const proposals = results(parent).map((m) => JSON.parse(String(m.content)).drafts)
  assert.deepEqual(
    proposals.map((drafts) => drafts.map((d: { paths: string[] }) => d.paths)),
    [[['one.ts']], [[target]]],
  )
  const ids = proposals.map((drafts) => drafts[0].id)
  assert.equal(new Set(ids).size, 2)
  assert.deepEqual(await files(), [original, original])
  assert.equal((await h.live()).patch, undefined)
  parent.finish({ name: 'combine_drafts', args: { ids } })
  return { h, files }
}

test(
  'parallel coding agents produce one reviewable draft and only approval writes files',
  { timeout: 45000 },
  async (t) => {
    const { h, files } = await draftPair(t, false)
    const summary = await h.next()
    const live = await h.live()
    assert.equal(live.patch?.state, 'pending', String(results(summary).at(-1)?.content))
    assert.deepEqual([...live.patch.paths].sort(), ['one.ts', 'two.ts'])
    assert.match(live.patch.diff, /first = 10/)
    assert.match(live.patch.diff, /second = 20/)
    assert.equal(live.patch.files, undefined)
    assert.equal(live.patch.root, undefined)
    const review = (action: 'apply' | 'undo', ok = true) =>
      h.api('chat/' + h.id + '/review', { turn: live.id, action }, ok)
    await review('apply', false)
    summary.finish('Ready for your review.')
    const last = await h.finished()
    assert.equal(last.error, undefined)
    assert.deepEqual(await files(), [original, original])
    await review('apply')
    assert.deepEqual(await files(), [original.replace('1', '10'), original.replace('2', '20')])
    await review('undo')
    assert.deepEqual(await files(), [original, original])
    h.billed(last, 7)
  },
)

test(
  'two drafts for different edits to the same file cannot be combined silently',
  { timeout: 45000 },
  async (t) => {
    const { h, files } = await draftPair(t, true)
    const retry = await h.next()
    assert.match(
      String(results(retry).at(-1)?.content),
      /conflict|same file|overlap|collision|more than one/i,
    )
    retry.finish('Two proposals need a decision.')
    const last = await h.finished()
    assert.equal(last.patch, undefined)
    assert.deepEqual(await files(), [original, original])
    h.billed(last, 7)
  },
)

for (const planMode of [true, false]) {
  test(
    (planMode ? 'plan mode' : 'a denied edit permission') + ' blocks forced draft delegation',
    { timeout: 30000 },
    async (t) => {
      const { project, files, prompt } = await draftProject(t)
      const permissions = [{ action: 'edit', resource: '*', effect: 'deny' }]
      await writeFile(
        resolve(project, 'opencode.json'),
        JSON.stringify({ agents: { analyst: { description: 'Plan only', mode: 'subagent', permissions } } }),
      )
      const h = await fixture(t, { project, prompt, planMode })
      const root = await h.next()
      assert(tools(root).includes('task'), 'research should remain available')
      root.finish([{ description: 'forbidden', mode: 'draft', agent: planMode ? undefined : 'analyst' }])
      const summary = await h.next()
      assert.match(
        JSON.parse(String(results(summary)[0]?.content)).error,
        /drafting is unavailable|denied|disabled/i,
      )
      assert(!tools(summary).includes('combine_drafts'))
      summary.finish('No edits.')
      const last = await h.finished()
      assert.equal(last.patch, undefined)
      assert.equal(last.agents?.length ?? 0, 0)
      assert.deepEqual(await files(), [original, original])
      h.billed(last, 2)
    },
  )
}

test(
  'offline sync can be delegated while stay offline blocks hosted requests',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, { prompt: 'Ask a subagent to review offline sync requirements.' })
    const root = await h.next()
    assert(tools(root).includes('task'), 'a feature name should not disable delegation')
    root.finish(['offline-to-online data sync'])
    const child = await h.next('offline-to-online data sync')
    const run = await h.named('offline-to-online data sync')
    await h.control(run, 'steer', 'Stay offline.', false)
    child.finish('Review complete.')
    const summary = await h.next()
    assert.match(String(results(summary)[0]?.content), /Review complete/)
    summary.finish('Ready.')
    const last = await h.finished()
    assert.equal(last.agents?.[0].status, 'done')
    const blocked = await h.api(
      'chat/send',
      {
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        prompt: 'Stay offline. Use a subagent to review offline sync.',
        attachments: [],
        web: false,
      },
      false,
    )
    assert.match(blocked.error, /local model|private request|offline/i)
    assert.equal(h.counts().requested, 3)
    h.billed(last, 3)
  },
)

test(
  'disabling delegation removes task and rejects unrequested provider attempts',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, { agentLimits: { depth: 0, total: 1, parallel: 1 } })
    const root = await h.next()
    assert.equal(tools(root).includes('task'), false)
    assert.match(String(root.body.messages[0].content), /subagents are disabled/i)
    root.finish(['unauthorized'])
    const summary = await h.next()
    assert.match(String(results(summary)[0]?.content), /not available|denied/i)
    summary.finish('Delegation is disabled.')
    const last = await h.finished()
    assert.equal(last.agents?.length ?? 0, 0)
    h.billed(last, 2)
  },
)

test(
  'a queued agent includes steering on its first request and respects turn-specific limits',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, { agentLimits: { depth: 1, total: 2, parallel: 1 } })
    ;(await h.next()).finish(['layout', 'contrast'])
    const first = await h.next('layout')
    const queued = await h.named('contrast', 'queued')
    await h.control(queued, 'steer', 'Check the print theme too.')
    assert.equal(h.counts().active, 1)
    assert.equal(tools(first).includes('task'), false)
    first.finish('Layout reviewed.')
    const second = await h.next('contrast')
    assert.equal(
      second.body.messages.some((m) => m.role === 'user' && String(m.content).includes('print theme')),
      true,
      'steering must reach a worker before it starts spending',
    )
    second.finish('Print review complete.')
    const summary = await h.next()
    assert.equal(tools(summary).includes('task'), false)
    summary.finish('Both reviewed.')
    const last = await h.finished()
    assert.equal(h.counts().peak, 1)
    h.billed(last, 4)
  },
)

test(
  'steering the main turn wakes a paused worker and delivers the update to the parent',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).finish(['original'])
    const child = await h.next('original')
    await h.control(await h.named('original'), 'pause')
    child.finish('Initial answer.')
    await h.named('original', 'paused')
    const text = 'Change the scope to only the billing page.'
    await h.api('chat/' + h.id + '/steer', { turn: (await h.live()).id, text })
    const resumed = await h.next()
    assert.equal(results(resumed)[0]?.tool_call_id, 'call_original')
    assert(resumed.body.messages.some((m) => m.role === 'user' && String(m.content).includes(text)))
    resumed.finish('Updated review complete.')
    const last = await h.finished()
    assert.equal(last.error, undefined)
    assert(last.steering?.[0].picked)
    assert(last.agents?.[0].end)
    assert.match(last.agents[0].error ?? '', /updated|stop/i)
    assert.equal(last.agents[0].usage.calls, 1)
    h.billed(last, 3)
  },
)

test(
  'parallel requests share the available turn budget and queue until another hold settles',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const root = await h.next()
    store.configure({ ...store.settings(), perRun: 0.3 })
    root.finish(['mobile', 'schema'])
    const mobile = await h.next('mobile')
    await h.named('schema', 'queued')
    assert.equal(h.counts().active, 1)
    assert(h.reserved() > 0 && h.reserved() < 0.3, 'child hold exceeds the available turn budget')
    mobile.finish('Mobile review complete.')
    ;(await h.next('schema')).finish('Schema review complete.')
    ;(await h.next()).finish('Both reviewed.')
    const last = await h.finished()
    assert.equal(h.counts().peak, 1)
    h.billed(last, 4)
  },
)

test(
  'a reduced spending limit prevents child dispatch and settles the completed parent request',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    const root = await h.next()
    store.configure({ ...store.settings(), perRun: 0 })
    root.finish(['mobile', 'schema'])
    const last = await h.finished()
    assert.equal(h.counts().requested, 1)
    assert.match(JSON.stringify(last), /budget|spending limit|request hold/i)
    h.billed(last, 1)
  },
)

test(
  'stopping the whole turn wakes paused and queued workers without starting another request',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t, { agentLimits: { depth: 2, total: 3, parallel: 1 } })
    ;(await h.next()).finish(['active', 'paused', 'queued'])
    const active = await h.next('active')
    await h.control(await h.named('paused', 'queued'), 'pause')
    await h.named('paused', 'paused')
    await h.named('queued', 'queued')
    await h.stopTurn()
    const last = await h.finished()
    assert.equal(last.status, 'Stopped')
    assert(active.signal.aborted)
    assert.deepEqual(h.counts(), { active: 0, peak: 1, requested: 2 })
    assert(last.agents?.every((a) => a.end && a.status === 'stopped'))
    assert.deepEqual(
      last.agents?.map((a) => a.usage.calls),
      [1, 0, 0],
    )
    assert.equal(h.reserved(), last.usage.hold)
    assert.equal(last.usage.cost, unitCost / 1e6)
  },
)

test(
  'stopping a branch cancels its descendants, keeps the sibling and rejects stale controls',
  { timeout: 30000 },
  async (t) => {
    const h = await fixture(t)
    ;(await h.next()).finish(['mobile', 'schema'])
    const mobile = await h.next('mobile')
    const schema = await h.next('schema')
    mobile.finish(['ios'])
    const ios = await h.next('ios')
    const run = await h.named('mobile')
    await h.control(run, 'pause')
    await h.control(run, 'resume')
    await h.named('mobile', 'waiting')
    await h.control(run, 'stop')
    await h.named('mobile', 'stopped')
    await h.named('ios', 'stopped')
    assert(ios.signal.aborted)
    assert(!schema.signal.aborted)
    await h.control(run, 'steer', 'Do not resume completed work.', false)
    schema.finish('Sibling completed.')
    const summary = await h.next()
    assert.match(String(results(summary)[0].content), /stop|cancel|abort/i)
    assert.match(String(results(summary)[1].content), /Sibling completed/)
    summary.finish('One branch stopped.')
    const last = await h.finished()
    assert.equal(last.error, undefined)
    assert.equal(last.agents?.find((a) => a.description === 'schema')?.status, 'done')
    assert(last.agents?.every((a) => a.end))
    assert(
      last.usage.hold > 0,
      'a cancelled request without known usage must retain its hold after synthesis',
    )
    assert.equal(h.reserved(), last.usage.hold)
    assert.equal(last.usage.cost, (4 * unitCost) / 1e6)
  },
)
