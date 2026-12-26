import { testWorkspace } from './testWorkspace'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

const picture = 'https://cdn.imgnai.com/fixture.png'
const movie = 'https://cdn.imgnai.com/fixture.mp4'
const catalog = {
  images: [
    {
      model_key: 'edit',
      display_name: 'Retouch',
      supported_aspect_ratios: ['1:1'],
      requires_image_input: true,
    },
    { model_key: 'unavailable', display_name: 'Unavailable' },
    {
      model_key: 'prism',
      display_name: 'Prism Studio',
      supported_aspect_ratios: ['1:1', '16:9'],
      supports_reference_images: true,
      cost_credits: '4',
      modes: {
        hq: { mode_name: 'High', '2K': { is_default: true, cost_credits: '4' } },
        pro: { '4K': { cost_credits: '12' } },
      },
    },
  ],
  videos: [
    {
      model_key: 'motion',
      display_name: 'Motion HD',
      supported_aspects: ['16:9'],
      supports_first_frame: true,
      minimum_time_s: 4,
      maximum_time_s: 7,
      modes: { 'hd/720p': { mode_name: 'HD', credit_cost_per_second: '5' } },
    },
  ],
  text: [
    {
      model_key: 'scribe',
      display_name: 'Scribe',
      supported_parameters: ['max_completion_tokens'],
      max_output_tokens: 2048,
    },
  ],
}

test(
  'imgnAI · opt in, set defaults, review image and video, continue chat on phone',
  {
    timeout: 60000,
    skip: !existsSync('dist/index.html'),
  },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    delete process.env.FORTYTWO_API_KEY
    const real = globalThis.fetch
    const errors: string[] = []
    const generations: Record<string, unknown>[] = []
    const chats: Record<string, unknown>[] = []
    let catalogs = 0,
      polls = 0,
      previews = 0
    const result = (url: string) =>
      Response.json({ status: 'completed', responses: [{ output_assets: [{ url }] }] })
    // The browser talks to the actual authenticated loopback app. All provider
    // requests terminate here, including unexpected endpoints.
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = String(url).replace(/^https:\/\/kat\.imgnai\.com\/v1\//, '')
      if (path === 'me/balance' && init.method === 'GET') return Response.json({ credits: '55.75' })
      if (path === 'models') {
        catalogs++
        return Response.json(catalog)
      }
      if (path === 'generation-requests?wait=false' && init.method === 'POST') {
        const [item] = JSON.parse(String(init.body)).requests
        generations.push(item)
        if (item.type === 'image')
          return Response.json({ request_id: 'image-1', status: 'queued', poll_after_seconds: 3 })
        return result(movie)
      }
      if (path === 'generation-requests/image-1' && init.method === 'GET') {
        polls++
        return result(picture)
      }
      if (path === 'chat/completions?wait=false' && init.method === 'POST') {
        chats.push(JSON.parse(String(init.body)))
        return Response.json({
          choices: [{ message: { content: chats.length === 1 ? '**Prism** at dusk.' : 'A quiet horizon.' } }],
        })
      }
      errors.push('Unexpected provider request')
      throw new Error('External requests disabled')
    })
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      reducedMotion: 'reduce',
      hasTouch: true,
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(origin + '/')) return route.continue()
      if (url === picture) {
        previews++
        return route.fulfill({ path: 'public/optics.png', contentType: 'image/png' })
      }
      errors.push('Unexpected external browser request')
      return route.abort()
    })
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const dialog = page.locator('dialog.katanaSheet')
    const control = (name: string | RegExp) =>
      dialog.getByRole('button', { name, exact: typeof name === 'string' })
    const prompt = dialog.locator('.igInputs textarea')
    const review = control('Review generation')
    const confirm = control('Use credits')
    const shot = async (name: string) => {
      if (process.env.CHAT_SHOTS === '1')
        await page.screenshot({ path: '.data/qa/imgn-' + name + '.png', animations: 'disabled' })
    }
    const fit = async () => {
      for (const selector of ['body', '.katanaSheet', '.katanaBody', '.imgn']) {
        assert(
          await page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          selector + ' overflowed',
        )
      }
    }
    try {
      assert.equal((await real(origin + '/api/imgn/settings')).status, 401)
      await page.goto(origin + '/lab#access=' + pass())
      await page.getByRole('button', { name: /^Settings/ }).click()
      await btn('Configure imgnAI').click()
      const enable = dialog.getByRole('switch', { name: /Enable imgnAI/ })
      assert.equal(await enable.isChecked(), false)
      assert.equal(catalogs, 0)
      await enable.check()
      // Throwaway random values, session-only. No account, disk storage or billing.
      await dialog.getByLabel('API key', { exact: true }).fill(randomUUID())
      assert(await control('Save settings').isDisabled())
      await dialog.getByLabel('API secret', { exact: true }).fill(randomUUID())
      await control('Save settings').click()
      await dialog.getByText(/Connected for this server session/).waitFor()
      await control(/Image default model/).click()
      const search = dialog.getByRole('searchbox', { name: 'Search image models' })
      assert(await dialog.locator('.igChoices button').filter({ hasText: 'Unavailable' }).isDisabled())
      await search.fill('no such model')
      await dialog.getByText(/No matches/).waitFor()
      await search.press('Escape')
      assert(await dialog.isVisible())
      for (const [kind, name] of [
        ['Image', 'Prism Studio'],
        ['Video', 'Motion HD'],
        ['Chat', 'Scribe'],
      ]) {
        await control(new RegExp(kind + ' default model')).click()
        await dialog.getByRole('searchbox').fill(name)
        await dialog.locator('.igChoices button').filter({ hasText: name }).click()
      }
      await fit()
      await shot('settings')
      const saved = page.waitForResponse(
        (r) => r.url() === origin + '/api/imgn/settings' && r.request().method() === 'POST',
      )
      await control('Save settings').click()
      const settings = await (await saved).json()
      assert.equal(settings.storage, 'session')
      assert.deepEqual(settings.defaults, { image: 'prism', video: 'motion', text: 'scribe' })
      await control('Close imgnAI').click()
      const prefs = page.locator('.studioPanel')
      await prefs.getByRole('group', { name: 'Image provider' }).getByText('Local', { exact: true }).click()
      await prefs.getByRole('group', { name: 'Video provider' }).getByText('imgnAI', { exact: true }).click()
      await prefs.getByRole('button', { name: /imgnAI video model.*Motion HD/ }).click()
      await prefs.getByRole('searchbox').fill('motion')
      await prefs.locator('.igChoices button').filter({ hasText: 'Motion HD' }).click()
      await prefs.getByLabel('Starting model').selectOption('imgn')
      await prefs.getByRole('button', { name: /imgnAI chat model.*Scribe/ }).waitFor()
      await btn('Save defaults').click()
      await prefs.getByText('Defaults saved on this workspace.').waitFor()
      await btn('Back to chat').click()
      const field = page.getByRole('textbox', { name: 'Message', exact: true })
      const checkReview = async (text: string, name: string, model: string) => {
        await field.fill(text)
        await btn('Send message').click()
        const review = page.getByRole('dialog', { name, exact: true })
        await review.waitFor()
        if (name === cloudReview)
          assert.match(
            await review.locator('select[aria-label="imgnAI model"] option:checked').innerText(),
            new RegExp(model),
          )
        else await review.getByText(new RegExp(model)).first().waitFor()
        await btn('Close').click()
      }
      const cloudReview = 'Review imgnAI request'
      await checkReview('Say hello', cloudReview, 'Scribe')
      // Selected text model proposes the creative brief first. No credits until approved.
      await checkReview('Make an image of a whale', cloudReview, 'Scribe')
      await checkReview('Make a video of an otter', cloudReview, 'Scribe')
      await checkReview('Use imgnAI to make an image of a whale', cloudReview, 'Scribe')
      await checkReview('Make an image of a whale offline', 'Review local generation', 'H3 Image')
      await checkReview('/video an otter', cloudReview, 'Motion HD')
      await checkReview('/image local whale', 'Review local generation', 'H3 Image')
      await field.fill('')
      assert.equal(generations.length + chats.length, 0)
      await btn('imgnAI studio').click()
      await control('Check balance').click()
      await dialog.getByText('55.75 credits').waitFor()
      const picker = control(/Choose image model.*Prism Studio/)
      await picker.click()
      await dialog.locator('.igChoices button').filter({ hasText: 'Retouch' }).click()
      const description = 'A luminous glass prism splitting a blue beam on a dark studio stage.'
      await prompt.fill(description)
      assert(await review.isDisabled())
      await dialog.getByLabel('Reference image', { exact: true }).setInputFiles('public/icon-192.png')
      await control('Remove reference image').waitFor()
      assert(await review.isEnabled())
      await control('Remove reference image').click()
      assert(await review.isDisabled())
      await control(/Choose image model.*Retouch/).click()
      await dialog.locator('.igChoices button').filter({ hasText: 'Prism Studio' }).click()
      await dialog.getByLabel('Aspect ratio').selectOption('16:9')
      await review.click()
      await confirm.waitFor()
      assert(await picker.isDisabled())
      assert.equal(await prompt.isEditable(), false)
      await control('Edit').click()
      assert.equal(await prompt.inputValue(), description)
      assert.equal(generations.length, 0)
      await review.click()
      await shot('review')
      await confirm.click()
      await dialog.getByText('Awaiting result').waitFor()
      await control('Close imgnAI').click()
      await btn('imgnAI studio').click()
      await control('Preview 1').waitFor()
      assert.equal(generations.length, 1)
      assert.equal(generations[0].model, 'prism')
      assert.equal(generations[0].aspect_ratio, '16:9')
      assert.equal(generations[0].prompt, description)
      assert.equal(polls, 1)
      assert.equal(previews, 0)
      assert.equal(await dialog.getByRole('link', { name: 'Download' }).getAttribute('href'), picture)
      await control('Preview 1').click()
      await dialog.getByAltText('Generated image 1').evaluate((el) => (el as HTMLImageElement).decode())
      assert.equal(previews, 1)
      await fit()
      await shot('desktop')
      await control('Use for video').click()
      await control(/Choose video model.*Motion HD/).waitFor()
      await dialog.getByText('20 credits estimated').first().waitFor()
      await dialog.getByRole('combobox', { name: 'Seconds' }).selectOption('6')
      await dialog.getByText('30 credits estimated').first().waitFor()
      await prompt.fill('Move slowly around the prism.')
      await review.click()
      await dialog
        .locator('.igConfirm')
        .getByText(/and image/)
        .waitFor()
      assert.equal(generations.length, 1)
      await confirm.click()
      await dialog.getByRole('link', { name: 'Open' }).waitFor()
      assert.equal(generations.length, 2)
      assert.equal(generations[1].model, 'motion')
      assert.deepEqual(generations[1].video_image_data, { first_frame_image_url: picture })
      assert.equal(await dialog.getByRole('link', { name: 'Open' }).getAttribute('href'), movie)
      await control('Close imgnAI').click()

      await page.setViewportSize({ width: 390, height: 844 })
      await btn('Open navigation').tap()
      await btn('imgnAI studio').tap()
      await control(/Choose video model.*Motion HD/).waitFor()
      await control('Image').tap()
      await picker.waitFor()
      await fit()
      await shot('phone')
      await picker.click()
      await dialog.getByRole('searchbox').waitFor()
      await fit()
      await shot('phone-picker')
      await dialog.getByRole('searchbox').press('Escape')
      await control('Preview 1').tap()
      await dialog.getByAltText('Generated image 1').evaluate((el) => (el as HTMLImageElement).decode())
      await control('Reuse prompt').scrollIntoViewIfNeeded()
      await fit()
      await shot('phone-result')
      await control('Reuse prompt').tap()
      assert.equal(await prompt.inputValue(), description)
      await control('Chat').tap()
      await control(/Choose chat model.*Scribe/).waitFor()
      await prompt.fill('Suggest a title.')
      await control('Review message').tap()
      assert.equal(chats.length, 0)
      await confirm.tap()
      await dialog.locator('article').getByText('Prism', { exact: true }).waitFor()
      await prompt.fill('Give me another.')
      await control('Review message').tap()
      await dialog
        .locator('.igConfirm')
        .getByText(/1 earlier turn/)
        .waitFor()
      await confirm.scrollIntoViewIfNeeded()
      await fit()
      await shot('phone-review')
      assert.equal(chats.length, 1)
      await confirm.tap()
      await dialog.getByText('A quiet horizon.').waitFor()
      assert.equal(chats.length, 2)
      assert.deepEqual(chats[1].messages, [
        { role: 'user', content: 'Suggest a title.' },
        { role: 'assistant', content: '**Prism** at dusk.' },
        { role: 'user', content: 'Give me another.' },
      ])
      await page.setViewportSize({ width: 320, height: 640 })
      await fit()
      await control('New chat').tap()
      await control('Clear history').tap()
      await dialog.getByText('Start a conversation').waitFor()
      assert.equal(generations.length, 2)
      assert.deepEqual(errors, [])
    } catch (e) {
      await shot('error')
      console.error(errors)
      throw e
    }
  },
)
