import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { chromium } from 'playwright'
import { agentCommandCounts, type AgentRun, type ChatTurn, type CodePatch, type TurnEvent } from '../chat'
import { testWorkspace } from './testWorkspace'

test('command totals include children, exclude other tools and close orphaned commands on recovery', () => {
  const open = { at: 1, tool: 'run_shell', label: 'Command' }
  const runs = [
    {
      id: 'parent',
      status: 'running',
      activity: [
        open,
        { ...open, end: 3 },
        { ...open, tool: 'task', problem: true, end: 4 },
        { ...open, label: 'Skipped duplicate verification', end: 5 },
      ],
    },
    { id: 'child', parent: 'parent', status: 'done', activity: [open, { ...open, end: 2, problem: true }] },
    { id: 'old', status: 'stopped', activity: [open] },
    { id: 'cancel', status: 'failed', activity: [open] },
    { id: 'past', status: 'waiting', end: 8, activity: [open] },
  ] as AgentRun[]
  const turn = { agents: runs } as ChatTurn
  assert.deepEqual(agentCommandCounts({} as ChatTurn), { total: 0, running: 0, failed: 0, interrupted: 0 })
  assert.deepEqual(agentCommandCounts(turn), { total: 7, running: 1, failed: 1, interrupted: 4 })
  assert.deepEqual(agentCommandCounts({ ...turn, end: 12 }), {
    total: 7,
    running: 0,
    failed: 1,
    interrupted: 5,
  })
})

function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}

const assignment = (name: string) => 'Review the ' + name + ' requirements.'
function answer(output: string | string[]) {
  const text = typeof output === 'string'
  const delta = text
    ? { content: output }
    : {
        tool_calls: output.map((description, index) => ({
          index,
          id: 'call_' + description,
          type: 'function',
          function: {
            name: 'task',
            arguments: JSON.stringify({ description, prompt: assignment(description) }),
          },
        })),
      }
  const packets = [
    { choices: [{ delta, finish_reason: text ? 'stop' : 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 2000, completion_tokens: 200 } },
  ]
  return new Response(
    packets.map((p) => 'data: ' + JSON.stringify(p) + '\n\n').join('') + 'data: [DONE]\n\n',
    {
      headers: { 'Content-Type': 'text/event-stream' },
    },
  )
}

test(
  'Agent tree · control nested runs, inspect task results and reopen the saved conversation',
  { skip: !existsSync('dist/index.html'), timeout: 75000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const steer = 'Also check keyboard navigation.'
    const layout = gate(),
      children = gate()
    let steered = false
    let stopped = false
    // Only the provider is simulated. Keep both siblings live until the UI stops one.
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const { messages }: { messages: { role: string; content: unknown }[] } = JSON.parse(String(init.body))
      const assigned = (name: string) =>
        messages.some((m) => m.role === 'user' && m.content === assignment(name))
      const hasResults = messages.some((m) => m.role === 'tool')
      if (assigned('Layout')) {
        if (hasResults) {
          steered = messages.some((m) => m.role === 'user' && String(m.content).includes(steer))
          return answer('Layout review finished.')
        }
        await layout.wait
        return answer(['Android', 'iOS'])
      }
      if (assigned('Android') || assigned('iOS')) {
        const signal = init.signal!
        signal.throwIfAborted()
        await Promise.race([children.wait, once(signal, 'abort')])
        if (assigned('iOS')) stopped = signal.aborted
        signal.throwIfAborted()
        return answer('Android review finished.')
      }
      return answer(hasResults ? 'All reviews collected.' : ['Layout'])
    })
    const { createApp, pass } = await import('../server/app')
    const { chatWorkers } = await import('../server/chat')
    const store = await import('../server/store')
    testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 10, perRun: null })
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const server = createApp().listen(0, '127.0.0.1')
    t.after(async () => {
      for (const worker of chatWorkers.values()) worker.controller.abort()
      layout.open()
      children.open()
      await browser.close()
      server.closeAllConnections()
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const page = await browser.newPage({
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      viewport: { width: 1200, height: 850 },
    })
    page.setDefaultTimeout(10000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
    await page.addInitScript(() => localStorage.setItem('laserlab.model', 'fortytwo/laser-blue'))
    await page.goto(origin + '/lab#access=' + pass())
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    await message.fill('Use subagents to review independent requirements.')
    const sending = page.waitForResponse(origin + '/api/chat/send')
    await message.press('Enter')
    const { id } = await (await sending).json()
    const tree = page.getByRole('region', { name: 'Subagents', exact: true })
    const toggle = tree.locator('.agentTreeToggle')
    const parent = tree.locator('.agentPanel > ul > .agentBranch')
    const row = parent.locator(':scope > .agentRow')
    const detail = parent.locator(':scope > .agentDetail')
    const control = (name: string) => detail.getByRole('button', { name, exact: true })
    await row.getByText('Running', { exact: true }).waitFor()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    await row.click()
    await detail.getByText(assignment('Layout'), { exact: true }).waitFor()
    await control('Pause').click()
    await row.getByText('Pausing', { exact: true }).waitFor()
    layout.open()
    await row.getByText('Paused', { exact: true }).waitFor()
    await control('Steer').click()
    assert(await control('Send update').isDisabled())
    await detail.getByRole('textbox', { name: 'Steering instruction' }).fill(steer)
    await control('Send update').click()
    await detail.getByText('Update submitted for the next step.').waitFor()
    await control('Resume').click()

    const nested = parent.locator(':scope > ul > .agentBranch')
    const android = nested.filter({ hasText: 'Android' })
    const ios = nested.filter({ hasText: 'iOS' })
    await row.getByText('Waiting', { exact: true }).waitFor()
    await android.locator('.agentRow').getByText('Running').waitFor()
    await ios.locator('.agentRow').getByText('Running').waitFor()
    assert.equal(await nested.count(), 2)
    assert.equal(await toggle.innerText(), '3 subagents')
    const timer = android.locator('.agentRow time')
    const before = await timer.innerText()
    await timer.filter({ hasNotText: new RegExp('^' + before + '$') }).waitFor()
    await ios.locator('.agentRow').click()
    await ios.getByRole('button', { name: 'Stop', exact: true }).click()
    await ios.locator('.agentRow').getByText('Stopped').waitFor()
    assert(stopped)
    assert.equal(await android.getAttribute('data-status'), 'running')
    children.open()
    await page.getByText('All reviews collected.', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
    assert(steered)
    assert.equal(await android.getAttribute('data-status'), 'done')
    assert.equal(await parent.getAttribute('data-status'), 'done')

    const saved = store.readChat(id)?.turns.at(-1)
    assert(saved?.end)
    const child = saved.agents?.find((run) => run.description === 'Android')
    assert(child?.end)
    const elapsed = Math.floor((child.end - child.start) / 1000)
    assert(elapsed >= 1)
    assert.equal(await timer.innerText(), elapsed + 's')

    await page.reload()
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.click()
    await row.click()
    assert.equal(await timer.innerText(), elapsed + 's')
    assert.equal(await ios.getAttribute('data-status'), 'stopped')
    await detail.getByText('Layout review finished.', { exact: true }).waitFor()
    assert.match(await detail.locator('.agentFacts').innerText(), /2 calls/)
    const tasks = detail.locator('.agentEvents summary').filter({ hasText: 'Tool · task' })
    assert.equal(await tasks.count(), 2)
    await tasks.first().click()
    const payload = detail.locator('.turnToolDetails')
    await payload.getByText('Result', { exact: true }).waitFor()
    assert.match(
      await payload.innerText(),
      /Arguments[\s\S]+Review the Android requirements\.[\s\S]+Result[\s\S]+Android review finished\./,
    )
    await android.locator('.agentRow').click()
    await android.getByText('Android review finished.', { exact: true }).waitFor()
    assert.equal(await tree.locator('.agentActions').count(), 0)
    await page.setViewportSize({ width: 320, height: 740 })
    await payload.waitFor()
    assert(
      await tree
        .locator('.agentPanel,.agentBranch,.agentDetail')
        .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
    )
    await t.test('follow redacted command output and review or undo an applied edit', async () => {
      // Replay the public snapshots at phone width. No shell process or file writes.
      const conversation = store.readChat(id)!
      const turn = conversation.turns.at(-1)!
      const run = turn.agents![0]
      const patch: CodePatch = {
        paths: ['src/layout.ts'],
        diff: '--- a/src/layout.ts\n+++ b/src/layout.ts\n@@ -1 +1 @@\n-const size = 10\n+const size = 12\n',
        state: 'applied',
        checks: [
          { name: 'Relative imports', before: 'failed', after: 'failed', detail: 'Existing diagnostic' },
        ],
        notes: [],
        baseline: 0,
        candidate: 0,
      }
      const command: TurnEvent = {
        at: Date.now(),
        label: 'Tool · run_shell',
        tool: 'run_shell',
        args: JSON.stringify({ command: 'npm test' }),
        result: 'stdout\n[redacted]\n<svg onload="throw 1">',
      }
      run.activity = [
        {
          ...command,
          args: JSON.stringify({ command: { invalid: true } }),
          problem: true,
          result: 'Invalid command.',
          end: command.at,
        },
        command,
      ]
      run.changes = [patch]
      run.status = 'running'
      run.answer = ''
      delete run.end
      delete turn.end
      turn.agents = [run]
      turn.answer = ''
      const url = origin + '/api/chat/' + id
      await page.route(url, (route) => route.fulfill({ json: conversation }))
      await page.route(url + '/stream', (route) => route.fulfill({ status: 204 }))
      await page.route(url + '/live', (route) => route.fulfill({ json: turn }))
      const undos: unknown[] = []
      await page.route(origin + '/api/chat/agent/undo', (route) => {
        undos.push(route.request().postDataJSON())
        if (undos.length === 1) return route.fulfill({ status: 409, json: { error: 'The source changed.' } })
        patch.state = 'undone'
        return route.fulfill({ json: { ok: true, conversation } })
      })
      await page.reload()
      await tree.getByText(/1 file changed/).waitFor()
      const counts = tree.locator('.agentCommandCounts')
      await counts.filter({ hasText: /2 commands \(1 running, 1 failed\)/ }).waitFor()
      await toggle.click()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      assert(await counts.isVisible())
      assert(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await toggle.click()
      await row.getByText('Running · run_shell').waitFor()
      await row.click()
      const live = tree.getByRole('region', { name: 'Live command output' })
      await live.waitFor()
      assert.equal(await live.innerText(), command.result)
      assert.equal(await live.locator('svg').count(), 0)
      await detail.getByText('$ npm test', { exact: true }).waitFor()
      await detail
        .locator('.agentEvents')
        .getByText(/Error ·/)
        .waitFor()
      assert.doesNotMatch(await detail.innerText(), /\[object Object\]/)
      command.result += '\nRunning checks'
      await live.filter({ hasText: 'Running checks' }).waitFor()
      run.status = 'pausing'
      await row.getByText('Command still running').waitFor()
      assert.match(await tree.locator('.agentSummary').innerText(), /1 pausing.*1 running/)
      run.status = 'paused'
      await row.getByText('Paused', { exact: true }).waitFor()
      await control('Resume').waitFor()
      assert.match(await tree.locator('.agentSummary').innerText(), /1 paused.*1 running/)
      assert(await row.getByText('Command still running').isVisible())
      assert(await live.isVisible())
      run.status = 'running'
      await row.getByText('Running · run_shell').waitFor()
      const change = detail.locator('.agentChange')
      await change.getByText(/Existing check failures remain.*Relative imports/).waitFor()
      await change.getByRole('button', { name: /src\/layout\.ts/ }).click()
      const diff = change.getByRole('region', { name: 'Agent diff' })
      assert.match(await diff.innerText(), /size = 10[\s\S]*size = 12/)
      assert.equal(await control('Undo').count(), 0)
      command.end = run.end = turn.end = Date.now()
      run.status = 'done'
      turn.answer = 'Finished reviewing layout.'
      await control('Undo').waitFor()
      assert.match(await counts.innerText(), /2 commands \(1 failed\)/)
      assert.equal(await live.count(), 0)
      await control('Undo').click()
      assert(await change.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await control('Cancel').click()
      assert.equal(undos.length, 0)
      await control('Undo').click()
      await control('Confirm undo').click()
      await change.getByRole('alert').getByText('The source changed.').waitFor()
      await control('Undo').click()
      await control('Confirm undo').click()
      await change.getByText('Undone', { exact: true }).waitFor()
      assert.equal(await change.locator('.agentCheckWarning').count(), 0)
      assert.equal(await control('Undo').count(), 0)
      const body = { chat: id, turn: turn.id, id: run.id, index: 0 }
      assert.deepEqual(undos, [body, body])
      await page.reload()
      await toggle.click()
      await row.click()
      await change.getByText('Undone', { exact: true }).waitFor()
    })
    await t.test('show packet times and public counters for each active worker', async () => {
      const conversation = store.readChat(id)!
      const turn = conversation.turns.at(-1)!
      const [lead, a, b] = turn.agents!
      const now = Date.now()
      delete turn.end
      turn.status = 'Running subagents'
      turn.lastPacket = turn.lastOutput = now
      turn.activity = [{ label: 'Tool · task', tool: 'task', at: now - 65000 }]
      for (const worker of [lead, a, b]) {
        delete worker.end
        delete worker.error
        worker.status = worker === lead ? 'waiting' : 'running'
        worker.activity = []
        worker.answer = ''
      }
      const stats = { effort: 'high', reasoningUpdates: 0, toolUpdates: 0, toolChars: 0, answerChars: 0 }
      turn.start = now - 1762000
      lead.activity.push({ at: now - 100, label: 'Waiting for workers', detail: b.id })
      a.usage.cost = 0
      a.description =
        'Simulation engine: core ALife world, code VM, spatial hash, reproduction, deterministic seeds in src/sim/* (excluding codec/field/events stubs you must complete)'
      a.activity.push({
        label: 'Subagent request 3',
        at: now - 15000,
        detail: '65,536 output tokens allowed · private payload',
        args: 'partial argument payload',
        requestStats: {
          ...stats,
          firstPacket: now - 12000,
          firstOutput: now - 11000,
          firstTool: now - 10000,
          lastPacket: now - 3000,
          lastOutput: now - 3050,
          toolChars: 2345,
          toolUpdates: 11,
          queueMs: 320,
        },
      })
      b.activity.push({ label: 'Subagent request 1', at: now - 60000, requestStats: stats })
      const url = origin + '/api/chat/' + id
      await page.route(url, (route) => route.fulfill({ json: conversation }))
      await page.route(url + '/stream', (route) => route.fulfill({ status: 204 }))
      await page.route(url + '/live', (route) => route.fulfill({ json: turn }))
      await page.reload()
      const live = page.getByRole('region', { name: 'Live progress' })
      const list = live.getByRole('list', { name: 'Active model requests' })
      await list.getByText('Streaming tool arguments').waitFor()
      const workers = list.getByRole('listitem')
      assert.equal(await workers.count(), 2)
      assert.match(
        await workers.first().innerText(),
        /Request 3[\s\S]+Last packet \d+s ago[\s\S]+2,345 argument characters/,
      )
      assert.match(await workers.last().innerText(), /Waiting for first packet/)
      assert.equal(await workers.last().getAttribute('data-quiet'), 'true')
      assert(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      const first = tree.locator('[data-agent-id="' + a.id + '"]')
      await first.locator('.agentRow').click()
      const info = first.locator('.agentRequestInfo')
      assert.match(
        await info.innerText(),
        /Queue 320ms[\s\S]+First packet after 3\.0s[\s\S]+First tool update after 5\.0s/,
      )
      assert.doesNotMatch(await tree.innerText(), /private payload|partial argument payload/)
      await row.getByText('Report from ' + b.description).waitFor()
      const costs = first.locator('.agentFacts')
      await costs.getByText('Cost pending').waitFor()
      b.status = 'queued'
      b.activity = []
      await toggle.click()
      const summary = tree.locator('.agentSummary')
      await summary.filter({ hasText: /1 running · 1 waiting · 1 queued/ }).waitFor()
      assert.doesNotMatch(await summary.innerText(), /active/)
      assert(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await toggle.click()
      lead.activity = [{ label: 'Resting', at: Date.now() }]
      a.usage.cost = 0.000123
      await row.getByText('Next monitoring check').waitFor()
      await costs.getByText('$0.000123 est. so far').waitFor()
      b.end = Date.now()
      b.status = 'done'
      await live.getByText('Streaming tool arguments', { exact: true }).waitFor()
      for (const width of [1200, 320]) {
        await page.setViewportSize({ width, height: 800 })
        const name = live.locator('.requestName')
        await name.waitFor()
        assert.equal(await name.textContent(), a.description)
        const layout = await live.evaluate((box) => {
          const bounds = box.getBoundingClientRect()
          const elements = ['.liveRunTitle time', '.requestName', '.liveRunFacts']
          return elements.filter((selector) => {
            const element = box.querySelector<HTMLElement>(selector)!
            const rect = element.getBoundingClientRect()
            return (
              rect.left < bounds.left ||
              rect.right > bounds.right ||
              element.scrollWidth > element.clientWidth + 1
            )
          })
        })
        assert.deepEqual(layout, [], 'Overflow at ' + width + 'px: ' + layout.join(', '))
        assert.ok(
          await name.evaluate((node) => node.clientHeight > parseFloat(getComputedStyle(node).lineHeight)),
        )
      }
      await list.waitFor({ state: 'hidden' })
      assert.match(await live.innerText(), /2,345 argument characters/)
      a.activity = [
        {
          at: Date.now(),
          label: 'Subagent request 4',
          detail: '21 processing updates · 0 tool updates · 0 answer characters',
        },
      ]
      await live.getByText('Model processing').waitFor()
      assert.match(await live.innerText(), /21 processing updates/)
      assert.doesNotMatch(await live.innerText(), /argument characters|Last packet/)
      a.activity.push({ label: 'Usage unconfirmed', at: Date.now(), problem: true })
      a.status = 'failed'
      a.end = Date.now()
      await costs.getByText('$0.000123 est. so far · Usage unconfirmed').waitFor()
      a.usage.cost = 0
      await costs.getByText('Usage unconfirmed', { exact: true }).waitFor()
    })
    await t.test('follow up with a finished worker only while its parent is live', async () => {
      const conversation = store.readChat(id)!
      const turn = conversation.turns.at(-1)!
      const [lead] = turn.agents!
      const worker = turn.agents!.find((run) => run.parent === lead.id && run.status === 'done')!
      const stopped = turn.agents!.find((run) => run.parent === lead.id && run.status === 'stopped')!
      const nested: AgentRun = {
        ...stopped,
        id: 'nested',
        parent: worker.id,
        depth: worker.depth + 1,
        description: 'Keyboard',
        status: 'failed',
        error: 'Check interrupted.',
        activity: [],
      }
      turn.agents!.push(nested)
      turn.job = { yolo: false, persistent: true, swarm: true, round: 1, state: 'working' }
      turn.status = 'Running subagents'
      delete turn.end
      delete lead.end
      lead.status = 'waiting'
      const url = origin + '/api/chat/' + id
      await page.route(url, (route) => route.fulfill({ json: conversation }))
      await page.route(url + '/stream', (route) => route.fulfill({ status: 204 }))
      await page.route(url + '/live', (route) => route.fulfill({ json: turn }))
      const calls: unknown[] = []
      const text = 'Check keyboard navigation too.'
      await page.route(origin + '/api/chat/agent', (route) => {
        calls.push(route.request().postDataJSON())
        if (calls.length === 1) return route.fulfill({ status: 409, json: { error: 'Please try again.' } })
        worker.status = 'running'
        worker.resumes = 1
        worker.followup = text
        worker.history = [{ prompt: worker.prompt, steering: 'Check the menu.', answer: 'The menu works.' }]
        worker.answer = ''
        delete worker.end
        worker.activity.push({ at: Date.now(), label: 'Follow-up', detail: text })
        return route.fulfill({ json: { ok: true } })
      })
      await page.reload()
      const details = async (run: AgentRun) => {
        const branch = tree.locator('[data-agent-id="' + run.id + '"]')
        await branch.locator(':scope > .agentRow').click()
        return branch.locator(':scope > .agentDetail')
      }
      const child = await details(worker)
      const grandchild = await details(nested)
      const halted = await details(stopped)
      const follow = { name: 'Follow up', exact: true }
      const open = child.getByRole('button', follow)
      const message = child.getByRole('textbox', { name: 'Follow-up message' })
      const send = child.getByRole('button', { name: 'Send follow-up' })
      assert.equal(await halted.getByRole('button', follow).count(), 0)
      assert.equal(await grandchild.getByRole('button', follow).count(), 0)
      await open.press('Enter')
      assert.equal(await message.getAttribute('maxlength'), '4000')
      assert(await send.isDisabled())
      await message.fill('  ' + text + '  ')
      await message.press('Escape')
      assert.equal(calls.length, 0)
      assert(await open.evaluate((el) => document.activeElement === el))
      await open.click()
      assert(await child.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await send.click()
      await child.getByRole('alert').getByText('Please try again.').waitFor()
      assert.equal((await message.inputValue()).trim(), text)
      await message.press('Control+Enter')
      await child.getByRole('button', { name: 'Steer', exact: true }).waitFor()
      await child.getByText('1 follow-up', { exact: true }).waitFor()
      await child.getByText('Latest follow-up', { exact: true }).waitFor()
      await child.getByText('Previous replies (1)', { exact: true }).click()
      await child.getByText('The menu works.', { exact: true }).waitFor()
      await child.getByText('Check the menu.', { exact: true }).waitFor()
      await child.locator('.agentEvents').getByText(text, { exact: true }).waitFor()
      await grandchild.getByRole('button', follow).waitFor()
      const body = { chat: id, turn: turn.id, id: worker.id, action: 'followup', text }
      assert.deepEqual(calls, [body, body])
      turn.job.state = 'complete'
      turn.end = lead.end = worker.end = Date.now()
      turn.status = 'Complete'
      lead.status = worker.status = 'done'
      await tree.getByRole('button', follow).waitFor({ state: 'hidden' })
      assert.equal(await tree.getByRole('textbox', { name: 'Follow-up message' }).count(), 0)
    })
    assert.deepEqual(errors, [])
  },
)
