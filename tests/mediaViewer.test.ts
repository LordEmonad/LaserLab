import { createServer } from 'vite'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const source = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import '/src/style.css'
import '/src/phone.css'
import '/src/phoneLab.css'
import '/src/mobileViewport.css'
import '/src/imgn.css'
import {context} from '/src/context.tsx'
import {LocalLibrary} from '/src/LocalLibrary.tsx'
import {ImgnGallery} from '/src/ImgnGallery.tsx'
const h=React.createElement
const root = createRoot(document.getElementById('root'))
const open=()=>root.render(h('div',{className:'imgn'},h(ImgnGallery,{connected:true,latest:'',busy:false})))
root.render(h(context.Provider,{value:{state:{}}},h(LocalLibrary,{onClose:open,onRoutine(){}})))
`
const titles = ['Harbor at dusk', 'A closer look', 'Night crossing']
const items = titles.map((prompt, i) => {
  const id = 'frame' + i,
    url = '/api/local-media/download/' + id
  return {
    id,
    prompt,
    kind: 'image',
    imageTitle: prompt,
    status: 'complete',
    created: 1798247500000,
    favorite: i === 0,
    result: { url, download: url + '?download=1', id, kind: 'image', bytes: 2478000 },
  }
})
const outputs = items.map((entry, i) => ({
  ...entry,
  model: 'Night ferry',
  urls: Array(i ? 1 : 2).fill('https://imgnai.com/no-preview'),
  saved:
    i === 2
      ? []
      : Array.from({ length: i ? 1 : 2 }, (_, j) => '/api/imgn/gallery/' + entry.id + '/media/' + j),
  credits: 1,
}))
const origin = 'http://127.0.0.1:4755'
test('mobile galleries browse outputs, respect gestures, and keep remote previews private', async (t) => {
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  if (!existsSync(edge) && !existsSync(chromium.executablePath())) return t.skip('Edge or Chromium required')
  const vite = await createServer({
    configFile: false,
    appType: 'custom',
    cacheDir: join(tmpdir(), 'laserlab-viewer-fixture'),
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: {
      noDiscovery: true,
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-dev-runtime',
        'react/jsx-runtime',
        'lucide-react',
        'fflate',
      ],
    },
    plugins: [
      {
        name: 'test-viewer',
        resolveId: (id) => (id === '/viewer.js' ? id : null),
        load: (id) => (id === '/viewer.js' ? source : null),
      },
    ],
  })
  t.after(() => vite.close())
  const browser = await chromium.launch({ channel: existsSync(edge) ? 'msedge' : undefined, headless: true })
  t.after(() => browser.close())
  const mobile = { width: 390, height: 844 }
  const page = await browser.newPage({
    viewport: mobile,
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(7000)
  const errors: string[] = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    t.diagnostic(e.message)
  })
  const evidence = process.env.LASERLAB_VIEWER_SCREENSHOTS
  const capture = async (name: string) => {
    if (evidence)
      await page
        .locator('dialog[open] img')
        .evaluateAll(async (els) =>
          Promise.all(els.filter((e) => e.clientWidth > 0).map((e) => (e as HTMLImageElement).decode())),
        )
    if (evidence) await page.screenshot({ path: join(evidence, name + '.png') })
  }
  await page.route('**/*', async (r) => {
    const url = new URL(r.request().url())
    const path = url.pathname
    if (url.origin !== origin || r.request().method() !== 'GET') {
      errors.push('External or non-GET request')
      return r.abort()
    }
    if (path === '/')
      return r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id=root></div><script type=module src="/viewer.js"></script></body></html>',
      })
    if (path === '/@vite/client')
      return r.fulfill({
        contentType: 'application/javascript',
        body: 'export function createHotContext(){return {accept(){},prune(){}}} export function updateStyle(k,css){const style=document.createElement("style");style.textContent=css;document.head.appendChild(style)} export function removeStyle(){}',
      })
    if (path.startsWith('/node_modules/@fontsource') && path.endsWith('.woff2'))
      return r.fulfill({ path: path.slice(1) })
    if (path === '/imgnai-wordmark.png') return r.fulfill({ path: 'public/imgnai-wordmark.png' })
    if (path === '/api/local-media/status')
      return r.fulfill({ json: { image: true, music: true, video: true } })
    if (path === '/api/local-media/history') return r.fulfill({ json: items })
    if (path === '/api/imgn/gallery')
      return r.fulfill({ json: { items: outputs, total: 3, savedBytes: 2400000, capacityBytes: 100000000 } })
    if (path.startsWith('/api/')) {
      const fixture =
        '.data/qa/ferry/' +
        (path.includes('frame0') && !path.endsWith('/1') ? 'poster' : 'closer') +
        '-original.png'
      return r.fulfill({ path: evidence && existsSync(fixture) ? fixture : 'public/imgnai-mark.png' })
    }
    try {
      const out = await vite.transformRequest(path + url.search)
      if (!out) throw Error('No module ' + path)
      return r.fulfill({ contentType: 'application/javascript', body: out.code })
    } catch (e) {
      t.diagnostic(String(e).slice(0, 300))
      errors.push('Unable to load ' + path)
      return r.abort()
    }
  })
  await page.goto(origin)
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const cdp = await page.context().newCDPSession(page)
  const drag = async (selector: string, dx: number, dy = 0) => {
    const box = (await page.locator(selector).boundingBox())!
    const start = box.x + box.width / 2
    for (let i = 0; i <= 5; i++)
      await cdp.send('Input.dispatchTouchEvent', {
        type: i ? 'touchMove' : 'touchStart',
        touchPoints: [{ x: start + (dx * i) / 5, y: box.y + box.height / 2 + (dy * i) / 5 }],
      })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const fit = async () => {
    const overflow = await page
      .locator('dialog[open],dialog[open] header,.iggDetails:visible,.lmInfo:visible')
      .evaluateAll((els) =>
        els
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
      )
    assert.deepEqual(overflow, [])
  }
  await page.locator('.lmOpenTile').first().tap()
  await page.locator('.lmStage img').waitFor()
  await capture('library-phone')
  await drag('.lmStage', -120)
  await page.locator('.lmTitle strong').filter({ hasText: titles[1] }).waitFor()
  await drag('.lmStage', -25, -125)
  await drag('.lmStage', 25)
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 })
  await drag('.lmStage', -100)
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
  // Simulate controls on the exact same gesture surface without requiring
  // codecs or external media. A horizontal drag must stay with the control.
  for (const tag of ['audio', 'video', 'button'] as const) {
    await page.locator('.lmStage').evaluate((stage, tag) => {
      const target = document.createElement(tag)
      stage.append(target)
      for (const type of ['touchstart', 'touchmove', 'touchend']) {
        const t = new Touch({ identifier: 0, target, clientX: type === 'touchstart' ? 245 : 65 })
        target.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            touches: type === 'touchend' ? [] : [t],
            changedTouches: [t],
          }),
        )
      }
      target.remove()
    }, tag)
    assert.equal(await page.locator('.lmTitle strong').textContent(), titles[1])
  }
  assert.equal(await page.locator('.lmTitle strong').textContent(), titles[1])
  await btn('Expand output').tap()
  await drag('.lmStage', 120)
  await btn('Exit expanded view').tap()
  assert.equal(await page.locator('.lmTitle strong').textContent(), titles[0])
  await btn('Delete').tap()
  await drag('.lmStage', -120)
  await btn('Cancel').tap()
  assert.equal(await page.locator('.lmTitle strong').textContent(), titles[0])
  for (const viewport of [
    { width: 320, height: 570 },
    { width: 740, height: 375 },
    { width: 1300, height: 900 },
  ]) {
    await page.setViewportSize(viewport)
    await fit()
  }
  await capture('library-desktop')
  await page.setViewportSize(mobile)
  await btn('Close local library').tap()
  await btn('Open image 1').tap()
  await page.locator('.iggStage img').waitFor()
  await capture('gallery-phone')
  await drag('.iggStage', -115)
  await page.locator('.iggStage img[src$="/1"]').waitFor()
  await btn('Expand output').tap()
  await drag('.iggStage', -120)
  await btn('Exit expanded view').tap()
  assert.equal(await page.locator('.iggPrompt p').textContent(), titles[1])
  await page.keyboard.press('ArrowRight')
  await btn('Load preview').waitFor()
  assert.ok(await btn('Next output').isDisabled())
  await btn('Previous output').tap()
  await btn('Remove from gallery').tap()
  await drag('.iggStage', -120)
  await btn('Cancel').tap()
  assert.equal(await page.locator('.iggPrompt p').textContent(), titles[1])
  for (const viewport of [
    { width: 320, height: 570 },
    { width: 740, height: 375 },
    { width: 1300, height: 900 },
  ]) {
    await page.setViewportSize(viewport)
    await fit()
  }
  await capture('gallery-desktop')
  await btn('Close viewer').tap()
  await page.locator('.iggViewer').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
