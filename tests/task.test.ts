import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { applyRepoEdits, compareRepo, selectContexts } from '../server/repoAudit.ts'

test('edits are atomic, targeted, and require a measurable improvement with the same checks', () => {
  const f = new Map([
    ['a.ts', 'const x = 1'],
    ['b.ts', 'const y = 2'],
    ['test.ts', 'test()'],
  ])
  const edit = {
    file: 'a.ts',
    before: 'x = 1',
    after: 'x = 2',
    title: 'fix',
    risk: 'review',
    benefit: 'test',
  }
  const outcome = applyRepoEdits(f, [edit, { ...edit, file: 'b.ts', before: 'y = 2', after: 'y = 3' }])
  assert.equal(outcome.copy.get('b.ts'), 'const y = 3')
  assert.equal(f.get('b.ts'), 'const y = 2')
  assert.throws(() => applyRepoEdits(f, [edit, edit]))
  assert.throws(() => applyRepoEdits(f, [{ ...edit, file: 'test.ts', before: 'test()' }]))
  assert.throws(() => applyRepoEdits(f, [{ ...edit, after: '// @ts-ignore' }]))
  assert.deepEqual(
    selectContexts(f, 'review', [], ['a.ts']).map((c) => c.file),
    ['a.ts'],
  )
  const finding = {
    file: 'b.ts',
    title: 'missing local file',
    severity: 'high' as const,
    line: 2,
    code: 'case',
    detail: 'wrong path',
  }
  const passed = { name: 'Compile', status: 'passed' as const, detail: 'ok' }
  const a = { checks: [passed], findings: [finding] }
  assert(!compareRepo(a, { checks: [passed], findings: [{ ...finding, line: 5 }] }).verified)
  assert(!compareRepo(a, { checks: [], findings: [] }).verified)
  assert(!compareRepo(a, { checks: [passed], findings: [], truncated: true }).verified)
  assert(compareRepo(a, { checks: [passed], findings: [] }).verified)
})

test(
  'Edge • repository setup → local failure → selected Laser Blue task → verified patch',
  { timeout: 120000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'only-for-isolated-tests'
    const target = await mkdtemp(resolve('tests/fixtures/task-'))
    const mod = 'export function sum(a:number,b:number){return a-b}\n'
    await writeFile(join(target, 'math.ts'), mod)
    await writeFile(
      join(target, 'math.test.ts'),
      "import {test} from 'node:test'\nimport assert from 'node:assert/strict'\nimport {sum} from './math.js'\ntest('addition',()=>assert.equal(sum(2,2),4))\n",
    )
    await writeFile(join(target, 'package.json'), '{"name":"math","scripts":{"test":"node --test"}}')
    await writeFile(join(target, '.env'), 'NO_TEST_EXPORT=true')
    const store = await import('../server/store.ts')
    const { createApp, pass } = await import('../server/app.ts')
    const workspace = testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 200, perRun: null })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const old = globalThis.fetch
    let calls = 0
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.fortytwo.network/v1/chat/completions')
      const req = JSON.parse(String(init?.body))
      assert.doesNotMatch(JSON.stringify(req), /NO_TEST_EXPORT/)
      calls++
      const ask = req.tool_choice === 'required'
      const delta = ask
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'c1',
                type: 'function',
                function: { name: 'inspect_repo', arguments: JSON.stringify({ ids: ['S1', 'S2'] }) },
              },
            ],
          }
        : {
            content: JSON.stringify({
              summary: 'Fixture sum subtracts.',
              hypotheses: [],
              tests: ['Check addition'],
              edits: [
                {
                  file: 'math.ts',
                  title: 'Correct addition',
                  before: 'return a-b',
                  after: 'return a+b',
                  benefit: 'Match the test',
                  risk: 'Check callers',
                },
              ],
            }),
          }
      const frames = [
        { choices: [{ delta, finish_reason: ask ? 'tool_calls' : 'stop' }] },
        { choices: [], usage: { prompt_tokens: 120, completion_tokens: 80 } },
      ]
      return new Response(
        frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const b = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(async () => {
      await b.close()
      server.closeAllConnections()
      server.close()
      globalThis.fetch = old
      const { cancel } = await import('../server/jobs.ts')
      for (const r of store.history()) cancel(r.id)
      for (let i = 0; i < 100 && store.history().some((h) => h.status === 'running'); i++)
        await new Promise((res) => setTimeout(res, 100))
      store.close()
      await rm(target, { recursive: true, force: true, maxRetries: 2 })
      await rm(workspace, { recursive: true, force: true, maxRetries: 2 })
    })
    const page = await b.newPage({ viewport: { width: 1440, height: 940 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(15000)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const history = () => store.history()
    await page.goto('http://127.0.0.1:' + address.port + '/lab#access=' + pass())
    await page.locator('.titlebar').getByRole('button', { name: 'Add project' }).click()
    await btn('Repository').click()
    await page.getByLabel('Name', { exact: true }).fill('Arithmetic · Source')
    await page.getByLabel('Repository folder').fill(target)
    await page.getByLabel(/I have permission/).check()
    await btn('Save project').click()
    await page
      .getByText(/3 files/)
      .first()
      .waitFor()
    assert.equal(history().length, 0)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 940 })
      assert(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth))
      if (process.env.LASERLAB_CAPTURE_PRESET)
        await page.screenshot({ path: '.data/qa/task-' + width + '.png', fullPage: true })
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.getByText('Checks and access', { exact: true }).click()
    await page.getByLabel('Analyze with Fortytwo Laser Blue').uncheck()
    await btn('Start audit').click()
    await page
      .getByText(/Report prepared/)
      .first()
      .waitFor({ timeout: 45000 })
    assert.equal(calls, 0)
    const first = store.read(history()[0].id)!
    assert.equal(first.status, 'completed')
    assert.equal(first.proposals.length, 0)
    assert(first.repository?.findings.some((f) => f.code === 'unit-failed'))
    await btn('Findings').click()
    await page.locator('.finding').filter({ hasText: 'unit-failed' }).first().locator('summary').click()
    await btn('Work on this finding').click()
    await page
      .getByRole('dialog')
      .getByText(/3 files/)
      .first()
      .waitFor()
    await btn('Start autopilot').click()
    await page
      .getByText(/Report prepared/)
      .first()
      .waitFor({ timeout: 60000 })
    const result = store.read(history()[0].id)!
    assert.equal(calls, 2)
    assert.equal(result.status, 'completed')
    assert.equal(result.plan.focus?.run, first.id)
    assert(
      result.proposals[0]?.verdict?.verified,
      JSON.stringify([result.proposals, result.results, result.events]),
    )
    assert.equal(result.repository?.findings.length, 1)
    assert.equal(result.proposals[0].repoTrial?.findings.length, 0)
    assert.equal(await readFile(join(target, 'math.ts'), 'utf8'), mod)
    await btn('Experiments').click()
    await btn('Accept change').click()
    await page.getByText('Download patch').waitFor()
    const patch = await page.request.get(
      'http://127.0.0.1:' + address.port + '/api/runs/' + result.id + '/patch/0',
    )
    assert.match(await patch.text(), /\+export function sum.+return a\+b/)
    await page.locator('aside nav').getByText('New task').click()
    await page.getByLabel('Let Laser Blue inspect relevant source excerpts').check()
    await btn('Start audit').click()
    await page
      .getByText(/Report prepared/)
      .first()
      .waitFor({ timeout: 45000 })
    assert.equal(calls, 4)
    const manual = store.read(history()[0].id)!
    assert.equal(manual.proposals.length, 0)
    await btn('Findings').click()
    await page.getByText(/Review proposed edits/).click()
    await btn('Verify proposed edits').click()
    await page
      .getByText(/Report prepared/)
      .first()
      .waitFor({ timeout: 45000 })
    const verified = store.read(history()[0].id)!
    assert.equal(verified.plan.verifyFrom?.run, manual.id)
    assert(verified.proposals[0]?.verdict?.verified)
    assert.equal(calls, 4)
    assert.equal(await readFile(join(target, 'math.ts'), 'utf8'), mod)
    await btn('Findings').click()
    const issue = page.locator('.finding').filter({ hasText: 'unit-failed' }).first()
    await issue.locator('summary').click()
    await issue.getByRole('button', { name: 'Fix and verify' }).click()
    const startProof = btn('Start verification')
    await startProof.waitFor()
    assert.equal(calls, 4)
    await startProof.click()
    await page.locator('.proofResult').getByText('Fix verified', { exact: true }).waitFor({ timeout: 45000 })
    await page
      .getByText(/Report prepared/)
      .first()
      .waitFor({ timeout: 45000 })
    const proof = store.read(history()[0].id)!
    assert.equal(proof.proof?.type, 'source')
    assert.equal(proof.plan.browserChecks, false)
    assert.equal(proof.proposals[0]?.verdict?.verified, true)
    assert.equal(proof.proposals[0]?.decision, 'pending')
    assert.equal(calls, 6)
    assert.equal(await readFile(join(target, 'math.ts'), 'utf8'), mod)
    // A rejected provider call must retain the source evidence and offer a rerun without starting it.
    globalThis.fetch = async () =>
      Response.json({ error: { code: 'billing_limit_exceeded' } }, { status: 402 })
    await page.locator('aside nav').getByText('New task').click()
    await page.getByLabel('Let Laser Blue inspect relevant source excerpts').check()
    await page.getByText('Checks and access', { exact: true }).click()
    await page.getByLabel('Reasoning effort').selectOption('max')
    const fullGoal = 'Audit the website. '.repeat(100) + 'Review every confirmed finding.'
    await page.getByLabel('Task goal').fill(fullGoal)
    await btn('Start audit').click()
    await btn('Prepare rerun').waitFor({ timeout: 30000 })
    const partial = store.read(history()[0].id)!
    assert.equal(partial.status, 'partial')
    assert.ok(partial.repository?.files)
    assert.equal(partial.plan.goal, fullGoal)
    const archived = {
      ...partial,
      status: 'completed' as const,
      plan: { ...partial.plan, browserChecks: true },
      project: { ...partial.project, browserBuild: target },
    }
    store.saveProject(archived.project)
    store.save(archived)
    store.recover()
    assert.equal(history()[0].status, 'partial')
    const before = history().length
    await page.goto(
      'http://127.0.0.1:' + address.port + '/lab?project=' + archived.project.id + '&audit=review',
    )
    const dialog = page.getByRole('dialog')
    await dialog
      .getByText(/3 files/)
      .first()
      .waitFor()
    assert.equal(await dialog.getByLabel('Task goal').inputValue(), fullGoal)
    assert.equal(await dialog.getByLabel('Reasoning effort').inputValue(), 'max')
    for (const pattern of [
      /initial screenshot/,
      /Comprehensive review/,
      /Let Laser Blue/,
      /existing browser build/,
    ])
      assert(await dialog.getByLabel(pattern).isChecked())
    assert(await dialog.getByRole('button', { name: 'Start audit' }).isEnabled())
    assert.equal(history().length, before)
    if (process.env.LASERLAB_CAPTURE_PRESET) await page.screenshot({ path: '.data/qa/retry.png' })
    assert.deepEqual(errors, [])
  },
)
