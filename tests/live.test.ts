import { testWorkspace } from './testWorkspace'
import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import type { ModelPulse, Project } from '../shared'

test(
  'Edge · live model updates, saved reviews, refresh and cancel while the provider stream hangs',
  { timeout: 60000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'test-only-never-send'
    const store = await import('../server/store')
    const { createApp, pass } = await import('../server/app')
    const { enqueue, cancel } = await import('../server/jobs')
    const { previewRepo } = await import('../server/repoAudit')
    testWorkspace(store.data)
    const project: Project = {
      id: randomUUID(),
      kind: 'repository',
      target: resolve('tests/fixtures/pinball-scoring'),
      environment: 'Development',
      name: 'Pinball · scoring',
      goals: 'Check scoring rules',
      adapter: 'game',
    }
    store.saveProject(project)
    store.configure({ ...store.settings(), budget: 200, perRun: null })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const home = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    const native = globalThis.fetch
    let count = 0,
      stopped = 0
    let feed!: ReadableStreamDefaultController<Uint8Array>
    const pulses: ModelPulse[] = []
    store.stream.on('pulse', (p) => pulses.push(p))
    const encode = (s: string) => new TextEncoder().encode(s)
    const frame = (delta: unknown, finish_reason?: string) =>
      'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n'
    const headers = { 'content-type': 'text/event-stream' }
    const privateChunk = frame({ reasoning: 'PRIVATE_TEXT', reasoning_details: [{ text: 'PRIVATE_DETAIL' }] })
    globalThis.fetch = async (url) => {
      assert.equal(url, 'https://api.fortytwo.network/v1/chat/completions')
      count++
      if (count === 3) {
        return new Response(
          new ReadableStream({
            start(c) {
              feed = c
              c.enqueue(encode(': PRIVATE_KEEPALIVE\n\n'))
            },
            // Simulate a provider which neither follows fetch's signal nor resolves cleanup.
            cancel() {
              stopped++
              return new Promise<void>(() => {})
            },
          }),
          { headers },
        )
      }
      const content = JSON.stringify({
        summary: 'Check the scoring multiplier before awarding bonus points.',
        hypotheses: [
          {
            title: 'Multiplier applied twice',
            file: null,
            line: null,
            impact: 'medium',
            cause: 'The combo can stack.',
            recommendation: 'Test two consecutive shots.',
          },
        ],
        tests: ['Replay a combo.'],
        edits: [],
      })
      return new Response(
        (count === 1
          ? frame(
              {
                tool_calls: [
                  {
                    index: 0,
                    id: 'tool_1',
                    function: {
                      name: 'inspect_repo',
                      arguments: JSON.stringify({
                        ids: ['S1', 'S2'],
                        plan: {
                          engineering: 'Check the score multiplier.',
                          design: 'Check how the score is communicated.',
                        },
                      }),
                    },
                  },
                ],
              },
              'tool_calls',
            )
          : privateChunk + frame({ content }, 'stop')) +
          'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":60}}\n\ndata: [DONE]\n\n',
        { headers },
      )
    }
    t.after(async () => {
      await browser.close()
      server.closeAllConnections()
      server.close()
      for (const h of store.history()) cancel(h.id)
      for (let i = 0; i < 100 && store.history().some((h) => h.status === 'running'); i++) await delay(50)
      globalThis.fetch = native
      store.close()
      await rm(store.data, { recursive: true, force: true, maxRetries: 2 })
    })
    const repo = await previewRepo(project.target, new AbortController().signal, 50)
    const id = enqueue(project, {
      repoHash: repo.map.hash,
      goal: project.goals,
      models: ['fortytwo/laser-blue'],
      source: true,
      vision: false,
      optimize: true,
      comprehensive: true,
      effort: 'max',
      devices: ['desktop'],
      repeats: 1,
    })
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(15000)
    await page.goto(home + '/lab#access=' + pass())
    const watch = page.getByRole('region', { name: 'Model activity' })
    await watch.getByText('Waiting for the first output').first().waitFor()
    const current = store.read(id)!
    assert.equal(current.results[0].reviews?.length, 1)
    assert.equal(current.results[0].requests?.[2].lastOutput, undefined)
    assert.equal(current.results[0].requests?.[2].reasoningUpdates, 0)
    feed.enqueue(encode(privateChunk.repeat(82)))
    await watch.getByText('Thinking', { exact: true }).first().waitFor()
    await watch.getByText('Check how the score is communicated.', { exact: true }).waitFor()
    await watch.getByText('82', { exact: true }).waitFor()
    await delay(850)
    feed.enqueue(encode(frame({ reasoning_content: 'PRIVATE_ALIAS' }) + ': PRIVATE_HEARTBEAT\n\n'))
    await watch.getByText('83', { exact: true }).waitFor()
    assert.equal(pulses.at(-1)?.stats.reasoningUpdates, 83)
    await page.reload()
    await watch.getByText('83', { exact: true }).waitFor()
    await watch.getByText(/inspect_repo/).click()
    assert.equal(await watch.locator('.watchSources code').count(), 2)
    await watch.getByText(/Engineering and performance/).click()
    await watch.getByText('Multiplier applied twice · medium impact').waitFor()
    await watch.getByText(/Request history/).click()
    assert.equal(await watch.locator('.requestRow').count(), 3)
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 })
      assert(
        await page.evaluate(() => document.body.scrollWidth <= window.innerWidth),
        'overflow at ' + width,
      )
      if (process.env.LASERLAB_CAPTURE_LIVE)
        await page.screenshot({ path: '.data/qa/live-' + width + '.png', fullPage: true })
    }
    assert.doesNotMatch(
      JSON.stringify([await watch.innerText(), store.read(id), pulses]),
      /PRIVATE_|test-only-never-send/,
    )
    feed.enqueue(encode(frame({ content: '{"summary":"PRIVATE_UNVALIDATED' })))
    await watch.getByText('Writing the answer', { exact: true }).first().waitFor()
    const started = Date.now()
    await page.getByRole('button', { name: 'Cancel audit', exact: true }).click()
    await watch.getByText('Audit cancelled', { exact: true }).waitFor({ timeout: 4000 })
    t.diagnostic('Cancellation confirmed in ' + (Date.now() - started) + ' ms')
    const end = store.read(id)!
    assert.equal(end.status, 'cancelled')
    assert.equal(end.results[0].requests?.[2].status, 'cancelled')
    assert.equal(end.results[0].reviews?.length, 1)
    assert.equal(end.results[0].analysis, undefined)
    assert.ok(end.results[0].usage.reservedUsd > 0)
    assert.equal(end.proposals.length, 0)
    assert.equal(count, 3)
    assert.equal(stopped, 1)
    assert.doesNotMatch(
      JSON.stringify([end, await page.locator('body').innerText()]),
      /PRIVATE_|test-only-never-send|Report prepared/,
    )
    await page.getByRole('button', { name: 'Prepare rerun' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Start autopilot' }).waitFor()
    assert.equal(store.history().length, 1)
    assert.deepEqual(errors, [])
  },
)
