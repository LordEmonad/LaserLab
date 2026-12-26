import test from 'node:test'
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { once } from 'node:events'
import { chromium } from 'playwright'
import type { Conversation } from '../chat'
import { activitySnapshot, observeChat, forgetChat } from '../server/activity'
import { testWorkspace } from './testWorkspace'

function fixture(title: string): Conversation {
  const now = Date.now()
  return {
    id: randomUUID(),
    updated: now,
    title,
    turns: [
      {
        id: randomUUID(),
        prompt: 'Private prompt',
        answer: 'Private answer',
        start: now,
        attachments: [],
        status: 'Private status',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        actions: [],
        sources: [],
        omitted: 0,
        usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, calls: 0, searches: 0 },
      },
    ],
  }
}

test('background work · content-free feed, retry-safe projection, routine deduplication and deletion', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE desk(id TEXT,kind TEXT,body TEXT)')
  const c = fixture('Private chat')
  const t = c.turns[0]
  try {
    observeChat(c)
    assert.equal(activitySnapshot(db).items[0].status, 'Running')
    t.end = Date.now()
    t.status = 'Interrupted'
    t.error = 'Private error'
    observeChat(c)
    const first = activitySnapshot(db)
    assert.equal(first.items.length, 1)
    assert.equal(first.items[0].status, 'Interrupted')
    assert(!JSON.stringify(first).includes('Private'))
    db.prepare("INSERT INTO desk VALUES(?,'job',?)").run(
      randomUUID(),
      JSON.stringify({
        created: t.start - 1,
        conversation: c.id,
        log: 'Private log',
        routine: 'Private routine',
        status: 'running',
      }),
    )
    db.exec('CREATE TABLE local_media_jobs(id TEXT,status TEXT,body TEXT)')
    db.prepare("INSERT INTO local_media_jobs VALUES(?,'complete',?)").run(
      randomUUID(),
      JSON.stringify({
        created: t.start,
        updated: t.end,
        chatId: c.id,
        prompt: 'Private direction',
        provider: 'codex',
        kind: 'image',
      }),
    )
    const data = activitySnapshot(db)
    assert.deepEqual(
      data.items.map((row) => row.kind),
      ['Routine', 'ChatGPT image'],
    )
    assert(!JSON.stringify(data).includes('Private'))
    db.exec('DELETE FROM desk')
    assert.equal(activitySnapshot(db).items.length, 2)
    forgetChat(c.id)
    assert.equal(activitySnapshot(db).items.length, 1)
  } finally {
    forgetChat(c.id)
    db.close()
  }
})

test(
  'background activity · authenticated feed, private alerts, phone navigation, unsent drafts and reconnect',
  { timeout: 95000, skip: !existsSync('dist/index.html') },
  async () => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const c = fixture('Orbit · launch checklist')
    const d = fixture('Night ferry · first draft')
    store.writeChat(c)
    store.writeChat(d)
    const job = randomUUID()
    store.db.prepare("INSERT INTO desk VALUES(?,'job',?)").run(
      job,
      JSON.stringify({
        id: job,
        created: Date.now(),
        title: 'Compare flight paths',
        attempt: 1,
        status: 'passed',
        end: Date.now(),
        log: 'Private log',
      }),
    )
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const base = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    try {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      p.setDefaultTimeout(12000)
      const errors: string[] = []
      p.on('pageerror', (e) => errors.push(e.message))
      const button = (name: string) => p.getByRole('button', { name, exact: true })
      // The browser permission and notification service are simulated. The UI,
      // worker, SQLite store, authentication and browser navigation are real.
      await p.addInitScript({
        content: `{
        const log=[]
        Object.assign(window,{log})
        Object.defineProperty(window,'Notification',{value:class {
          static permission='default'
          static async requestPermission(){log.push('request');return this.permission='granted'}
          constructor(title,options){log.push(JSON.stringify({title,options}))}
          close(){}
        }})
      }`,
      })
      const logged = () => p.evaluate(() => Reflect.get(window, 'log') as string[])
      assert.equal((await p.request.get(base + '/api/activity')).status(), 401)
      await p.goto(base + '/lab#access=' + pass())
      const open = button('Background activity')
      await open.click()
      const sheet = p.getByRole('dialog', { name: 'Background activity' })
      await sheet.getByText(c.title).waitFor()
      await sheet.getByText('2 active · 0 new').waitFor()
      assert.deepEqual(await logged(), [])
      const response = await p.request.get(base + '/api/activity')
      assert.equal(response.status(), 200)
      assert.equal(response.headers()['cache-control'], 'no-store')
      assert(!/Private|Orbit|Night ferry|Compare flight paths/.test(await response.text()))
      await sheet.getByLabel('Browser alerts').click()
      await sheet.locator('input:checked').waitFor()
      assert.deepEqual(await logged(), ['request'])
      await button('Close activity').click()
      await p.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }))
      c.turns[0].end = Date.now()
      c.turns[0].status = 'Complete'
      store.writeChat(c)
      await open.click()
      await sheet.getByText('1 active · 1 new').waitFor()
      await p.waitForFunction(() => Reflect.get(window, 'log').length === 2)
      const notification = (await logged())[1]
      assert(!/Private|Orbit|Night ferry|Compare flight paths/.test(notification))
      assert(!notification.includes(c.id))
      await p.evaluate(() => Reflect.deleteProperty(document, 'hidden'))
      await sheet.getByLabel('Browser alerts').uncheck()
      await button('Mark all read').click()
      await sheet.getByText('1 active · 0 new').waitFor()
      await button('Close activity').click()
      await p.setViewportSize({ width: 375, height: 740 })
      const composer = p.locator('.composer textarea').first()
      await composer.fill('Keep this draft here')
      await open.click()
      await sheet.getByText(c.title).click()
      await p.getByText('Private answer', { exact: true }).first().waitFor()
      await open.click()
      await sheet.getByText('Resume unsent draft').click()
      await p.waitForFunction(
        () =>
          document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value === 'Keep this draft here',
      )
      await open.click()
      for (const width of [320, 375, 430]) {
        await p.setViewportSize({ width, height: 680 })
        assert(
          await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          width + 'px activity overflow',
        )
        assert(
          await open.evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
          width + 'px trigger overflow',
        )
      }
      await sheet.getByText('Checks', { exact: true }).click()
      await p.getByRole('heading', { name: 'Compare flight paths' }).waitFor()
      await button('Back to chat').click()
      await open.click()
      await p.route('**/api/activity', (route) => route.abort('failed'))
      await p.evaluate(() => window.dispatchEvent(new Event('online')))
      await button('Retry').waitFor()
      await p.unroute('**/api/activity')
      d.turns[0].end = Date.now()
      d.turns[0].status = 'Stopped'
      store.writeChat(d)
      await button('Retry').click()
      await sheet.getByText('0 active · 1 new').waitFor()
      assert.equal((await logged()).length, 2)
      await p.reload()
      await open.click()
      await sheet.getByText('0 active · 1 new').waitFor()
      assert.deepEqual(await logged(), [])
      await button('Close activity').click()
      const failed = randomUUID()
      store.db.prepare("INSERT INTO local_media_jobs VALUES(?,'failed',?)").run(
        failed,
        JSON.stringify({
          created: Date.now(),
          updated: Date.now(),
          id: failed,
          status: 'failed',
          prompt: 'Moonlit sky',
          kind: 'image',
          progress: 'Generation failed',
          error: 'Mock worker unavailable',
        }),
      )
      await open.click()
      await sheet.getByText('Image', { exact: true }).click()
      const library = p.getByRole('dialog', { name: 'Local library' })
      await library.waitFor()
      await library.getByText('Mock worker unavailable', { exact: true }).first().waitFor()
      await button('Close local library').click()
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
      server.closeAllConnections()
      server.close()
      store.close()
      await rm(testWorkspace(store.data), { recursive: true, force: true })
    }
  },
)
