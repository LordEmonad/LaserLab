import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import type { ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

test('team review is parallel, read-only, bounded and accounted as a single chat turn', async (suite) => {
  process.env.LASERLAB_TEST = '1'
  process.env.FORTYTWO_API_KEY = 'mock-key-for-standalone-team-tests'
  const { createApp, pass } = await import('../server/app')
  const store = await import('../server/store')
  const { activeReplyCount } = await import('../server/chat')
  const worker = createApp().listen(0, '127.0.0.1')
  await once(worker, 'listening')
  const addr = worker.address()
  assert(addr && typeof addr !== 'string')
  const origin = 'http://127.0.0.1:' + addr.port
  const native = global.fetch
  const headers = { origin, 'content-type': 'application/json' }
  const session = await native(origin + '/session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: pass() }),
  })
  const cookie = session.headers.get('set-cookie')!.split(';')[0]
  async function local(path: string, data?: object, status = 200) {
    const response = await native(origin + '/api/' + path, {
      headers: { ...headers, cookie },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  async function finished(id: string): Promise<ChatTurn> {
    for (let i = 0; i < 150; i++) {
      const t = await local('chat/' + id + '/live')
      if (t.end) return t
      await delay(15)
    }
    throw Error('Team did not settle')
  }
  const model = 'fortytwo/laser-blue'
  const opts = { model, size: 3 }
  const next = () => ({
    ...opts,
    prompt: 'Plan a weekend exhibition',
    effort: 'medium',
    includeContext: true,
    request: randomUUID(),
  })
  type Call = {
    role: string
    goal: string
    priorExchanges: { user: string; assistant: string }[]
    specialistNotes?: { role: string; text: string }[]
  }
  const calls: Call[] = []
  function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }
  let gate = deferred()
  let failure = ''
  const respond = (role: string) => {
    const text = JSON.stringify({
      model,
      choices: [{ delta: { content: role + ' response' }, finish_reason: 'stop' }],
    })
    const usage = JSON.stringify({
      model,
      choices: [],
      usage: { prompt_tokens: 100, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 5 } },
    })
    return new Response('data: ' + text + '\n\ndata: ' + usage + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
    const body = JSON.parse(String(init!.body))
    assert.equal(body.store, false)
    assert.equal(body.tools, undefined)
    assert.equal(body.max_tokens, 8192)
    const role = body.messages[0].content.match(/You are the (\w+)/)[1]
    calls.push({ role, ...JSON.parse(body.messages[1].content) })
    await gate.promise
    return role === failure ? new Response(null, { status: 429 }) : respond(role)
  }
  suite.after(() => {
    global.fetch = native
    worker.closeAllConnections()
    worker.close()
    store.close()
    rmSync(testWorkspace(store.data), { recursive: true, force: true, maxRetries: 4 })
  })
  const defaults = store.settings()
  const budget = (value: number | null) => store.configure({ ...defaults, budget: value })
  await suite.test(
    'preflight checks eligibility, credentials, privacy and total budget before dispatch',
    async () => {
      const quote = await local('team/quote', opts)
      assert.equal(quote.total, 0.973212)
      assert.match(quote.problem, /budget/)
      await local('team/start', next(), 400)
      store.configure({ ...defaults, budget: 1, perRun: 0.7 })
      await local('team/start', next(), 400)
      budget(2)
      for (const extra of [
        { size: 1 },
        { size: 4 },
        { model: 'unsupported' },
        { prompt: 'Keep this local only' },
        { prompt: 'Do not send to the cloud' },
        { prompt: process.env.FORTYTWO_API_KEY },
        { web: true },
        { project: randomUUID() },
        { attachments: [] },
        { tools: [] },
      ]) {
        await local('team/start', { ...next(), ...extra }, 400)
      }
      assert.equal(calls.length, 0)
      assert.equal(store.chatList().length, 0)
    },
  )
  let first: Conversation
  await suite.test(
    'concurrent notes, one editor, request deduplication and exact settled usage',
    async () => {
      const data = next()
      const { id } = await local('team/start', data)
      assert.equal(activeReplyCount(), 3)
      assert.deepEqual(
        calls.map((c) => c.role),
        ['Planner', 'Reviewer', 'Tester'],
      )
      assert.equal(store.spending().reserved, 0.729909)
      const worker = await local('chat/' + id)
      assert.equal(worker.turns.at(-1).team.steps.length, 4)
      await local('team/start', data, 400)
      await local('team/start', { ...next(), size: 2 }, 400)
      await local('chat/' + id + '/steer', { turn: data.request, text: 'Change it' }, 400)
      await local('chat/' + id + '/manage', { remove: true }, 400)
      assert.equal(calls.length, 3)
      gate.resolve()
      const t = await finished(id)
      assert.equal(t.status, 'Complete')
      assert.equal(t.answer, 'Editor response')
      assert.equal(t.usage.calls, 4)
      assert.equal(t.usage.cost, 0.000228)
      assert.equal(t.usage.hold, 0)
      assert.equal(t.usage.cached, 20)
      assert.equal(calls[3].specialistNotes?.length, 3)
      assert.equal(activeReplyCount(), 0)
      assert.equal(store.spending().spent, t.usage.cost)
      assert.equal(store.spending().reserved, 0)
      first = await local('chat/' + id)
      assert.equal(first.turns.length, 1)
      assert.equal(first.turns[0].team!.steps[0].answer, 'Planner response')
      await local('team/start', data, 400)
      assert.equal(calls.length, 4)
    },
  )
  await suite.test(
    'only previewed plain text can reach another specialist and context can be disabled',
    async () => {
      const clone = structuredClone(first)
      clone.id = randomUUID()
      const previous = clone.turns[0]
      for (const extra of [
        { localOnly: true },
        { imgn: { kind: 'text' } },
        { web: true },
        { project: randomUUID() },
        { audit: randomUUID() },
        { attachments: [{ name: 'example.txt', text: 'SECRET ATTACHMENT' }] },
      ]) {
        clone.turns.push({ ...previous, ...extra, id: randomUUID(), prompt: 'DO NOT FORWARD' } as ChatTurn)
      }
      store.writeChat(clone)
      const thread = { id: clone.id, parent: clone.turns.at(-1)!.id }
      const quote = await local('team/quote', { ...opts, ...thread })
      assert.deepEqual(quote.context, [{ user: previous.prompt, assistant: previous.answer }])
      await local('team/start', { ...next(), ...thread, size: 2 })
      const t = await finished(clone.id)
      assert.equal(t.team?.context, 1)
      assert.deepEqual(calls.at(-1)?.priorExchanges, quote.context)
      await local('team/start', { ...next(), ...thread, size: 2 }, 400)
      await local('team/start', { ...next(), ...thread, parent: t.id, includeContext: false, size: 2 })
      await finished(clone.id)
      assert.deepEqual(calls.at(-1)?.priorExchanges, [])
    },
  )
  await suite.test(
    'recover one failed specialist, skip synthesis with fewer than two, honor reduced limits',
    async () => {
      failure = 'Reviewer'
      const partial = await finished((await local('team/start', next())).id)
      assert.equal(partial.status, 'Partial review')
      assert.equal(calls.at(-1)?.specialistNotes?.length, 2)
      assert.equal(partial.usage.hold, 0)
      const failed = await finished((await local('team/start', { ...next(), size: 2 })).id)
      assert.equal(failed.status, 'Failed')
      assert.equal(failed.usage.calls, 2)
      assert.equal(failed.team!.steps.at(-1)?.status, 'Skipped')
      failure = ''
      gate = deferred()
      const held = await local('team/start', next())
      budget(0)
      gate.resolve()
      const t = await finished(held.id)
      assert.equal(t.status, 'Failed')
      assert.match(t.error || '', /Budget changed/)
      assert.equal(t.usage.calls, 3)
      assert.equal(t.usage.hold, 0)
    },
  )
  await suite.test(
    'stop all in-flight work without billing an unsent editor or retrying after restart',
    async () => {
      budget(2)
      gate = deferred()
      const data = next()
      const { id } = await local('team/start', data)
      const running = store.readChat(id)!
      const prior = calls.length
      await local('chat/' + id + '/stop', { turn: data.request })
      const t = await finished(id)
      gate.resolve()
      assert.equal(t.status, 'Stopped')
      assert.equal(t.team!.steps.filter((s) => s.status === 'Stopped').length, 3)
      assert.equal(t.usage.hold, 0.729909)
      assert.equal(store.spending().reserved, t.usage.hold)
      store.writeChat(running)
      store.recover()
      assert.equal(store.readChat(id)?.turns[0].status, 'Interrupted')
      await local('team/start', data, 400)
      assert.equal(calls.length, prior)
    },
  )
  await suite.test(
    'Edge · natural subagent requests use chat with workspace limits, including Off',
    { skip: !existsSync('dist/index.html'), timeout: 45000 },
    async () => {
      const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
      budget(3)
      const prior = calls.length
      try {
        const page = await browser.newPage({ viewport: { width: 1320, height: 910 } })
        page.setDefaultTimeout(8000)
        const response = await page.request.post(origin + '/session', { headers, data: { key: pass() } })
        assert.equal(response.status(), 200)
        await page.route('**/api/chat/send', (route) =>
          route.fulfill({ status: 400, json: { error: 'Intercepted test chat' } }),
        )
        await page.goto(origin + '/lab')
        const message = page.getByRole('textbox', { name: 'Message', exact: true })
        const hint = page.locator('.agentRequestHint')
        const settings = page.locator('.agentLimits')
        const depth = settings.getByLabel('Delegation depth')
        const total = settings.getByLabel('Subagents per turn')
        const parallel = settings.getByLabel('Concurrent calls')
        const back = page.getByRole('button', { name: 'Back to chat' })
        const send = async (prompt: string) => {
          await message.fill(prompt)
          const [request] = await Promise.all([
            page.waitForRequest((r) => r.url().endsWith('/api/chat/send')),
            message.press('Enter'),
          ])
          const body = request.postDataJSON()
          assert.equal(body.prompt, prompt)
          assert.equal(body.auto, undefined)
          assert.equal(body.allowWorkspace, false)
          assert.equal(body.allowBrief, false)
          assert.equal(await page.locator('.teamSetup').count(), 0)
          return body.agentLimits
        }
        await page.evaluate(
          (key) => localStorage.setItem(key, '{'),
          'laserlab.agentLimits.' + store.workspaceId(),
        )
        assert.deepEqual(await send('use three agents to compare two plans'), {
          depth: 2,
          total: 8,
          parallel: 3,
        })
        await message.fill('spin up subagents')
        await hint.getByRole('button', { name: 'Limits' }).click()
        await depth.selectOption('3')
        await total.selectOption('2')
        assert.equal(await parallel.inputValue(), '2')
        await back.click()
        await page.reload()
        assert.deepEqual(await send('launch parallel agents to check offline sync'), {
          depth: 3,
          total: 2,
          parallel: 2,
        })
        await hint.getByRole('button', { name: 'Limits' }).click()
        await depth.selectOption('0')
        assert.equal(await total.isDisabled(), true)
        assert.equal(await parallel.isDisabled(), true)
        await back.click()
        assert.deepEqual(await send('spin up subagents'), { depth: 0, total: 2, parallel: 2 })
        await hint.getByRole('button', { name: 'Limits' }).click()
        await settings.getByRole('button', { name: 'Reset defaults' }).click()
        assert.equal(await depth.inputValue(), '2')
        assert.equal(await total.inputValue(), '8')
        assert.equal(await parallel.inputValue(), '3')
        assert.equal(calls.length, prior)
      } finally {
        await browser.close()
      }
    },
  )
  await suite.test(
    'Edge · confirm once, reload, stop a team, reopen the results',
    { skip: !existsSync('dist/index.html'), timeout: 45000 },
    async () => {
      const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
      gate = deferred()
      budget(3)
      const prior = calls.length
      try {
        const page = await browser.newPage({ viewport: { width: 1320, height: 910 } })
        page.setDefaultTimeout(8000)
        const response = await page.request.post(origin + '/session', { headers, data: { key: pass() } })
        assert.equal(response.status(), 200)
        await page.goto(origin + '/lab')
        const goal = 'propose two plans for an outdoor market'
        const message = page.getByRole('textbox', { name: 'Message', exact: true })
        await message.fill('/team 3 ' + goal)
        await message.press('Enter')
        const panel = page.locator('.teamSetup')
        assert.equal(await panel.locator('textarea').inputValue(), goal)
        await panel.getByText(/Up to 4 Fortytwo calls/).waitFor()
        assert.equal(
          await panel.getByRole('button', { name: /3 specialists/ }).getAttribute('aria-pressed'),
          'true',
        )
        await panel.getByRole('button', { name: /2 specialists/ }).click()
        await panel.getByText(/Up to 3 Fortytwo calls/).waitFor()
        assert.equal(calls.length, prior)
        const sent = page.waitForResponse((r) => r.url().endsWith('/api/team/start'))
        await panel.getByRole('button', { name: 'Start team' }).click()
        const { id } = await (await sent).json()
        const team = page.locator('.teamRun')
        await team.getByText('Working', { exact: true }).nth(1).waitFor()
        await page.reload()
        await team.getByText('Working', { exact: true }).nth(1).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Steer', exact: true }).count(), 0)
        await page.getByRole('button', { name: 'Stop reply' }).click()
        await team.getByText('Stopped', { exact: true }).nth(1).waitFor()
        const result = await finished(id)
        assert.equal(result.usage.calls, 2)
        assert.equal(result.usage.hold, 0.486606)
        await page.reload()
        await team.getByText('Skipped', { exact: true }).waitFor()
        await team.getByText(/Unsettled charges/).waitFor()
        if (process.env.TEAM_SHOTS === '1')
          await page.screenshot({ path: 'team-stopped-mock.png', animations: 'disabled' })
        await page.getByRole('button', { name: 'Reuse prompt', exact: true }).click()
        assert.equal(await message.inputValue(), '/team 2 ' + goal)
        await message.press('Enter')
        assert.equal(await panel.locator('textarea').inputValue(), goal)
        assert.equal(
          await panel.getByRole('button', { name: /2 specialists/ }).getAttribute('aria-pressed'),
          'true',
        )
        assert.equal(calls.length, prior + 2)
      } finally {
        gate.resolve()
        await browser.close()
      }
    },
  )
})
