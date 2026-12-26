import { chromium } from 'playwright'
import { z } from 'zod'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { edgeInstalled, browserArgs, browserEnvironment } from './engine'
import { pinOrigin, restrictNetwork } from './engineNet'
import { snapshot, serveSnapshot, validateSource } from './isolation'
import { data, settings } from './store'
import { ModelError } from './modelStream'
import type { Frame, Replay, Job } from '../work'
import { redact } from './modelPrivacy'
export const scenario = z.strictObject({
  before: z.string().min(1).max(1024),
  after: z.string().min(1).max(1024),
  seed: z.number().int().min(0).max(4294967295),
  width: z.number().int().min(240).max(1440),
  height: z.number().int().min(200).max(1080),
  steps: z.string().trim().min(1).max(2000),
  selector: z.string().regex(/^[#.]?[a-zA-Z][\w-]{0,80}$/),
  expected: z.string().trim().min(1).max(120),
})
export const sample = (side: 'before' | 'after') => resolve('tests/fixtures/orbit-' + side)
export function actions(input: string) {
  const seq = input
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/\s+/g, ' '))
  if (
    !seq.length ||
    seq.length > 32 ||
    seq.some(
      (l) =>
        !/^(?:(?:press|up|down) (?:Arrow(?:Left|Right|Up|Down)|Enter|Space|Escape|[a-zA-Z0-9])|click \d{1,4} \d{1,4}|wait \d{1,4})$/.test(
          l,
        ),
    )
  )
    throw new ModelError('Use up to 32 lines of press, up, down, click or wait.')
  if (seq.reduce((n, l) => n + (l.startsWith('wait ') ? Number(l.slice(5)) : 0), 0) > 20000)
    throw new ModelError('Use 20 seconds or less of waits.')
  return seq
}
const different = (a: Frame, b: Frame) => a.hash !== b.hash || a.value !== b.value
export function decide(r: Replay): Job['status'] {
  const [a, b, c, d] = r.runs
  const unstable = a.findIndex((f, i) => different(f, b[i]) || different(c[i], d[i]))
  const first = a.findIndex((f, i) => different(f, c[i]))
  if (first >= 0) r.first = first
  if (unstable >= 0) {
    r.unstable = unstable
    r.verdict = 'Unstable repeat'
    return 'inconclusive'
  }
  if (r.hashes[0] === r.hashes[1]) {
    r.verdict = 'Identical builds'
    return 'inconclusive'
  }
  if ([a, c].some((run) => run.at(-1)!.value === null)) {
    r.verdict = 'Missing or ambiguous target'
    return 'inconclusive'
  }
  if (a.at(-1)!.pass) {
    r.verdict = c.at(-1)!.pass ? 'Baseline already passes' : 'Regression'
    return c.at(-1)!.pass ? 'inconclusive' : 'failed'
  }
  if (!c.at(-1)!.pass) {
    r.verdict = 'Failure still present'
    return 'failed'
  }
  r.verdict = 'Fix reproduced twice'
  return 'passed'
}
export async function replay(job: Job, signal: AbortSignal, update: (s: string) => void) {
  const input = job.scenario!,
    dir = join(data, job.id)
  const steps = actions(input.steps)
  await mkdir(dir)
  const report: Replay = { hashes: [], runs: [] }
  job.result = report
  const abort = new AbortController()
  signal = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(120000)])
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    channel: edgeInstalled ? 'msedge' : undefined,
    env: browserEnvironment(),
    args: browserArgs,
    timeout: 15000,
  })
  const stop = () => void browser.close().catch(() => {})
  signal.addEventListener('abort', stop, { once: true })
  try {
    for (const side of ['before', 'after'] as const) {
      signal.throwIfAborted()
      const source = await validateSource(input[side])
      const frozen = await snapshot(source, join(dir, side), {
        signal,
        maxBytes: Math.min(512, settings().maxMB) * 1024 * 1024,
      })
      report.hashes.push(frozen.hash)
      const host = await serveSnapshot(frozen.root)
      try {
        for (let pass = 1; pass <= 2; pass++) {
          update(side + ' · pass ' + pass + ' · ' + frozen.hash.slice(0, 12))
          const viewport = { width: input.width, height: input.height }
          const ctx = await browser.newContext({
            viewport,
            screen: viewport,
            serviceWorkers: 'block',
            acceptDownloads: false,
            timezoneId: 'UTC',
            locale: 'en-US',
            permissions: [],
            reducedMotion: 'reduce',
          })
          try {
            await restrictNetwork(
              ctx,
              await pinOrigin(host.url, true),
              Math.min(settings().maxRequests, 300),
              signal,
              () => abort.abort(),
            )
            const page = await ctx.newPage()
            page.setDefaultTimeout(5000)
            await page.addInitScript((seed) => {
              Object.assign(window, { __LASERLAB_SEED__: seed })
              Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
            }, input.seed)
            const time = Date.UTC(2025, 0, 1)
            await page.clock.install({ time: new Date(time) })
            await page.clock.pauseAt(new Date(time + 1000))
            await page.goto(host.url, { waitUntil: 'load', timeout: 12000 })
            const frames: Frame[] = []
            let at = 0
            for (const action of ['load', ...steps]) {
              signal.throwIfAborted()
              const [verb, arg, y] = action.split(' ')
              if (verb === 'click') {
                if (+arg >= input.width || +y >= input.height)
                  throw new ModelError('Click is outside the viewport.')
                await page.mouse.click(+arg, +y)
              }
              if (verb === 'down' || verb === 'up' || verb === 'press') await page.keyboard[verb](arg)
              const duration = verb === 'wait' ? Number(arg) : 32
              at += duration
              await page.clock.runFor(duration)
              const value = await page.evaluate((s) => {
                const el = document.querySelectorAll(s)
                return el.length === 1 ? (el[0].textContent?.trim().slice(0, 400) ?? '') : null
              }, input.selector)
              const image = side + '-' + pass + '-' + frames.length + '.png'
              const buf = await page.screenshot({ path: join(dir, image), timeout: 5000, caret: 'hide' })
              frames.push({
                action,
                at,
                value: value === null ? null : redact(value, ''),
                pass: value === input.expected,
                hash: createHash('sha256').update(buf).digest('hex'),
                image,
              })
            }
            report.runs.push(frames)
          } finally {
            await ctx.close().catch(() => {})
          }
        }
      } finally {
        await host.close()
        await rm(frozen.root, { recursive: true, force: true })
      }
    }
    const result = decide(report)
    update(report.verdict!)
    return result
  } finally {
    signal.removeEventListener('abort', stop)
    await browser.close().catch(() => {})
  }
}
