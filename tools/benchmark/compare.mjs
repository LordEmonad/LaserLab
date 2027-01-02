// Opt-in paid benchmark. Each invocation creates a fresh fixture and isolated state.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { files, prompt as scoped, neutral } from './replay.mjs'
import { loadWindowsKey, providerKey } from '../../server/credential.ts'
import { isLocalOnly } from '../../server/providers.ts'

const target = process.argv[2]
const variant = process.argv.includes('--neutral') ? 'neutral' : 'scoped'
const prompt = variant === 'neutral' ? neutral : scoped
assert(
  ['laserlab', 'opencode'].includes(target) && process.argv[3] === '--paid',
  'Choose laserlab or opencode and explicitly opt in with --paid',
)
assert(!process.env.LASERLAB_TEST && !isLocalOnly(), 'Check the local workspace policy first')
loadWindowsKey()
assert(providerKey(), 'Laser Blue requires a configured key')
const raw = globalThis.fetch
const root = fileURLToPath(new URL('../../', import.meta.url))
const parent = join(root, 'tests', 'fixtures')
mkdirSync(parent, { recursive: true })
const run = mkdtempSync(join(parent, 'localqa-' + target + '-'))
const dir = join(run, 'replay')
mkdirSync(dir)
for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content, { flag: 'wx' })
const model = 'fortytwo/laser-blue',
  endpoint = 'https://api.fortytwo.network/v1/chat/completions'
const record = {
  target,
  model,
  variant,
  fixture: createHash('sha256').update(JSON.stringify({ files, prompt })).digest('hex'),
  calls: [],
  events: [],
}
let started
const elapsed = () => Date.now() - started
const ms = 240000
const deadline = new AbortController()
let timer, watch
function firstWrite() {
  if (record.firstWriteMs === undefined) {
    for (const file of ['report.ts', 'normalize.ts', 'stats.ts']) {
      try {
        if (readFileSync(join(dir, file), 'utf8') !== files[file]) {
          record.firstWriteMs = elapsed()
          break
        }
      } catch {}
    }
  }
}
function begin() {
  started = Date.now()
  timer = setTimeout(() => deadline.abort(), ms)
  watch = setInterval(firstWrite, 100)
}
function event(kind, detail) {
  const e = { ms: elapsed(), kind, detail }
  record.events.push(e)
  console.log(JSON.stringify(e))
}
const requestLimit = 36
async function dispatch(body, signal) {
  assert.equal(body.model, model)
  assert.equal(body.stream, true)
  assert.equal(body.reasoning_effort, 'none')
  assert(body.max_tokens > 0 && body.max_tokens <= 8192)
  assert(
    !body.tools?.some(
      (t) =>
        t.type !== 'function' ||
        ['run_shell', 'shell', 'bash', 'websearch', 'webfetch'].includes(t.function?.name),
    ),
  )
  if (record.calls.length >= requestLimit) throw Error('Trial call cap')
  const log = { ms: elapsed(), max: body.max_tokens, effort: body.reasoning_effort }
  record.calls.push(log)
  const index = record.calls.length
  console.log('call', index, log.ms)
  const res = await raw(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + providerKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal,
  })
  log.status = res.status
  log.headersMs = elapsed()
  if (!res.ok) {
    console.log('provider status', res.status)
    return res
  }
  let carry = ''
  const decoder = new TextDecoder()
  const stream = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctrl) {
        log.packetMs ??= elapsed()
        carry += decoder.decode(chunk, { stream: true })
        const lines = carry.split('\n')
        carry = lines.pop()
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          let packet
          try {
            packet = JSON.parse(line.slice(5))
          } catch {
            continue
          }
          const u = packet.usage
          if (u) log.end = elapsed()
          if (u)
            log.usage = {
              input: u.prompt_tokens,
              cached: u.prompt_tokens_details?.cached_tokens ?? 0,
              output: u.completion_tokens,
            }
          for (const call of packet.choices?.[0]?.delta?.tool_calls ?? []) {
            const name = call.function?.name
            if (name && /^[a-z_]{1,50}$/.test(name)) (log.tools ??= []).push(name)
          }
        }
        ctrl.enqueue(chunk)
      },
      flush() {
        log.end = elapsed()
        console.log('finish', index, log.end, log.tools?.join(',') || 'text', log.usage?.output)
      },
    }),
  )
  return new Response(stream, { status: res.status, headers: { 'Content-Type': 'text/event-stream' } })
}

async function lab() {
  process.env.LASERLAB_TEST = '1'
  const { createApp, pass } = await import('../../server/app.ts')
  const db = await import('../../server/store.ts')
  const { testWorkspace } = await import('../../tests/testWorkspace.ts')
  testWorkspace(db.data)
  db.configure({ ...db.settings(), budget: 1, perRun: 1 })
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = { origin, 'Content-Type': 'application/json' }
  let done = false
  try {
    const r = await raw(origin + '/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: pass() }),
    })
    assert.equal(r.status, 200)
    headers.cookie = r.headers.get('set-cookie').split(';')[0]
    const api = async (path, data) => {
      const r = await raw(origin + '/api/' + path, {
        method: data ? 'POST' : 'GET',
        headers,
        body: data ? JSON.stringify(data) : undefined,
      })
      const j = await r.json()
      if (!r.ok) throw Error('Local route failed: ' + r.status + ' ' + path.split('/')[0])
      return j
    }
    const project = (
      await api('project', {
        kind: 'repository',
        name: 'Replay inspector',
        target: dir,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
      })
    ).id
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), endpoint)
      const body = JSON.parse(init.body)
      const tools = new Set([
        'start_swarm',
        'task',
        'read_file',
        'grep_files',
        'glob_files',
        'apply_edits',
        'wait_for_agents',
        'agent_message',
      ])
      if (body.tools) body.tools = body.tools.filter((t) => tools.has(t.function?.name))
      body.max_tokens = Math.min(8192, body.max_tokens)
      return dispatch(body, init.signal)
    }
    begin()
    const job = await api('chat/send', {
      model,
      web: false,
      attachments: [],
      effort: 'none',
      project,
      swarm: true,
      allowAgentEdits: true,
      agentLimits: { depth: 3, total: 8, parallel: 3 },
      prompt,
    })
    const path = 'chat/' + job.id
    let stop = false
    for (;;) {
      const t = await api(path + '/live')
      if (t.end) {
        done = true
        record.state = t.job.state
        record.usage = t.usage
        record.workers = t.agents.map((a) => ({
          level: a.depth,
          status: a.status,
          calls: a.usage.calls,
          started: a.start - t.start,
          ended: a.end - t.start,
          edits: a.changes?.length ?? 0,
          events: a.activity.map((e) => ({ ms: e.at - t.start, label: e.label, problem: !!e.problem })),
        }))
        break
      }
      if (deadline.signal.aborted && !stop) {
        stop = true
        await api(path + '/stop', { turn: t.id })
      }
      if (elapsed() > ms + 10000) throw Error('Timed out waiting for stop')
      await delay(150)
    }
  } finally {
    globalThis.fetch = raw
    server.closeAllConnections()
    server.close()
    db.close()
    if (done) rmSync(testWorkspace(db.data), { recursive: true, force: true, maxRetries: 4 })
  }
}
console.log('fixture', run, record.fixture)
try {
  if (target === 'laserlab') await lab()
  else {
    const { opencode } = await import('./opencode.mjs')
    await opencode({ dir, model, prompt, begin, dispatch, event, record, deadline })
  }
} finally {
  clearTimeout(timer)
  clearInterval(watch)
  firstWrite()
  record.elapsedMs = elapsed()
  record.timedOut = deadline.signal.aborted
  writeFileSync(join(run, 'metrics.json'), JSON.stringify(record, null, 2))
  console.log(
    'done',
    record.state,
    record.elapsedMs,
    'ms',
    record.calls.length,
    'calls',
    record.firstWriteMs,
    'ms to edit',
  )
}
