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
      activity: [open, { ...open, end: 3 }, { ...open, tool: 'task', problem: true, end: 4 }],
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
    assert.deepEqual(errors, [])
  },
)
