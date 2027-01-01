import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { mediaDefaults } from '../src/mediaDefaults'
import { studioDefaults } from '../shared'
import { testWorkspace } from './testWorkspace'

test('media defaults classify the requested object and respect explicit routes', () => {
  const prefs = { ...studioDefaults, image: 'local', video: 'ask', music: true } as const
  assert.equal(mediaDefaults('Make an image of the moon', prefs).local?.kind, 'image')
  assert.equal(mediaDefaults('Make 5 images of the moon', prefs).local?.batch?.length, 5)
  assert.equal(mediaDefaults('Use imgnAI to make an image of a comet', prefs).imgn, 'image')
  assert.equal(mediaDefaults('Generate an image of a comet using imgnAI', prefs).imgn, 'image')
  assert.equal(mediaDefaults('/video waves', prefs).ask, 'video')
  assert.equal(mediaDefaults('Animate this', prefs, true, 'local').needsReference, true)
  assert.equal(mediaDefaults('Make a video of a comet', prefs, false, 'imgn').imgn, 'video')
  assert.equal(mediaDefaults('Generate a song about a comet', prefs).local?.kind, 'music')
  for (const text of [
    'Make an image gallery',
    'Write a prompt for a video',
    'Create a video player',
    'Do not make a video',
    'Make a music player',
    'How do I make an image?',
  ])
    assert.deepEqual(mediaDefaults(text, prefs), {})
})

test(
  'phone settings persist across reload, reach local, ask, and imgnAI review without spending',
  { skip: !existsSync('dist/index.html'), timeout: 55000 },
  async (t) => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    delete process.env.IMGN_API_KEY
    delete process.env.IMGN_API_SECRET
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    testWorkspace(store.data)
    const server = createApp().listen(0, '127.0.0.1')
    t.after(() => {
      server.closeAllConnections()
      server.close()
      store.close()
    })
    await once(server, 'listening')
    const a = server.address()
    assert(a && typeof a !== 'string')
    const origin = 'http://127.0.0.1:' + a.port
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    })
    page.setDefaultTimeout(6000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (r) => {
      const q = r.request(),
        url = new URL(q.url())
      if (url.pathname === '/api/local-media/status')
        return r.fulfill({
          json: { image: false, video: true, music: true, h3Reason: 'Test PC unavailable' },
        })
      if (
        url.origin !== origin ||
        (q.method() === 'POST' &&
          /\/(chat\/send|imgn\/generate|local-media\/(jobs|images))$/.test(url.pathname))
      ) {
        errors.push('Unexpected request ' + url.pathname)
        return r.abort()
      }
      return r.continue()
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const dialog = (name: string) => page.getByRole('dialog', { name, exact: true })
    await page.goto(origin + '/lab#access=' + pass())
    await button('Open navigation').tap()
    await page.locator('aside button').filter({ hasText: 'Settings' }).first().tap()
    await page.getByRole('group', { name: 'Image provider' }).getByText('Local', { exact: true }).tap()
    await page.getByRole('group', { name: 'Video provider' }).getByText('Ask', { exact: true }).tap()
    await button('10 sec').tap()
    await page.getByRole('switch', { name: 'Use local Music 3' }).tap()
    await page.getByRole('switch', { name: 'Montage' }).tap()
    await page.getByLabel('Starting model').selectOption({ index: 2 })
    await page.getByLabel('Reasoning effort').selectOption('high')
    await page.getByLabel('Maximum searches per reply').selectOption('32')
    await button('Save defaults').tap()
    await page.getByText('Defaults saved on this workspace.').waitFor()
    assert.deepEqual(store.studioConfig().values, {
      ...studioDefaults,
      image: 'local',
      video: 'ask',
      seconds: 10,
      music: true,
      montage: true,
      effort: 'high',
      webLimit: 32,
      chat: 'deepseek/deepseek-v4.1-flash-1214',
    })
    await page.reload()
    if (await button('Back to chat').isVisible()) await button('Back to chat').tap()
    const field = page.getByRole('textbox', { name: 'Message', exact: true })
    await field.waitFor()
    await page.locator('.effort').filter({ hasText: 'Deep' }).waitFor()
    const send = async (text: string) => {
      await field.fill(text)
      await button('Send message').tap()
    }
    await send('Make an image of a lighthouse')
    const local = dialog('Review local generation')
    await local.waitFor()
    await local
      .getByText(/Test PC unavailable/)
      .first()
      .waitFor()
    await button('Close').tap()
    await send('Make a video of a lighthouse')
    await dialog('Choose a provider').getByText('H3 Video', { exact: false }).tap()
    await local.waitFor()
    assert.equal(await button('10 seconds').getAttribute('aria-pressed'), 'true')
    const montage = local.getByRole('switch', { name: 'Montage' })
    assert(await montage.isChecked())
    await montage.tap()
    assert(!(await montage.isChecked()))
    await button('Close').tap()
    await send('Make a 5 second video of a lighthouse locally')
    await local.waitFor()
    assert.equal(await button('5 seconds').getAttribute('aria-pressed'), 'true')
    assert(await montage.isChecked())
    await button('Close').tap()
    await send('Use imgnAI to make an image of a lighthouse')
    await dialog('Review imgnAI request').waitFor()
    await button('Close').tap()
    await send('Compose a song about the lighthouse')
    await local.waitFor()
    const words = local.getByLabel('Song lyrics')
    const submit = button('Generate locally')
    await words.waitFor()
    assert(await submit.isDisabled())
    await words.fill('[Verse 1]\nTEST_WORDS')
    await button('Instrumental').tap()
    assert.equal(await words.count(), 0)
    await button('Vocals').tap()
    assert.equal(await words.inputValue(), '[Verse 1]\nTEST_WORDS')
    await local.getByLabel('Style and sound').fill('Synth test')
    let request: { prompt?: string; kind?: string } | undefined
    await page.route('**/api/local-media/start', (r) => {
      request = r.request().postDataJSON()
      return r.fulfill({ status: 409, json: { error: 'Fixture stopped before rendering.' } })
    })
    assert(!request)
    await submit.tap()
    await local.getByText('Fixture stopped before rendering.').waitFor()
    assert.deepEqual(
      (request as { prompt?: string } | undefined)?.prompt,
      'Caption: Synth test\nLyrics:\n[Verse 1]\nTEST_WORDS',
    )
    assert.deepEqual(errors, [])
  },
)
