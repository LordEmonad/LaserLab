import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, rmSync } from 'node:fs'
import test from 'node:test'
import { chromium } from 'playwright'
import type { ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

function assignment(prompt: string): ChatTurn {
  return {
    prompt,
    id: randomUUID(),
    start: Date.now() - 10000,
    model: 'fortytwo/laser-blue',
    effort: 'medium',
    attachments: [],
    actions: [],
    sources: [],
    web: false,
    omitted: 0,
    status: 'Complete',
    answer: '',
    end: Date.now(),
    usage: { calls: 1, searches: 0, cached: 0, input: 0, output: 0, cost: 0, hold: 0 },
  }
}

function thread(...turns: ChatTurn[]): Conversation {
  return { id: randomUUID(), title: turns[0].prompt, updated: Date.now(), turns }
}

test(
  'Background agents · follow a running child after its parent finishes and keep history tied to the original turn',
  { skip: !existsSync('dist/index.html'), timeout: 60000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const network = t.mock.method(globalThis, 'fetch', async () => {
      throw Error('No providers in this test')
    })
    const store = await import('../server/store')
    const { chatWorkers } = await import('../server/chat')
    const { createApp, pass } = await import('../server/app')
    const parent = assignment('Review the builds')
    const source = thread(parent)
    const child = assignment('Review the mobile release')
    const earlier = assignment('Check the release notes')
    const unrelated = assignment('Unrelated follow-up')
    const current = thread(child)
    const historical = thread(earlier, unrelated)
    for (const turn of [child, earlier]) {
      turn.background = { chat: source.id, turn: parent.id, description: turn.prompt }
    }
    child.end = undefined
    child.status = 'Running subagents'
    child.activity = [{ at: child.start, label: 'Subagent · ' + child.prompt }]
    const worker: NonNullable<ChatTurn['agents']>[number] = {
      id: randomUUID(),
      depth: 1,
      description: child.prompt,
      prompt: child.prompt,
      agent: 'general',
      model: child.model,
      start: child.start,
      answer: '',
      status: 'running',
      activity: [{ at: Date.now(), label: 'Checking layout' }],
      usage: child.usage,
    }
    child.agents = [worker]
    earlier.status = 'Failed'
    earlier.error = 'Missing changelog'
    unrelated.answer = 'Other task completed'
    parent.backgrounds = [
      { chat: current.id, turn: child.id, description: child.prompt },
      { chat: historical.id, turn: earlier.id, description: earlier.prompt },
      { chat: '//example.invalid', turn: randomUUID(), description: 'Invalid target' },
    ]
    for (const chat of [source, current, historical]) store.writeChat(chat)
    const controller = new AbortController()
    chatWorkers.set(current.id, { chat: current, controller })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      chatWorkers.delete(current.id)
      server.closeAllConnections()
      server.close()
      store.close()
      rmSync(testWorkspace(store.data), { recursive: true, force: true, maxRetries: 4 })
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      viewport: { width: 390, height: 844 },
    })
    page.setDefaultTimeout(10000)
    const errors: string[] = []
    const requests: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin || url.pathname.includes('example.invalid')) {
        errors.push('Unexpected request ' + url)
        return route.abort()
      }
      if (url.pathname.endsWith('/live')) requests.push(url.pathname)
      return route.continue()
    })
    await page.addInitScript((id) => sessionStorage.setItem('laserlab.conversation', id), source.id)
    await page.goto(origin + '/lab#access=' + pass())
    const list = page.getByRole('region', { name: 'Background agents', exact: true })
    const live = list.getByRole('button', { name: 'Open background agent · ' + child.prompt })
    await live.getByText('Checking layout').waitFor()
    await list.getByText('Missing changelog').waitFor()
    assert.doesNotMatch(await list.innerText(), /Other task completed/)
    assert.equal(await list.getByText('Invalid background link').count(), 1)
    assert(await list.evaluate((node) => node.scrollWidth <= node.clientWidth))
    const clock = live.locator('time')
    const first = await clock.innerText()
    worker.activity.push({ at: Date.now(), label: 'Testing keyboard' })
    worker.status = 'paused'
    await live.getByText('Testing keyboard').waitFor()
    await live.getByText('Paused').waitFor()
    assert.notEqual(await clock.innerText(), first)
    await live.press('Enter')
    const banner = page.getByRole('region', { name: 'Background agent', exact: true })
    await banner.getByText('Paused').waitFor()
    await banner.getByRole('button', { name: 'Parent chat' }).click()
    await list.getByRole('button', { name: 'Stop background agent · ' + child.prompt }).click()
    if (!controller.signal.aborted) await once(controller.signal, 'abort')
    child.end = Date.now()
    child.status = 'Stopped'
    worker.status = 'stopped'
    worker.end = child.end
    store.writeChat(current)
    chatWorkers.delete(current.id)
    await live.getByText('Stopped').waitFor()
    await list.getByText('Missing changelog').waitFor()
    assert.equal(await list.getByRole('button', { name: /Stop background agent/ }).count(), 0)
    const polls = requests.length
    await page.waitForTimeout(1400)
    assert.equal(requests.length, polls)
    assert.equal(network.mock.callCount(), 0)
    assert.deepEqual(errors, [])
  },
)
