import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import type { Generate } from '../imgn'

test(
  'hands-free imgnAI · opt in, enforce per-request pricing in both layers, submit once and never replay',
  { timeout: 55000, skip: !existsSync('dist/index.html') },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'synthetic'
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    let generations = 0,
      plans = 0
    const image = 'https://cdn.imgnai.com/art.png'
    const brief =
      'A red ferry crosses a mirror-still lake at golden hour. Wide frame. Warm morning haze touches the painted bow and pine forest. One crisp reflection in the water.'
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (String(url) === 'https://api.fortytwo.network/v1/chat/completions') {
        plans++
        const packet = (o: unknown) => 'data: ' + JSON.stringify(o) + '\n\n'
        return new Response(
          packet({
            choices: [
              { delta: { content: JSON.stringify({ kind: 'image', brief }) }, finish_reason: 'stop' },
            ],
          }) +
            packet({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 48 } }) +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        )
      }
      const endpoint = String(url).replace(/^https:\/\/kat\.imgnai\.com\/v1\//, '')
      if (endpoint === 'models')
        return Response.json({
          images: [
            {
              model_key: 'prism',
              display_name: 'Prism Studio',
              supported_aspect_ratios: ['1:1'],
              cost_credits: '4',
              supports_reference_images: true,
            },
          ],
          videos: [],
          text: [],
        })
      if (endpoint === 'me/balance') return Response.json({ credits: '120' })
      if (endpoint === 'generation-requests?wait=false' && init.method === 'POST') {
        generations++
        return Response.json({
          status: 'completed',
          usage: { imgnai: { credits_charged: '4' } },
          responses: [{ output_assets: [{ url: image }] }],
        })
      }
      throw Error('Unrecognized fixture endpoint')
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    store.configure({ ...store.settings(), budget: 2 })
    const app = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      app.closeAllConnections()
      app.close()
      store.close()
    })
    await once(app, 'listening')
    const address = app.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const p = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' })
    p.setDefaultTimeout(10000)
    const submit = (path: string, data: unknown) =>
      p.request.post(origin + path, { headers: { origin }, data })
    assert((await submit('/session', { key: pass() })).ok())
    const enabled = await submit('/api/imgn/settings', {
      revision: store.studioConfig().revision,
      enabled: true,
      defaults: { image: 'prism', video: 'motion', text: 'scribe' },
      key: randomUUID(),
      secret: randomUUID(),
      creditLimit: 100,
    })
    assert.equal(enabled.status(), 200)
    store.saveStudioConfig({ ...store.studioConfig().values, image: 'imgn', chat: 'fortytwo/laser-blue' })
    const sent: Generate[] = []
    await p.route('**/*', (r) => {
      const url = r.request().url()
      if (url === image) return r.fulfill({ path: 'public/optics.png', contentType: 'image/png' })
      if (!url.startsWith(origin + '/')) return r.abort()
      if (url === origin + '/api/imgn/generate') sent.push(r.request().postDataJSON())
      return r.continue()
    })
    await p.goto(origin + '/lab')
    const btn = (name: string) => p.getByRole('button', { name, exact: true })
    const input = p.getByRole('textbox', { name: 'Message', exact: true })
    const review = p.getByRole('region', { name: 'Review imgnAI request' })
    await input.waitFor()
    await btn('Permissions').click()
    const paid = p.getByLabel('Use imgnAI credits')
    assert(!(await paid.isChecked()))
    await paid.check()
    const cap = p.getByLabel('Maximum credits per request')
    await cap.fill('3')
    await btn('Enable hands-free').click()
    await input.fill('Make an image of a ferry on a lake')
    await btn('Send message').click()
    await review.waitFor()
    assert.equal(plans, 1)
    assert.equal(generations, 0)
    assert.equal(sent.length, 0)
    await p.keyboard.press('Escape')
    await btn('New conversation').click()
    await btn('Permissions').click()
    await cap.fill('4')
    await btn('Save permissions').click()
    await input.fill('Make an image of a ferry at sunrise')
    const answer = p.waitForResponse((r) => r.url() === origin + '/api/imgn/generate')
    await btn('Send message').click()
    const response = await answer
    assert(response.ok(), await response.text())
    await p
      .locator('img[src="' + image + '"]')
      .first()
      .waitFor()
    assert.equal(plans, 2)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].autoCredits, 4)
    assert.equal(sent[0].prompt, brief)
    assert.equal(generations, 1)
    for (const change of [{ autoCredits: 3 }, { reference: image }, { revision: 0 }, { chat: undefined }]) {
      const r = await submit('/api/imgn/generate', { ...sent[0], id: randomUUID(), ...change })
      assert.equal(r.status(), 409, await r.text())
    }
    await p.reload()
    await p
      .locator('img[src="' + image + '"]')
      .first()
      .waitFor()
    assert.equal(sent.length, 1)
    assert.equal(generations, 1)
    assert.equal(plans, 2)
  },
)
