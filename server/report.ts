import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RepoScan } from '../repository.ts'
import {
  accessibilityNotes,
  charges,
  timingNotes,
  targetCounts,
  devices,
  issues,
  stats,
  type Device,
  type Proposal,
  type Run,
  type Sample,
} from '../shared.ts'

// Only templates constructed here can introduce markup. Source, model output
// and recorded page text are always treated as untrusted strings.
class Fragment {
  constructor(readonly value: string) {}
}
function encode(value: unknown): string {
  if (value instanceof Fragment) return value.value
  if (Array.isArray(value)) return value.map(encode).join('')
  if (value == null || value === false) return ''
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
function html(strings: TemplateStringsArray, ...values: unknown[]) {
  return new Fragment(values.reduce<string>((s, value, i) => s + encode(value) + strings[i + 1], strings[0]))
}

const number = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits })
const usd = (n: number) => '$' + n.toFixed(6)
const percent = (value: number) => number(value, 2) + '%'
const pad = (i: number) => String(i).padStart(2, '0')
const severity = ['high', 'medium', 'low'] as const

const metrics: [keyof Sample['metrics'], string, number][] = [
  ['loadMs', 'Page load · ms', 1],
  ['lcpMs', 'LCP · ms', 1],
  ['inpMs', 'INP · ms', 1],
  ['cls', 'CLS', 4],
  ['fcpMs', 'First contentful paint · ms', 1],
  ['ttfbMs', 'First byte · ms', 1],
  ['bytes', 'Initial transfer · B', 0],
  ['requests', 'Initial requests', 0],
  ['jsMs', 'JavaScript · ms', 1],
  ['renderMs', 'Layout and style · ms', 1],
  ['longTasks', 'Long tasks', 0],
  ['heapMB', 'JS heap · MiB', 2],
  ['fps', 'Frames / second', 1],
  ['frameP95Ms', 'Frame p95 · ms', 1],
  ['slowFrames', 'Frames over 33.34 ms', 0],
]
const forDevice = (samples: Sample[], d: Device) => samples.filter((s) => s.device === d)
const deviceList = (run: Run) => devices.filter((d) => run.plan.devices.includes(d))
function measurements(run: Run) {
  return deviceList(run).map((device) => {
    const batches = [run.baseline, ...run.proposals.map((p) => p.samples)].map((s) => forDevice(s, device))
    if (!batches.some((samples) => samples.length)) return html`<p>No measurements for ${device}.</p>`
    return html`<div class="metrics">
      <table>
        <caption>
          ${device} · Laboratory measurements
        </caption>
        <thead>
          <tr>
            <th scope="col">Metric</th>
            ${batches.map((s, i) => html`<th scope="col">${i ? 'Trial ' + pad(i) : 'Baseline'} · n=${s.length}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${metrics.map(
            ([key, label, precision]) =>
              html`<tr>
                <th scope="row">${label}</th>
                ${batches.map((samples) => {
                  const { n, min, max, median } = stats(samples, key)
                  if (median === null) return html`<td>—</td>`
                  return html`<td>
                    ${number(median, precision)}${n > 1 && html`<small>${number(min, precision)}–${number(max, precision)}</small>`}${n !== samples.length && html`<small>n=${n}</small>`}
                  </td>`
                })}
              </tr>`,
          )}
        </tbody>
      </table>
    </div>`
  })
}

function summary(run: Run, shared: boolean) {
  const findings = issues(run.baseline)
  const checks = run.baseline.flatMap((s) => s.checks)
  const failed = checks.filter((c) => !c.passed)
  const verified = run.proposals.filter((p) => p.verdict?.verified)
  const complete =
    run.status === 'completed' &&
    deviceList(run).every((d) => forDevice(run.baseline, d).length === run.plan.repeats)
  const highest = findings[0]?.severity
  const health = !complete
    ? 'Audit incomplete'
    : highest === 'high' || failed.length
      ? 'Action required'
      : findings.length
        ? 'Review recommended'
        : 'No issues detected in scope'
  const next = verified.find((p) => p.decision === 'pending')
  return html`<section>
    <h2>${health}</h2>
    <p>
      ${run.baseline.length} of ${run.plan.devices.length * run.plan.repeats} planned baseline samples
      collected.
      ${checks.length ? checks.length - failed.length + ' of ' + checks.length + ' browser checks passed.' : 'No browser checks recorded.'}
      ${run.proposals.length ? verified.length + ' of ' + run.proposals.length + ' proposed changes verified in isolation.' : 'No change was tested.'}
    </p>
    <div class="summary">
      ${severity.map((level) => html`<div class="${level}"><strong>${findings.filter((f) => f.severity === level).length}</strong>${level} priority</div>`)}
      <div class="confirmed"><strong>${verified.length}</strong>Verified fixes</div>
    </div>
    ${!shared && run.error && html`<p class="high">${run.error}</p>`}
    ${
      !shared &&
      (next
        ? html`<p>
            <b>Next step</b> · Review the verified change “${next.title}” and compare the captures before
            accepting it.
          </p>`
        : !!findings.length && html`<p><b>Next step</b> · ${findings[0].recommendation}</p>`)
    }
    <p class="note">
      Counts group the same rule, title and selector across devices and repetitions. Browser emulation covers
      the tested conditions only.
    </p>
  </section>`
}

// Shared summaries include only known categories, never raw rule identifiers.
function category(code: string) {
  if (code.startsWith('axe-')) return 'Accessibility'
  if (code.startsWith('flow-')) return 'User flow'
  if (code.startsWith('perf-')) return 'Performance'
  if (code.startsWith('network-')) return 'Network'
  if (code === 'layout-overflow') return 'Layout'
  if (code === 'image-broken' || code === 'media-error') return 'Media'
  if (code === 'link-fragment') return 'Navigation'
  if (code === 'console-error' || code === 'js-error') return 'Runtime'
  return 'Other'
}
function findingsSection(run: Run, shared: boolean) {
  const findings = issues(run.baseline)
  if (!findings.length) return null
  if (shared) {
    const categories = [...new Set(findings.map((f) => category(f.code)))]
    return html`<section>
      <h2>Measured findings</h2>
      <table>
        <thead>
          <tr>
            <th>Area</th>
            <th>High</th>
            <th>Medium</th>
            <th>Low</th>
          </tr>
        </thead>
        <tbody>
          ${categories.map(
            (name) =>
              html`<tr>
                <th scope="row">${name}</th>
                ${severity.map((level) => html`<td>${findings.filter((f) => category(f.code) === name && f.severity === level).length}</td>`)}
              </tr>`,
          )}
        </tbody>
      </table>
    </section>`
  }
  return html`<section>
    <h2>Measured findings</h2>
    <p class="note">Fractions show affected samples per device. Details describe the first observation.</p>
    ${findings.map(
      (f, index) =>
        html`<article>
          <div class="label">
            <span class="${f.severity}">F${pad(index + 1)} · ${f.severity}</span> / ${f.code} /
            ${f.devices
              .map((device) => {
                const samples = forDevice(run.baseline, device)
                const hits = samples.filter((s) =>
                  s.findings.some(
                    (item) => item.code === f.code && item.title === f.title && item.selector === f.selector,
                  ),
                )
                return device + ' ' + hits.length + '/' + samples.length
              })
              .join(' + ')}
          </div>
          <h3>${f.title}</h3>
          <p>${f.detail}</p>
          ${f.selector && html`<code>${f.selector}</code>`}
          <p><b>Recommendation</b> · ${f.recommendation}</p>
        </article>`,
    )}
  </section>`
}

function checkResults(run: Run) {
  const builds = [run.baseline, ...run.proposals.map((p) => p.samples)]
  const checks = builds.map((samples) => samples.flatMap((s) => s.checks))
  const names = [...new Set(checks.flat().map((c) => c.name))]
  if (!names.length) return null
  return html`<section>
    <h2>Browser checks</h2>
    <p class="note">
      Successful checks over total attempts across the selected devices and repetitions. Some checks apply
      only to specific viewports.
    </p>
    <div class="metrics">
      <table>
        <thead>
          <tr>
            <th scope="col">Check</th>
            ${builds.map((_, i) => html`<th scope="col">${i ? 'Trial ' + pad(i) : 'Baseline'}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${names.map(
            (name) =>
              html`<tr>
                <th scope="row">${name}</th>
                ${checks.map((set) => {
                  const matches = set.filter((c) => c.name === name)
                  const passed = matches.filter((c) => c.passed).length
                  if (!matches.length) return html`<td>—</td>`
                  return html`<td class="${passed === matches.length ? 'confirmed' : 'high'}">
                    ${passed} / ${matches.length}
                  </td>`
                })}
              </tr>`,
          )}
        </tbody>
      </table>
    </div>
  </section>`
}

function isRepository(run: Run) {
  return run.project.kind === 'repository' || !!run.repository
}

function quantity(n: number, singular: string, plural = singular + 's') {
  return number(n) + ' ' + (n === 1 ? singular : plural)
}

function checkCounts(scan: RepoScan) {
  const count = (status: 'passed' | 'failed' | 'skipped') =>
    scan.checks.filter((c) => c.status === status).length
  return { passed: count('passed'), failed: count('failed'), skipped: count('skipped') }
}

function diagnostics(scan: RepoScan, shared: boolean) {
  const counts = checkCounts(scan)
  const findings = [...scan.findings].sort(
    (a, b) =>
      severity.indexOf(a.severity) - severity.indexOf(b.severity) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  )
  return html`<h3>Checks and diagnostics</h3>
    <p>${counts.passed} passed · ${counts.failed} failed · ${counts.skipped} skipped</p>
    ${scan.truncated && html`<p class="medium">Diagnostics were truncated. Counts cover only the recorded findings.</p>`}
    ${
      !shared &&
      scan.checks.map(
        (check) =>
          html`<div class="check">
            <b
              class="${check.status === 'passed' ? 'confirmed' : check.status === 'failed' ? 'high' : 'medium'}"
              >${check.status}</b
            >
            · ${check.name}${check.elapsedMs != null && html` · ${number(check.elapsedMs)} ms`}
            <p class="note">${check.detail}</p>
          </div>`,
      )
    }
    ${
      !shared &&
      findings.length > 0 &&
      html`<h3>Recorded findings</h3>
        ${findings.map(
          (f, index) =>
            html`<article>
              <div class="label">
                <span class="${f.severity}">F${pad(index + 1)} · ${f.severity}</span> / ${f.code}
              </div>
              <h3>${f.title}</h3>
              <code>${f.file}${f.line > 0 && html`:${f.line}${f.column != null && html`:${f.column}`}`}</code>
              <p>${f.detail}</p>
            </article>`,
        )}`
    } `
}

function repositorySummary(run: Run, shared: boolean) {
  const repo = run.repository
  if (!repo)
    return html`<section>
      <h2>Audit incomplete</h2>
      <p>No repository scan was recorded.</p>
      ${!shared && run.error && html`<p class="high">${run.error}</p>`}
    </section>`
  const counts = checkCounts(repo)
  const verified = run.proposals.filter((p) => p.repoTrial && p.verdict?.verified)
  const pending = verified.find((p) => p.decision === 'pending')
  const title =
    run.status !== 'completed'
      ? 'Audit incomplete'
      : run.proof
        ? verified.length
          ? 'Selected fix verified'
          : 'No fix verified'
        : counts.failed || repo.findings.some((f) => f.severity === 'high')
          ? 'Action required'
          : repo.findings.length
            ? 'Review recommended'
            : !counts.passed || counts.skipped || repo.truncated
              ? 'Limited coverage'
              : 'No issues detected in scope'
  return html`<section>
      <h2>${title}</h2>
      <p>
        ${quantity(repo.files, 'file')} · ${quantity(repo.lines, 'line')} · ${quantity(repo.bytes, 'byte')} ·
        ${number(repo.excluded)} excluded
      </p>
      <p>
        ${quantity(repo.tests, 'test file')} identified.
        ${
          run.proposals.length
            ? 'Changes verified in isolation · ' + verified.length + ' of ' + run.proposals.length + '.'
            : 'No change was tested.'
        }
      </p>
      <div class="summary">
        ${severity.map((level) => html`<div class="${level}"><strong>${repo.findings.filter((f) => f.severity === level).length}</strong>${level} priority</div>`)}
        <div class="confirmed"><strong>${verified.length}</strong>Verified fixes</div>
      </div>
      ${!shared && run.error && html`<p class="high">${run.error}</p>`}
      ${!shared && pending && html`<p><b>Next step</b> · Review the diff and checks for “${pending.title}” before accepting it.</p>`}
      <p class="note">
        Test file counts describe the inventory. The check results below show what ran and what was skipped.
      </p>
    </section>
    ${
      !shared &&
      repo.languages.length > 0 &&
      html`<section>
        <h2>Repository inventory</h2>
        <table>
          <thead>
            <tr>
              <th scope="col">Language</th>
              <th scope="col">Files</th>
              <th scope="col">Lines</th>
            </tr>
          </thead>
          <tbody>
            ${repo.languages.map(
              (l) =>
                html`<tr>
                  <th scope="row">${l.name}</th>
                  <td>${number(l.files)}</td>
                  <td>${number(l.lines)}</td>
                </tr>`,
            )}
          </tbody>
        </table>
        ${repo.packages.map((pkg) => html`<p><code>${pkg.file}</code> · ${quantity(pkg.dependencies, 'dependency', 'dependencies')} · ${quantity(pkg.scripts.length, 'script')}</p>`)}
      </section>`
    }
    <section>
      <h2>Repository baseline</h2>
      ${diagnostics(repo, shared)}
    </section>`
}

function trial(p: Proposal, i: number, shared: boolean, run: Run) {
  const { baseline } = run
  const repository = isRepository(run)
  const { verdict } = p
  const matched =
    baseline.length > 0 &&
    baseline.length === p.samples.length &&
    baseline.every((s, index) => {
      const after = p.samples[index]
      return s.device === after.device && s.width === after.width && s.height === after.height
    })
  const verified = verdict?.verified && (!repository || (!!run.repository && !!p.repoTrial))
  const outcome = verified
    ? 'Verified'
    : run.proof
      ? 'Unverified'
      : verdict?.regressions.length
        ? 'Regression detected'
        : verdict
          ? 'Inconclusive'
          : p.error
            ? 'Test failed'
            : 'Unverified'
  return html`<article>
    <div class="label">
      <span class="${verified ? 'confirmed' : 'medium'}">Trial ${pad(i + 1)} · ${outcome}</span>
      ${!shared && html` / ${p.author} / Review ${p.decision}`}
    </div>
    ${
      !shared &&
      html`<h3>${p.title}</h3>
        <p>${p.reason}</p>
        <p><b>Potential risk</b> · ${p.risk}</p>
        ${
          p.repoDiffs?.length
            ? p.repoDiffs.map(
                (change) =>
                  html`<h4>${change.file}</h4>
                    <pre><code>${change.diff}</code></pre>`,
              )
            : html`<pre><code>${p.file}
− ${p.before}
+ ${p.after}</code></pre>`
        }
        ${p.error && html`<p class="high">${p.error}</p>`}`
    }
    <p>
      ${repository ? html`${quantity(p.repoDiffs?.length ?? 0, 'file diff')} recorded.` : html`${quantity(p.samples.length, 'trial sample')}.`}
      ${verdict && html`Improvements · ${verdict.improvements.length} &nbsp; Regressions · ${verdict.regressions.length}`}
    </p>
    ${
      repository &&
      (p.repoTrial
        ? html` ${run.repository && html`<p><b>Recorded findings</b> · ${run.repository.findings.length} before → ${p.repoTrial.findings.length} after</p>`}
          ${diagnostics(p.repoTrial, shared)}`
        : html`<p class="medium">No follow-up scan recorded.</p>`)
    }
    ${
      run.proof?.type === 'browser' &&
      html`<h4>Target checks passed</h4>
        <table>
          <thead>
            <tr>
              <th>Viewport</th>
              <th>Original</th>
              <th>Candidate</th>
            </tr>
          </thead>
          <tbody>
            ${[...run.plan.devices, 'Total'].map((d) => {
              const a = targetCounts(baseline.filter((s) => d === 'Total' || s.device === d))
              const b = targetCounts(p.samples.filter((s) => d === 'Total' || s.device === d))
              return html`<tr>
                <th scope="row">${d}</th>
                <td>${a.passed} / ${a.total}</td>
                <td>${a.total && a.total === b.total ? b.passed + ' / ' + b.total : 'Incomplete'}</td>
              </tr>`
            })}
          </tbody>
        </table>`
    }
    ${p.timingNotes?.map((n) => html`<p>Timing · ${n}</p>`)}
    ${matched && timingNotes(baseline, p.samples).map((n) => html`<p class="medium">Timing note · ${n}</p>`)}
    ${matched && html`<p><b>Distinct findings</b> · ${repository && 'Browser · '}${issues(baseline).length} before → ${issues(p.samples).length} after</p>`}
    ${matched && !shared && accessibilityNotes(p.samples).map((note) => html`<p class="medium"><b>Accessibility after this edit</b> · ${note}</p>`)}
    ${verdict && !shared && [...verdict.improvements.map((text) => html`<p class="confirmed">Improvement · ${text}</p>`), ...verdict.regressions.map((text) => html`<p class="high">Regression · ${text}</p>`)]}
    ${matched && verdict && devices.map((d) => Number.isFinite(verdict.pixels[d]) && html`<span class="note">${d} · ${percent(verdict.pixels[d]!)} peak pixel change &nbsp;</span>`)}
  </article>`
}

function intelligence(run: Run, shared: boolean) {
  const { cost, reserved } = charges(run.results)
  const totals = run.results.reduce(
    (sum, r) => ({
      input: sum.input + r.usage.input,
      output: sum.output + r.usage.output,
      calls: sum.calls + r.usage.calls,
      cached: sum.cached + r.usage.cached,
    }),
    { input: 0, output: 0, calls: 0, cached: 0 },
  )
  return html`<section>
    <h2>AI usage</h2>
    ${run.plan.models.length === 0 && html`<p>Local analysis only. No evidence was sent to a model.</p>`}
    <p>
      ${totals.calls} model calls · ${number(totals.input)} input tokens (${number(totals.cached)} cached) ·
      ${number(totals.output)} output tokens
    </p>
    <p>
      <b>${usd(cost)}</b> estimated from reported
      usage.${reserved > 0 && html` ${usd(reserved)} additionally reserved for unsettled requests.`}
    </p>
    ${
      !shared &&
      run.results.map(
        (r) =>
          html`<article>
            <div class="label">${r.model} / ${number(r.elapsedMs)} ms / ${usd(r.usage.costUsd)}</div>
            <p class="note">
              ${r.usage.calls} calls · ${number(r.usage.input)} in · ${number(r.usage.cached)} cached ·
              ${number(r.usage.output)} out
            </p>
            ${r.error && html`<p class="high">${r.error}</p>`}
            ${r.requests?.map((req, i) => req.validation && html`<p class="medium">Request ${i + 1} · ${req.validation}</p>`)}
            ${r.reviews?.map(
              (section) =>
                html`<h3>${section.title}</h3>
                  <p>${section.analysis.summary}</p>
                  ${section.analysis.hypotheses.map(
                    (h) =>
                      html`<h4>${h.impact} impact · ${h.title}</h4>
                        <p>${h.cause}</p>
                        <p>${h.recommendation}</p>`,
                  )}
                  ${section.analysis.tests.map((t) => html`<p>Suggested check · ${t}</p>`)}`,
            )}
            ${
              r.analysis &&
              html`<h3>Model hypotheses</h3>
                <p>${r.analysis.summary}</p>
                ${r.patchNote && html`<p><b>Patch review</b> · ${r.patchNote}</p>`}
                <p class="note">
                  Treat these explanations as suggestions. Check them against the measured findings and trial
                  results.
                </p>
                ${r.analysis.hypotheses.map(
                  (h) =>
                    html`<h4>${h.impact} impact · ${h.title}</h4>
                      <p>${h.cause}</p>
                      <p><b>Recommendation</b> · ${h.recommendation}</p>`,
                )}
                ${
                  !!r.analysis.tests.length &&
                  html`<h4>Suggested tests</h4>
                    <ul>
                      ${r.analysis.tests.map((t) => html`<li>${t}</li>`)}
                    </ul>`
                }`
            }
          </article>`,
      )
    }
  </section>`
}
// Only embed regular files in the evidence directory. Bound the size of
// offline exports independently of per-sample limits.
async function evidence(run: Run, dir: string) {
  let remaining = 24 * 1024 * 1024
  async function png(name: string) {
    if (!/^[a-z0-9_-]+\.png$/i.test(name)) return
    try {
      const path = join(dir, name)
      const info = await lstat(path)
      if (!info.isFile() || info.nlink !== 1 || info.size > Math.min(6 * 1024 * 1024, remaining)) return
      const file = await readFile(path)
      if (file.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return
      remaining -= file.length
      return file.toString('base64')
    } catch {
      return
    }
  }
  const findings = issues(run.baseline)
  function marks(sample: Sample) {
    return sample.findings.map((f) => {
      if (!f.rect) return
      const index = findings.findIndex(
        (item) => item.code === f.code && item.title === f.title && item.selector === f.selector,
      )
      const { x, y, width, height } = f.rect
      const left = Math.max(0, x),
        top = Math.max(0, y)
      const w = Math.min(sample.width, x + width) - left,
        h = Math.min(sample.height, y + height) - top
      if (index < 0 || !(w > 0 && h > 0) || ![left, top, w, h].every(Number.isFinite)) return
      return html`<span
        class="mark"
        style="left:${(left * 100) / sample.width}%;top:${(top * 100) / sample.height}%;width:${(w * 100) / sample.width}%;height:${(h * 100) / sample.height}%"
        ><b>F${pad(index + 1)}</b></span
      >`
    })
  }
  const blocks: Fragment[] = []
  for (const d of deviceList(run)) {
    const entries = [run.baseline, ...run.proposals.map((p) => p.samples)]
    const figures: Fragment[] = []
    for (const [index, samples] of entries.entries()) {
      const sample = samples.find((s) => s.device === d)
      if (!sample) continue
      const image = await png(sample.screenshot)
      const caption =
        (index === 0 ? 'Baseline' : 'Trial ' + pad(index)) +
        ' · ' +
        d +
        ' · ' +
        sample.width +
        ' × ' +
        sample.height
      figures.push(
        html`<figure class="${d}">
          <figcaption>${caption}</figcaption>
          ${
            image
              ? html`<div class="capture">
                  <img src="data:image/png;base64,${image}" alt="${caption}" />${index === 0 && marks(sample)}
                </div>`
              : html`<p class="note">Capture unavailable or exceeds the export size limit.</p>`
          }
        </figure>`,
      )
    }
    if (figures.length) blocks.push(html`<div class="figures">${figures}</div>`)
  }
  if (!blocks.length) return
  return html`<section>
    <h2>Visual evidence</h2>
    <p class="note">
      First capture per viewport and build. Numbered outlines identify baseline findings with visible
      coordinates. Dynamic content can change between captures.
    </p>
    ${blocks}
  </section>`
}

const styles = new Fragment(`
*{box-sizing:border-box}
:root{--ink:#111b2c;--muted:#51627b;--line:#d8e0eb;--blue:#0954db;--mono:Consolas,"SFMono-Regular",monospace}
body{margin:0;background:#e8eef5;color:var(--ink);font:15px/1.52 "Segoe UI",Arial,sans-serif;overflow-wrap:anywhere}
main{margin:32px auto;padding:42px 55px;background:#fff;max-width:1000px;border-top:4px solid #1260ff}
header{padding:0 0 23px}
.brand,footer{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;color:var(--muted)}
.brand b{display:flex;align-items:center;gap:7px;font-size:21px;letter-spacing:-1px;color:var(--ink)}
.label,figcaption{font:600 12px/1.5 var(--mono);color:var(--muted);letter-spacing:.045em;text-transform:uppercase}
h1,h2,h3,h4,caption{line-height:1.18;margin:0 0 9px;break-after:avoid;letter-spacing:-.025em}
h1{font-size:clamp(30px,5vw,48px);letter-spacing:-.045em;margin:32px 0 15px}
h2{font-size:23px}h3{font-size:18px;margin-top:6px}h4{font-size:15px;margin-top:18px}
p,ul{margin:6px 0}ul{padding-left:20px}
section,footer{border-top:1px solid var(--line);padding:22px 0}
footer{font-size:13px;padding-bottom:0}
article{padding:16px 0;break-inside:avoid}
article+article{border-top:1px dashed var(--line)}
.check{margin:12px 0;break-inside:avoid}
.check b{text-transform:capitalize}
.check p{white-space:pre-wrap;margin:2px 0}
.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:19px 0;break-inside:avoid}
.summary div{font:600 12px/1.3 var(--mono);text-transform:uppercase;border-top:2px solid currentColor;background:#f5f8fe;padding:12px}
strong{display:block;font:600 28px/1.4 "Segoe UI",Arial,sans-serif}
.high{color:#aa2033}.medium{color:#925500}.low{color:#4f6078}.confirmed{color:#006955}
.note,small{color:var(--muted);font-size:13px}
code{font:13px/1.6 var(--mono);color:var(--blue)}
pre{padding:12px;border-left:2px solid #1260ff;background:#f5f8fe;white-space:pre-wrap;overflow-wrap:anywhere}
pre code{color:var(--ink)}
.metrics{overflow:auto;break-inside:avoid}
table{font:14px/1.35 var(--mono);width:100%;border-collapse:collapse;text-align:right;margin:14px 0}
caption{text-align:left;font:600 16px/1.5 "Segoe UI",Arial,sans-serif;text-transform:capitalize}
tr{break-inside:avoid;border-bottom:1px solid var(--line)}
td,th{padding:7px 10px;vertical-align:top}td{white-space:nowrap}
th:first-child{text-align:left;font-family:"Segoe UI",Arial,sans-serif}
thead th{font-weight:600;background:#f5f8fe;color:var(--blue)}
tbody th{font-weight:400}
small{display:block;font-size:11px}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(335px,100%),1fr));gap:15px;margin:20px auto}
figure{align-self:start;margin:0;break-inside:avoid}
figcaption{margin-bottom:6px;text-align:center}
.capture{position:relative;margin:auto;overflow:hidden;outline:1px solid var(--line)}
.mobile .capture{max-width:230px}.tablet .capture{max-width:320px}.desktop .capture{max-width:700px}
.capture img{display:block;width:100%;height:auto}
.mark{position:absolute;outline:2px solid #ffbb15;background:#ffbb151a}
.mark b{position:absolute;left:0;top:0;color:#141b2a;background:#ffbb15;padding:2px 4px;font:700 11px var(--mono)}
@media screen and (max-width:700px){main{margin:0;padding:20px}.summary{grid-template-columns:repeat(2,1fr)}td,th{padding:6px;font-size:12px}}
@page{margin:14mm}
@media print{
*{print-color-adjust:exact;-webkit-print-color-adjust:exact}
body{background:white;font-size:10pt}
main{margin:0;padding:5mm 0}
section,article,header{padding:3mm 0}
.label,figcaption,.note,code{font-size:9pt}
h1{font-size:24pt;margin-top:5mm}
h2{font-size:15pt}h3{font-size:12pt}
p{orphans:3;widows:3}
.metrics{overflow:visible}
table{font-size:9pt;table-layout:fixed}
td,th{padding:4px;white-space:normal}small{font-size:8pt}
.figures{grid-template-columns:repeat(2,minmax(0,1fr));gap:3mm}
}
`)

/** Shared mode keeps the project name, quantitative results and fixed labels. It never reads files. */
export async function report(run: Run, dir: string, privateSummary = false): Promise<string> {
  const { project } = run
  const repository = isRepository(run)
  const hash = run.repository?.hash || run.hash
  const hasBrowser = run.baseline.length > 0
  const name = privateSummary && /[\\/:@?#<>]/.test(project.name) ? 'Private project' : project.name
  const type = privateSummary ? 'Shared summary' : 'Engineering audit'
  const status = ['queued', 'running', 'completed', 'partial', 'failed', 'cancelled', 'interrupted'].includes(
    run.status,
  )
    ? run.status
    : 'unknown'
  const date = new Date(run.start).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta
          http-equiv="Content-Security-Policy"
          content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
        />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <meta name="robots" content="noindex,nofollow,noarchive" />
        <title>${name} · ${type} · LaserLab</title>
        <style>
          ${styles}
        </style>
      </head>
      <body>
        <main>
          <header>
            <div class="brand">
              <b>
                <svg role="img" width="149" height="27" viewBox="0 0 551 100">
                  <title>LaserLab</title>
                  <defs>
                    <linearGradient id="beam" x1="0%" y1="0%" x2="50%" y2="100%">
                      <stop stop-color="#50dfff" />
                      <stop offset=".45" stop-color="#169bff" />
                      <stop offset="1" stop-color="#215aff" />
                    </linearGradient>
                  </defs>
                  <path fill="url(#beam)" d="M5 19L31 3V67L87 67L71 95H5ZM39 19L65 3V34H99L82 59H39Z" />
                  <g transform="translate(123 15)" fill="#111b2c" fill-rule="evenodd">
                    <path transform="translate(0 0)" d="M0 9L15.5 0V54H47L39 68H0Z" />
                    <path
                      transform="translate(51.5 0)"
                      d="M24 17C31 17 36 20 39 25V18H53V68H39V61C36 66 31 69 24 69C10 69 0 58 0 43S10 17 24 17ZM27 30C20 30 14.5 35 14.5 43S20 56 27 56S39.5 51 39.5 43S34 30 27 30Z"
                    />
                    <path
                      transform="translate(110.5 0)"
                      d="M44 32H30C29.5 28.5 26 27 22 27C18 27 15 28.5 15 31.5C15 35 19.5 35.5 27 37C39 39.5 45 43 45 52.5C45 63 35 69 22.5 69C9.5 69 1 63.5 0 52H14C15 56.5 18 58.5 23 58.5C28 58.5 31 57 31 54C31 50.5 26 50 19 48.5C7 46 1 42.5 1 33C1 23 10 17 22 17C35 17 43 23 44 32Z"
                    />
                    <path
                      transform="translate(160.5 0)"
                      d="M26 17C42 17 53 28 51 47H14C15 54 20 57.5 26.5 57.5C31.5 57.5 35 55.5 36.5 52H50.5C47 63 38 69 26 69C10.5 69 0 58 0 43S11 17 26 17ZM14 38H37C36.5 32 32 28 26 28S15.5 31.5 14 38Z"
                    />
                    <path
                      transform="translate(218 0)"
                      d="M0 18H14V27C17 20 22 16.5 32 17V31.5H29C20 31.5 14.5 36 14.5 45V68H0Z"
                    />
                    <path transform="translate(257.5 0)" d="M0 9L15.5 0V54H47L39 68H0Z" />
                    <path
                      transform="translate(309 0)"
                      d="M24 17C31 17 36 20 39 25V18H53V68H39V61C36 66 31 69 24 69C10 69 0 58 0 43S10 17 24 17ZM27 30C20 30 14.5 35 14.5 43S20 56 27 56S39.5 51 39.5 43S34 30 27 30Z"
                    />
                    <path
                      transform="translate(369.5 0)"
                      d="M0 0H14.5V24.5C17.5 20 22.5 17 29.5 17C43.5 17 53.5 28 53.5 43S43.5 69 29.5 69C22.5 69 17.5 66 14 61V68H0ZM26.5 30C19.5 30 14 35 14 43S19.5 56 26.5 56S39 51 39 43S33.5 30 26.5 30Z"
                    />
                  </g>
                </svg>
              </b>
              <span class="label">${type} / ${status}</span>
            </div>
            <h1>${name}</h1>
            <div class="label">
              ${date} / ${repository ? 'Repository audit' : deviceList(run).join(' · ')}
            </div>
            ${
              privateSummary
                ? html`<p class="note">
                    Redacted summary.
                    ${repository ? 'Paths, source and diagnostic text' : 'Screenshots, source and free-text evidence'}
                    are withheld.
                  </p>`
                : html`<p>
                      ${project.environment} · ${repository ? 'Repository' : project.adapter} ·
                      ${project.goals}
                    </p>
                    ${run.plan.goal && run.plan.goal !== project.goals && html`<p><b>Audit goal</b> · ${run.plan.goal}</p>`}
                    ${repository && !!run.plan.scope?.length && html`<p><b>Selected scope</b> · ${run.plan.scope.join(', ')}</p>`}
                    <div class="note">Audit ${run.id}${hash && html` / Build ${hash.slice(0, 12)}`}</div>`
            }
          </header>
          ${repository ? repositorySummary(run, privateSummary) : summary(run, privateSummary)}
          ${hasBrowser && findingsSection(run, privateSummary)}
          ${
            !!run.proposals.length &&
            html`<section>
              <h2>Isolated changes</h2>
              <p class="note">
                Verification applies to the recorded checks and measurements. A review decision does not
                change the original project.
              </p>
              ${run.proposals.map((p, i) => trial(p, i, privateSummary, run))}
            </section>`
          }
          ${hasBrowser && !privateSummary && checkResults(run)}
          ${
            hasBrowser &&
            html`<section>
              <h2>Performance</h2>
              <p class="note">
                Medians with minimum and maximum beneath. Sample counts exclude missing values. A dash
                indicates no reading. Single samples cannot establish variability. Lab readings for LCP, INP
                and CLS do not represent field percentiles. Initial transfer counts same-origin response
                bodies before interaction. Out-of-scope requests are blocked during the audit.
              </p>
              ${measurements(run)}
            </section>`
          }
          ${hasBrowser && !privateSummary && (await evidence(run, dir))} ${intelligence(run, privateSummary)}
          <footer>
            <b>LaserLab · The Emonad Foundation</b
            ><span>${privateSummary ? 'Redacted summary' : 'Private engineering evidence'}</span>
          </footer>
        </main>
      </body>
    </html>`.value
}
