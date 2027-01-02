import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test('steer a live reply at request boundaries', { timeout: 120000 }, async (suite) => {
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
    body: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }
    finish: (output: string | object, toolName?: string) => void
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
          finish(output, toolName = 'propose_edits') {
            const text = typeof output === 'string'
            const delta = text
              ? { content: output }
              : {
                  tool_calls: [
                    {
                      index: 0,
                      id: randomUUID(),
                      type: 'function',
                      function: { name: toolName, arguments: JSON.stringify(output) },
                    },
                  ],
                }
            send({
              choices: [
                { delta, finish_reason: toolName === 'length' ? 'length' : text ? 'stop' : 'tool_calls' },
              ],
            })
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
      'live status questions and withdrawing queued changes preserve the checked draft',
      async () => {
        const prefix = resolve('tests/fixtures/steer-')
        const target = await mkdtemp(prefix)
        const project = randomUUID()
        try {
          store.saveProject({
            id: project,
            kind: 'repository',
            name: 'Draft',
            target,
            adapter: 'web',
            goals: '',
            environment: 'test',
          })
          const { id, turn, live, steer, ended } = await send({ project, prompt: 'Build the game' })
          const request = await next()
          for (const question of [
            'status?',
            'How’s it going?',
            'still working?',
            'Any updates?',
            'ETA?',
            'what’s happening?',
          ])
            assert.equal((await steer(question)).statusOnly, true, question)
          assert.equal((await live()).steering, undefined)
          const html = '<!doctype html><body><button>Play</button></body>\n'
          request.finish({ edits: [{ file: 'index.html', before: '', after: html }] })
          const summary = await next()
          assert.ok((await live()).patch?.previewable)
          await steer('status?')
          assert.ok((await live()).patch?.previewable)
          const update = await steer('status? Change the game title')
          assert.ok(update.id)
          assert.equal((await live()).patch, undefined)
          await api(id + '/withdraw', { turn: randomUUID(), instruction: update.id }, 400)
          await api(id + '/withdraw', { turn, instruction: update.id })
          await api(id + '/withdraw', { turn, instruction: update.id }, 400)
          assert.ok((await live()).patch?.previewable)
          summary.finish('Ready for review')
          const result = await ended()
          assert.equal(result.status, 'Draft ready')
          assert.equal(result.usage.calls, 2)
          assert.deepEqual(result.steering, [])
          assert.ok(!result.priorDrafts?.length)
          const old = store.readChat(id)!
          const original = old.turns[0]
          const { paths, diff } = original.patch!
          delete original.patch
          original.priorDrafts = [{ paths, diff }]
          original.steering = [{ id: randomUUID(), at: Date.now(), text: 'change colors' }]
          store.writeChat(old)
          await api(id + '/recover-draft', { turn }, 400)
          original.steering[0].picked = Date.now()
          original.steering[0].text = 'status?'
          const events = original.activity!
          events.push({ label: 'Test copy ready', at: Date.now() })
          store.writeChat(old)
          await api(id + '/recover-draft', { turn }, 400)
          events.pop()
          store.writeChat(old)
          assert.equal((await live()).recoverableDraft, true)
          const restored = await api(id + '/recover-draft', { turn })
          assert.equal(restored.turns[0].patch.state, 'pending')
          assert.equal(restored.turns[0].patch.diff, diff)
          assert.equal(restored.turns[0].patch.files, undefined)
          await api(id + '/recover-draft', { turn }, 400)
          assert.deepEqual(await readdir(target), [])
          await api(id + '/review', { turn, action: 'apply' })
          assert.equal(await readFile(target + '/index.html', 'utf8'), html)
          await api(id + '/review', { turn, action: 'undo' })
          assert.deepEqual(await readdir(target), [])
        } finally {
          if (target.startsWith(prefix)) await rm(target, { recursive: true, force: true })
        }
      },
    )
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
      'continue retains the failed request without replaying unsafe partial output or private attachments',
      async () => {
        const first = await send({
          prompt: 'Create the lighthouse from my sketch',
          attachments: [{ name: 'brief.txt', text: 'OLD_ATTACHMENT_ONLY' }],
        })
        const attempt = await next()
        attempt.finish('INCOMPLETE_ANSWER', 'length')
        const failure = await first.ended()
        assert.equal(failure.status, 'Failed')
        assert.match(failure.error!, /Output limit reached/)
        const follow = await send({ id: first.id, parent: first.turn, prompt: 'continue' })
        const nextCall = await next()
        const context = JSON.stringify(nextCall.body.messages)
        assert.match(context, /Create the lighthouse from my sketch/)
        assert.doesNotMatch(context, /INCOMPLETE_ANSWER|OLD_ATTACHMENT_ONLY/)
        nextCall.finish('Resumed from the request')
        const result = await follow.ended()
        assert.equal(result.omitted, 0)
        assert(result.activity?.some((a) => a.label === 'Recovered earlier instructions'))
      },
    )
    await suite.test(
      'builds directly in a new folder without offering source readers or copies',
      async () => {
        const prefix = resolve('tests/fixtures/steer-')
        const target = await mkdtemp(prefix)
        const project = randomUUID()
        try {
          store.saveProject({
            id: project,
            kind: 'repository',
            name: 'New folder',
            target,
            adapter: 'web',
            goals: '',
            environment: 'test',
          })
          const { id, turn, live, ended } = await send({
            project,
            prompt: 'Build a playable browser game in this folder.',
            allowWorkspace: true,
          })
          const first = await next()
          // An empty workspace supports direct file operations until a draft exists.
          // Source readers, copies and repairs still require their respective inputs.
          assert.deepEqual(first.body.tools?.map((tool) => tool.function.name).sort(), [
            'create_folder',
            'delete_path',
            'move_path',
            'open_project',
            'propose_edits',
            'task',
          ])
          const system = String(first.body.messages[0].content)
          assert.doesNotMatch(system, /read relevant source first/i)
          assert.match(system, /start directly with propose_edits/i)
          first.finish({
            edits: [
              {
                file: 'index.html',
                before: '',
                after:
                  '<!DOCTYPE html><html><head><title>Beacon</title></head><body><button>Light</button></body></html>',
              },
            ],
          })
          const summary = await next()
          assert(!summary.body.tools)
          assert.equal((await live()).previewDuringReply, true)
          const preview = await api(id + '/preview', { turn })
          try {
            assert.match(await (await real(preview.draft)).text(), /<button>Light<\/button>/)
            await api(id + '/review', { turn, action: 'apply' }, 400)
          } finally {
            await api('preview/close', { id: preview.id })
          }
          summary.finish('Draft ready for review.')
          const result = await ended()
          assert.equal(result.status, 'Draft ready')
          assert.equal(result.patch?.state, 'pending')
          assert(result.patch?.previewable)
          assert(!result.activity?.some((item) => item.problem))
          assert.deepEqual(await readdir(target), [])

          const retry = await send({ project, prompt: 'Build a new website.' })
          ;(await next()).finish({ edits: [{ file: 'index.html', before: '', after: '<!DOCTYPE html >' }] })
          const repair = await next()
          assert.deepEqual(repair.body.tools?.map((tool) => tool.function.name).sort(), [
            'propose_edits',
            'repair_edit',
          ])
          assert.match(String(repair.body.messages.at(-1)?.content), /empty shell/)
          assert(!(await retry.live()).patch)
          repair.finish({ index: 1, after: '<!DOCTYPE html><body>Working page</body>' }, 'repair_edit')
          ;(await next()).finish('Repaired the page.')
          const repaired = await retry.ended()
          assert.equal(repaired.status, 'Draft ready')
          assert.match(repaired.patch!.diff, /Working page/)
          assert.deepEqual(await readdir(target), [])
        } finally {
          if (target.startsWith(prefix)) await rm(target, { recursive: true, force: true })
        }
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
          assert.match(JSON.stringify(original.body.tools), /read_source/)
          assert.doesNotMatch(JSON.stringify(original.body.tools), /repair_edit/)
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
          await api(id + '/preview', { turn }, 400)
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
