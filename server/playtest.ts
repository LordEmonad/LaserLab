import { randomUUID } from 'node:crypto'
import { chromium, type Page } from 'playwright'
import { browserArgs, browserEnvironment, edgeInstalled } from './engine'
import { pinOrigin, restrictNetwork } from './engineNet'
import { openPreview, closePreview } from './preview'
import { bundle, contextFiles } from './testCopy'
import { ModelError } from './modelStream'
import { validateRepository } from './repoSource'
import type { CodePatch } from '../chat'
import type { PlayReport, PlayView } from '../playtest'
import { z } from 'zod'

export const playTool = {
  type: 'function',
  function: {
    name: 'play_draft',
    description:
      'Play the current static draft (or saved site before edits) in two clean, offline browsers. Runs a fresh page for desktop and phone. Supply 1–14 steps, one per line: button Start (exact visible accessible name), press Space, press ArrowLeft, hold ArrowRight 450, tap 50 75 (x y percentages from top left), wait 400 (ms), expect Game Over (visible text). Up to 8 seconds total waits and holds. No code or URLs. Use to check a specific scenario, not to repeat the automatic run.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { steps: { type: 'string' } },
      required: ['steps'],
    },
  },
}
export function parsePlay(raw: unknown) {
  const { steps } = z.strictObject({ steps: z.string().trim().min(1).max(1000) }).parse(raw)
  const lines = steps.split(/\r?\n/).map((s) => s.trim())
  const invalid = () => {
    throw new ModelError(
      'Use up to 14 valid play steps with 8000 ms total waits and holds. Coordinates are percentages.',
    )
  }
  if (lines.length > 14) invalid()
  let delay = 0
  for (const line of lines) {
    if (/^(?:button|expect) [^\x00-\x1f<>]{1,70}$/.test(line)) continue
    if (/^tap (?:100|\d{1,2}) (?:100|\d{1,2})$/.test(line)) continue
    if (/^press (?:Arrow(?:Right|Left|Up|Down)|Enter|Escape|Space|[a-zA-Z0-9])$/.test(line)) continue
    if (!/^(?:wait|hold (?:Arrow(?:Right|Left|Up|Down)|Space|[a-zA-Z0-9])) \d{1,4}$/.test(line)) invalid()
    delay += Number(line.split(' ').at(-1))
    if (delay > 8000) invalid()
  }
  return lines
}
const sizes = [
  { device: 'Desktop', width: 1280, height: 800 },
  { device: 'Phone', width: 390, height: 844 },
] as const
const privateFields = 'input,textarea,select,[contenteditable],[data-html2canvas-ignore],iframe,object,embed'
async function still(page: Page) {
  const bytes = await page.screenshot({
    type: 'jpeg',
    quality: 66,
    timeout: 3600,
    mask: [page.locator(privateFields)],
    maskColor: '#101520',
    caret: 'hide',
  })
  return bytes.length < 290000 ? 'data:image/jpeg;base64,' + bytes.toString('base64') : ''
}
async function interact(page: Page, view: PlayView, steps?: string[]) {
  const phone = view.device === 'Phone'
  const press = (key: string, delay = 60) => page.keyboard.press(key, { delay })
  const tap = async (x: number, y: number) => {
    const px = Math.min(view.width - 1, Math.floor((x * view.width) / 100))
    const py = Math.min(view.height - 1, Math.floor((y * view.height) / 100))
    if (phone) await page.touchscreen.tap(px, py)
    else await page.mouse.click(px, py)
  }
  const control = async (name: string | RegExp) => {
    const option = page.getByRole('button', { name, exact: typeof name === 'string' }).first()
    if (!(await option.isVisible()) || !(await option.isEnabled())) return false
    if (phone) await option.tap({ timeout: 1400 })
    else await option.click({ timeout: 1400 })
    return true
  }
  if (steps) {
    for (const line of steps) {
      const [op, a, b] = line.split(' ')
      const text = line.slice(op.length + 1)
      if (op === 'expect') {
        try {
          await page.getByText(text, { exact: true }).first().waitFor({ state: 'visible', timeout: 1550 })
        } catch {
          view.findings.push('Expected text was not visible at step ' + (view.actions.length + 1))
          break
        }
      } else if (op === 'button') {
        if (!(await control(text))) {
          view.findings.push('Button unavailable at step ' + (view.actions.length + 1))
          break
        }
      } else if (op === 'tap') await tap(+a, +b)
      else if (op === 'wait') await page.waitForTimeout(+a)
      else await press(a, op === 'hold' ? +b : 60)
      view.actions.push(line)
      await page.waitForTimeout(100)
    }
    return
  }
  const began = await control(
    /^(?:start|play|enter|begin|launch|new game|go|set sail|ignite|keep watch|continue)\b/i,
  )
  if (began) {
    view.actions.push(phone ? 'Tapped start control' : 'Clicked start control')
    await page.waitForTimeout(340)
  }
  const surface = page.locator('canvas:visible').first()
  const rect = await surface.boundingBox({ timeout: 450 }).catch(() => undefined)
  if (rect && rect.width > 90 && rect.height > 70) {
    const point = [Math.round(rect.x + rect.width * 0.31), Math.round(rect.y + rect.height * 0.66)] as const
    if (point[0] >= 0 && point[0] < view.width && point[1] >= 0 && point[1] < view.height) {
      if (phone) await page.touchscreen.tap(...point)
      else await page.mouse.click(...point)
      view.actions.push(phone ? 'Tapped canvas' : 'Clicked canvas')
      await page.waitForTimeout(550)
    }
    if (!phone) {
      await press('ArrowRight', 230)
      view.actions.push('Held → for 230 ms')
    }
    await page.waitForTimeout(330)
    const paused = await control(/^pause\b/i)
    if (paused) {
      view.actions.push('Used pause control')
      await page.waitForTimeout(180)
      if (await control(/^(?:resume|continue|unpause)\b/i)) view.actions.push('Used resume control')
    }
  }
  if (!view.actions.length) view.actions.push('Inspected the loaded page')
}
let busy = 0
export async function playDraft(
  root: string,
  patch: CodePatch | undefined,
  signal: AbortSignal,
  progress: (detail: string) => void,
  steps?: string[],
  compact = false,
) {
  const start = Date.now()
  const report: PlayReport = {
    id: randomUUID(),
    version: '',
    draft: !!patch,
    views: [],
    elapsed: 0,
    steps: steps?.join('\n'),
  }
  const frames: string[] = []
  const result = { report, frames, sheet: '' }
  if (busy >= 2) {
    report.problem = 'Both browser test slots are busy. Try again in a moment.'
    return result
  }
  if (patch && (patch.root !== root || patch.blocked || patch.state !== 'pending' || !patch.files))
    throw new ModelError('Choose a valid pending draft to play.')
  const stop = new AbortController()
  const scoped = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(58000)])
  busy++
  try {
    scoped.throwIfAborted()
    const target = await validateRepository(root, true)
    if (target !== root) throw new ModelError('The project folder changed. Reopen the project.')
    const source = bundle(root, await contextFiles(root, scoped), patch)
    if (patch?.copy && patch.copy.hash !== source.hash)
      throw new ModelError('Project files changed before playback.')
    report.version = source.hash.slice(0, 12)
    const site = await openPreview(async () => ({ original: source.items }))
    try {
      const origin = await pinOrigin(site.original, true)
      const browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        channel: edgeInstalled ? 'msedge' : undefined,
        env: browserEnvironment(),
        args: browserArgs,
        timeout: 12000,
      })
      const close = () => void browser.close().catch(() => {})
      scoped.addEventListener('abort', close, { once: true })
      try {
        for (const size of sizes) {
          scoped.throwIfAborted()
          const view: PlayView = {
            ...size,
            actions: [],
            findings: [],
            errors: 0,
            blocked: 0,
            overflow: 0,
            smallControls: 0,
            changed: false,
            captured: false,
          }
          const mobile = size.device === 'Phone'
          const viewport = { width: size.width, height: size.height }
          progress(
            size.device +
              ' · ' +
              size.width +
              ' × ' +
              size.height +
              (mobile ? ' · Touch' : ' · Keyboard and mouse'),
          )
          const ctx = await browser.newContext({
            viewport,
            screen: viewport,
            isMobile: mobile,
            hasTouch: mobile,
            deviceScaleFactor: 1,
            serviceWorkers: 'block',
            acceptDownloads: false,
            permissions: [],
            locale: 'en-US',
          })
          try {
            const net = await restrictNetwork(ctx, origin, 260, scoped, () => stop.abort())
            const page = await ctx.newPage()
            ctx.on('page', (other) => {
              if (page !== other) void other.close().catch(() => {})
            })
            page.setDefaultTimeout(2500)
            // Never expose page strings or logs to the model. Record locations in eligible source paths only.
            page.on('pageerror', (err) => {
              view.errors++
              if (view.errors > 3) return
              const frame = (err.stack ?? '')
                .split('\n')
                .slice(1, 5)
                .find((s) => s.includes(site.original))
              const location = frame?.split(site.original)[1]?.match(/^([\w./-]*):(\d{1,7}):(\d{1,6})/)
              const path = location?.[1] || 'index.html'
              const at = location && source.items.has(path) ? ' in ' + path + ':' + location[2] : ''
              view.findings.push(
                (/^(?:Type|Reference|Syntax|Range)Error$/.test(err.name) ? err.name : 'Script error') + at,
              )
            })
            page.on('dialog', (d) => {
              void d.dismiss().catch(() => {})
            })
            await page.goto(site.original, { waitUntil: 'domcontentloaded', timeout: 6500 })
            await page.waitForTimeout(350)
            const before = await still(page)
            try {
              await interact(page, view, steps)
            } catch {
              scoped.throwIfAborted()
              view.findings.push('Input could not reach its target at step ' + (view.actions.length + 1))
            }
            await page.waitForTimeout(300)
            const final = await still(page)
            frames.push(before, final)
            view.captured = !!before && !!final
            view.changed = !!before && !!final && before !== final
            const geometry = await page.evaluate((viewportWidth) => {
              const visible = [...document.querySelectorAll('button,[role=button]')]
                .slice(0, 200)
                .map((b) => b.getBoundingClientRect())
                .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight)
              return {
                // Mobile browsers can expand innerWidth to fit overflowing content.
                width: Math.max(
                  0,
                  document.documentElement.scrollWidth -
                    Math.min(document.documentElement.clientWidth || viewportWidth, viewportWidth),
                ),
                small: visible.filter((r) => r.width < 36 || r.height < 36).length,
                canvas: !!document.querySelector('canvas'),
                blank: !document.body?.innerText.trim() && !document.querySelector('canvas,svg,img,video'),
              }
            }, view.width)
            view.overflow = Number.isSafeInteger(geometry.width) ? geometry.width : 0
            view.smallControls = mobile && Number.isInteger(geometry.small) ? geometry.small : 0
            view.blocked = net.blocked()
            const missing = net.records.filter((r) => r.status >= 400).length
            if (missing) view.findings.push(missing + ' missing preview resource(s)')
            if (view.overflow > 2) view.findings.push('Horizontal overflow of ' + view.overflow + ' px')
            if (view.smallControls) view.findings.push(view.smallControls + ' touch controls below 36 px')
            if (geometry.blank) view.findings.push('No visible text or media detected')
            if (!view.captured) view.findings.push('Frame capture unavailable')
            if (geometry.canvas && view.captured && !view.changed)
              view.findings.push('Canvas view unchanged after input')
            if (view.blocked) view.findings.push(view.blocked + ' requests blocked by preview isolation')
            report.views.push(view)
          } finally {
            await ctx.close().catch(() => {})
          }
        }
        if (compact && frames.length === 4 && frames.every(Boolean)) {
          // Use a clean offline context, never the project's JavaScript realm.
          // Only the masked JPEGs enter this page. Full resolution stays in the UI.
          const blank = await browser.newPage({ offline: true, serviceWorkers: 'block' })
          result.sheet = await blank
            .evaluate(async (urls) => {
              const canvas = document.createElement('canvas')
              canvas.width = 640
              canvas.height = 640
              const ctx = canvas.getContext('2d')!
              ctx.fillStyle = '#101520'
              ctx.fillRect(0, 0, 640, 640)
              for (let i = 0; i < 4; i++) {
                const img = new Image()
                img.src = urls[i]
                await img.decode()
                const w = i < 2 ? 480 : 150
                const scale = Math.min(w / img.width, 310 / img.height)
                ctx.drawImage(img, i < 2 ? 0 : 490, (i % 2) * 320, img.width * scale, img.height * scale)
              }
              return canvas.toDataURL('image/jpeg', 0.78)
            }, frames)
            .catch(() => '')
          await blank.close().catch(() => {})
        }
      } finally {
        scoped.removeEventListener('abort', close)
        await browser.close().catch(() => {})
      }
    } finally {
      closePreview(site.id)
    }
  } catch (error) {
    signal.throwIfAborted()
    report.problem =
      error instanceof ModelError
        ? error.message
        : scoped.aborted
          ? 'Browser test stopped at its safety limit.'
          : 'Could not complete the isolated browser test. Check that the browser is installed and the draft loads.'
  } finally {
    busy--
    report.elapsed = Date.now() - start
  }
  return result
}
export const playFailed = (r: PlayReport) =>
  !!r.problem || r.views.length !== 2 || r.views.some((v) => v.findings.length > 0)
