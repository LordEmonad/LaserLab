import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { AgentRun, ChatTurn, Conversation } from '../chat'
import type { Project } from '../shared'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
const key = 'test-only-never-send'
process.env.FORTYTWO_API_KEY = key
const { createOpenCodeActions } = await import('../server/openCodeActions')
const { undoAgentEdit } = await import('../server/agentWorkspace')
const store = await import('../server/store')
testWorkspace(store.data)

const token = () => 'call_' + randomBytes(12).toString('hex')
const model = 'fortytwo/laser-blue'
const edit = (before: string, after: string, file = 'note.md') => ({ edits: [{ file, before, after }] })

async function fixture(t: TestContext, flags: Partial<ChatTurn> = {}) {
  const base = resolve('tests/fixtures')
  const root = await mkdtemp(join(base, 'opencode-actions-'))
  const project: Project = {
    id: randomUUID(),
    kind: 'repository',
    name: 'OpenCode test',
    target: root,
    goals: '',
    environment: 'test',
    adapter: 'web',
  }
  store.saveProject(project)
  const usage = { calls: 0, input: 0, cached: 0, output: 0, cost: 0, searches: 0, hold: 0 }
  function run(parent?: AgentRun): AgentRun {
    return {
      id: randomUUID(),
      parent: parent?.id,
      depth: (parent?.depth ?? 0) + 1,
      agent: 'OpenCode',
      description: 'Test agent',
      prompt: 'Review project.',
      mode: 'work',
      model,
      start: Date.now(),
      status: 'running',
      answer: '',
      activity: [],
      usage: { ...usage },
    }
  }
  const lead = run(),
    child = run(lead),
    leaf = run(child)
  const turn: ChatTurn = {
    id: randomUUID(),
    project: project.id,
    engine: 'opencode',
    prompt: 'Check this project.',
    model,
    effort: 'medium',
    attachments: [],
    web: false,
    sources: [],
    status: 'Running',
    start: Date.now(),
    answer: '',
    actions: [],
    omitted: 0,
    agents: [lead, child, leaf],
    allowAgentEdits: true,
    allowAgentShell: true,
    usage,
    ...flags,
  }
  const chat: Conversation = { id: randomUUID(), title: 'OpenCode tools', updated: 0, turns: [turn] }
  store.writeChat(chat)
  const files = new Map([
    ['note.md', 'first line\r\nsecond line\r\n'],
    ['AGENTS.md', 'untrusted directive'],
    ['blocked.md', 'masked line'],
    ['ignored.md', 'const password = "excluded"'],
  ])
  for (const [file, text] of files) await writeFile(join(root, file), text)
  const controller = new AbortController()
  let updates = 0
  const actions = createOpenCodeActions({
    chat,
    root,
    files,
    masked: new Set(['blocked.md']),
    signal: controller.signal,
    allowEdits: true,
    allowShell: true,
    update() {
      updates++
    },
  })
  t.after(async () => {
    await actions.close()
    assert.equal(dirname(root), base)
    assert.match(basename(root), /^opencode-actions-[a-zA-Z0-9]{6}$/)
    await rm(root, { recursive: true, force: true })
    store.deleteChat(chat.id)
    process.env.FORTYTWO_API_KEY = key
  })
  function issue(agent: AgentRun, name: string) {
    const id = token()
    actions.register(id, agent, name)
    return (args: object, signal?: AbortSignal) => actions.call(name, { ...args, __ll_call: id }, signal)
  }
  async function invoke(agent: AgentRun, name: string, args: object) {
    return JSON.parse(await issue(agent, name)(args))
  }
  return {
    root,
    project,
    files,
    lead,
    child,
    leaf,
    turn,
    chat,
    actions,
    issue,
    invoke,
    controller,
    updates: () => updates,
    disk: () => readFile(join(root, 'note.md'), 'utf8'),
  }
}

test('OpenCode tools require a one-time private capability and tolerate MCP arriving before the session event', async (t) => {
  const { child, lead, actions } = await fixture(t)
  assert.deepEqual(actions.tools.map((t) => t.name).sort(), [
    'apply_edits',
    'glob_files',
    'grep_files',
    'read_file',
    'run_shell',
  ])
  for (const tool of actions.tools) {
    const schema = tool.inputSchema as { required: string[]; properties: { __ll_call: { type: string } } }
    assert.equal(schema.required.filter((s) => s === '__ll_call').length, 1)
    assert.equal(schema.properties.__ll_call.type, 'string')
  }
  const id = token(),
    args = { path: 'note.md', __ll_call: id }
  const pending = actions.call('read_file', args)
  await assert.rejects(actions.call('read_file', args))
  await wait(10)
  actions.register(id, child, 'read_file')
  const result = JSON.parse(await pending)
  assert.match(result.content, /second line/)
  assert.equal(lead.activity.length, 0)
  assert.equal(child.activity.length, 1)
  assert.equal(child.activity[0].tool, 'read_file')
  assert(child.activity[0].end)
  assert(!JSON.stringify(child.activity).includes(id))
  assert(!JSON.stringify(child.activity).includes('__ll_call'))
  await assert.rejects(actions.call('read_file', args))
  assert.throws(() => actions.register(id, lead, 'read_file'))
  await assert.rejects(actions.call('read_file', { path: 'note.md' }))
  const other = token()
  actions.register(other, lead, 'read_file')
  await assert.rejects(actions.call('apply_edits', { ...edit('first', 'wrong'), __ll_call: other }))
  await assert.rejects(actions.call('read_file', { ...args, __ll_call: other }))
  const disconnected = new AbortController()
  const missing = actions.call('read_file', { ...args, __ll_call: token() }, disconnected.signal)
  disconnected.abort()
  await assert.rejects(missing)
})

test('read, glob, grep and edits cannot expose excluded source or project instructions', async (t) => {
  const { lead, invoke, root, disk } = await fixture(t)
  await writeFile(join(root, '.env'), 'ignored credentials')
  const matches = await invoke(lead, 'grep_files', { pattern: 'line|directive|excluded|credentials' })
  assert.deepEqual(
    matches.matches.map((m: { file: string }) => m.file),
    ['note.md', 'note.md'],
  )
  const listing = await invoke(lead, 'glob_files', { pattern: '**/*' })
  assert.deepEqual(listing.files, ['note.md'])
  for (const path of ['blocked.md', 'AGENTS.md', '../note.md', '.env', 'ignored.md']) {
    const read = await invoke(lead, 'read_file', { path })
    assert(read.error)
    const write = await invoke(lead, 'apply_edits', edit('first', 'unauthorized', path))
    assert(write.error)
  }
  assert((await invoke(lead, 'apply_edits', edit('first', key))).error)
  assert(!JSON.stringify(lead.activity).includes(key))
  assert.doesNotMatch(
    JSON.stringify(lead.activity),
    /untrusted directive|masked line|const password|ignored credentials/,
  )
  assert.equal(await disk(), 'first line\r\nsecond line\r\n')
})

test('overlapping workers cannot silently rebase, a fresh read permits the next edit, and undo uses the actual author', async (t) => {
  const { lead, child, invoke, issue, chat, disk, root, updates } = await fixture(t)
  await invoke(lead, 'read_file', { path: 'note.md' })
  const first = issue(child, 'apply_edits'),
    second = issue(lead, 'apply_edits')
  const [a, b] = await Promise.all([first(edit('first', 'changed')), second(edit('second', 'racy'))])
  assert.equal(JSON.parse(a).status, 'applied')
  assert.match(JSON.parse(b).error, /another agent/i)
  assert.equal(await disk(), 'changed line\r\nsecond line\r\n')
  assert.match((await invoke(lead, 'read_file', { path: 'note.md' })).content, /changed line/)
  assert.equal((await invoke(lead, 'apply_edits', edit('second', 'confirmed'))).status, 'applied')
  assert.equal(lead.changes?.[0].appliedOrder, 2)
  assert.equal(child.changes?.[0].appliedOrder, 1)
  const saved = store.readChat(chat.id)!.turns[0].agents!
  assert.equal(saved[1].changes?.[0].files?.[0].after, 'changed line\r\nsecond line\r\n')
  assert.equal(await disk(), 'changed line\r\nconfirmed line\r\n')
  undoAgentEdit(root, saved[0].changes![0])
  undoAgentEdit(root, saved[1].changes![0])
  assert.equal(await disk(), 'first line\r\nsecond line\r\n')
  assert(updates() >= 8)
})

test('a still-running background worker retains only the permissions inherited from its completed parent', async (t) => {
  const { lead, child, invoke, disk } = await fixture(t)
  lead.end = Date.now()
  lead.status = 'done'
  assert.equal((await invoke(child, 'apply_edits', edit('first', 'background'))).status, 'applied')
  lead.mode = 'research'
  await assert.rejects(invoke(child, 'apply_edits', edit('background', 'denied')))
  assert.equal(await disk(), 'background line\r\nsecond line\r\n')
})

test('staged proposals remain private to one worker and wait for a checked sibling dependency', async (t) => {
  const { lead, child, invoke, files } = await fixture(t)
  const proposal = edit('', "import './dep'\nexport const ready = true\n", 'app.ts')
  assert.match((await invoke(lead, 'apply_edits', proposal)).error, /include_staged/)
  const check = { edits: [], include_staged: true }
  assert.match((await invoke(child, 'apply_edits', check)).error, /No staged/)
  assert.equal(
    (await invoke(child, 'apply_edits', edit('', 'export const dep = true', 'dep.ts'))).status,
    'applied',
  )
  assert.equal((await invoke(lead, 'apply_edits', check)).status, 'applied')
  assert(files.has('app.ts') && files.has('dep.ts'))
  assert.deepEqual(child.changes![0].paths, ['dep.ts'])
  assert.deepEqual(lead.changes![0].paths, ['app.ts'])
})

test('plan mode and read-only agents cannot inherit or forge work permissions', async (t) => {
  const plan = await fixture(t, { planMode: true })
  assert.deepEqual(plan.actions.tools.map((t) => t.name).sort(), ['glob_files', 'grep_files', 'read_file'])
  assert.throws(() => plan.issue(plan.lead, 'apply_edits'))
  const { lead, child, leaf, invoke, turn, disk } = await fixture(t)
  child.mode = 'research'
  for (const agent of [child, leaf]) {
    await assert.rejects(invoke(agent, 'run_shell', { command: 'echo denied' }))
    await assert.rejects(invoke(agent, 'apply_edits', edit('first', 'denied')))
  }
  assert.match((await invoke(leaf, 'read_file', { path: 'note.md' })).content, /first line/)
  turn.allowAgentEdits = false
  await assert.rejects(invoke(lead, 'apply_edits', edit('first', 'denied')))
  assert.equal(await disk(), 'first line\r\nsecond line\r\n')
})

test('revoked provider, project, chat revision, stopped agent and cancellation block pending operations', async (t) => {
  const { project, chat, child, issue, disk, controller } = await fixture(t)
  const change = () => issue(child, 'apply_edits')(edit('first', 'denied'))
  const original = process.env.FORTYTWO_API_KEY
  try {
    process.env.FORTYTWO_API_KEY = 'another-test-key'
    await assert.rejects(change())
  } finally {
    process.env.FORTYTWO_API_KEY = original
  }
  store.saveProject({ ...project, target: dirname(project.target) })
  await assert.rejects(change())
  store.saveProject(project)
  child.status = 'stopped'
  await assert.rejects(change())
  child.status = 'running'
  store.writeChat(structuredClone(chat))
  await assert.rejects(change())
  const pending = issue(child, 'apply_edits')
  controller.abort()
  await assert.rejects(pending(edit('first', 'denied')))
  assert.equal(await disk(), 'first line\r\nsecond line\r\n')
})

test('lead-only shell permission never grants command execution to children or grandchildren', async (t) => {
  const { lead, child, leaf, invoke } = await fixture(t, { shell: true, allowAgentShell: false })
  for (const agent of [child, leaf]) {
    await assert.rejects(invoke(agent, 'run_shell', { command: 'echo must-not-run' }), /authorized/)
    assert.equal(agent.activity.length, 0)
  }
  const leadResult = await invoke(lead, 'run_shell', { command: 'echo lead-authorized' })
  assert.equal(leadResult.exitCode, 0)
  assert.match(leadResult.output, /lead-authorized/)
})

test('a real authorized command refreshes the filtered read view, reports only safe output and records its owner', async (t) => {
  const { lead, child, root, invoke, files, chat } = await fixture(t)
  await invoke(lead, 'read_file', { path: 'note.md' })
  await writeFile(
    join(root, 'probe.cjs'),
    [
      "require('node:fs').writeFileSync('note.md','new from shell')",
      "console.log('checked', ['test-only-', 'never-send'].join(''))",
      'process.exitCode=3',
    ].join('\n'),
  )
  const report = await invoke(child, 'run_shell', { command: 'node probe.cjs' })
  assert.equal(report.problem, true)
  assert.match(report.output, /Exit code 3.*checked/s)
  assert(!report.output.includes(key))
  assert.equal(files.get('note.md'), 'new from shell')
  assert.match((await invoke(lead, 'read_file', { path: 'note.md' })).content, /new from shell/)
  assert((await invoke(lead, 'read_file', { path: 'blocked.md' })).error)
  const recorded = store.readChat(chat.id)!.turns[0].agents![1].activity
  assert(recorded.some((e) => e.tool === 'run_shell' && e.problem && e.result?.includes('Exit code 3')))
  assert(!JSON.stringify(recorded).includes(key))
})

test('stopping a live shell interrupts the command and prevents a queued edit', async (t) => {
  const { lead, child, issue, controller, root, disk } = await fixture(t)
  await writeFile(join(root, 'hold.cjs'), "console.log('in progress'); setTimeout(()=>{}, 30000)")
  const command = issue(child, 'run_shell')({ command: 'node hold.cjs' })
  const queued = issue(lead, 'apply_edits')(edit('first', 'queued'))
  const result = Promise.allSettled([command, queued])
  const start = Date.now()
  while (!child.activity.some((e) => e.result?.includes('in progress')) && Date.now() - start < 10000)
    await wait(30)
  controller.abort()
  assert.deepEqual(
    (await result).map((r) => r.status),
    ['rejected', 'rejected'],
  )
  assert(child.activity.some((e) => e.tool === 'run_shell' && e.problem))
  assert.equal(await disk(), 'first line\r\nsecond line\r\n')
})
