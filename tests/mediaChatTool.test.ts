import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import type { Conversation } from '../chat'

test('list_media exposes recent generated media to the chat model', { timeout: 60000 }, async () => {
  process.env.LASERLAB_TEST = '1'
  process.env.FORTYTWO_API_KEY = 'test-only-never-send'
  const { createApp, pass } = await import('../server/app')
  const store = await import('../server/store')
  store.configure({ ...store.settings(), budget: 10 })
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS imgn_gallery(id TEXT PRIMARY KEY, kind TEXT, prompt TEXT, model TEXT, created INTEGER, urls TEXT, answer TEXT, credits REAL, chatId TEXT, favorite INTEGER DEFAULT 0)',
  )
  store.db
    .prepare(
      'INSERT OR REPLACE INTO imgn_gallery (id,kind,prompt,model,created,urls,answer,credits,chatId,favorite) VALUES(?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'gallery-lighthouse',
      'image',
      'a brass lighthouse in a midnight storm',
      'imgn-image-2',
      Date.now(),
      JSON.stringify(['https://imgnai.com/files/lighthouse.png']),
      '',
      1,
      'chat-x',
      1,
    )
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
  const api = async (path: string, body?: object) => {
    const r = await real(origin + '/api/' + path, {
      headers: { ...headers, cookie },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
    const data = await r.json()
    assert.equal(r.status, 200, data.error)
    return data
  }
  type Call = {
    body: { messages: any[]; tools?: any[] }
    send: (delta: object, finish_reason?: string | null) => void
    end: () => void
  }
  const calls: Call[] = []
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const body = JSON.parse(String(init?.body))
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const pack = (value: unknown) =>
          controller.enqueue(
            encoder.encode('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'),
          )
        calls.push({
          body,
          send: (delta, finish_reason = null) => pack({ choices: [{ delta, finish_reason }] }),
          end: () => {
            pack({ choices: [], usage: { prompt_tokens: 70, completion_tokens: 14 } })
            pack('[DONE]')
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
  try {
    const chat: Conversation = await api('chat/send', {
      prompt: 'What images did I generate recently?',
      model: 'fortytwo/laser-blue',
      effort: 'medium',
      web: false,
      attachments: [],
    })
    const id = chat.id
    const first = await next()
    assert(first.body.tools!.some((t: any) => t.function?.name === 'list_media'))
    first.send(
      {
        tool_calls: [
          {
            index: 0,
            id: 'call_media',
            type: 'function',
            function: { name: 'list_media', arguments: '{"kind":"image","limit":5}' },
          },
        ],
      },
      'tool_calls',
    )
    first.end()
    const second = await next()
    const result = second.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_media')
    assert(result)
    const library = JSON.parse(result.content)
    assert.equal(library.items.length, 1)
    assert.equal(library.items[0].id, 'gallery-lighthouse')
    assert.equal(library.items[0].source, 'imgn')
    assert.match(library.items[0].prompt, /brass lighthouse/)
    assert.deepEqual(library.items[0].urls, ['https://imgnai.com/files/lighthouse.png'])
    second.send({ content: 'You made a brass lighthouse image.' }, 'stop')
    second.end()
    let live = await api('chat/' + id + '/live')
    for (let i = 0; i < 300 && live.end === undefined; i++) {
      await wait(10)
      live = await api('chat/' + id + '/live')
    }
    assert.equal(live.error, undefined)
    assert.equal(live.answer, 'You made a brass lighthouse image.')
  } finally {
    global.fetch = real
    server.close()
  }
})
