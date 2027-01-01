import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, unlink, writeFile, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { report } from '../server/report.ts'
import { auditSummary } from '../src/auditSummary.ts'
import type { Run, Sample } from '../shared.ts'

const unsafe = 'sensitive <script>alert(1)</script><img src="https://bad.example/" onerror="alert()">'
const fixture = (): Run => {
  const sample: Sample = {
    device: 'desktop',
    width: 1440,
    height: 900,
    screenshot: 'baseline-desktop-1.png',
    trace: 'sensitive.zip',
    network: [],
    console: [unsafe],
    replay: [],
    findings: [
      {
        code: 'perf-payload',
        severity: 'medium',
        title: 'Large file',
        selector: unsafe,
        detail: unsafe,
        recommendation: 'Compress the asset.',
      },
      {
        code: 'axe-sensitive',
        severity: 'high',
        title: unsafe,
        detail: unsafe,
        recommendation: 'Review the button.',
        rect: { x: 60, y: 80, width: 240, height: 60 },
      },
    ],
    metrics: {
      loadMs: 450,
      lcpMs: 320,
      cls: 0.012,
      inpMs: null,
      fcpMs: 54,
      ttfbMs: 8,
      jsMs: 25,
      renderMs: 16,
      fps: 58,
      frameP95Ms: 20,
      slowFrames: 2,
      heapMB: null,
      bytes: 753412,
      requests: 6,
      longTasks: 1,
    },
    checks: [{ name: unsafe, passed: true }],
  }
  const second = { ...sample, metrics: { ...sample.metrics, loadMs: 650, inpMs: 17 } }
  return {
    id: 'sensitive-id',
    project: {
      id: 'sensitive',
      target: 'D:\\sensitive\\project',
      name: 'Example project',
      goals: unsafe,
      adapter: 'web',
      environment: 'sensitive',
    },
    plan: {
      devices: ['desktop'],
      repeats: 2,
      models: ['fortytwo/laser-blue'],
      effort: 'medium',
      source: true,
      vision: true,
      optimize: true,
    },
    settings: { budget: 1, perRun: 0.5, timeout: 20, maxRequests: 120, maxMB: 50 },
    status: 'completed',
    start: Date.UTC(2026, 11, 20),
    events: [],
    hash: 'sensitive',
    baseline: [sample, second],
    proposals: [
      {
        author: unsafe,
        title: unsafe,
        reason: unsafe,
        risk: unsafe,
        file: 'index.html',
        before: unsafe,
        after: '<a aria-label="sensitive">',
        decision: 'pending',
        samples: [sample, second].map((s) => ({
          ...s,
          screenshot: '../outside.png',
          findings: [s.findings[0]],
        })),
        verdict: { verified: true, improvements: [unsafe], regressions: [], pixels: { desktop: 2.5 } },
      },
    ],
    results: [
      {
        model: 'fortytwo/laser-blue',
        usage: { calls: 2, input: 220, cached: 21, output: 530, costUsd: 0.000526, reservedUsd: 0.1 },
        elapsedMs: 1400,
        analysis: {
          summary: unsafe,
          hypotheses: [
            { title: unsafe, impact: 'high', cause: unsafe, recommendation: unsafe, x: 10, y: 20 },
          ],
          tests: [unsafe],
          patch: null,
        },
      },
    ],
  }
}

function checkInert(text: string) {
  const nodes: DefaultTreeAdapterMap['node'][] = [parse(text)]
  while (nodes.length) {
    const node = nodes.pop()!
    if ('tagName' in node) {
      assert.ok(!['script', 'iframe', 'object', 'embed', 'a', 'link', 'form', 'base'].includes(node.tagName))
      for (const attr of node.attrs) {
        assert.doesNotMatch(attr.name, /^(?:on|href)/i)
        if (attr.name === 'src') assert.match(attr.value, /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/)
      }
    }
    if ('childNodes' in node) nodes.push(...node.childNodes)
  }
}

test('offline report prioritizes evidence, escapes input and embeds only in-directory captures', async (t) => {
  await mkdir('.data', { recursive: true })
  const root = await mkdtemp(join('.data', 'report-test-'))
  const dir = join(root, 'evidence')
  await mkdir(dir)
  const run = fixture()
  const png = PNG.sync.write(new PNG({ width: 1, height: 1 }))
  const inside = join(dir, run.baseline[0].screenshot)
  const outside = join(root, 'outside.png')
  await writeFile(inside, png)
  await writeFile(outside, png)
  t.after(async () => {
    await unlink(inside)
    await unlink(outside)
    await rmdir(dir)
    await rmdir(root)
  })
  const text = await report(run, dir)
  checkInert(text)
  assert.match(text, /&lt;script&gt;/)
  assert.equal(text.match(/data:image\/png;base64,/g)?.length, 1)
  assert.match(text, /class="mark"[^>]*><b>F01/)
  assert.match(text, /Capture unavailable/)
  assert.ok(text.indexOf('Review the button.') < text.indexOf('Compress the asset.'))
  assert.match(text, /1 of 1 proposed changes verified/)
  assert.match(text, /2.5% peak pixel change/)
  assert.match(text, /550<small>450–650/)
  assert.match(text, /17<small>n=1/)
  assert.match(text, /Model hypotheses/)
  assert.match(text, /Browser checks/)
  assert.match(text, /desktop 2\/2/)
  assert.match(text, /\$0.000526/)
  assert.match(text, /\$0.100000 additionally reserved/)
})

test('summary restricts text to project name and fixed labels even for hostile content', async () => {
  const run = fixture()
  run.error = unsafe
  run.results[0].error = unsafe
  const text = await report(run, '', true)
  checkInert(text)
  assert.match(text, /Example project/)
  assert.match(text, /Accessibility/)
  assert.match(text, /450–650/)
  assert.match(text, /Trial 01 · Verified/)
  assert.match(text, /2 before → 1 after/)
  assert.doesNotMatch(
    text,
    /sensitive|https?:|&lt;script|index\.html|<img|<pre|button\.|fortytwo|aria-label/i,
  )
  run.project.name = 'https://example.org/username'
  assert.doesNotMatch(await report(run, '', true), /example.org/)
})

test('missing samples and failed proposals make no positive verification claim', async () => {
  const run = fixture()
  run.baseline = []
  run.status = 'interrupted'
  run.results = []
  run.proposals[0].samples = []
  run.proposals[0].verdict = undefined
  run.proposals[0].error = 'Trial failed'
  const text = await report(run, '')
  assert.match(text, /Audit incomplete/)
  assert.match(text, /0 of 1 proposed changes verified/)
  assert.match(text, /Test failed/)
  assert.doesNotMatch(text, /No issues detected|Visual evidence|Model hypotheses|NaN|undefined/)
  assert.match(text, /0 model calls/)
})

test('unmatched trial evidence cannot produce aggregate before and after counts', async () => {
  const run = fixture()
  run.plan.models = []
  run.results = []
  run.proposals[0].samples.pop()
  run.proposals[0].verdict = undefined
  const text = await report(run, '', true)
  assert.doesNotMatch(text, /Distinct findings/)
  assert.match(text, /Local analysis only/)
})

function repositoryFixture(): Run {
  const run = fixture()
  run.project.kind = 'repository'
  run.plan.goal = 'Correct an import · ' + unsafe
  run.plan.scope = ['sensitive-source/']
  run.baseline = []
  run.repository = {
    files: 7,
    lines: 1280,
    bytes: 6800,
    excluded: 3,
    tests: 2,
    hash: 'sensitivehash',
    languages: [
      { name: 'TypeScript', files: 6, lines: 1200 },
      { name: unsafe, files: 1, lines: 80 },
    ],
    packages: [{ file: 'sensitive-package.json', scripts: [unsafe], dependencies: 2 }],
    checks: [
      { name: 'Parse files', status: 'passed', detail: 'All parsed', elapsedMs: 22 },
      { name: 'Resolve imports', status: 'failed', detail: unsafe },
      { name: 'Unit tests', status: 'skipped', detail: 'No isolated runner available' },
    ],
    findings: [
      {
        file: 'src/other.ts',
        line: 5,
        severity: 'low',
        code: unsafe,
        title: 'Unused export',
        detail: unsafe,
      },
      {
        file: 'src/main.ts',
        line: 12,
        column: 3,
        severity: 'high',
        code: 'import-case',
        title: 'Import casing mismatch',
        detail: unsafe,
      },
    ],
  }
  const proposal = run.proposals[0]
  proposal.samples = []
  proposal.repoDiffs = [
    { file: 'src/main.ts', diff: '-PrivatePatch\n+new' },
    { file: 'src/helper.ts', diff: unsafe },
  ]
  proposal.repoTrial = {
    checks: [
      run.repository.checks[0],
      { name: 'Resolve imports', status: 'passed', detail: 'Case now matches' },
      run.repository.checks[2],
    ],
    findings: [run.repository.findings[0]],
  }
  return run
}

test('Reports separates baseline source findings from deduplicated browser evidence', () => {
  const run = repositoryFixture()
  assert.equal(auditSummary(run), '7 mapped files · 2 source findings · 1 verified change')
  run.baseline = fixture().baseline
  assert.equal(
    auditSummary(run),
    '7 mapped files · 2 source findings · 2 browser samples · 2 browser findings · 1 verified change',
  )
  run.repository = undefined
  assert.match(auditSummary(run), /No source scan recorded/)
  const browser = fixture()
  browser.baseline = []
  assert.match(auditSummary(browser), /No browser samples recorded/)
})

test('offline repository report traces checks, positions and edits without assuming browser coverage', async () => {
  const text = await report(repositoryFixture(), '')
  checkInert(text)
  for (const label of [
    'Repository audit',
    'Correct an import',
    'TypeScript',
    'sensitive-package.json',
    '2 test files identified',
    '1 passed · 1 failed · 1 skipped',
    '2 passed · 0 failed · 1 skipped',
    'src/main.ts:12:3',
    'src/other.ts:5',
    'src/helper.ts',
    'PrivatePatch',
    '&lt;script&gt;',
    'No isolated runner available',
    '22 ms',
    'Case now matches',
    'Model hypotheses',
    'Trial 01 · Verified',
    '2 before → 1 after',
  ])
    assert.ok(text.includes(label), label)
  assert.ok(text.indexOf('Import casing mismatch') < text.indexOf('Unused export'))
  assert.doesNotMatch(
    text,
    /Audit incomplete|Visual evidence|Browser checks|Laboratory measurements|trial samples|compare the captures|peak pixel change/i,
  )
})

test('private repository report retains counts while withholding code, names, paths and raw diagnostics', async () => {
  const text = await report(repositoryFixture(), '', true)
  checkInert(text)
  assert.match(text, /7 files · 1,280 lines/)
  assert.match(text, /2 before → 1 after/)
  assert.match(text, /2 passed · 0 failed · 1 skipped/)
  assert.match(text, /Trial 01 · Verified/)
  assert.doesNotMatch(
    text,
    /sensitive|https?:|&lt;script|<img|<pre|fortytwo|TypeScript|src\/|PrivatePatch|Correct an import|No isolated runner|Case now matches|Unused export|import-case|Parse files/i,
  )
})

test('missing, skipped and truncated repository scans never imply full checks or completed verification', async () => {
  const run = repositoryFixture()
  run.proposals[0].repoTrial = undefined
  run.repository!.truncated = true
  run.repository!.findings = []
  run.repository!.checks = [run.repository!.checks[2]]
  const text = await report(run, '', true)
  assert.match(text, /Limited coverage/)
  assert.match(text, /Diagnostics were truncated/)
  assert.match(text, /No follow-up scan recorded/)
  assert.doesNotMatch(text, /No issues detected|Trial 01 · Verified|before →/)
  run.repository = undefined
  run.status = 'failed'
  run.error = unsafe
  const failed = await report(run, '', true)
  assert.match(failed, /No repository scan was recorded/)
  assert.doesNotMatch(failed, /sensitive|baseline samples|browser checks/i)
})
