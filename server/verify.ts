import type { Sample, Verdict } from '../shared'
import { stats } from '../shared'
import { PNG } from 'pngjs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function changed(dir: string, a: string, b: string) {
  const [base, after] = await Promise.all(
    [a, b].map(async (name) => PNG.sync.read(await readFile(join(dir, name)))),
  )
  if (base.width !== after.width || base.height !== after.height) return 100
  let count = 0
  for (let i = 0; i < base.data.length; i += 4) {
    if (Math.max(...[0, 1, 2].map((k) => Math.abs(base.data[i + k] - after.data[i + k]))) > 32) count++
  }
  return (count * 100) / (base.width * base.height)
}

export function compare(before: Sample[], after: Sample[], pixels: Verdict['pixels']): Verdict {
  const improvements = new Set<string>(),
    regressions = new Set<string>()
  if (!before.length || before.length !== after.length) regressions.add('Incomplete sample set')
  for (const device of new Set(before.map((s) => s.device))) {
    const a = before.filter((s) => s.device === device),
      b = after.filter((s) => s.device === device)
    if (a.length !== b.length || a.some((s, i) => s.width !== b[i]?.width || s.height !== b[i]?.height)) {
      regressions.add(device + ' · unmatched viewport or sample count')
      continue
    }
    const signals = (s: Sample) => [
      ...s.findings
        .filter((f) => !f.code.startsWith('perf-'))
        .map((f) => f.code + ' · ' + f.title + (f.selector ? ' · ' + f.selector : '')),
      ...s.checks.filter((c) => !c.passed).map((c) => c.name),
    ]
    const old = a.map(signals),
      next = b.map(signals)
    for (const key of new Set(old.flat()))
      if (old.every((v) => v.includes(key)) && next.every((v) => !v.includes(key)))
        improvements.add(device + ' · resolved ' + key)
    for (const key of new Set(next.flat()))
      if (next.filter((v) => v.includes(key)).length > old.filter((v) => v.includes(key)).length)
        regressions.add(device + ' · ' + key)
    for (const s of a)
      for (const c of s.checks)
        if (!b.every((row) => row.checks.some((check) => check.name === c.name)))
          regressions.add(device + ' · missing check ' + c.name)
    if ((pixels[device] ?? 100) > 5)
      regressions.add(device + ' · over 5% of screenshot changed, review visually')
    const transfer = stats(a, 'bytes'),
      candidate = stats(b, 'bytes')
    const sameAssets = a.every((s, i) =>
      s.network.every(
        (req) =>
          req.type !== 'image' ||
          b[i].network.some((r) => r.path === req.path && r.status >= 200 && r.status < 300),
      ),
    )
    if (
      sameAssets &&
      transfer.n === a.length &&
      candidate.n === b.length &&
      transfer.min - candidate.max > Math.max(50_000, transfer.min * 0.02)
    ) {
      improvements.add(
        device + ' · at least ' + Math.floor((transfer.min - candidate.max) / 1000) + ' kB less transferred',
      )
    }
    // Guard large slowdowns. Timings are never a sole success criterion.
    for (const [key, margin] of [
      ['loadMs', 300],
      ['lcpMs', 400],
      ['inpMs', 150],
      ['cls', 0.05],
      ['jsMs', 200],
      ['bytes', 150000],
      ['frameP95Ms', 16],
    ] as const) {
      const x = stats(a, key),
        y = stats(b, key)
      if (x.n > 0 && y.n === 0) regressions.add(device + ' · missing ' + key)
      else if (
        x.median != null &&
        y.median != null &&
        y.min > x.max &&
        y.median - x.median > Math.max(margin, x.median * 0.35)
      )
        regressions.add(device + ' · increased ' + key)
    }
  }
  return {
    verified: improvements.size > 0 && !regressions.size,
    improvements: [...improvements],
    regressions: [...regressions],
    pixels,
  }
}
