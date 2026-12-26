import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare } from '../server/verify'
import { accessibilityNotes, issues, stats, timingNotes, type Sample } from '../shared'
function sample(selectors: string[], overrides: Partial<Sample> = {}): Sample {
  return {
    device: 'desktop',
    width: 1440,
    height: 900,
    network: [],
    checks: [{ name: 'Navigation', passed: true }],
    replay: [],
    trace: '',
    screenshot: '',
    console: [],
    metrics: {
      loadMs: 200,
      lcpMs: 600,
      cls: 0,
      inpMs: null,
      fcpMs: 350,
      ttfbMs: 12,
      jsMs: 10,
      renderMs: 14,
      fps: 60,
      frameP95Ms: 17,
      slowFrames: 1,
      heapMB: 1,
      bytes: 200_000,
      requests: 4,
      longTasks: 0,
    },
    findings: selectors.map((selector) => ({
      code: 'axe-rule',
      severity: 'medium',
      title: 'Visible label',
      detail: 'Mismatch',
      recommendation: 'Align label',
      selector,
    })),
    ...overrides,
  }
}
test('target-level finding must disappear in every matched repeat', () => {
  const baseline = sample(['#a', '#b']),
    candidate = sample(['#b'])
  assert.equal(issues([baseline, baseline]).length, 2)
  const ok = compare([baseline, baseline], [candidate, candidate], { desktop: 0 })
  assert(ok.verified)
  assert.match(ok.improvements[0], /#a/)
  assert(!compare([baseline, baseline], [candidate, baseline], { desktop: 0 }).verified)
  assert(!compare([baseline], [sample(['#b', '#c'])], { desktop: 0 }).verified)
  assert(!compare([baseline], [candidate], { desktop: 6 }).verified)
  assert(!compare([baseline], [candidate], {}).verified)
  assert(!compare([baseline, baseline], [candidate], { desktop: 0 }).verified)
  assert(!compare([baseline], [sample([], { checks: [] })], { desktop: 0 }).verified)
  assert(!compare([baseline], [sample([], { width: 390 })], { desktop: 0 }).verified)
})
test('remaining accessibility findings name the affected controls and only the affected devices', () => {
  const wide = sample(['#trailer', '#scene'])
  const small = sample(['#scene'], { device: 'mobile' })
  wide.findings[0].code = 'axe-label-content-name-mismatch'
  wide.findings[1].code = small.findings[0].code = 'axe-button-name'
  const notes = accessibilityNotes([wide, small, small])
  assert.equal(notes.length, 2)
  assert.match(notes[0], /#trailer .*visible label.*desktop$/)
  assert.match(notes[1], /#scene .*screen reader.*desktop, mobile$/)
  assert.deepEqual(accessibilityNotes([sample([])]), [])
})
test('unavailable timings stay missing and a timing swing alone cannot verify a fix', () => {
  const base = sample([]),
    fast = sample([]),
    slow = sample([])
  fast.metrics.loadMs = 50
  slow.metrics.loadMs = 600
  assert.equal(stats([base], 'inpMs').median, null)
  assert.equal(stats([base, fast], 'loadMs').median, 125)
  assert.equal(stats([slow, base, fast], 'loadMs').median, 200)
  assert(!compare([base], [fast], { desktop: 0 }).verified)
  assert(!compare([sample(['#a'])], [slow], { desktop: 0 }).verified)
})
test('a disappearing image cannot win a payload benchmark', () => {
  const baseline = sample([], {
    network: [{ path: '/poster.jpg', type: 'image', status: 200, bytes: 170000 }],
  })
  const candidate = sample([])
  candidate.metrics.bytes = 30000
  assert(!compare([baseline], [candidate], { desktop: 0 }).verified)
  candidate.network = baseline.network
  assert(compare([baseline], [candidate], { desktop: 0 }).verified)
})

test('an overlapping timing increase is still visible to the reviewer', () => {
  const data = (inpMs: number) => {
    const s = sample([])
    s.metrics.inpMs = inpMs
    return s
  }
  const notes = timingNotes([data(144), data(512), data(120)], [data(384), data(112), data(432)])
  assert.equal(notes.length, 1)
  assert.match(notes[0], /144 to 384 ms/)
})
