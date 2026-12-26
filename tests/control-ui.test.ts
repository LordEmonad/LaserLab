import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import type { ControlSession, ControlView } from '../control'

const mission = 'In orbit · Nova reached Europa'
const practice =
  'Type Nova into Pilot name, select Europa, click Launch mission and report the mission status.'

test(
  'control panel · isolated browser practice, manual actions and reviewed Laser Blue steps on desktop and phone',
  {
    timeout: 90000,
    skip: !existsSync('dist/index.html'),
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = randomUUID()
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const errors: string[] = []
    const suggestions: { withImage: boolean; goal: string }[] = []
    let release!: () => void
    const pendingPlan = new Promise<void>((resolve) => {
      release = resolve
    })
    // A real local browser performs the demo. Only the model is simulated, and
    // its proposed target must actually appear in this snapshot's controls.
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (String(url) !== 'https://api.fortytwo.network/v1/chat/completions' || init.method !== 'POST') {
        errors.push('Unexpected provider request')
        throw new Error('External calls disabled')
      }
      const payload = JSON.parse(String(init.body))
      assert.equal(payload.model, 'fortytwo/laser-blue')
      assert.equal(payload.stream, true)
      const content = payload.messages.at(-1).content
      const { goal, target } = JSON.parse(content[0].text)
      assert.equal(target, 'demo')
      const seen: Pick<ControlView, 'controls' | 'text'> = JSON.parse(
        content[1].text.slice(content[1].text.indexOf('{')),
      )
      const targetId = (label: string) => {
        const control = seen.controls.find((c) => c.label === label)
        assert(control)
        return control.id
      }
      const withImage = content.some((p: { type: string }) => p.type === 'image_url')
      if (withImage) assert.match(content[2].image_url.url, /^data:image\/\w+;base64,/)
      suggestions.push({ goal, withImage })
      if (suggestions.length === 8) await pendingPlan
      // The first session starts with a manual Type. A later test starts on a
      // blank practice page, where the planner must type the name itself.
      const proposal = seen.text.includes(mission)
        ? { summary: mission, done: true, action: null }
        : suggestions.length === 4
          ? {
              summary: 'Set the pilot name to Nova.',
              done: false,
              action: { type: 'type', id: targetId('Pilot name'), text: 'Nova' },
            }
          : seen.text.includes('Ready · Europa selected')
            ? {
                summary: 'Launch the mission.',
                done: false,
                action: { type: 'click', id: targetId('Launch mission') },
              }
            : {
                summary: 'Select Europa as the destination.',
                done: false,
                action: { type: 'click', id: targetId('Europa') },
              }
      const event = (v: unknown) => 'data: ' + JSON.stringify(v) + '\n\n'
      return new Response(
        event({ choices: [{ delta: { content: JSON.stringify(proposal) }, finish_reason: 'stop' }] }) +
          event({ choices: [], usage: { prompt_tokens: 128, completion_tokens: 32 } }) +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 0 })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const origin = 'http://127.0.0.1:' + addr.port
    const prefix = origin + '/api/control/'
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      hasTouch: true,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      permissions: [],
    })
    page.setDefaultTimeout(12000)
    page.on('pageerror', (e) => errors.push(e.message))
    const actions: string[] = []
    let active: Pick<ControlSession, 'id' | 'revision'> | undefined
    await page.route('**/*', (route) => {
      const req = route.request()
      const url = req.url()
      if (!url.startsWith(origin + '/')) {
        errors.push('External request blocked')
        return route.abort()
      }
      if (url.startsWith(prefix)) {
        const op = url.slice(prefix.length)
        // Even accidental clicks must never enumerate windows, run desktop
        // commands, open a project or navigate to the public web.
        if (
          !['open', 'view', 'act', 'plan', 'approve', 'close'].includes(op) ||
          (op === 'open' && req.postDataJSON()?.target?.kind !== 'demo')
        ) {
          errors.push('Non-practice control request blocked')
          return route.abort()
        }
        actions.push(op)
      }
      return route.continue()
    })
    const panel = page.locator('.ctlPanel')
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    const open = page.getByRole('button', { name: 'Browser & computer', exact: true })
    const image = panel.getByAltText('Current browser view')
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/control-' + name + '.png', animations: 'disabled' })
    }
    const act = async (op: string, name: string): Promise<ControlSession | undefined> => {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url() === prefix + op),
        button(name).click(),
      ])
      assert.equal(response.status(), 200, op + ' returned ' + response.status())
      if (op === 'close') {
        active = undefined
        return
      }
      const session: ControlSession = await response.json()
      assert.equal(session.target.kind, 'demo')
      active = { id: session.id, revision: session.revision }
      await panel.getByText('View ' + session.revision, { exact: true }).waitFor()
      await image.evaluate((el) => (el as HTMLImageElement).decode())
      if (op === 'act') {
        assert(session.proposal?.action)
        await button('Approve step').waitFor()
        return act('approve', 'Approve step')
      }
      return session
    }
    const fit = async () => {
      for (const selector of ['body', '.ctlPanel', '.ctlSplit', '.ctlViewer', '.ctlRail']) {
        assert(
          await page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          selector + ' overflowed',
        )
      }
    }
    try {
      await page.goto(origin + '/lab#access=' + pass())
      await open.click()
      assert.equal(await button('Browser').getAttribute('aria-pressed'), 'true')
      assert.equal(await button('Practice').getAttribute('aria-pressed'), 'true')
      await shot('setup')
      await button('Web').click()
      const address = panel.getByRole('textbox', { name: 'Public HTTPS address' })
      await address.fill('http://example.invalid/')
      assert(await button('Open browser').isDisabled())
      await address.fill('https://example.invalid/')
      assert(await button('Open browser').isEnabled())
      await button('Project').click()
      assert(await button('Open browser').isDisabled())
      await button('Computer').click()
      await button('Open practice window').waitFor()
      await button('Open windows').click()
      await button('List open windows').waitFor()
      assert(await button('Connect window').isDisabled())
      assert.equal(actions.length, 0)
      await button('Browser').click()
      const opened = await act('open', 'Open browser')
      assert(opened && opened.view.text.includes('Ready · Luna selected'))
      await fit()
      await shot('practice')
      await act('view', 'Refresh view')
      const pilot = panel.getByRole('textbox', { name: 'Pilot name' })
      assert(await button('Type').isDisabled())
      await pilot.fill('Nova')
      await act('act', 'Type')
      assert.equal(suggestions.length, 0)
      assert.equal(store.spending().spent, 0)

      await button('Laser Blue').click()
      const goal = panel.getByRole('textbox', { name: 'Goal' })
      const include = panel.getByRole('checkbox', { name: 'Include screenshot' })
      assert.equal(await goal.inputValue(), practice)
      assert.equal(await include.isChecked(), false)
      assert.equal(await button('Suggest next step').isDisabled(), true)
      store.configure({ ...store.settings(), budget: 1 })
      const proposed = await act('plan', 'Suggest next step')
      assert.equal(proposed?.proposal?.action?.type, 'click')
      assert(proposed?.view.text.includes('Ready · Luna selected'))
      assert.deepEqual(suggestions, [{ goal: practice, withImage: false }])
      await button('Approve step').waitFor()
      await shot('proposal')
      await button('Dismiss').click()
      assert.equal(await button('Approve step').count(), 0)
      assert.equal(actions.filter((a) => a === 'approve').length, 1)
      await include.check()
      const second = await act('plan', 'Suggest next step')
      assert(second?.view.text.includes('Ready · Luna selected'))
      assert.deepEqual(suggestions[1], { goal: practice, withImage: true })
      const approved = await act('approve', 'Approve step')
      assert(approved?.view.text.includes('Ready · Europa selected'))
      assert.equal(await button('Approve step').count(), 0)
      await button('Controls').click()
      const launched = await act('act', 'Launch mission')
      assert(launched?.view.text.includes(mission))
      await shot('orbit')
      await button('Laser Blue').click()
      if (await include.isChecked()) await include.uncheck()
      const complete = await act('plan', 'Suggest next step')
      assert(complete?.proposal?.done)
      assert.equal(await button('Approve step').count(), 0)
      assert.equal(suggestions.length, 3)
      assert.equal(suggestions[2].withImage, false)
      assert.equal(store.spending().reserved, 0)
      assert.equal(store.chatList().length, 0)
      await button('Activity').click()
      await panel.getByText('Session activity', { exact: true }).waitFor()
      await panel.locator('summary').filter({ hasText: 'Page text' }).click()
      await panel.getByText(mission, { exact: false }).first().waitFor()
      await shot('activity')
      const download = page.waitForEvent('download')
      await button('Download report').click()
      const report = await download
      assert.match(report.suggestedFilename(), /\.html$/)
      let html = ''
      for await (const chunk of await report.createReadStream()) html += chunk.toString()
      assert(html.includes(mission))
      assert(html.includes('data:image/jpeg;base64,'))
      assert(!html.toLowerCase().includes('<script'))
      await report.delete()
      await act('close', 'Change target')
      const reset = await act('open', 'Open browser')
      assert(reset && reset.id !== opened.id)
      await button('Laser Blue').click()
      await button('Test mode').click()
      const limit = panel.getByRole('combobox', { name: 'Step limit' })
      assert.equal(await limit.inputValue(), '3')
      await limit.selectOption('6')
      assert.equal(await include.isChecked(), false)
      await shot('test-mode')
      const completed = page.waitForResponse(
        async (r) => r.url() === prefix + 'plan' && r.ok() && !!(await r.json()).proposal?.done,
      )
      await button('Run test').click()
      const automated: ControlSession = await (await completed).json()
      assert.equal(automated.id, reset.id)
      assert(automated.view.text.includes(mission))
      await panel.getByText(/3 actions applied/).waitFor()
      assert.equal(suggestions.length, 7)
      assert(suggestions.slice(3).every((s) => !s.withImage))
      assert.deepEqual(actions.slice(-7), ['plan', 'approve', 'plan', 'approve', 'plan', 'approve', 'plan'])
      assert.equal(store.spending().reserved, 0)
      await shot('completed')
      await button('Activity').click()
      const ended = page.waitForResponse((r) => r.url() === prefix + 'close')
      await button('Attach to chat').click()
      assert((await ended).ok())
      active = undefined
      await panel.waitFor({ state: 'hidden' })
      const draft = page.getByRole('textbox', { name: 'Message', exact: true })
      assert.match(await draft.inputValue(), /Browser & computer/)
      assert((await draft.inputValue()).includes(automated.view.title))
      const remove = page.getByRole('button', { name: 'Remove browser-view.jpg', exact: true })
      await remove.waitFor()
      assert.equal(store.chatList().length, 0)
      await shot('attachment')
      await remove.click()
      await draft.fill('')

      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: 'Open navigation', exact: true }).tap()
      await open.tap()
      await button('Open browser').waitFor()
      await shot('phone-setup')
      const reopened = await act('open', 'Open browser')
      assert.notEqual(reopened?.id, opened.id)
      assert(reopened?.view.text.includes('Ready · Luna selected'))
      await fit()
      await shot('phone')
      await pilot.fill('Nova')
      await act('act', 'Type')
      await act('act', 'Europa')
      const mobile = await act('act', 'Launch mission')
      assert(mobile?.view.text.includes(mission))
      const bounds = await image.boundingBox()
      assert(bounds)
      // A misplaced tap may reach review, never the browser itself. Rejection
      // should preserve the current mission and allow the next tap.
      await image.tap({ position: { x: bounds.width * 0.2, y: bounds.height * 0.5 } })
      await button('Approve step').waitFor()
      const rejected = page.waitForResponse((r) => r.url() === prefix + 'approve')
      await button('Approve step').click()
      assert.equal((await rejected).status(), 422)
      await panel.getByText(/missed the canvas/).waitFor()
      assert.equal(await button('Approve step').count(), 0)
      const refreshed = await act('view', 'Refresh view')
      assert(refreshed?.view.text.includes(mission))
      await image.tap({ position: { x: bounds.width * 0.7, y: bounds.height * 0.5 } })
      await button('Approve step').waitFor()
      await shot('phone-point')
      const point = await act('approve', 'Approve step')
      assert.match(point?.view.text ?? '', /Probe position/)
      await panel.getByRole('combobox', { name: 'Browser key' }).selectOption('ArrowRight')
      const moved = await act('act', 'Send key')
      assert.match(moved?.view.text ?? '', /Probe position/)
      assert.notEqual(point?.view.text, moved?.view.text)
      // Stop while a proposed next action is in flight. The finished plan must
      // never result in an approval or another request.
      await button('Laser Blue').tap()
      await button('Test mode').tap()
      await button('Run test').tap()
      await button('Stop').tap()
      release()
      await panel.getByText(/Test stopped.*0 actions applied/).waitFor()
      assert.equal(actions.at(-1), 'plan')
      assert.equal(await button('Approve step').count(), 0)
      await page.setViewportSize({ width: 320, height: 640 })
      await fit()
      const closed = page.waitForResponse((r) => r.url() === prefix + 'close')
      await button('Close control panel').tap()
      assert((await closed).ok())
      active = undefined
      await panel.waitFor({ state: 'hidden' })
      assert.equal(actions.filter((a) => a === 'close').length, 3)
      assert.equal(actions.filter((a) => a === 'approve').length, 12)
      assert.equal(suggestions.length, 8)
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('error')
      console.error(errors, actions)
      throw e
    } finally {
      release()
      // If an assertion interrupts a practice session, terminate its isolated
      // browser before the host and its authenticated test page shut down.
      if (active)
        await page.request
          .post(prefix + 'close', { data: active, headers: { origin }, maxRedirects: 0 })
          .catch(() => {})
    }
  },
)
