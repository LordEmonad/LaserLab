import { chromium, type Browser, type ElementHandle, type Page } from 'playwright'
import {
  RejectedControlInput,
  type ControlAction,
  type ControlTarget,
  type ControlView,
  type Controlled,
} from '../control'
import { browserArgs, browserEnvironment, edgeInstalled } from './engine'
import { pinOrigin, redact, restrictNetwork } from './engineNet'
import { providerKey } from './credential'
import { closePreview, openPreview } from './preview'
import { sensitiveText } from './repoSource'
import { projects } from './store'
import { bundle, contextFiles } from './testCopy'

const viewport = { width: 1120, height: 700 }
const keys = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  'Escape',
  'Tab',
  'Space',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'w',
  'a',
  's',
  'd',
])
const restricted =
  /passw(?:or)?d|passcode|cookie|session[_-]?id|authorization|token|api[ _-]?key|secret|credential|private key|verification code|security code|credit card|debit card|card number|cvc|cvv|one.time|sign[ _-]?(?:up|in|out)|log[ _-]?(?:in|out)|checkout|payment|billing|purchase|buy now|place order|subscribe|donate|transfer funds|connect wallet|authenticate|\b(?:auth|oauth|otp|pay|wallet|passwords?|delete|upload)\b/i
const confidential =
  /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_\w+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:bearer|basic)\s+[\w.+/=-]{8,})|(?:passw(?:or)?d|secret|token|api[_ -]?key|authorization|cookie|session)\s*[:=]|[\w.+-]{1,128}@[\w.-]{1,128}\.\w+|(?:\d[ -]?){13,19}|[\w+=/-]{32,}/i

class ActionError extends Error {}

function privateText(value: string) {
  return (
    confidential.test(value) ||
    sensitiveText(value) ||
    [providerKey(), process.env.IMGN_API_KEY, process.env.IMGN_API_SECRET].some(
      (key) => !!key && value.includes(key),
    )
  )
}
function clean(value: string) {
  if (typeof value !== 'string') return ''
  if (privateText(value)) return '[redacted]'
  return redact(value)
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim()
}

function unsafePath(url: URL) {
  try {
    const path = decodeURIComponent(url.pathname + url.search + url.hash)
    return !!(url.username || url.password || restricted.test(path) || sensitiveText(path))
  } catch {
    return true
  }
}

async function snapshot(target: ControlTarget) {
  if (target.kind === 'demo')
    return openPreview(async () => ({ original: new Map([['index.html', Buffer.from(demo)]]) }))
  const project = projects().find((p) => p.id === target.value && p.kind === 'repository')
  if (target.kind !== 'project' || !project) throw new ActionError('Choose a saved local repository.')
  return openPreview(async () => {
    const files = await contextFiles(project.target, AbortSignal.timeout(15000))
    return { original: bundle(project.target, files).items }
  })
}

// Browser-side inspection uses a fixed, trusted function, never a selector or
// JavaScript supplied by a page, model or user. Ignore field values entirely.
function inspect(el: Element) {
  if (
    !el.isConnected ||
    !(el instanceof HTMLElement) ||
    el.closest(
      '[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],[contenteditable],iframe,object,embed',
    ) ||
    el.matches(':disabled') ||
    getComputedStyle(el).visibility !== 'visible' ||
    !el.checkVisibility({ opacityProperty: true })
  )
    return
  const rect = el.getBoundingClientRect()
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2
  if (rect.width < 1 || rect.height < 1 || !el.contains(document.elementFromPoint(x, y))) return
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
  if (
    field &&
    (!['text', 'textarea', 'search', 'button', 'checkbox', 'radio'].includes(el.type) ||
      el.readOnly ||
      !['', 'off', 'on'].includes(el.autocomplete))
  )
    return
  const canType = field && ['text', 'search', 'textarea'].includes(el.type)
  const form = el.closest('form')
  if (
    form?.querySelector('input:is([type=password],[type=email],[type=tel],[type=file],[autocomplete^=cc-])')
  )
    return
  const anchor = el.closest('a')
  if (anchor && (anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self'))) return
  const labels = el
    .getAttribute('aria-labelledby')
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.innerText)
    .join(' ')
  const associated = field
    ? Array.from(el.labels ?? [])
        .map((label) => label.innerText)
        .join(' ')
    : ''
  const role = canType
    ? 'textbox'
    : anchor
      ? 'link'
      : el instanceof HTMLCanvasElement
        ? 'canvas'
        : field
          ? el.type
          : el.getAttribute('role') || 'button'
  const label = (
    el.getAttribute('aria-label') ||
    labels ||
    associated ||
    (field ? el.placeholder : el.innerText) ||
    el.title ||
    el.querySelector('img')?.alt ||
    role
  )
    .trim()
    .slice(0, 160)
  const context = [
    label,
    el.id,
    el.getAttribute('name'),
    el.title,
    field ? el.placeholder : el.innerText,
    field ? el.autocomplete : '',
    form?.id,
    form?.action,
  ].join(' ')
  if (context.length > 2048) return
  return { label, role, canType, context, href: anchor?.href }
}
type Item = { el: ElementHandle<Element>; data: NonNullable<ReturnType<typeof inspect>> }

function allowed(data: ReturnType<typeof inspect>, origin: string) {
  if (
    !data ||
    restricted.test(data.context) ||
    typeof data.label !== 'string' ||
    !clean(data.label) ||
    clean(data.label) === '[redacted]'
  )
    return false
  if (!/^(?:link|button|textbox|radio|checkbox|switch|menuitem|tab|option|canvas)$/.test(data.role))
    return false
  if (data.href !== undefined) {
    try {
      const url = new URL(data.href)
      if (url.origin !== origin || !['https:', 'http:'].includes(url.protocol) || unsafePath(url))
        return false
    } catch {
      return false
    }
  }
  return true
}

// Read only rendered text intersecting the current viewport. Avoid form values,
// invisible instructions, source, metadata and unbounded DOM serialization.
function visibleText() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const lines: string[] = []
  const range = document.createRange()
  let bytes = 0
  for (let n = 0; n < 16000 && bytes < 8000 && lines.length < 200; n++) {
    const node = walker.nextNode()
    if (!node) break
    const el = node.parentElement
    if (
      !el ||
      el.closest(
        'script,style,noscript,template,textarea,option,select,[contenteditable],[aria-hidden="true"]',
      )
    )
      continue
    const text = node.nodeValue?.slice(0, 1200).replace(/\s+/g, ' ').trim()
    if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    range.selectNodeContents(node)
    const rect = range.getBoundingClientRect()
    if (
      rect.width &&
      rect.height &&
      rect.top < innerHeight &&
      rect.left < innerWidth &&
      rect.right > 0 &&
      rect.bottom > 0
    ) {
      bytes += text.length
      lines.push(text)
    }
  }
  return lines
}

async function controlHandles(page: Page) {
  const group = await page.evaluateHandle(() =>
    Array.from(
      document.querySelectorAll(
        'a[href],button,input,textarea,summary,canvas,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="switch"],[role="radio"],[role="option"],[role="menuitem"]',
      ),
    )
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return (
          r.width && r.height && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight
        )
      })
      .slice(0, 160),
  )
  try {
    const props = await group.getProperties()
    return Array.from(props.values())
      .map((h) => h.asElement())
      .filter((e): e is ElementHandle<Element> => !!e)
  } finally {
    await group.dispose()
  }
}

export async function openBrowserUse(target: ControlTarget): Promise<Controlled> {
  const lease =
    target.kind === 'web'
      ? undefined
      : await snapshot(target).catch((e) => {
          if (e instanceof ActionError) throw e
          throw Error(
            'Could not create a read-only browser snapshot. Use a saved static project with index.html and close unused previews.',
          )
        })
  const abort = new AbortController()
  const items = new Map<string, Item>()
  const errors: string[] = []
  let browser: Browser | undefined
  let seq = 0
  async function close() {
    abort.abort()
    items.clear()
    if (lease) closePreview(lease.id)
    await browser?.close().catch(() => {})
  }
  // Release the snapshot and its exact loopback port before the preview lease expires.
  const expiry = setTimeout(() => void close(), 14 * 60 * 1000).unref()
  abort.signal.addEventListener('abort', () => clearTimeout(expiry), { once: true })
  try {
    const entry = await pinOrigin(lease?.original ?? target.value, !!lease)
    const origin = entry.url.origin
    if (!lease && unsafePath(entry.url))
      throw Error('Choose a public page without account or payment actions.')
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      channel: edgeInstalled ? 'msedge' : undefined,
      env: browserEnvironment(),
      timeout: 15000,
      args: browserArgs,
    })
    const ctx = await browser.newContext({
      viewport,
      screen: viewport,
      deviceScaleFactor: 1,
      permissions: [],
      serviceWorkers: 'block',
      acceptDownloads: false,
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'dark',
    })
    const page = await ctx.newPage()
    page.setDefaultTimeout(3000)
    page.setDefaultNavigationTimeout(10000)
    ctx.on('page', (popup) => void popup.close().catch(() => {}))
    page.on('dialog', (d) => void d.dismiss().catch(() => {}))
    page.on('download', (d) => void d.cancel().catch(() => {}))
    page.on('pageerror', (e) => {
      const message = clean(e.message.slice(0, 1000))
      if (message && errors.length < 5 && !errors.includes(message)) errors.push(message)
    })
    await restrictNetwork(ctx, entry, 512, abort.signal, () => void close(), true)
    // Only the primary page gets navigation. Fallback enters the DNS-pinned
    // GET/HEAD handler; no request is continued through the native network.
    await ctx.route('**/*', async (route) => {
      try {
        const req = route.request()
        const url = new URL(req.url())
        if (
          req.isNavigationRequest() &&
          (req.frame() !== page.mainFrame() ||
            url.origin !== origin ||
            unsafePath(url) ||
            (lease && !url.pathname.startsWith(entry.url.pathname)))
        )
          return route.abort('blockedbyclient')
        await route.fallback()
      } catch {
        await route.abort().catch(() => {})
      }
    })
    await page.addInitScript(() => {
      window.addEventListener('submit', (e) => e.preventDefault(), true)
      window.addEventListener(
        'click',
        (e) => {
          const a = e.target instanceof Element ? e.target.closest('a') : null
          if (
            a &&
            (!/^https?:$/.test(a.protocol) || a.origin !== location.origin || a.hasAttribute('download'))
          )
            e.preventDefault()
        },
        true,
      )
    })
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return
      try {
        const u = new URL(frame.url())
        if (
          u.origin !== origin ||
          u.protocol !== entry.url.protocol ||
          unsafePath(u) ||
          (lease && !u.pathname.startsWith(entry.url.pathname))
        )
          void close()
      } catch {
        void close()
      }
    })
    const response = await page.goto(entry.url.href, { waitUntil: 'domcontentloaded', timeout: 18000 })
    if (!response?.ok()) throw Error('Page unavailable.')
    await page.waitForTimeout(300)
    function ready() {
      if (abort.signal.aborted || page.isClosed())
        throw new ActionError('This browser session ended. Open a new session.')
    }
    async function observe(): Promise<ControlView> {
      ready()
      await Promise.all([...items.values()].map(({ el }) => el.dispose().catch(() => {})))
      items.clear()
      const handles = await controlHandles(page)
      const states = await Promise.all(handles.map((el) => el.evaluate(inspect).catch(() => undefined)))
      const controls: ControlView['controls'] = []
      for (const [i, el] of handles.entries()) {
        const data = states[i]
        if (!data || !allowed(data, origin) || items.size >= 48) {
          await el.dispose()
          continue
        }
        const id = 'b' + ++seq
        items.set(id, { el, data })
        controls.push({ id, role: data.role, label: clean(data.label), canType: data.canType })
      }
      const text = (await page.evaluate(visibleText)).map(clean).filter(Boolean).join('\n').slice(0, 5000)
      const image = await page.screenshot({
        type: 'jpeg',
        quality: 73,
        scale: 'css',
        maskColor: '#253142',
        mask: [
          page.locator('input,textarea,select,[contenteditable],iframe,object,embed'),
          page.getByText(confidential),
        ],
      })
      ready()
      const url = new URL(page.url())
      return {
        title: clean(await page.title()),
        text,
        controls,
        errors: [...errors],
        image: 'data:image/jpeg;base64,' + image.toString('base64'),
        ...(!lease && { url: url.origin + clean(url.pathname) }),
      }
    }
    async function act(action: ControlAction) {
      ready()
      if (action.type === 'click' || action.type === 'type') {
        const item = items.get(action.id)
        const fresh = await item?.el.evaluate(inspect).catch(() => undefined)
        if (!item || !fresh || !allowed(fresh, origin) || JSON.stringify(fresh) !== JSON.stringify(item.data))
          throw new RejectedControlInput(
            'That control changed. Refresh the page view and choose a visible control.',
          )
        if (action.type === 'type') {
          const text = action.text
          if (
            !fresh.canType ||
            typeof text !== 'string' ||
            !text.trim() ||
            text.length > 500 ||
            /[\x00-\x1f\x7f]/.test(text) ||
            privateText(text) ||
            /[\u202a-\u202e\u2066-\u2069]/.test(text) ||
            restricted.test(text)
          )
            throw new RejectedControlInput(
              'Use ordinary text in a visible text or search field. Credentials are blocked.',
            )
          await item.el.fill(text)
        } else await item.el.click()
      } else if (action.type === 'point') {
        if (![action.x, action.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
          throw new ActionError('Choose a point inside the browser view.')
        const x = Math.min(viewport.width - 1, Math.floor(action.x * viewport.width))
        const y = Math.min(viewport.height - 1, Math.floor(action.y * viewport.height))
        const canvas = await page.evaluate(
          ({ x, y }) => {
            const target = document.elementFromPoint(x, y)
            return (
              target instanceof HTMLCanvasElement &&
              !target.closest('a,button,[inert],form,[aria-hidden=true]') &&
              target.checkVisibility({ visibilityProperty: true, opacityProperty: true })
            )
          },
          { x, y },
        )
        if (!canvas)
          throw new RejectedControlInput(
            'That point missed the canvas. Tap inside the canvas or choose an item from Controls.',
          )
        await page.mouse.click(x, y)
      } else if (action.type === 'key') {
        if (!keys.has(action.key)) throw new ActionError('Unsupported browser key.')
        const focused = await page.evaluateHandle(() => document.activeElement)
        try {
          if (
            !['Tab', 'Escape'].includes(action.key) &&
            !(await focused.evaluate((el) => el === document.body || el === document.documentElement)) &&
            !allowed(await focused.asElement()?.evaluate(inspect), origin)
          )
            throw new RejectedControlInput('The focused element does not allow keyboard input.')
        } finally {
          await focused.dispose()
        }
        await page.keyboard.press(action.key)
      } else if (action.type === 'scroll') {
        if (!Number.isInteger(action.delta) || Math.abs(action.delta) > 1000)
          throw new ActionError('Scroll by up to 1,000 pixels.')
        await page.mouse.wheel(0, action.delta)
      } else if (action.type === 'back') await page.goBack({ waitUntil: 'domcontentloaded' })
      else if (action.type !== 'wait') throw new ActionError('Unsupported browser action.')
      await page.waitForTimeout(action.type === 'wait' ? 650 : 180)
      ready()
    }
    // Playwright errors may include untrusted HTML, input values and snapshot URLs.
    // Some in-page evaluate operations don't inherit the default action timeout.
    async function guarded<T>(run: () => Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          run(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              void close()
              reject(new ActionError('The page stopped responding. Open a new browser session.'))
            }, 15000)
          }),
        ])
      } catch (e) {
        if (e instanceof ActionError || e instanceof RejectedControlInput) throw e
        throw Error('The browser could not complete that step. Refresh the view or reopen the session.')
      } finally {
        clearTimeout(timer)
      }
    }
    return { observe: () => guarded(observe), act: (action) => guarded(() => act(action)), close }
  } catch {
    await close()
    throw Error(
      'Could not open the isolated browser. Choose a clean public HTTPS page or a static project with index.html.',
    )
  }
}

// A deterministic offline playground for reviewing actions before opening a real project.
const demo = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Orbit · Flight deck</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#090d18;color:#eff7ff;font:16px system-ui;display:grid;place-items:center;height:100vh}
main{width:1000px}header,footer{display:flex;align-items:center;justify-content:space-between;color:#9eacc8;font:14px monospace;letter-spacing:2px;text-transform:uppercase}
header{margin-bottom:24px}header b{color:#6fefe0}section{overflow:hidden;border-radius:22px;background:#111b2c;display:grid;grid-template-columns:420px 1fr;border:1px solid #293552}
article{padding:34px}h1{font-size:32px;letter-spacing:-1px;margin:0 0 22px}label,small{color:#afbdd7;font-size:14px;display:block;margin:16px 0 8px}
input,button{color:inherit;background:#17243b;font:inherit;border:1px solid #394c6b;padding:13px;border-radius:10px}
input,#launch{width:100%}button{cursor:pointer}button:hover,button[aria-pressed=true]{border-color:#65f7d9;color:#65f7d9}
nav{display:flex;gap:8px}nav button{flex:1}#launch{color:#071c2c;background:#65f7d9;font-weight:700;margin-top:25px}
output{display:block;color:#b5c5dd;font-size:15px;margin-top:16px}canvas{width:100%;height:100%;background:#071124;cursor:crosshair}
footer{margin-top:24px;font-size:12px;color:#899bb8}
</style>
<main><header><b>◈ &nbsp; Orbit / Flight deck</b><span>Offline simulator &nbsp; ●</span></header>
<section><article><h1>Plan a mission</h1><label for="pilot">Pilot name</label><input id="pilot" placeholder="Enter a call sign" maxlength="30" autocomplete="off">
<small>Destination</small><nav><button aria-pressed="true">Luna</button><button>Europa</button><button>Titan</button></nav>
<button id="launch">Launch mission</button><output aria-live="polite">Ready · Luna selected</output></article>
<canvas width="580" height="420" aria-label="Orbit map" tabindex="0"></canvas></section>
<footer><span>Click the orbit map or use arrow keys to move the probe</span><span>LaserLab · Browser demo</span></footer></main>
<script>
const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d'),statusEl=document.querySelector('output'),pilot=document.querySelector('input')
let destination='Luna',x=128,y=154,launched=false
function draw(){
 const color={Luna:'#ac9afe',Europa:'#5de6ee',Titan:'#ffb871'}[destination]
 ctx.fillStyle='#080e22';ctx.fillRect(0,0,580,420)
 for(let i=0;i<110;i++){ctx.fillStyle=i%4?'#395480':'#a2c4ef';ctx.fillRect((i*7919)%580,(i*97)%420,1.5,1.5)}
 const gradient=ctx.createRadialGradient(251,135,5,315,207,140);gradient.addColorStop(0,'white');gradient.addColorStop(.32,color);gradient.addColorStop(.85,'#172443');gradient.addColorStop(1,'#0f1833')
 ctx.beginPath();ctx.arc(315,207,138,0,Math.PI*2);ctx.fillStyle=gradient;ctx.fill()
 ctx.beginPath();ctx.ellipse(315,207,244,92,-.42,0,2*Math.PI);ctx.strokeStyle=color;ctx.stroke()
 ctx.beginPath();ctx.arc(x,y,8,0,Math.PI*2);ctx.fillStyle='#fff';ctx.fill()
 ctx.font='bold 18px system-ui';ctx.fillText(destination,26,375);ctx.font='13px monospace';ctx.fillStyle=color;ctx.fillText(launched?'IN ORBIT':'ON STANDBY',26,397)
}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{destination=b.textContent;document.querySelectorAll('nav button').forEach(c=>c.setAttribute('aria-pressed',String(c===b)));launched=false;statusEl.textContent='Ready · '+destination+' selected';draw()})
document.querySelector('#launch').onclick=()=>{launched=!!pilot.value.trim();statusEl.textContent=launched?'In orbit · '+pilot.value.trim()+' reached '+destination:'Enter a pilot name first';draw()}
canvas.onclick=e=>{x=Math.round(e.offsetX*580/canvas.clientWidth);y=Math.round(e.offsetY*420/canvas.clientHeight);moved()}
function moved(){x=Math.max(0,Math.min(x,580));y=Math.max(0,Math.min(y,420));statusEl.textContent='Probe position · '+x+', '+y;draw()}
window.onkeydown=e=>{if(e.target===pilot||!e.key.startsWith('Arrow'))return;e.preventDefault();x+=12*((e.key==='ArrowRight')-(e.key==='ArrowLeft'));y+=12*((e.key==='ArrowDown')-(e.key==='ArrowUp'));moved()}
draw()
</script></html>`
