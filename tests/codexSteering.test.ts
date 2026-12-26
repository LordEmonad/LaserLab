import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { rmSync } from 'node:fs'
import { register } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'
import { createCodexProvider } from '../server/codexProvider'
import { testWorkspace } from './testWorkspace'

type Update = NonNullable<ChatTurn['steering']>[number]
type WireUpdate = {
  id: number
  params: { threadId: string; expectedTurnId: string; clientUserMessageId: string; input: { text: string }[] }
}

class CliTurn {
  readonly updates: WireUpdate[] = []
  text = ''
  interrupted = false
  constructor(private write: (data: object) => void) {}
  accept(index = 0) {
    this.write({ id: this.updates[index].id, result: { turnId: 'turn' } })
  }
  echo(index = 0) {
    this.write({
      method: 'item/completed',
      params: {
        threadId: 'thread',
        turnId: 'turn',
        item: {
          type: 'userMessage',
          clientId: this.updates[index].params.clientUserMessageId,
        },
      },
    })
  }
  reject() {
    this.write({ id: this.updates[0].id, error: { code: -32600, message: 'SENSITIVE' } })
  }
  finish(text = 'Final answer') {
    this.write({
      method: 'item/completed',
      params: {
        threadId: 'thread',
        turnId: 'turn',
        item: {
          type: 'agentMessage',
          text,
          phase: 'final_answer',
        },
      },
    })
    this.write({
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } },
    })
  }
}

const calls: CliTurn[] = []
type Launch = Parameters<typeof createCodexProvider>[0]
// Use the real provider, including its turn/steer acknowledgements, on fake pipes.
export const { codexChat } = createCodexProvider((cwd, args) => {
  const stdin = new PassThrough(),
    stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, exitCode: 0, kill: () => false })
  const write = (frame: object) => stdout.write(JSON.stringify(frame) + '\n')
  const turn = new CliTurn(write)
  const features = Object.fromEntries(
    args
      .filter((s) => s.startsWith('features.'))
      .map((s) => [s.slice(9, s.indexOf('=')), s.endsWith('true')]),
  )
  const results: Record<string, object> = {
    initialize: { userAgent: 'laserlab/0.177.3' },
    'account/read': { account: { type: 'chatgpt' } },
    'config/read': {
      config: {
        features,
        model_provider: 'openai',
        openai_base_url: 'https://chatgpt.com/backend-api/codex',
        chatgpt_base_url: 'https://chatgpt.com/backend-api',
        approval_policy: 'never',
        sandbox_mode: 'read-only',
        web_search: 'disabled',
        notify: [],
        project_doc_max_bytes: 0,
      },
    },
    'thread/start': {
      thread: { id: 'thread', ephemeral: true },
      cwd,
      modelProvider: 'openai',
      approvalPolicy: 'never',
      sandbox: { type: 'readOnly', networkAccess: false },
      runtimeWorkspaceRoots: [],
      instructionSources: [],
    },
    'mcpServerStatus/list': { data: [] },
    'turn/start': { turn: { id: 'turn' } },
  }
  stdin.on('data', (chunk) => {
    const request = JSON.parse(chunk.toString())
    const { id, method, params } = request
    if (method === 'initialized') return
    if (method === 'turn/interrupt') {
      turn.interrupted = true
      return
    }
    if (method === 'turn/steer') {
      turn.updates.push(request)
      return
    }
    assert.ok(method in results)
    if (method === 'turn/start') {
      turn.text = params.input[0].text
      calls.push(turn)
    }
    write({ id, result: results[method] })
  })
  stdin.on('finish', () => {
    stdout.end()
    child.emit('close')
  })
  return child as unknown as ReturnType<Launch>
})

test('authenticated chat steering through the isolated Codex adapter', { timeout: 60000 }, async (suite) => {
  process.env.LASERLAB_TEST = '1'
  for (const key of [
    'FORTYTWO_API_KEY',
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'ANTHROPIC_API_KEY',
    'IMGN_API_KEY',
    'IMGN_API_SECRET',
  ])
    delete process.env[key]
  // Node 22.14 lacks stable module mocks. Redirect just model.ts's provider import
  // to this file's test transport in this test process. Native CLI stays disabled.
  const loader = `
    let fixture
    export function initialize(url) { fixture = url }
    export async function resolve(name, context, next) {
      if (name === './codexProvider' && context.parentURL?.endsWith('/server/model.ts'))
        return {shortCircuit: true, url: fixture}
      return next(name, context)
    }
  `
  register('data:text/javascript,' + encodeURIComponent(loader), { data: import.meta.url })
  const send = globalThis.fetch
  suite.mock.method(globalThis, 'fetch', async () => {
    throw Error('Unexpected network request')
  })
  const { createApp, pass } = await import('../server/app')
  const { chatWorkers } = await import('../server/chat')
  const store = await import('../server/store')
  const workspace = testWorkspace(store.data)
  const app = createApp().listen(0, '127.0.0.1')
  suite.after(async () => {
    app.closeAllConnections()
    app.close()
    for (const worker of chatWorkers.values()) worker.controller.abort()
    for (let i = 0; chatWorkers.size && i < 100; i++) await delay(10)
    store.close()
    rmSync(workspace, { recursive: true, force: true, maxRetries: 4 })
  })
  await once(app, 'listening')
  const address = app.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const headers = { origin, 'content-type': 'application/json' }
  const login = await send(origin + '/session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: pass() }),
  })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  async function api<T = unknown>(path: string, body?: object, status = 200): Promise<T> {
    const response = await send(origin + '/api/' + path, {
      headers: { ...headers, cookie },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    const value = await response.json()
    assert.equal(response.status, status, JSON.stringify(value))
    return value
  }
  await api('providers', { kind: 'codex', action: 'save', enabled: true })
  async function waitFor(id: string, ready: (t: ChatTurn) => boolean) {
    for (let i = 0; i < 200; i++) {
      const turn = await api<ChatTurn>('chat/' + id + '/live')
      if (ready(turn)) return turn
      if (turn.end) assert.fail(turn.error ?? 'Unexpected completed turn')
      await delay(20)
    }
    throw Error('Timed out waiting for fixture state')
  }
  async function start(previous?: { id: string; turn: string }) {
    const offset = calls.length
    const chat = await api<Conversation>('chat/send', {
      prompt: 'Write a short heading',
      model: 'codex/chatgpt',
      web: false,
      attachments: [],
      effort: 'medium',
      ...(previous ? { id: previous.id, parent: previous.turn } : {}),
    })
    const id = chat.id,
      turn = chat.turns.at(-1)!.id
    await waitFor(id, (t) => !!t.liveSteer)
    const cli = calls[offset]
    assert.ok(cli)
    const request = (text: string, status = 200) =>
      api<Update>('chat/' + id + '/steer', { turn, text }, status)
    const wait = (ready: (t: ChatTurn) => boolean) => waitFor(id, ready)
    const finish = () => wait((t) => !!t.end)
    return { id, turn, cli, offset, request, wait, finish }
  }

  await suite.test(
    'an acknowledgement plus duplicate echo delivers once and survives reopen and follow-up',
    async () => {
      const task = await start()
      const text = 'Use vivid cobalt lettering'
      const update = await task.request(text)
      assert.equal(update.sending, true)
      assert.deepEqual(
        task.cli.updates.map((r) => r.params),
        [
          {
            threadId: 'thread',
            expectedTurnId: 'turn',
            clientUserMessageId: update.id,
            input: [{ type: 'text', text, text_elements: [] }],
          },
        ],
      )
      await api('chat/' + task.id + '/withdraw', { turn: task.turn, instruction: update.id }, 400)
      task.cli.accept()
      task.cli.echo()
      task.cli.accept()
      const live = await task.wait((t) => !!t.steering?.[0]?.picked)
      assert.equal(live.steering?.[0].live, true)
      assert.equal(live.steering?.[0].call, 1)
      assert.equal(live.steering?.[0].sending, undefined)
      task.cli.finish()
      const end = await task.finish()
      assert.equal(end.liveSteer, false)
      assert.equal(end.usage.calls, 1)
      assert.equal(end.activity?.filter((a) => a.label === 'Live instruction accepted').length, 1)
      assert.deepEqual(store.readChat(task.id)?.turns[0].steering, end.steering)
      const next = await start(task)
      assert.equal(next.cli.text.split(text).length, 2)
      assert.equal(next.cli.updates.length, 0)
      next.cli.finish()
      await next.finish()
    },
  )

  await suite.test('rejected live input is queued for exactly one next request', async () => {
    const task = await start()
    const text = 'Keep the ocean panel'
    const update = await task.request(text)
    task.cli.reject()
    const queued = await task.wait((t) => !!t.steering?.length && !t.steering[0].sending)
    assert.equal(queued.steering?.[0].picked, undefined)
    assert.equal(queued.steering?.[0].call, undefined)
    assert.equal(queued.liveSteer, false)
    task.cli.finish('Superseded')
    await task.wait(() => calls.length === task.offset + 2)
    const next = calls[task.offset + 1]
    assert.equal(next.text.split(text).length, 2)
    assert.equal(next.updates.length, 0)
    next.finish('Revised answer')
    const end = await task.finish()
    assert.equal(end.answer, 'Revised answer')
    assert.equal(end.usage.calls, 2)
    assert.equal(end.steering?.[0].id, update.id)
    assert.equal(end.steering?.[0].call, 2)
    assert.ok(end.steering?.[0].picked)
    assert.ok(!end.steering?.[0].live)
    assert.doesNotMatch(JSON.stringify(end), /SENSITIVE/)
  })

  await suite.test(
    'an unconfirmed live instruction stays visible and is never silently replayed',
    async () => {
      const task = await start()
      const text = 'Remove the indigo button'
      const update = await task.request(text)
      task.cli.finish()
      const end = await task.finish()
      assert.equal(end.usage.calls, 1)
      assert.equal(end.steering?.[0].id, update.id)
      assert.equal(end.steering?.[0].text, text)
      assert.equal(end.steering?.[0].uncertain, true)
      assert.ok(!end.steering?.[0].sending && !end.steering?.[0].picked)
      assert.equal(end.activity?.filter((a) => a.label === 'Delivery unconfirmed').length, 1)
      assert.deepEqual(store.readChat(task.id)?.turns[0].steering, end.steering)
      const next = await start(task)
      assert.ok(!next.cli.text.includes(text))
      assert.equal(next.cli.updates.length, 0)
      next.cli.finish()
      await next.finish()
    },
  )

  await suite.test('a late receipt still wins over fallback after turn completion', async () => {
    const task = await start()
    await task.request('Use the compact layout')
    task.cli.finish()
    await delay(50)
    task.cli.accept()
    const end = await task.finish()
    assert.ok(end.steering?.[0].picked && end.steering[0].live)
    assert.equal(end.usage.calls, 1)
  })

  await suite.test(
    'an accepted edit and a queued edit are retained in order without double dispatch',
    async () => {
      const task = await start()
      const first = await task.request('Keep the ivory badge')
      const second = await task.request('Align the silver arrow')
      assert.equal(task.cli.updates.length, 1)
      assert.equal(second.sending, undefined)
      task.cli.accept()
      task.cli.finish('First pass')
      await task.wait(() => calls.length === task.offset + 2)
      const next = calls[task.offset + 1]
      assert.equal(next.updates.length, 0)
      assert.equal(next.text.split(first.text).length, 2)
      assert.equal(next.text.split(second.text).length, 2)
      assert.ok(next.text.indexOf(first.text) < next.text.indexOf(second.text))
      next.finish('Combined')
      const end = await task.finish()
      assert.equal(end.answer, 'Combined')
      assert.deepEqual(
        end.steering?.map((s) => [s.id, s.call, !!s.live, !!s.picked]),
        [
          [first.id, 1, true, true],
          [second.id, 2, false, true],
        ],
      )
    },
  )

  await suite.test('another update remains withdrawable while the first awaits a receipt', async () => {
    const task = await start()
    await task.request('Use the narrow layout')
    const second = await task.request('Undo that suggestion')
    assert.equal(task.cli.updates.length, 1)
    assert.ok(!second.sending)
    await api('chat/' + task.id + '/withdraw', { turn: task.turn, instruction: second.id })
    task.cli.echo()
    task.cli.finish()
    const end = await task.finish()
    assert.equal(end.steering?.length, 1)
    assert.ok(end.steering?.[0].picked)
    assert.equal(end.usage.calls, 1)
  })

  await suite.test('private data, wrong turn IDs and a privacy change cannot reach a live CLI', async () => {
    const task = await start()
    await task.request('password="SENSITIVE"', 400)
    await api('chat/' + task.id + '/steer', { turn: randomUUID(), text: 'Stale' }, 400)
    await api('providers', { action: 'privacy', localOnly: true })
    await task.request('Keep this on the laptop', 400)
    assert.equal(task.cli.updates.length, 0)
    task.cli.finish()
    await task.finish()
    await api('providers', { action: 'privacy', localOnly: false })
  })

  await suite.test(
    'stopping during dispatch preserves unresolved delivery rather than replaying',
    async () => {
      const task = await start()
      await task.request('Use amber text')
      await api('chat/' + task.id + '/stop', { turn: task.turn })
      const end = await task.finish()
      assert.equal(end.status, 'Stopped')
      assert.ok(end.steering?.[0].uncertain)
      assert.ok(!end.steering?.[0].sending)
      assert.ok(task.cli.interrupted)
    },
  )
})
