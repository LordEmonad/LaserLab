import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, webkit, type Locator } from 'playwright'
import type { ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

const fits = (element: Locator) =>
  element.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return box.left >= -1 && box.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1
  })

test(
  'Agent access · per-message permissions, Plan, YOLO, Persistent, replay and independent background chats',
  { skip: !existsSync('dist/index.html'), timeout: 90000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const remote = t.mock.method(globalThis, 'fetch', async () => {
      throw Error('Provider disabled in this UI test')
    })
    const store = await import('../server/store')
    const { createApp, pass } = await import('../server/app')
    const root = testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 5 })
    store.saveStudioConfig({ ...store.studioConfig().values, webDefault: true })
    const projects = ['North', 'South'].map((name) => {
      const id = randomUUID()
      const target = join(root, name)
      mkdirSync(target)
      store.saveProject({
        id,
        name,
        target,
        kind: 'repository',
        adapter: 'web',
        environment: 'test',
        goals: '',
      })
      return id
    })
    const fixture = (prompt: string, project?: string, at = Date.now()): Conversation => ({
      id: randomUUID(),
      title: prompt,
      updated: at,
      turns: [
        {
          id: randomUUID(),
          prompt,
          project,
          model: 'fortytwo/laser-blue',
          effort: 'medium',
          answer: 'Recorded ' + prompt,
          start: at - 50,
          end: at,
          status: 'Complete',
          attachments: [],
          web: false,
          sources: [],
          activity: [],
          actions: [],
          omitted: 0,
          usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 },
        },
      ],
    })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.closeAllConnections()
      server.close()
      store.close()
      rmSync(testWorkspace(root), { recursive: true, force: true, maxRetries: 4 })
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    for (const engine of [chromium, webkit]) {
      const mobile = engine === webkit
      await t.test(
        mobile ? 'WebKit touch' : 'Desktop',
        { skip: mobile && !existsSync(webkit.executablePath()) },
        async (sub) => {
          const source = fixture('/goal Check the archived draft.', projects[0], Date.now() - 4000000)
          store.writeChat(source)
          const jobPrompt = 'Update the layout and check it before replying.'
          const browser = await engine.launch({
            channel: !mobile && process.platform === 'win32' ? 'msedge' : undefined,
          })
          sub.after(() => browser.close())
          const page = await browser.newPage({
            viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 900 },
            hasTouch: mobile,
            isMobile: mobile,
            reducedMotion: 'reduce',
            serviceWorkers: 'block',
          })
          page.setDefaultTimeout(9000)
          const errors: string[] = []
          page.on('pageerror', (error) => errors.push(error.message))
          await page.route('**/*', (route) =>
            route
              .request()
              .url()
              .startsWith(origin + '/')
              ? route.continue()
              : route.abort(),
          )
          // Replay a job through the same live polling path used after an SSE disconnect.
          let liveJob: ChatTurn | undefined
          let requests = 0
          let sends = 0
          const chatUrl = origin + '/api/chat/' + source.id
          await page.route(chatUrl + '/stream', (route) => route.fulfill({ status: 204 }))
          await page.route(chatUrl + '/live', (route) => route.fulfill({ json: liveJob }))
          await page.route('**/api/chat/send', async (route) => {
            requests++
            const body = route.request().postDataJSON()
            if (body.prompt === jobPrompt && body.yolo && body.persistent && !body.background) {
              const turn = fixture(body.prompt, body.project).turns[0]
              // This job has exceeded the former time, round and request caps.
              turn.start = turn.end! - 3905000
              turn.usage.calls = 31
              turn.usage.cost = 0.000123
              turn.job = {
                yolo: true,
                persistent: true,
                round: 7,
                state: 'complete',
              }
              store.writeChat({ ...source, turns: [...source.turns, turn] })
              liveJob = {
                ...turn,
                answer: '',
                end: undefined,
                status: 'Working',
                job: { ...turn.job, state: 'working' },
              }
              return route.fulfill({ json: { ...source, turns: [...source.turns, liveJob] } })
            }
            if (!body.background)
              return route.fulfill({ status: 400, json: { error: 'Intercepted request' } })
            const child = fixture(body.prompt, body.project)
            store.writeChat(child)
            await route.fulfill({ json: child })
          })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const message = page.getByRole('textbox', { name: 'Message', exact: true })
          const panel = page.getByRole('dialog', { name: 'Agent access' })
          const checkbox = (name: string) => panel.getByRole('checkbox', { name, exact: true })
          const edit = checkbox('Edit files'),
            shell = checkbox('Run commands'),
            yolo = checkbox('YOLO'),
            persistent = checkbox('Persistent'),
            background = checkbox('Run in background')
          const notice = page.locator('.agentJobNotice')
          const status = page.getByRole('region', { name: 'Job status', exact: true })
          const access = () => button('Agent access').click()
          const apply = () => button('Apply to this message').click()
          const close = () => panel.getByRole('button', { name: 'Close', exact: true }).click()
          const send = async () => {
            assert.equal(requests, sends, 'submitted a request before the user pressed Send')
            sends++
            const [r] = await Promise.all([
              page.waitForResponse((r) => r.url().endsWith('/api/chat/send')),
              button('Send message').click(),
            ])
            return r.request().postDataJSON()
          }
          const assertNoGrants = (
            body: Record<string, unknown>,
            mode: 'ordinary' | 'persistent' = 'ordinary',
          ) => {
            for (const key of ['yolo', 'allowAgentEdits', 'allowAgentShell', 'background'])
              assert.equal(body[key], undefined, 'unexpected grant on a later request: ' + key)
            assert.equal(body.allowShell, false)
            assert.equal(body.persistent, mode === 'persistent' ? true : undefined)
            if (mode === 'persistent') {
              assert.equal(body.web, false)
              assert.equal(body.allowWorkspace, false)
              assert.equal(body.auto, undefined)
            }
          }
          await page.goto(origin + '/lab#access=' + pass())
          await access()
          assert(await edit.isDisabled())
          assert(await shell.isDisabled())
          assert(await yolo.isDisabled())
          assert(await persistent.isEnabled())
          assert(await background.isEnabled())
          await close()
          await button('Choose project folder').click()
          await page.locator('dialog .pickLine').filter({ hasText: 'North' }).click()
          await access()
          await yolo.check()
          await persistent.check()
          await apply()
          await button('Choose project folder').click()
          await page.locator('dialog .pickLine').filter({ hasText: 'South' }).click()
          await access()
          assert(!(await edit.isChecked()))
          assert(!(await shell.isChecked()))
          assert(!(await yolo.isChecked()))
          assert(!(await persistent.isChecked()))
          await close()
          await page.evaluate((id) => sessionStorage.setItem('laserlab.conversation', id), source.id)
          await page.reload()
          await page.getByText(source.turns[0].answer, { exact: true }).waitFor()
          await button('Plan mode').click()
          await access()
          assert(await edit.isDisabled())
          assert(await shell.isDisabled())
          assert(await yolo.isDisabled())
          assert(await persistent.isEnabled())
          assert(await background.isEnabled())
          await close()
          await button('Plan mode').click()
          await message.fill('Review only. Check the proposal.')
          await access()
          assert(await edit.isDisabled())
          assert(await shell.isDisabled())
          assert(await yolo.isDisabled())
          await close()
          await message.fill('Use two subagents to update this project')
          await access()
          await edit.check()
          await shell.check()
          await apply()
          await button('Reuse prompt').click()
          // Restored text that looks like a slash shortcut must never arm a job.
          assert.equal(await message.inputValue(), source.turns[0].prompt)
          assert.equal(await notice.count(), 0)
          await message.fill('Check the archived draft.')
          await access()
          assert(!(await edit.isChecked()))
          assert(!(await shell.isChecked()))
          await edit.check()
          await shell.check()
          await apply()
          const first = await send()
          assert.equal(first.project, projects[0])
          assert.equal(first.id, source.id)
          assert.equal(first.allowAgentEdits, true)
          assert.equal(first.allowAgentShell, true)
          assert.equal(first.allowShell, false)
          assert.equal(first.background, undefined)
          assert.equal(first.auto, undefined)
          assert.equal(first.allowWorkspace, false)
          assert.equal(first.allowBrief, false)
          // A failed submission cannot leave these permissions armed for a retry.
          await page.getByText('Intercepted request', { exact: false }).waitFor()
          const retry = await send()
          assertNoGrants(retry)
          if (mobile) await page.setViewportSize({ width: 375, height: 830 })
          await message.fill(jobPrompt)
          await access()
          await edit.check()
          await yolo.check()
          for (const grant of [edit, shell]) {
            assert(await grant.isChecked())
            assert(await grant.isDisabled())
          }
          await yolo.uncheck()
          assert(await edit.isChecked(), 'a manually checked permission should stay checked')
          assert(!(await shell.isChecked()), 'inferred command access should reset with YOLO')
          await yolo.check()
          await persistent.check()
          assert(await fits(panel), 'agent controls exceed viewport')
          await apply()
          await notice.waitFor()
          for (const label of ['YOLO on', 'Persistent', 'No fixed time or request limit', 'credits', 'Stop'])
            assert((await notice.innerText()).includes(label), 'missing disclosure: ' + label)
          const oldLimits =
            /4 rounds|24 model requests|15 minutes|round \d+\/\d+|calls \d+\/\d+|NaN|undefined/i
          assert.doesNotMatch(await notice.innerText(), oldLimits)
          assert(await fits(notice), 'composer disclosure exceeds viewport')
          assert.equal(await button('Web search').getAttribute('aria-pressed'), 'false')
          assert(await button('Web search').isDisabled())
          const job = await send()
          assert.equal(job.prompt, jobPrompt)
          assert.equal(job.id, source.id)
          assert.equal(job.parent, source.turns[0].id)
          assert.equal(job.project, projects[0])
          assert.equal(job.yolo, true)
          assert.equal(job.persistent, true)
          assert.equal(job.allowAgentEdits, true)
          assert.equal(job.allowAgentShell, true)
          assert.equal(job.allowShell, false)
          assert.equal(job.web, false)
          assert.equal(job.background, undefined)
          assert.equal(job.auto, undefined)
          const phase = status.getByRole('status')
          await phase.filter({ hasText: 'Working' }).waitFor()
          assert.equal(await notice.count(), 0)
          assert.match(await status.locator('time').innerText(), /elapsed/)
          for (const label of ['YOLO', 'Persistent', 'Round 7', '31 model requests', '$0.000123 est.'])
            await status.getByText(label, { exact: true }).waitFor()
          assert.doesNotMatch(await status.innerText(), oldLimits)
          assert(await fits(status), 'job status exceeds viewport')
          assert(liveJob?.job)
          liveJob.job.state = 'resting'
          liveJob.job.wakeAt = Date.now() + 90000
          await phase.filter({ hasText: 'Resting' }).waitFor()
          const rest = await status.locator('.jobRest').innerText()
          assert.match(rest, /Next check in 1m \d+s/)
          assert.match(rest, /No tokens used while waiting/)
          assert.match(rest, /Steer to wake now/)
          assert(await fits(status), 'resting status exceeds viewport')
          liveJob = store.readChat(source.id)?.turns.at(-1)
          await phase.filter({ hasText: 'Complete' }).waitFor()
          assert.equal(await status.locator('time').innerText(), '1h 5m 5s elapsed')
          assert.equal(await status.locator('.jobRest').count(), 0)

          await message.fill('Summarize the last result.')
          assertNoGrants(await send())
          await page.getByText('Intercepted request', { exact: false }).waitFor()
          await access()
          await persistent.check()
          await apply()
          assertNoGrants(await send(), 'persistent')
          await page.getByText('Intercepted request', { exact: false }).waitFor()
          assert.equal(await notice.count(), 0)
          await page.reload()
          await status.waitFor()
          assert.equal(await phase.innerText(), 'Complete')
          assert.equal(await status.locator('time').innerText(), '1h 5m 5s elapsed')
          assert.doesNotMatch(await status.innerText(), oldLimits)
          assert.equal(await notice.count(), 0)
          // Reusing a saved YOLO prompt also clears any options on an unrelated draft.
          await message.fill('An unrelated draft')
          await access()
          await yolo.check()
          await persistent.check()
          await apply()
          await page
            .locator('article.turn')
            .filter({ has: status })
            .getByRole('button', { name: 'Reuse prompt', exact: true })
            .click()
          assert.equal(await message.inputValue(), jobPrompt)
          assert.equal(await notice.count(), 0)
          assertNoGrants(await send())

          // Slash shortcuts prepare a goal for review. They cannot reuse previously armed grants.
          await message.fill('/goal')
          await page.getByText('Type your goal after /goal.', { exact: true }).waitFor()
          assert(await button('Send message').isDisabled())
          assert.equal(await notice.count(), 0)
          await message.fill('Prepare the layout changes.')
          await access()
          await edit.check()
          await shell.check()
          await background.check()
          await yolo.check()
          await apply()
          assert.match(await notice.innerText(), /Single pass/)
          for (const shortcut of ['/goal', '/persistent']) {
            const goal = 'Review the layout for accessibility.'
            await message.fill(shortcut + ' ' + goal)
            await notice.filter({ hasText: 'Persistent' }).waitFor()
            assert.doesNotMatch(await notice.innerText(), /YOLO|Background/)
            assert.equal(await message.inputValue(), goal)
            const request = await send()
            assert.equal(request.prompt, goal)
            assert.equal(request.id, source.id)
            assertNoGrants(request, 'persistent')
            await page.getByText('Intercepted request', { exact: false }).waitFor()
            assert.equal(await notice.count(), 0)
          }
          assertNoGrants(await send())
          await button('Permissions').click()
          await page.getByRole('checkbox', { name: /Run shell commands/ }).check()
          await button('Enable hands-free').click()
          const mainOnly = await send()
          assert.equal(mainOnly.allowShell, true)
          assert.equal(mainOnly.allowAgentShell, undefined)
          assert.equal(mainOnly.allowAgentEdits, undefined)
          await page.setViewportSize({ width: 375, height: 830 })
          await message.fill('Independent research')
          await access()
          await background.check()
          await shell.check()
          assert(await fits(panel), 'background controls exceed viewport')
          await apply()
          assert.equal(await button('Web search').getAttribute('aria-pressed'), 'false')
          const child = await send()
          assert.equal(child.background, true)
          assert.equal(child.web, false)
          assert.equal(child.id, undefined)
          assert.equal(child.parent, undefined)
          assert.equal(child.allowAgentEdits, undefined)
          assert.equal(child.allowAgentShell, true)
          assert.equal(child.allowShell, false)
          await button('Open background chat').waitFor()
          assert.equal(await page.evaluate(() => sessionStorage.getItem('laserlab.conversation')), source.id)
          assert.equal(await message.inputValue(), '')
          assert(await button('New chat').isVisible())
          await access()
          assert(!(await background.isChecked()))
          assert(!(await shell.isChecked()))
          await close()
          await button('Open background chat').click()
          await page.getByText('Recorded Independent research', { exact: true }).waitFor()
          await message.fill('Check the layout in a separate chat.')
          await access()
          await background.check()
          await yolo.check()
          await persistent.check()
          await apply()
          assert.match(await notice.innerText(), /Background/)
          const independent = await send()
          assert.equal(independent.background, true)
          assert.equal(independent.yolo, true)
          assert.equal(independent.persistent, true)
          assert.equal(independent.allowAgentEdits, true)
          assert.equal(independent.allowAgentShell, true)
          assert.equal(independent.id, undefined)
          assert.equal(independent.parent, undefined)
          assert.equal(independent.allowShell, false)
          assert.equal(independent.web, false)
          await button('Open background chat').waitFor()
          assert.equal(await notice.count(), 0)
          await message.fill('Keep this local only')
          await access()
          assert(await edit.isDisabled())
          assert(await shell.isDisabled())
          assert(await background.isDisabled())
          assert(await yolo.isDisabled())
          assert(await persistent.isDisabled())
          await close()
          assert.equal(requests, sends, 'unexpected automatic request')
          assert.equal(remote.mock.callCount(), 0)
          assert.deepEqual(errors, [])
        },
      )
    }
  },
)
