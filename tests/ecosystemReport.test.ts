import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import type { BatchView, TargetResult } from '../portfolio.ts'
import { ecosystemReport } from '../server/ecosystemReport.ts'

const hostile = '</style><script>alert(1)</script><img src="file:///private.png" onerror="alert()">'
function fixture(): BatchView {
  const target: TargetResult = {
    key: 'local',
    name: 'First project',
    group: 'Sites',
    coverage: 'Source and local build',
    source: true,
    browser: true,
    projectId: 'secret-id',
    status: 'completed',
    files: 5,
    lines: 240,
    checks: 9,
    passed: 8,
    skipped: 3,
    samples: 4,
    findings: 3,
    high: 1,
    verified: 1,
    proposals: 2,
    tokens: 312,
    cost: 0.002,
    reserved: 0,
    lcpMs: 301,
    fps: 52.5,
    highlights: [
      { title: 'Small text', detail: hostile, severity: 'low' },
      { title: 'Missing asset', detail: 'Image returned 404', severity: 'high' },
    ],
    summary: 'Model summary for the first project',
  }
  return {
    id: 'private-id',
    start: Date.UTC(2026, 11, 20),
    status: 'partial',
    options: { model: true, optimize: true, effort: 'high', comprehensive: false, keys: ['local', 'two'] },
    projects: [
      target,
      {
        ...target,
        key: 'two',
        name: 'Second project',
        status: 'partial',
        summary: undefined,
        checks: 2,
        passed: 2,
        skipped: 0,
        samples: 0,
        lcpMs: null,
        fps: null,
        high: 0,
        findings: 0,
        highlights: [],
        verified: 0,
        proposals: 0,
        partialCoverage: true,
        note: 'Service unavailable',
      },
    ],
    routes: {
      hosts: 2,
      sources: 3,
      destinations: 4,
      observations: [{ state: 'review', title: 'Review navigation', detail: hostile }],
    },
    synthesis: {
      summary: 'Hypothesis summary',
      hypotheses: [
        {
          title: 'Route issue',
          impact: 'high',
          cause: hostile,
          recommendation: 'Check the deployment',
          x: null,
          y: null,
        },
      ],
      tests: ['Repeat this journey'],
      patch: null,
    },
    tokens: 2345,
    cost: 0.00891,
    reserved: 0.1,
    current: {
      runId: 'internal-id',
      events: [{ time: 0, message: 'hidden event' }],
      name: 'internal',
      preview: 'private-preview',
    },
  }
}

test('ecosystem report aggregates attempted checks, preserves evidence boundaries and uses authoritative batch charges', () => {
  const data = fixture()
  const body = ecosystemReport(data).replace(/\s+/g, ' ')
  for (const label of [
    '10 of 11 attempted checks passed',
    '1 failed',
    '3 skipped',
    '1 / 2',
    '10 files',
    '480 lines',
    'Showing 2 of 3 findings',
    'Service unavailable',
    'LCP 301 ms',
    '52.5 fps',
    'LCP —',
    '3 sources',
    'Review navigation',
    '1 of 2 proposed changes verified',
    '2,345 tokens',
    '$0.008910 estimated cost',
    '$0.100000 on hold',
    'Hypothesis summary',
    'Check the deployment',
    'Repeat this journey',
  ])
    assert.ok(body.includes(label), label)
  assert.ok(body.indexOf('Missing asset') < body.indexOf('Small text'))
  assert.ok(body.indexOf('Model summary for the first project') > body.indexOf('Cross-project hypotheses'))
  assert.equal(data.projects[0].highlights[0].severity, 'low')
})

test('unsafe model and page text cannot introduce executable markup, links or private runtime evidence', () => {
  const data = fixture()
  data.projects[0].name = hostile
  data.error = hostile
  const body = ecosystemReport(data)
  assert.match(body, /&lt;script&gt;/)
  assert.match(body, /default-src 'none'/)
  assert.doesNotMatch(body, /secret-id|internal-id|private-preview|hidden event|private-id/)
  const stack: DefaultTreeAdapterMap['node'][] = [parse(body)]
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node) {
      assert.ok(
        !['script', 'a', 'img', 'base', 'link', 'object', 'iframe', 'video', 'embed', 'form'].includes(
          node.tagName,
        ),
      )
      for (const attr of node.attrs) assert.doesNotMatch(attr.name, /^(on|href|src)/i)
    }
    if ('childNodes' in node) stack.push(...node.childNodes)
  }
})

test('empty local audit and interrupted synthesis make no claims of successful measurements', () => {
  const data = fixture()
  data.status = 'interrupted'
  data.projects = []
  data.routes = { hosts: 0, sources: 0, destinations: 0, observations: [] }
  data.synthesis = undefined
  data.synthesisError = 'Request cancelled'
  const body = ecosystemReport(data)
  assert.match(body, /No project results recorded/)
  assert.match(body, /No checks attempted/)
  assert.match(body, /No route observations recorded/)
  assert.match(body, /Request cancelled/)
  assert.match(body, /No cross-project analysis recorded/)
  assert.doesNotMatch(body, /NaN|undefined|proposed changes verified|0 fps/)
  data.options.model = false
  assert.match(ecosystemReport(data), /Model analysis was disabled/)
})
