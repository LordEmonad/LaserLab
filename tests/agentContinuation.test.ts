import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import type { AgentRun, ChatTurn, Conversation } from '../chat'
import { testWorkspace } from './testWorkspace'

test(
  'Follow up with a finished agent or resume an interrupted swarm in the same chat with fresh permissions',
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
    const project = randomUUID()
    const target = join(root, 'Project')
    mkdirSync(target)
    store.saveProject({
      id: project,
      name: 'Project',
      target,
      kind: 'repository',
      adapter: 'web',
      environment: 'test',
      goals: '',
    })
    const now = Date.now()
    const model = 'fortytwo/laser-blue'
    const usage = { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 }
    function worker(description: string, status: AgentRun['status'], parent?: AgentRun): AgentRun {
      return {
        id: randomUUID(),
        parent: parent?.id,
        depth: parent ? parent.depth + 1 : 1,
        description,
        prompt: 'Private worker prompt',
        answer: 'Private worker reply',
        agent: 'explore',
        model,
        activity: [],
        usage,
        status,
        start: now - 200,
        end: now - 100,
      }
    }
    const lead = worker('Lead', 'done')
    const first = worker('Inventory', 'done', lead)
    const second = worker('Style', 'failed', lead)
    const latest: ChatTurn = {
      id: randomUUID(),
      prompt: 'Later message',
      answer: 'A later reply',
      model,
      effort: 'medium',
      project,
      status: 'Complete',
      start: now - 50,
      end: now,
      usage,
      attachments: [],
      omitted: 0,
      actions: [],
      web: false,
      activity: [],
      sources: [],
    }
    const earlier: ChatTurn = {
      ...latest,
      id: randomUUID(),
      prompt: 'Original job',
      answer: 'Finished',
      start: now - 300,
      end: now - 100,
      agents: [lead, first, second, worker('Nested', 'done', first), worker('Stopped', 'stopped', lead)],
      job: { persistent: true, yolo: true, swarm: true, state: 'complete', round: 1 },
      allowAgentEdits: true,
      allowAgentShell: true,
    }
    const source: Conversation = {
      id: randomUUID(),
      title: 'Job follow-up',
      updated: now,
      turns: [earlier, latest],
    }
    store.writeChat(source)
    const interrupted: ChatTurn = {
      ...earlier,
      id: randomUUID(),
      status: 'Interrupted',
      prompt: 'Update the navigation.',
      steering: [{ id: randomUUID(), at: now - 183, text: 'Keep the sidebar.' }],
      agents: [
        {
          ...lead,
          status: 'stopped',
          activity: [
            { at: now - 178, label: 'Instruction queued', detail: 'Preserve the footer.' },
            { at: now - 164, tool: 'run_shell', label: 'Check', args: 'Private command' },
          ],
        },
        {
          ...first,
          activity: [{ at: now - 130, label: 'Instruction queued', detail: 'Only for this worker' }],
          changes: [
            {
              state: 'applied',
              paths: ['old/file.txt'],
              diff: 'Private diff',
              notes: [],
              checks: [],
              baseline: 0,
              candidate: 0,
            },
          ],
        },
        second,
      ],
      job: { persistent: true, yolo: true, swarm: true, state: 'stopped', round: 3 },
    }
    const failed: ChatTurn = {
      ...latest,
      id: randomUUID(),
      status: 'Failed',
      prompt: 'Check the layout.',
      job: { persistent: true, yolo: true, swarm: true, state: 'failed', round: 1 },
    }
    const recovery: Conversation = {
      ...source,
      id: randomUUID(),
      title: 'Swarm recovery',
      turns: [
        { ...failed, id: randomUUID(), prompt: 'Copied job', job: { ...failed.job!, forked: true } },
        {
          ...failed,
          id: randomUUID(),
          prompt: 'Linked job',
          background: { chat: source.id, description: 'Linked worker' },
        },
        { ...failed, id: randomUUID(), prompt: 'Local job', localOnly: true },
        { ...failed, id: randomUUID(), prompt: 'Keep this local only' },
        { ...failed, id: randomUUID(), prompt: 'Job with notes', notes: 'Local notes' },
        failed,
        interrupted,
        latest,
      ],
    }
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
          const browser = await engine.launch({
            channel: !mobile && process.platform === 'win32' ? 'msedge' : undefined,
          })
          sub.after(() => browser.close())
          const page = await browser.newPage({
            viewport: mobile ? { width: 375, height: 830 } : { width: 1280, height: 900 },
            isMobile: mobile,
            hasTouch: mobile,
            reducedMotion: 'reduce',
            serviceWorkers: 'block',
          })
          page.setDefaultTimeout(7000)
          const errors: string[] = []
          page.on('pageerror', (err) => errors.push(err.message))
          await page.route('**/*', (route) =>
            route
              .request()
              .url()
              .startsWith(origin + '/')
              ? route.continue()
              : route.abort(),
          )
          const requests: Record<string, unknown>[] = []
          await page.route('**/api/chat/send', async (route) => {
            const request = route.request().postDataJSON()
            requests.push(request)
            if (request.resumeJob && request.includeJobResults) {
              const resumed: ChatTurn = {
                ...latest,
                id: randomUUID(),
                prompt: request.prompt,
                answer: 'Recovery complete',
                resumeJob: request.resumeJob,
                includeJobResults: true,
                job: { persistent: false, yolo: false, swarm: true, state: 'complete', round: 1 },
              }
              const saved = { ...recovery, turns: [...recovery.turns, resumed] }
              store.writeChat(saved)
              return route.fulfill({ json: saved })
            }
            await route.fulfill({ status: 400, json: { error: 'Intercepted follow-up' } })
          })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const message = page.getByRole('textbox', { name: 'Message', exact: true })
          await page.goto(origin + '/lab#access=' + pass())
          await message.waitFor()
          await page.evaluate(
            ({ id, key, project, target }) => {
              localStorage.setItem(
                'laserlab.agentDefaults.' + key,
                JSON.stringify({ persistent: true, background: true, trusted: [{ id: project, target }] }),
              )
              localStorage.setItem(
                'laserlab.permissions.v1.' + key,
                JSON.stringify({
                  checks: true,
                  renders: false,
                  browser: false,
                  web: false,
                  shell: true,
                  edits: project,
                  credits: 0,
                }),
              )
              sessionStorage.setItem('laserlab.conversation', id)
            },
            { id: source.id, key: store.workspaceId(), project, target },
          )
          await page.reload()
          const picker = page.getByRole('combobox', { name: 'Finished agent', exact: true })
          const controls = page.locator('.agentFollowup')
          const follow = controls.getByRole('button', { name: 'Follow up with agent' })
          await picker.waitFor()
          assert.deepEqual(
            await picker
              .locator('option')
              .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value)),
            [first.id, second.id],
          )
          assert(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
          await picker.selectOption(second.id)
          const dialog = page.getByRole('dialog', { name: 'Agent access' })
          const grant = (name: string) => dialog.getByRole('checkbox', { name, exact: true })
          await message.fill('Keep this unsent draft')
          await follow.click()
          assert.equal(await message.inputValue(), 'Keep this unsent draft')
          assert.equal(await dialog.count(), 0)
          await message.clear()
          await follow.click()
          await dialog.getByText(/Style/).waitFor()
          for (const label of [
            'YOLO',
            'Persistent',
            'Swarm',
            'Run in background',
            'Edit files',
            'Run commands',
          ])
            assert.equal(await grant(label).isChecked(), false, label)
          for (const label of ['Swarm', 'Run in background']) assert(await grant(label).isDisabled())
          await button('Apply to this message').click()
          assert.equal(await message.inputValue(), '')
          const notice = page.locator('.agentJobNotice')
          await notice.filter({ hasText: second.id.slice(0, 8) }).waitFor()
          const instruction = 'Compare the two layout options.'
          await message.fill(instruction)
          assert.equal(requests.length, 0)
          const send = async () => {
            const response = page.waitForResponse('**/api/chat/send')
            await button('Send message').click()
            await response
            await page.getByText('Intercepted follow-up').first().waitFor()
            return requests.at(-1)!
          }
          const body = await send()
          assert.equal(body.id, source.id)
          assert.equal(body.parent, latest.id)
          assert.equal(body.continueAgent, second.id)
          assert.equal(body.project, project)
          assert.equal(body.prompt, instruction)
          assert(!JSON.stringify(body).includes('Private worker'))
          for (const key of [
            'yolo',
            'persistent',
            'swarm',
            'background',
            'allowAgentEdits',
            'allowAgentShell',
            'auto',
          ])
            assert.equal(body[key], undefined, key)
          for (const key of ['allowShell', 'web', 'allowWorkspace']) assert.equal(body[key], false, key)
          assert.equal(await notice.count(), 0)
          assert.equal((await send()).continueAgent, undefined, 'A failed send must consume the recipient')
          await message.clear()
          await picker.selectOption(first.id)
          await follow.click()
          await grant('Edit files').check()
          await button('Apply to this message').click()
          await message.fill('Update the inventory listing.')
          const next = await send()
          assert.equal(next.continueAgent, first.id)
          assert.equal(next.allowAgentEdits, true)
          assert.equal(next.allowAgentShell, undefined)
          assert.equal(next.yolo, undefined)
          assert.equal(requests.length, 3)

          // Job recovery always requires a manual Send, even in a trusted repository.
          store.writeChat(recovery)
          await page.evaluate((id) => sessionStorage.setItem('laserlab.conversation', id), recovery.id)
          await page.reload()
          const resume = (prompt: string) =>
            page
              .locator('.turn')
              .filter({ hasText: prompt })
              .getByRole('button', { name: 'Resume job', exact: true })
          const results = grant('Include saved worker results')
          const restart = resume(interrupted.prompt)
          await restart.waitFor()
          assert.equal(await button('Resume job').count(), 2, 'skip forked, linked, local and complete jobs')
          await message.fill('Unsaved text')
          await restart.click()
          assert.equal(await message.inputValue(), 'Unsaved text')
          assert.equal(await dialog.count(), 0)
          await message.clear()
          await resume(failed.prompt).click()
          assert(await results.isDisabled(), 'nothing was saved from this failed job')
          await dialog.getByRole('button', { name: 'Cancel resume' }).click()
          assert.equal(await notice.count(), 0)
          assert.match(await message.inputValue(), /Check the layout/)
          await message.clear()
          await restart.click()
          for (const label of [
            'YOLO',
            'Swarm',
            'Persistent',
            'Run in background',
            'Edit files',
            'Run commands',
            'Include saved worker results',
          ])
            assert.equal(await grant(label).isChecked(), false, label)
          assert(await grant('Run in background').isDisabled())
          assert(await results.isEnabled())
          await button('Apply to this message').click()
          const draft = await message.inputValue()
          assert(draft.startsWith(interrupted.prompt))
          assert.match(draft, /Keep the sidebar\.[\s\S]*Preserve the footer\.[\s\S]*verify earlier work/)
          assert.doesNotMatch(draft, /Private|Only for this worker|old\/file|Recorded progress/)
          assert.match(await notice.innerText(), /Saved worker results off/)
          assert(await button('Background').isDisabled())
          await message.fill(draft + '\nStart with a short status report.')
          assert.equal(requests.length, 3, 'opening and editing a resume draft must not send anything')
          const plain = await send()
          assert.equal(plain.resumeJob, interrupted.id)
          assert.equal(plain.id, recovery.id)
          assert.equal(plain.parent, latest.id)
          assert.equal(plain.model, interrupted.model)
          assert.equal(plain.project, project)
          assert.match(String(plain.prompt), /short status report/)
          for (const key of [
            'includeJobResults',
            'continueAgent',
            'allowAgentEdits',
            'allowAgentShell',
            'yolo',
            'swarm',
            'persistent',
            'background',
            'auto',
          ])
            assert.equal(plain[key], undefined, key)
          for (const key of ['web', 'allowShell', 'allowWorkspace']) assert.equal(plain[key], false, key)
          assert.equal(await notice.count(), 0)
          const retry = await send()
          for (const key of [
            'resumeJob',
            'includeJobResults',
            'auto',
            'yolo',
            'background',
            'allowAgentEdits',
            'allowAgentShell',
          ])
            assert.equal(retry[key], undefined, key)
          assert.equal(retry.allowShell, false)
          await message.clear()
          // Navigation may keep text in memory, never consent or saved defaults.
          await restart.click()
          await results.check()
          await grant('YOLO').check()
          await button('Apply to this message').click()
          const switchTo = async (title: string) => {
            if (await button('Open navigation').isVisible()) await button('Open navigation').click()
            await page.locator('.threads button').filter({ hasText: title }).click()
            await page
              .locator('.threads button.selected')
              .filter({ hasText: title })
              .waitFor({ state: 'attached' })
          }
          await switchTo(source.title)
          await switchTo(recovery.title)
          await page.getByText(/Restored as a regular draft/).waitFor()
          assert.equal(await message.inputValue(), draft)
          assert.equal(await notice.count(), 0)
          for (const name of ['YOLO', 'Persistent', 'Background', 'Permissions'])
            assert.equal(await button(name).getAttribute('aria-pressed'), 'false', name)
          await message.clear()
          await restart.click()
          await results.check()
          await grant('Swarm').check()
          await grant('Edit files').check()
          await button('Apply to this message').click()
          assert.match(await notice.innerText(), /Saved worker results requested/)
          assert(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
          assert.equal(requests.length, 5)
          await button('Send message').click()
          await page.getByText('Recovery complete', { exact: true }).waitFor()
          const optedIn = requests.at(-1)!
          assert.equal(optedIn.resumeJob, interrupted.id)
          assert.equal(optedIn.includeJobResults, true)
          assert.equal(optedIn.swarm, true)
          assert.equal(optedIn.allowAgentEdits, true)
          for (const key of ['allowAgentShell', 'yolo', 'persistent', 'background', 'continueAgent'])
            assert.equal(optedIn[key], undefined, key)
          assert.equal(optedIn.allowShell, false)
          assert.doesNotMatch(JSON.stringify(optedIn), /Private|Only for this worker|old\/file/)
          assert.equal(await message.inputValue(), '')
          assert.equal(await page.locator('.agentJobNotice .agentRecipient').count(), 0)
          await page.getByText('Resumed job ' + interrupted.id.slice(0, 8), { exact: false }).waitFor()
          assert.equal(requests.length, 6)
          assert.deepEqual(errors, [])
        },
      )
    }
    assert.equal(remote.mock.callCount(), 0)
  },
)
