import test from 'node:test'
import assert from 'node:assert/strict'
import { compareTargets, proofFor, confirmTimings } from '../server/proof'
import {
  canReplay,
  labelRule,
  proofFocus,
  targetCounts,
  type Run,
  type Sample,
  type Verdict,
  type Finding,
  type Project,
  type Proposal,
} from '../shared'
import { prepareRepository } from '../server/repoModel'
import { selectContexts } from '../server/repoAudit'
import { chromium } from 'playwright'
import { checkTargets } from '../server/proofTargets'

const proof = { type: 'browser' as const, code: labelRule, targets: ['#play'], title: 'Label mismatch' }
const targets = [
  { key: '#play', fingerprint: 'same', passed: false },
  { key: '#other', fingerprint: 'other', passed: true },
]
const baseline = {
  device: 'desktop',
  width: 1280,
  height: 800,
  metrics: {},
  network: [],
  checks: [{ name: 'Open', passed: true }],
  findings: [],
  targets,
} as unknown as Sample
const good = { ...baseline, targets: targets.map((t) => ({ ...t, passed: true })) }
const source: Verdict = { verified: false, regressions: [], improvements: [], pixels: {} }
const pixels = { desktop: 0 }

test('verification requires an actual target fix and matched control, device and source coverage', () => {
  const check = (after: Sample) => compareTargets([baseline], [after], source, pixels).verified
  assert(check(good))
  assert.deepEqual(targetCounts([good]), { total: 2, passed: 2 })
  assert(!check(baseline))
  assert(!check({ ...good, width: 500 }))
  assert(!check({ ...good, checks: [] }))
  assert(!check({ ...good, targets: [] }))
  assert(!check({ ...good, targets: good.targets.slice(0, 1) }))
  assert(!check({ ...good, targets: [...good.targets].reverse() }))
  assert(!check({ ...good, targets: [good.targets[0], { ...good.targets[1], passed: false }] }))
  assert(!check({ ...good, targets: [{ ...good.targets[0], fingerprint: 'new label' }, good.targets[1]] }))
  assert(!compareTargets([good], [good], source, pixels).verified)
  assert(!compareTargets([baseline], [good], source, { desktop: 6 }).verified)
  assert(!compareTargets([baseline], [good], { ...source, regressions: ['Test failed'] }, pixels).verified)
})
test('selection groups stable IDs for static builds only and rejects incomplete runs', () => {
  const project = { kind: 'repository', target: 'public', browserBuild: 'public', adapter: 'web' } as Project
  const f = { code: labelRule, severity: 'high', title: 'Name', selector: '#play' } as Finding
  const other = { ...f, selector: '#other' }
  const complex = { ...f, selector: '.container > button' }
  assert(canReplay(project, f))
  assert(!canReplay(project, complex))
  assert(!canReplay({ ...project, browserBuild: 'dist' }, f))
  const r = {
    id: 'prior',
    status: 'completed',
    hash: 'hash',
    project,
    baseline: [{ ...baseline, findings: [f, complex, other] }],
  } as Run
  assert(!proofFocus({ ...r, status: 'cancelled' }))
  const focus = proofFocus(r)
  assert.deepEqual(focus, { run: r.id, type: 'browser', index: 0 })
  assert.deepEqual(proofFor({ ...r, plan: { ...r.plan, focus } }, r).targets, ['#play', '#other'])
})
test('proof passes only bounded redacted target evidence and identifies partial context', () => {
  const files = new Map([
    ['index.html', '<button>Play</button>'],
    ['long.js', 'a'.repeat(70000)],
  ])
  const contexts = selectContexts(files, 'play', [], [], true)
  assert(contexts.find((f) => f.file === 'long.js')?.partial)
  const task = {
    goal: 'repair',
    findings: [],
    checks: [],
    proof,
    contexts,
    map: { files: 2, lines: 2, bytes: 70000, tests: 0, excluded: 0, hash: 'v', packages: [], languages: [] },
  }
  const samples = [
    {
      checks: [],
      findings: [],
      targets: [
        { ...targets[0], visible: 'Play', name: 'Play user@example.com', fingerprint: 'PRIVATE' },
        { ...targets[1], name: 'PASSING' },
      ],
    },
  ]
  const { brief } = prepareRepository(task, samples, 'test-key')
  assert.match(brief, /Play \[email\]/)
  assert.doesNotMatch(brief, /PRIVATE|PASSING|user@example/)
  assert(JSON.parse(brief).manifest.some((f: { partial: boolean }) => f.partial))
  assert(
    !prepareRepository({ ...task, proof: undefined }, samples, 'test-key').brief.includes('failedTargets'),
  )
})
test('a timing outlier needs two clean matched pairs and cannot override other failures', async () => {
  const before = { ...baseline, metrics: { ...baseline.metrics, inpMs: 72 } }
  const after = { ...good, metrics: { ...good.metrics, inpMs: 380 } }
  const initial = compareTargets([before], [after], source, pixels)
  assert(!initial.verified)
  const patch = { samples: [after] } as Proposal
  let calls = 0
  const check = (extra: Sample, verdict = initial) =>
    confirmTimings(
      proof,
      [before],
      patch,
      source,
      verdict,
      async (_, round) => {
        calls++
        return { before, after: round === 1 ? { ...good, metrics: before.metrics } : extra, pixel: 0 }
      },
      () => {},
    )
  assert((await check({ ...good, metrics: before.metrics })).verified)
  assert.equal(calls, 2)
  assert(!(await check(after)).verified)
  assert(!(await check({ ...good, metrics: before.metrics, targets: [] })).verified)
  assert(!(await check(good)).verified)
  calls = 0
  assert(
    !(await check(after, { ...initial, regressions: [...initial.regressions, 'mobile · missing check'] }))
      .verified,
  )
  assert.equal(calls, 0)
})
test('Edge reads the real accessible name including punctuation and blocks removal or hiding', async (t) => {
  const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
  t.after(() => browser.close())
  const context = await browser.newContext()
  const page = await context.newPage()
  async function check(html: string) {
    await page.setContent('<main>' + html + '</main>')
    return (await checkTargets(page, proof, 'web', [], [], new AbortController().signal))[0]
  }
  const bad = await check(
    '<button id="play" aria-label="Watch trailer: Project (1:00)">Watch trailer 1:00</button>',
  )
  assert.equal(bad.name, 'Watch trailer: Project (1:00)')
  assert(!bad.passed)
  const ok = await check(
    '<button id="play" aria-label="Watch trailer 1:00 — Project">Watch trailer 1:00</button>',
  )
  assert(ok.passed)
  assert.equal(ok.fingerprint, bad.fingerprint)
  assert(!(await check('')).passed)
  assert(!(await check('<button id="play" hidden>Watch trailer 1:00</button>')).passed)
  assert(!(await check('<button id="play" disabled>Watch trailer 1:00</button>')).passed)
  assert(!(await check('<button id="play" aria-hidden="true">Watch trailer 1:00</button>')).passed)
})
