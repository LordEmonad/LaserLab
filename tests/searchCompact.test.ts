import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import type { ChatTurn, Conversation } from '../chat'

test('full-text chat search and conversation compaction', { timeout: 90000 }, async () => {
  process.env.LASERLAB_TEST = '1'
  process.env.FORTYTWO_API_KEY = 'test-only-never-send'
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
    const r = await real(origin + '/api/' + path, {
      headers: { ...headers, cookie },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
    const data = await r.json()
    assert.equal(r.status, code, data.error)
    return data
  }
  type Call = {
    body: { messages: { role: string; content: any }[]; tools?: any[] }
    finish: (output: string) => void
  }
  const calls: Call[] = []
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const body = JSON.parse(String(init?.body))
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const send = (value: unknown) =>
          controller.enqueue(
            encoder.encode('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'),
          )
        calls.push({
          body,
          finish(output) {
            send({ choices: [{ delta: { content: output }, finish_reason: 'stop' }] })
            send({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } })
            send('[DONE]')
            controller.close()
          },
        })
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const next = async () => {
    for (let i = 0; i < 900 && !calls.length; i++) await wait(10)
    const call = calls.shift()
    assert(call, 'Expected another provider request')
    return call
  }
  const runTurn = async (
    send: Promise<Conversation>,
    reply: string,
  ): Promise<{ chat: Conversation; turn: ChatTurn }> => {
    const chat = await send
    const turn = chat.turns.at(-1)!
    const call = await next()
    call.finish(reply)
    for (let i = 0; i < 400; i++) {
      const live: ChatTurn = await api('chat/' + chat.id + '/live')
      if (live.end && live.id === turn.id) {
        assert.equal(live.error, undefined)
        assert.equal(live.answer, reply)
        return { chat: (await api('chat/' + chat.id)) as Conversation, turn: live }
      }
      await wait(10)
    }
    assert.fail('Reply did not finish')
  }
  try {
    const base = {
      model: 'fortytwo/laser-blue',
      effort: 'medium',
      web: false,
      attachments: [],
    }
    const t1 = await runTurn(
      api('chat/send', { ...base, prompt: 'What is the Kestrel project?' }),
      'The Kestrel project builds desert radios.',
    )
    const id = t1.chat.id
    const t2 = await runTurn(
      api('chat/send', { ...base, id, parent: t1.turn.id, prompt: 'Second question' }),
      'Second answer.',
    )

    // Full-text search covers titles, prompts and replies.
    const byReply = await api('chat/search?q=kestrel')
    assert.equal(byReply.length, 1)
    assert.equal(byReply[0].id, id)
    assert(byReply[0].matches >= 2)
    assert.match(byReply[0].snippet, /Kestrel/)
    const byPrompt = await api('chat/search?q=' + encodeURIComponent('second question'))
    assert.equal(byPrompt[0].id, id)
    assert.match(byPrompt[0].snippet, /Second question/i)
    assert.deepEqual(await api('chat/search?q=zzzznope'), [])
    await api('chat/search?q=a', undefined, 400)

    // Two more turns, then compact: the oldest two turns become a summary.
    const t3 = await runTurn(
      api('chat/send', { ...base, id, parent: t2.turn.id, prompt: 'Third question' }),
      'Third answer.',
    )
    const t4 = await runTurn(
      api('chat/send', { ...base, id, parent: t3.turn.id, prompt: 'Fourth question' }),
      'Fourth answer.',
    )
    const pendingCompact = api('chat/' + id + '/compact', {})
    const compactCall = await next()
    const transcript = String(compactCall.body.messages[1].content)
    assert.match(transcript, /Turn 1/)
    assert.match(transcript, /Kestrel project builds desert radios/)
    assert.match(transcript, /Second question/)
    assert.doesNotMatch(transcript, /Fourth answer/)
    compactCall.finish('SUMMARY: Kestrel radio project; second answer kept.')
    const compacted = await pendingCompact
    assert.equal(compacted.summarized, 2)
    assert.match(compacted.chat.summary, /SUMMARY: Kestrel radio project/)
    assert.equal(compacted.chat.summarized, 2)

    // The next request sees the summary and only the kept turns in history.
    const fifth: Conversation = await api('chat/send', {
      ...base,
      id,
      parent: t4.turn.id,
      prompt: 'Fifth question after compaction',
    })
    const turn5 = fifth.turns.at(-1)!
    const call5 = await next()
    const system = String(call5.body.messages[0].content)
    assert.match(system, /Summary of earlier turns in this conversation/)
    assert.match(system, /SUMMARY: Kestrel radio project/)
    assert.equal(call5.body.messages.length, 6)
    const historyText = JSON.stringify(call5.body.messages.slice(1))
    assert.doesNotMatch(historyText, /Kestrel project\?/)
    assert.match(historyText, /Third question/)
    assert.match(historyText, /Fourth question/)
    call5.finish('Fifth answer.')
    for (let i = 0; i < 400; i++) {
      const live: ChatTurn = await api('chat/' + id + '/live')
      if (live.end && live.id === turn5.id) {
        assert.equal(live.error, undefined)
        assert.equal(live.answer, 'Fifth answer.')
        break
      }
      await wait(10)
    }
    const finalChat: Conversation = await api('chat/' + id)
    assert.equal(finalChat.turns.length, 5)
    assert.equal(finalChat.summarized, 2)

    // Compacting again covers the newer turn and merges the prior summary.
    const pendingAgain = api('chat/' + id + '/compact', {})
    const again = await next()
    const merged = String(again.body.messages[1].content)
    assert.match(merged, /Existing summary of earlier turns/)
    assert.match(merged, /SUMMARY: Kestrel radio project/)
    assert.match(merged, /Third question/)
    again.finish('SUMMARY2: Kestrel project, third answer, fourth answer, fifth answer.')
    const second = await pendingAgain
    assert.equal(second.summarized, 3)
    assert.match(second.chat.summary, /SUMMARY2/)

    // A one-turn conversation cannot be compacted.
    const shortChat = await runTurn(api('chat/send', { ...base, prompt: 'Only turn' }), 'Only answer.')
    const short = await api('chat/' + shortChat.chat.id + '/compact', {}, 400)
    assert.match(short.error, /too short/)
  } finally {
    global.fetch = real
    server.close()
  }
})
