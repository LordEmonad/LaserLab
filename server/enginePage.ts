import { readFile } from 'node:fs/promises'
import { AxeBuilder } from '@axe-core/playwright'
import type { Page, CDPSession } from 'playwright'
import type { Finding, Metrics } from './engine.ts'
import { redact } from './engineNet.ts'

export async function instrument(page: Page) {
  const vitals = await readFile(new URL('./web-vitals.iife.js', import.meta.resolve('web-vitals')), 'utf-8')
  await page.addInitScript({ content: '(() => {\n' + vitals + '\n' + observers + '\n})();' })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  return cdp
}

// Observe before application code runs. No host bindings are installed in the page.
// Real frame timing stays separate from clock-controlled simulation.
const observers = [
  'const metrics = {lcpMs:null,inpMs:null,cls:0,fcpMs:null,longTasks:0};',
  'const changes = {reportAllChanges:true};',
  'webVitals.onLCP(m=>metrics.lcpMs=m.value, changes);',
  'webVitals.onINP(m=>metrics.inpMs=m.value, changes);',
  'webVitals.onCLS(m=>metrics.cls=m.value, changes);',
  'webVitals.onFCP(m=>metrics.fcpMs=m.value, changes);',
  'new PerformanceObserver(list=>metrics.longTasks+=list.getEntries().length).observe({type:"longtask",buffered:true});',
  'Object.defineProperty(window,"__laserRead",{value:()=>({...metrics})});',
].join('\n')

type Vitals = Pick<Metrics, 'lcpMs' | 'inpMs' | 'cls' | 'fcpMs' | 'longTasks'>
export function vitalsSnapshot(page: Page): Promise<Vitals> {
  return page.evaluate('window.__laserRead()')
}

export async function collectInitial(page: Page, cdp: CDPSession) {
  // Load may precede the first presented frame, especially on a cold GPU.
  // Exclude that one-time stall from the steady animation sample.
  await page
    .waitForFunction('performance.getEntriesByName("first-contentful-paint").length > 0', null, {
      timeout: 3000,
    })
    .catch(() => {})
  await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  const frames: number[] = await page.evaluate(
    'new Promise(resolve=>{const samples=[]; function tick(t){samples.push(t); if(t-samples[0]>=1500)resolve(samples);else requestAnimationFrame(tick)} requestAnimationFrame(tick)})',
  )
  if (frames.length < 2 || frames.length > 1000 || !frames.every(Number.isFinite))
    throw new Error('Could not sample animation frames.')
  const durations = frames
    .slice(1)
    .map((t, i) => t - frames[i])
    .sort((a, b) => a - b)
  const result = await cdp.send('Performance.getMetrics')
  const c = Object.fromEntries(result.metrics.map((m) => [m.name, m.value]))
  const nav = await page.evaluate(() => {
    const timing = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    return { loadMs: timing.loadEventEnd, ttfbMs: timing.responseStart }
  })
  const vitals = await vitalsSnapshot(page)
  const metrics: Metrics = {
    ...vitals,
    ...nav,
    requests: 0,
    bytes: 0,
    fps: (durations.length * 1000) / (frames.at(-1)! - frames[0]),
    frameP95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
    slowFrames: durations.filter((n) => n > 33.34).length,
    jsMs: c.ScriptDuration * 1000,
    renderMs: (c.LayoutDuration + c.RecalcStyleDuration) * 1000,
    heapMB: c.JSHeapUsedSize == null ? null : c.JSHeapUsedSize / (1024 * 1024),
  }
  if (Object.values(metrics).some((n) => n !== null && (!Number.isFinite(n) || n < 0)))
    throw new Error('Invalid browser measurements.')
  return metrics
}

export function performanceFindings(m: Metrics): Finding[] {
  const f: Finding[] = []
  if (m.cls > 0.1)
    f.push({
      code: 'perf-cls',
      title: 'Layout shifted during load',
      severity: 'medium',
      detail: 'Initial CLS reached ' + m.cls.toFixed(3) + ', above the 0.10 guideline.',
      recommendation: 'Reserve space for media and late content, then repeat the measurement.',
    })
  if (m.lcpMs !== null && m.lcpMs > 2500)
    f.push({
      code: 'perf-lcp',
      title: 'Slow largest content paint',
      severity: 'medium',
      detail: 'Lab LCP reached ' + Math.round(m.lcpMs) + ' ms against a 2,500 ms target.',
      recommendation: 'Inspect the largest visible image and critical fonts for delays.',
    })
  if (m.inpMs !== null && m.inpMs > 200)
    f.push({
      code: 'perf-inp',
      title: 'Slow interaction response',
      severity: 'medium',
      detail: 'The measured lab interaction took ' + Math.round(m.inpMs) + ' ms, above 200 ms.',
      recommendation: 'Profile input handlers and split long main-thread tasks.',
    })
  if (m.bytes > 2 * 1024 * 1024)
    f.push({
      code: 'perf-payload',
      title: 'Heavy initial payload',
      severity: 'low',
      detail:
        (m.bytes / 1024 / 1024).toFixed(2) +
        ' MiB downloaded before interaction, above the 2 MiB lab budget.',
      recommendation: 'Lazy-load offscreen images, check poster sizes and defer noncritical assets.',
    })
  if (m.frameP95Ms > 50 && m.slowFrames > 3)
    f.push({
      code: 'perf-frames',
      title: 'Uneven animation frames',
      severity: 'low',
      detail: '95th percentile frame interval reached ' + Math.round(m.frameP95Ms) + ' ms.',
      recommendation: 'Recheck under stable system load and inspect layout work during animation.',
    })
  return f
}

type Rect = NonNullable<Finding['rect']>
function clipped(page: Page, box: Rect | null): Rect | undefined {
  if (!box) return
  const vp = page.viewportSize()!
  const x = Math.max(0, box.x),
    y = Math.max(0, box.y)
  const width = Math.min(vp.width, box.x + box.width) - x
  const height = Math.min(vp.height, box.y + box.height) - y
  if (width > 0 && height > 0) return { x, y, width, height }
}

export async function inspectDom(page: Page): Promise<Finding[]> {
  const issues: Finding[] = []
  const inventory = await page.evaluate(() => {
    const root = document.documentElement
    const elements = Array.from(document.querySelectorAll('body *')).slice(0, 10000)
    const overflow = root.scrollWidth - root.clientWidth
    const offender =
      overflow > 1 ? elements.find((e) => e.getBoundingClientRect().right > root.clientWidth + 1) : undefined
    const broken = Array.from(document.images).filter(
      (img) =>
        img.complete &&
        img.currentSrc &&
        !img.naturalWidth &&
        img.currentSrc.startsWith(location.origin + '/'),
    )
    const badLinks = Array.from(document.links).filter((a) => {
      if (!a.hash || a.origin !== location.origin || a.pathname !== location.pathname || a.hash === '#top')
        return false
      let id = ''
      try {
        id = decodeURIComponent(a.hash.slice(1))
      } catch {
        return true
      }
      return (
        !id.startsWith('/') &&
        !id.startsWith(':~:') &&
        !document.getElementById(id) &&
        !document.getElementsByName(id).length
      )
    })
    const media = Array.from(document.querySelectorAll('video,audio')).filter(
      (el) => (el as HTMLMediaElement).error,
    )
    return {
      overflow,
      nodes: [offender, broken[0], badLinks[0], media[0]].map((el) => {
        if (!el) return null
        const { x, y, width, height } = el.getBoundingClientRect()
        const selector = el.id
          ? '#' + CSS.escape(el.id)
          : el.tagName.toLowerCase() +
            ':nth-child(' +
            (Array.from(el.parentElement!.children).indexOf(el) + 1) +
            ')'
        return { selector: selector.slice(0, 160), rect: { x, y, width, height } }
      }),
      links: badLinks.length,
      images: broken.length,
      media: media.length,
    }
  })
  const loc = (i: number) => {
    const node = inventory.nodes[i]
    return node ? { selector: redact(node.selector), rect: clipped(page, node.rect) } : {}
  }
  if (inventory.overflow > 1)
    issues.push({
      code: 'layout-overflow',
      severity: 'medium',
      title: 'Page overflows horizontally',
      detail: 'Content extends ' + inventory.overflow + ' CSS pixels beyond the document viewport.',
      recommendation: 'Constrain wide containers and check intrinsic media sizes at this breakpoint.',
      ...loc(0),
    })
  if (inventory.images)
    issues.push({
      code: 'image-broken',
      severity: 'medium',
      title: 'Image failed to decode',
      detail: inventory.images + ' same-origin image(s) finished loading without usable pixels.',
      recommendation: 'Verify the source path, image format and content type.',
      ...loc(1),
    })
  if (inventory.links)
    issues.push({
      code: 'link-fragment',
      severity: 'medium',
      title: 'Missing link destination',
      detail: inventory.links + ' same-page link(s) have no matching anchor in the rendered document.',
      recommendation: 'Restore the destination ID or update the fragment link. Check any client-side router.',
      ...loc(2),
    })
  if (inventory.media)
    issues.push({
      code: 'media-error',
      severity: 'medium',
      title: 'Media element error',
      detail: inventory.media + ' audio or video element(s) reported a playback error.',
      recommendation: 'Check codec support, content type and asset availability.',
      ...loc(3),
    })
  return issues
}

export async function inspectAxe(page: Page): Promise<Finding[]> {
  const report = await new AxeBuilder({ page }).analyze()
  const findings: Finding[] = []
  for (const v of report.violations.slice(0, 40))
    for (const node of v.nodes.slice(0, 10)) {
      if (findings.length >= 64) return findings
      const selector = String(node.target.at(-1) ?? '').slice(0, 180)
      const rect = await page.evaluate((css) => {
        try {
          const box = document.querySelector(css)?.getBoundingClientRect()
          if (box) return { x: box.x, y: box.y, width: box.width, height: box.height }
        } catch {
          /* non-CSS or nested frame selector */
        }
        return null
      }, selector)
      findings.push({
        code: 'axe-' + redact(v.id),
        severity: v.impact === 'critical' ? 'high' : v.impact === 'serious' ? 'medium' : 'low',
        title: redact(v.help),
        detail: redact(node.failureSummary ?? v.description),
        recommendation: redact(v.description),
        selector: redact(selector),
        rect: clipped(page, rect),
      })
    }
  return findings
}
