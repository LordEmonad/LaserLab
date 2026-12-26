import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test('steer a live reply at request boundaries', { timeout: 35000 }, async (suite) => {
  process.env.LASERLAB_TEST = '1'
  const key = 'test-only-steering-session'
  process.env.FORTYTWO_API_KEY = key
  const { createApp, pass } = await import('../server/app')
  const store = await import('../server/store')
  store.configure({ ...store.settings(), budget: 10 })
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const real = global.fetch
  const headers = { origin, 'Content-Type': 'application/json' }
  const login = await real(origin + '/session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: pass() }),
  })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const api = async (path: string, body?: object, code = 200) => {
    const r = await real(origin + '/api/chat/' + path, {
      headers: { ...headers, cookie },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
    const data = await r.json()
    assert.equal(r.status, code, data.error)
    return data
  }
  // Drive the transport one response at a time. No real model endpoint is contacted.
  type Call = {
    body: { messages: { role: string; content: unknown }[]; tools?: unknown[] }
    finish: (output: string | object) => void
  }
  let rejectNext = false
  const calls: Call[] = []
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    if (rejectNext) {
      rejectNext = false
      return new Response(null, { status: 429 })
    }
    const body = JSON.parse(String(init?.body))
    const stream = new ReadableStream({
      start(controller) {
        const send = (obj: unknown) =>
          controller.enqueue(
            new TextEncoder().encode(
              'data: ' + (typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n\n',
            ),
          )
        send({ choices: [{ delta: { reasoning: 'private trace' } }] })
        calls.push({
          body,
          finish(output) {
            const text = typeof output === 'string'
            const delta = text
              ? { content: output }
              : {
                  tool_calls: [
                    {
                      index: 0,
                      id: randomUUID(),
                      type: 'function',
                      function: { name: 'propose_edits', arguments: JSON.stringify(output) },
                    },
                  ],
                }
            send({ choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }] })
            send({ choices: [], usage: { prompt_tokens: 2200, completion_tokens: 250 } })
            send('[DONE]')
            controller.close()
          },
        })
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const next = async () => {
    for (let i = 0; i < 800 && !calls.length; i++) await wait(10)
    const call = calls.shift()
    assert(call, 'Expected another request')
    assert(!JSON.stringify(call.body).includes('private trace'))
    return call
  }
  const send = async (extra = {}) => {
    const chat: Conversation = await api('send', {
      prompt: 'Fix the behavior',
      model: 'fortytwo/laser-blue',
      effort: 'medium',
      web: false,
      attachments: [],
      ...extra,
    })
    const id = chat.id
    const turn = chat.turns.at(-1)!.id
    const live = async (): Promise<ChatTurn> => api(id + '/live')
    const steer = (text: string, code = 200) => api(id + '/steer', { turn, text }, code)
    const ended = async () => {
      for (let i = 0; i < 200; i++) {
        const t = await live()
        if (t.end) return t
        await wait(10)
      }
      assert.fail('Reply did not finish')
    }
    return { id, turn, live, steer, ended }
  }
  try {
    await suite.test(
      'batch in order, mark accepted, replace obsolete response and carry instructions into history',
      async () => {
        const { id, turn, live, steer, ended } = await send()
        const first = await next()
        await api(id + '/steer', { turn: randomUUID(), text: 'Wrong turn' }, 400)
        await steer('   ', 400)
        await steer('A'.repeat(4001), 400)
        await steer(key, 400)
        const queued = await steer('Keep the controls')
        await steer('Adjust the lighting')
        const pending = (await live()).steering!
        assert.equal(pending.length, 2)
        assert.equal(pending[0].id, queued.id)
        assert(!pending[0].picked)
        first.finish('Obsolete answer')
        const revised = await next()
        assert.match(String(revised.body.messages.at(-1)?.content), /Keep the controls\s+Adjust the lighting/)
        assert((await live()).steering!.every((s) => s.picked && s.call === 2))
        revised.finish('Revised answer')
        const result = await ended()
        assert.equal(result.answer, 'Revised answer')
        assert.equal(result.usage.calls, 2)
        assert.equal(result.usage.hold, 0)
        assert(!JSON.stringify(result).includes('private trace'))
        await steer('Too late', 400)
        const follow = await send({ id, parent: turn, prompt: 'What changed?' })
        const request = await next()
        assert.match(JSON.stringify(request.body), /Keep the controls/)
        assert(!JSON.stringify(request.body).includes('Obsolete answer'))
        request.finish('Only the lighting')
        await follow.ended()
      },
    )
    await suite.test(
      'draft arriving after steer and draft already in review both become read-only',
      async () => {
        const prefix = resolve('tests/fixtures/steer-')
        const target = await mkdtemp(prefix)
        const before = 'export const value = 1\n'
        const project = randomUUID()
        try {
          await writeFile(target + '/value.ts', before)
          await writeFile(target + '/index.html', '<!DOCTYPE html><html><title>Testing</title></html>')
          store.saveProject({
            id: project,
            kind: 'repository',
            name: 'Fixture',
            target,
            adapter: 'web',
            goals: '',
            environment: 'test',
          })
          const { id, turn, live, steer, ended } = await send({ project })
          const patch = (value: number) => ({
            edits: [{ file: 'value.ts', before: 'value = 1', after: 'value = ' + value }],
          })
          const original = await next()
          await steer('Use 3')
          original.finish(patch(2))
          const second = await next()
          assert(second.body.tools?.length)
          assert.equal((await live()).priorDrafts?.length, 1)
          second.finish(patch(3))
          const summary = await next()
          assert(!summary.body.tools)
          assert((await live()).patch?.previewable)
          await steer('Use 4 instead')
          assert(!(await live()).patch)
          await api(id + '/review', { turn, action: 'apply' }, 400)
          summary.finish('Draft 3')
          const replacement = await next()
          assert(replacement.body.tools?.length)
          replacement.finish(patch(4))
          ;(await next()).finish('Draft 4')
          const final = await ended()
          assert.equal(final.answer, 'Draft 4')
          assert.equal(final.priorDrafts?.length, 2)
          assert.match(final.priorDrafts![0].diff, /value = 2/)
          assert.match(final.priorDrafts![1].diff, /value = 3/)
          assert.deepEqual(Object.keys(final.priorDrafts![0]).sort(), ['diff', 'paths'])
          assert.match(final.patch!.diff, /value = 4/)
          assert.equal(await readFile(target + '/value.ts', 'utf8'), before)
          await api(id + '/review', { turn, action: 'apply' })
          assert.equal(await readFile(target + '/value.ts', 'utf8'), before.replace('1', '4'))
        } finally {
          if (target.startsWith(prefix)) await rm(target, { recursive: true, force: true })
        }
      },
    )
    await suite.test(
      'HTTP rejection and Stop do not falsely mark a queued instruction picked up',
      async () => {
        const one = await send()
        const pending = await next()
        await one.steer('New direction')
        rejectNext = true
        pending.finish('Discard')
        const rejected = await one.ended()
        assert.match(rejected.error!, /429/)
        assert(!rejected.steering![0].picked)
        const two = await send()
        await next()
        for (let i = 0; i < 8; i++) await two.steer('Update ' + i)
        await two.steer('One too many', 400)
        await api(two.id + '/stop', { turn: two.turn })
        const stopped = await two.ended()
        assert.equal(stopped.status, 'Stopped')
        assert(stopped.steering!.every((s) => !s.picked))
        assert.equal(stopped.usage.calls, 1)
      },
    )
  } finally {
    global.fetch = real
    server.close()
    store.close()
  }
})
