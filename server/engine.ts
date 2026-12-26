import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { pinOrigin, redact, restrictNetwork, type Transfer } from './engineNet.ts'
import {
  collectInitial,
  inspectAxe,
  inspectDom,
  instrument,
  performanceFindings,
  vitalsSnapshot,
} from './enginePage.ts'
import { runAdapter, type Check } from './engineAdapters.ts'
import { checkTargets, type TargetResult } from './proofTargets'
import type { Proof } from '../shared'

export const viewports = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
} as const

export type Device = keyof typeof viewports
export type Adapter = 'web' | 'foundation' | 'game'
export type Finding = {
  code: string
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
  recommendation: string
  selector?: string
  rect?: { x: number; y: number; width: number; height: number }
}
export type Metrics = {
  loadMs: number
  lcpMs: number | null
  cls: number
  inpMs: number | null
  fcpMs: number | null
  ttfbMs: number
  jsMs: number
  renderMs: number
  fps: number
  frameP95Ms: number
  slowFrames: number
  heapMB: number | null
  bytes: number
  requests: number
  longTasks: number
}
export type Sample = {
  targets?: TargetResult[]
  device: Device
  width: number
  height: number
  metrics: Metrics
  findings: Finding[]
  screenshot: string
  trace: string
  network: Transfer[]
  console: string[]
  checks: Check[]
  replay: string[]
}
export type AuditOptions = {
  proof?: Proof
  url: string
  local: boolean
  device: Device
  adapter: Adapter
  dir: string
  prefix: string
  signal?: AbortSignal
  onCapture?: (data: Pick<Sample, 'screenshot' | 'device' | 'width' | 'height'>) => void
  emit?: (message: string) => void
  timeoutMs?: number
  maxRequests?: number
}

export const browserArgs = [
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-quic',
  '--disable-background-networking',
  '--no-pings',
  '--mute-audio',
]
export const edgeInstalled =
  process.platform === 'win32' &&
  ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].some(
    (key) =>
      !!process.env[key] && existsSync(join(process.env[key]!, 'Microsoft/Edge/Application/msedge.exe')),
  )

// Do not pass model keys or the rest of the server environment to the browser.
export function browserEnvironment() {
  const safe =
    /^(path|systemroot|windir|userprofile|temp|tmp|tmpdir|programfiles(?:\(x86\))?|localappdata|appdata|home|lang|display|ld_library_path|xdg_runtime_dir)$/i
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => safe.test(key))) as Record<
    string,
    string
  >
}

// Keep a Playwright-compatible action timeline and screenshot filmstrip. Exclude
// raw browser logs, sources, response bodies and page.evaluate data from export.
async function privateTrace(rawPath: string, output: string) {
  const limit = 96 * 1024 * 1024
  let expanded = 0
  if ((await stat(rawPath)).size > limit) throw new Error('Trace exceeds the archive size limit.')
  const zip = unzipSync(await readFile(rawPath), {
    filter: (entry) => {
      expanded += entry.originalSize
      if (expanded > limit) throw new Error('Trace exceeds the expanded size limit.')
      return true
    },
  })
  const retained = new Set<string>()
  for (const [key, content] of Object.entries(zip)) {
    if (key.endsWith('.trace')) {
      const kept: string[] = []
      let latest = -Infinity
      for (const line of strFromU8(content).split('\n')) {
        if (!line) continue
        const row = JSON.parse(line)
        if (!['context-options', 'before', 'after', 'screencast-frame', 'input'].includes(row.type)) continue
        if (row.type === 'screencast-frame') {
          if (row.timestamp - latest < 100) continue
          latest = row.timestamp
          retained.add(row.file ?? 'resources/' + row.sha1)
        }
        const params = row.params
        delete row.result
        delete row.params
        delete row.error
        delete row.stack
        if (row.type === 'before') {
          row.params = {}
          // Only adapter-specified keys and locators. Never include JS
          // sources, arbitrary evaluate results, or browser-provided fields.
          if (['click', 'tap', 'press', 'waitForSelector', 'keyboardPress'].includes(row.method)) {
            for (const name of ['key', 'selector']) {
              if (typeof params?.[name] === 'string') row.params[name] = redact(params[name])
            }
          }
        }
        kept.push(JSON.stringify(row))
      }
      zip[key] = strToU8(kept.join('\n') + '\n')
    } else if (key.endsWith('.network')) zip[key] = new Uint8Array()
    else if (!/^(?:resources|screencast)\/.*\.jpe?g$/i.test(key)) delete zip[key]
  }
  for (const key of Object.keys(zip)) if (key.endsWith('.jpeg') && !retained.has(key)) delete zip[key]
  await writeFile(output, zipSync(zip, { level: 1 }))
}

export async function auditPage(options: AuditOptions): Promise<Sample> {
  const { dir, prefix, device, adapter, emit = () => {} } = options
  if (!/^[a-z0-9_-]{1,128}$/i.test(prefix)) throw new Error('Invalid evidence filename.')
  const viewport = viewports[device]
  const screenshot = prefix + '.png',
    trace = prefix + '.zip'
  const maxRequests = Math.max(1, Math.min(options.maxRequests ?? 256, 1000))
  const budget = Math.max(1000, Math.min(options.timeoutMs ?? 45000, 180000))
  const resources = new AbortController()
  const stop = (reason: string) => resources.abort(new Error(reason))
  const deadline = setTimeout(() => stop('Browser measurement timed out.'), budget)
  const signal = options.signal ? AbortSignal.any([resources.signal, options.signal]) : resources.signal
  let browser: Browser | undefined,
    stage = 'startup'
  const onStop = () => {
    void browser?.close().catch(() => {})
  }
  signal.addEventListener('abort', onStop, { once: true })
  try {
    signal.throwIfAborted()
    const target = await pinOrigin(options.url, options.local)
    signal.throwIfAborted()
    await mkdir(dir, { recursive: true })
    emit('Starting ' + device + ' · ' + viewport.width + ' × ' + viewport.height)
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      channel: edgeInstalled ? 'msedge' : undefined,
      env: browserEnvironment(),
      timeout: Math.min(15000, budget),
      args: browserArgs,
    })
    signal.throwIfAborted()
    const ctx = await browser.newContext({
      viewport,
      screen: viewport,
      deviceScaleFactor: 1,
      isMobile: device !== 'desktop',
      hasTouch: device !== 'desktop',
      locale: 'en-US',
      timezoneId: 'UTC',
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      colorScheme: 'dark',
      reducedMotion: 'no-preference',
    })
    const net = await restrictNetwork(ctx, target, maxRequests, signal, stop)
    const page = await ctx.newPage()
    page.setDefaultTimeout(3000)
    ctx.on('page', (popup) => {
      void popup
        .opener()
        .then((p) => p && popup.close())
        .catch(() => {})
    })
    const errors: string[] = [],
      findings: Finding[] = [],
      checks: Check[] = []
    function log(code: string, title: string, text: string) {
      const message = redact(text)
      if (errors.length < 25 && !errors.includes(message)) {
        errors.push(message)
        findings.push({
          code,
          severity: code === 'js-error' ? 'high' : 'medium',
          title,
          detail: message,
          recommendation:
            'Reproduce in a fresh browser context. Check the failing handler and related network records.',
        })
      }
    }
    page.on('pageerror', (e) => log('js-error', 'Uncaught JavaScript error', e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && !/^Failed to load resource:/i.test(m.text()))
        log('console-error', 'Browser console error', m.text())
    })

    stage = 'page load'
    const cdp = await instrument(page)
    emit('Loading page and recording frame timings')
    const response = await page.goto(target.url.href, { waitUntil: 'load', timeout: Math.min(20000, budget) })
    if (!response) throw new Error('No document response.')
    checks.push({ name: 'Document loaded', passed: response.ok() })

    stage = 'performance collection'
    const metrics = await collectInitial(page, cdp)
    metrics.requests = net.records.length
    metrics.bytes = net.records.reduce((total, r) => total + r.bytes, 0)
    emit(
      'Measured ' +
        metrics.requests +
        ' requests · ' +
        Math.round(metrics.bytes / 1024) +
        ' KiB before interaction',
    )

    stage = 'viewport capture'
    await ctx.tracing.start({ screenshots: true, snapshots: false, sources: false })
    await page.screenshot({ path: join(dir, screenshot), type: 'png', animations: 'disabled', timeout: 6000 })
    options.onCapture?.({ device, screenshot, ...viewport })
    emit('Captured ' + device + ' screenshot')
    findings.push(...(await inspectDom(page)))
    checks.push({ name: 'Responsive layout', passed: !findings.some((f) => f.code === 'layout-overflow') })
    checks.push({ name: 'Fragment navigation', passed: !findings.some((f) => f.code === 'link-fragment') })
    stage = 'accessibility scan'
    emit('Checking accessibility with axe-core')
    const accessibility = await inspectAxe(page)
    findings.push(...accessibility)
    checks.push({ name: 'Automated accessibility rules', passed: !accessibility.length })

    stage = 'interaction tests'
    const actions = await runAdapter(page, adapter, device, emit)
    checks.push(...actions.checks)
    findings.push(...actions.findings)
    await page.waitForTimeout(200)
    const inp = (await vitalsSnapshot(page)).inpMs
    if (Number.isFinite(inp) && inp !== null && inp >= 0) metrics.inpMs = inp
    findings.push(...performanceFindings(metrics))
    let targets: TargetResult[] | undefined
    if (options.proof?.type === 'browser') {
      stage = 'target verification'
      targets = await checkTargets(page, options.proof, adapter, findings, checks, signal)
      emit(
        device +
          ' · ' +
          targets.filter((t) => t.passed).length +
          ' of ' +
          targets.length +
          ' target checks passed',
      )
    }

    stage = 'evidence export'
    const raw = join(dir, '.' + prefix + '.raw.zip')
    try {
      await ctx.tracing.stop({ path: raw })
      await privateTrace(raw, join(dir, trace))
    } finally {
      await rm(raw, { force: true })
    }
    const network = net.records.map((row) => ({ ...row }))
    for (const row of network) {
      if (row.status && row.status < 400) continue
      if (findings.length >= 100) break
      if (options.local && row.status === 404 && /^\/api(?:\/|$)/i.test(row.path)) {
        findings.push({
          code: 'offline-service',
          severity: 'low',
          title: 'Offline API unavailable · ' + row.path,
          detail: 'The isolated static build returned 404. This check cannot establish live service health.',
          recommendation: 'Confirm the integration in an authorized environment with its backend connected.',
        })
        continue
      }
      findings.push({
        code: row.status ? 'network-http' : 'network-failed',
        severity: row.type === 'image' ? 'medium' : 'high',
        title: (row.status ? 'HTTP ' + row.status : 'Request failed') + ' · ' + row.path,
        detail: 'The same-origin ' + row.type + ' request failed.',
        recommendation: 'Check the deployed path, case, response status and content type.',
      })
    }
    checks.push({
      name: 'Same-origin requests',
      passed: network.every((r) => r.status > 0 && r.status < 400),
    })
    checks.push({ name: 'JavaScript and console', passed: !errors.length })
    if (net.blocked()) emit('Isolation blocked ' + net.blocked() + ' out-of-scope requests')
    signal.throwIfAborted()
    emit('Saved trace · ' + findings.length + ' findings')
    return {
      device,
      ...viewport,
      metrics,
      findings,
      screenshot,
      trace,
      network,
      console: errors,
      checks,
      replay: actions.replay,
      targets,
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    if (stage === 'startup' && error instanceof Error && !error.message.startsWith('browserType.'))
      throw error
    if (stage === 'startup')
      throw new Error('Browser unavailable. Install Microsoft Edge or run npx playwright install chromium.')
    throw new Error(
      'Browser audit failed during ' +
        stage +
        '. ' +
        (stage === 'page load'
          ? 'Check the entry URL and allowed origin. Redirects and third-party resources are disabled.'
          : 'Check the project and retry with a longer timeout.'),
    )
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', onStop)
    resources.abort()
    await browser?.close().catch(() => {})
  }
}
