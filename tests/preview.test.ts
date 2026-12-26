import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises'
import { resolve, join, relative } from 'node:path'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

process.env.LASERLAB_TEST = '1'
const { embeddedPreview, closePreview, contextFiles, proposeCopy, applyCopy } =
  await import('../server/testCopy')
const { preparePatch } = await import('../server/chatCode')
const fixtures = resolve('tests/fixtures')
async function fixture() {
  const target = await mkdtemp(join(fixtures, 'localqa-'))
  const p = {
    id: randomUUID(),
    name: 'Preview',
    target,
    adapter: 'game' as const,
    kind: 'repository' as const,
    goals: '',
    environment: 'Test',
  }
  return {
    p,
    async remove() {
      assert.match(relative(fixtures, resolve(target)), /^localqa-[a-z0-9]+$/i)
      await rm(target, { recursive: true, force: true })
    },
  }
}

test('a new project can play its first draft before index.html exists on disk', async () => {
  const { p, remove } = await fixture()
  const signal = AbortSignal.timeout(20000)
  let id = ''
  try {
    const patch = await preparePatch(
      p.target,
      new Map(),
      { edits: [{ file: 'index.html', before: '', after: '<!doctype html><title>Launch</title>' }] },
      signal,
    )
    const pair = await embeddedPreview(p, 4288, patch)
    id = pair.id
    assert(pair.draft)
    assert.match(await (await fetch(pair.draft)).text(), /<title>Launch<\/title>/)
    assert.match(await (await fetch(pair.original)).text(), /first index.html/)
    assert.deepEqual(await readdir(p.target), [])
  } finally {
    closePreview(id)
    await remove()
  }
})

test('previews compare a frozen snapshot without applying it and reject stale drafts and copies', async () => {
  const { p, remove } = await fixture()
  const file = join(p.target, 'index.html')
  const asset = join(p.target, 'sprite.png')
  const original = '<!doctype html><title>Original</title>'
  const signal = AbortSignal.timeout(20000)
  try {
    await writeFile(file, original)
    await writeFile(asset, 'pixel')
    await writeFile(join(p.target, '.env'), 'omitted')
    const ctx = await contextFiles(p.target, signal)
    const changes = { edits: [{ file: 'index.html', before: 'Original', after: 'Draft' }] }
    const copy = await proposeCopy(p.target, ctx, { name: 'Play', ...changes }, signal)
    const patch = await preparePatch(p.target, ctx.files, changes, signal)
    const port = 4288
    const pair = await embeddedPreview(p, port, copy)
    try {
      assert(pair.draft)
      assert.notEqual(new URL(pair.original).origin, new URL(pair.draft).origin)
      assert.equal((await fetch(new URL('.env', pair.original))).status, 404)
      assert.equal((await fetch(new URL('/index.html', pair.original))).status, 404)
      assert.equal((await fetch(pair.original, { method: 'POST' })).status, 404)
      assert.equal(await readFile(file, 'utf8'), original)
      assert.equal((await readdir(p.target)).length, 3)
      await writeFile(asset, 'modified')
      await assert.rejects(embeddedPreview(p, port, copy), /Source changed/)
      await writeFile(asset, 'pixel')
      await writeFile(file, 'changed')
      const updated = await contextFiles(p.target, signal)
      assert.throws(() => applyCopy(p, updated, copy), /Source changed/)
      await assert.rejects(embeddedPreview(p, port, copy), /Source changed/)
      await assert.rejects(embeddedPreview(p, port, patch), /Source changed/)
      const response = await fetch(pair.original)
      assert.match(
        response.headers.get('content-security-policy')!,
        /frame-ancestors http:\/\/127\.0\.0\.1:4288;/,
      )
      assert.match(await response.text(), /<title>Original<\/title>/)
      assert.match(await (await fetch(pair.draft)).text(), /<title>Draft<\/title>/)
    } finally {
      assert(closePreview(pair.id))
      assert(!closePreview(pair.id))
    }
    for (const changed of [
      { ...patch, root: '' },
      { ...patch, state: 'applied' as const },
      { ...patch, blocked: 'Stop' },
    ])
      await assert.rejects(embeddedPreview(p, port, changed), /current draft/)
    await writeFile(file, original)
    const leases: string[] = []
    try {
      for (let i = 0; i < 4; i++) leases.push((await embeddedPreview(p, port)).id)
      await assert.rejects(embeddedPreview(p, port), /Four previews/)
    } finally {
      for (const id of leases) closePreview(id)
    }
    for (let i = 0; i < 2; i++) {
      const current = await embeddedPreview(p, port)
      assert(!current.draft)
      assert(closePreview(current.id))
    }
  } finally {
    await remove()
  }
})

test(
  'preview captures canvas pixels after a page fade, excludes private controls and reports errors only to its parent',
  { timeout: 30000 },
  async () => {
    const { p, remove } = await fixture()
    const parent = createServer((_, res) =>
      res
        .writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': "default-src 'self'; frame-src http://127.0.0.1:*",
        })
        .end(
          '<!doctype html><iframe width="800" height="600" sandbox="allow-scripts allow-same-origin allow-pointer-lock"></iframe>',
        ),
    )
    parent.listen(0, '127.0.0.1')
    await once(parent, 'listening')
    const address = parent.address()
    assert(address && typeof address !== 'string')
    let session = ''
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
    try {
      browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
      await writeFile(
        join(p.target, 'index.html'),
        // Cloning the page restarts the fade at opacity zero. Complete it only
        // in the actual page so the regression yields a blank but valid PNG.
        '<!doctype html><style>@keyframes intro{0%,90%{opacity:0}100%{opacity:1}}' +
          'body{margin:0;background:#00cc00;animation:intro 10s}canvas{transform:translateZ(0)}</style>' +
          '<div style="animation:intro 10s"><canvas width="400" height="300" id="play"></canvas></div>' +
          '<input type="password" style="position:absolute;left:450px;top:310px;width:150px;height:80px;background:red">' +
          '<canvas id="gpu" style="position:absolute;left:0;top:300px" width="300" height="200"></canvas>' +
          '<script>document.getAnimations().forEach(a=>a.finish());' +
          'const c=document.querySelector("canvas").getContext("2d",{alpha:false}); c.fillStyle="red"; c.fillRect(0,0,400,300);localStorage.status="playing";' +
          'const gl=document.getElementById("gpu").getContext("webgl",{preserveDrawingBuffer:false});' +
          'if(gl){const draw=()=>{gl.clearColor(0,0,1,1);gl.clear(gl.COLOR_BUFFER_BIT);requestAnimationFrame(draw)};draw()}' +
          'console.error("secret "+1234);throw new Error("collision")</script>',
      )
      const current = await embeddedPreview(p, address.port)
      session = current.id
      const page = await browser.newPage()
      await page.goto('http://127.0.0.1:' + address.port)
      await page.locator('iframe').evaluate((frame, url) => frame.setAttribute('src', url), current.original)
      const preview = page.frameLocator('iframe')
      await preview.locator('#play').waitFor()
      const capture = (x: number, y: number) =>
        page.evaluate(
          ({ x, y }) =>
            new Promise<{
              selector: string
              errors: string[]
              image?: string
              canvasOnly?: boolean
              x: number
              y: number
            }>((done, fail) => {
              const frame = document.querySelector('iframe')!
              const id = crypto.randomUUID()
              const origin = new URL(frame.src).origin
              const timer = setTimeout(() => fail(Error('Capture did not arrive')), 9000)
              const controller = new AbortController()
              window.addEventListener(
                'message',
                (event) => {
                  if (
                    event.source !== frame.contentWindow ||
                    event.origin !== origin ||
                    event.data?.type !== 'laserlab:capture' ||
                    event.data?.id !== id
                  )
                    return
                  controller.abort()
                  clearTimeout(timer)
                  done(event.data)
                },
                { signal: controller.signal },
              )
              frame.contentWindow!.postMessage({ type: 'laserlab:point', id, x: x / 800, y: y / 600 }, origin)
            }),
          { x, y },
        )
      const reply = await capture(200, 150)
      assert.equal(reply.selector, 'canvas#play')
      assert.equal(reply.x, 200)
      assert.equal(reply.y, 150)
      assert.match(reply.errors.join(' '), /collision/)
      assert(!reply.errors.join(' ').includes('1234'))
      function decode(image?: string) {
        assert(image)
        assert.match(image, /^data:image\/png;base64,/)
        return PNG.sync.read(Buffer.from(image.split(',')[1], 'base64'))
      }
      const png = decode(reply.image)
      assert.equal(png.width, 800)
      assert.equal(png.height, 600)
      function pixel(x: number, y: number, frame = png) {
        const i = 4 * (y * frame.width + x)
        return [...frame.data.subarray(i, i + 4)]
      }
      assert.deepEqual(pixel(200, 150), [255, 0, 0, 255])
      assert.deepEqual(pixel(500, 350), [0, 204, 0, 255])
      const gpu = preview.locator('#gpu')
      if (await gpu.evaluate((el) => !!(el as HTMLCanvasElement).getContext('webgl'))) {
        assert.deepEqual(pixel(150, 400), [0, 0, 255, 255])
        // A transparent HUD receives clicks but the WebGL frame still matters.
        await gpu.evaluate((el) => {
          const hud = document.createElement('aside')
          hud.style.cssText = 'position:absolute;left:0;top:300px;width:300px;height:200px'
          el.after(hud)
        })
        const overlay = await capture(150, 400)
        assert.equal(overlay.selector, 'aside')
        assert.deepEqual(pixel(150, 400, decode(overlay.image)), [0, 0, 255, 255])
        await preview.locator('aside').evaluate((el) => {
          el.remove()
          document.body.style.color = 'oklch(75% 0.18 250)'
        })
        const fallback = await capture(150, 400)
        assert.equal(fallback.canvasOnly, true)
        assert.deepEqual(pixel(150, 400, decode(fallback.image)), [0, 0, 255, 255])
        assert.equal(await preview.locator('.html2canvas-container').count(), 0)
      }
      // A field excluded for privacy must not displace the marker.
      const play = preview.locator('#play')
      await play.evaluate((el) => {
        document.body.style.removeProperty('color')
        const field = document.createElement('input')
        field.style.cssText = 'display:block;height:90px'
        field.type = 'password'
        el.before(field)
      })
      const shifted = await capture(200, 260)
      assert(shifted.canvasOnly)
      assert.deepEqual(pixel(200, 260, decode(shifted.image)), [255, 0, 0, 255])
      await play.evaluate((el) => {
        const ctx = (el as HTMLCanvasElement).getContext('2d')!
        ctx.fillStyle = 'black'
        ctx.fillRect(0, 0, 400, 300)
      })
      assert.equal((await capture(200, 260)).image, undefined)
      assert.equal(await page.evaluate(() => localStorage.status), undefined)
    } finally {
      await browser?.close()
      closePreview(session)
      parent.close()
      parent.closeAllConnections()
      await remove()
    }
  },
)
