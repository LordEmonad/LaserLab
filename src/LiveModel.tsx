import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  FileCode2,
  Radio,
  Timer,
  CircleStop,
} from 'lucide-react'
import { active, charges, issues, type ModelPhase, type ModelRequest, type Run } from '../shared'
import { useLab, workspaceFunds } from './context'

const names: Record<ModelPhase, string> = {
  correction: 'Edit correction',
  revision: 'Revision',
  selection: 'Source selection',
  engineering: 'Engineering',
  design: 'Design',
  roadmap: 'Roadmap',
  analysis: 'Analysis',
}
const statusText: Record<ModelRequest['status'], string> = {
  connecting: 'Connecting to Fortytwo',
  waiting: 'Waiting for the first output',
  thinking: 'Thinking',
  tool: 'Receiving a tool call',
  writing: 'Writing the answer',
  validating: 'Checking the response',
  complete: 'Response received',
  short: 'Response cut short',
  failed: 'Request failed',
  cancelled: 'Request cancelled',
}
const focus: Record<ModelPhase, string> = {
  correction: 'Correcting rejected source edits against the same inspected files before testing.',
  revision: 'Revising the proposed fix using the failed checks from the first attempt.',
  selection: 'Selecting relevant excerpts from the approved source list.',
  engineering:
    'Reviewing correctness, loading speed, media playback, accessibility and interaction failures.',
  design: 'Reviewing navigation, responsive layouts, content, visual hierarchy and discoverability.',
  roadmap: 'Combining both reviews, checking for duplicates and ranking fixes and follow-up tests.',
  analysis: 'Reviewing the collected evidence for likely causes, improvements and ways to verify them.',
}
const number = (n: number) => n.toLocaleString('en-US')
const updates = (n: number, label: string) => number(n) + ' ' + label + (n === 1 ? '' : 's')
const cost = (v: number) => '$' + v.toFixed(v === 0 ? 2 : 6)
function duration(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000)
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .slice(s >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
function ago(ms: number) {
  return ms < 2000 ? 'just now' : ms < 60000 ? Math.floor(ms / 1000) + 's ago' : duration(ms) + ' ago'
}

function RequestLog({ run, now }: { run: Run; now: number }) {
  const { state } = useLab()
  const entries = run.results.flatMap((m) => (m.requests ?? []).map((r, i) => ({ model: m.model, r, i })))
  if (!entries.length) return null
  return (
    <details className="requestList">
      <summary>
        <span>Request history · {entries.length}</span>
        <ChevronDown />
      </summary>
      <div>
        {entries.map(({ model, r, i }) => (
          <div className="requestRow" key={model + i}>
            <div>
              <strong>
                {names[r.phase]} · {state.catalog.find((c) => c.id === model)?.name ?? model}
              </strong>
              <small>
                {new Date(r.start).toLocaleTimeString()} · {duration((r.end ?? now) - r.start)} · effort{' '}
                {r.effort}
              </small>
            </div>
            <div>
              {!r.end && !active(run)
                ? 'Stopped'
                : !r.end && now - (r.lastOutput ?? r.start) >= 30000
                  ? 'Waiting for output'
                  : statusText[r.status]}
              {r.validation && <small className="amber">{r.validation}</small>}
              <small>
                {updates(r.reasoningUpdates, 'reasoning update')} ·{' '}
                {updates(r.answerChars, 'answer character')}
                {r.toolUpdates > 0 && ' · ' + updates(r.toolUpdates, 'tool update')}
              </small>
            </div>
            <div>
              {r.tokens ? (
                <>
                  <span className="mono">{cost(r.tokens.cost)}</span>
                  <small>
                    {number(r.tokens.input)} in · {number(r.tokens.cached)} cached · {number(r.tokens.output)}{' '}
                    out
                  </small>
                </>
              ) : (
                <small>{r.end || !active(run) ? 'Usage unavailable' : 'Usage pending'}</small>
              )}
            </div>
          </div>
        ))}
        <p>
          Each reasoning update counts one stream event. Fortytwo reports tokens at the end of each request.
          Costs use the saved model rates. Holds reserve budget until usage is known.
        </p>
      </div>
    </details>
  )
}

export function LiveModel({ run: r }: { run: Run }) {
  const { state, go } = useLab()
  const running = active(r)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [running])
  const now = r.end ?? Date.now()
  const latest = r.results.at(-1)
  const model = latest?.model ?? r.plan.models[0]
  const modelName = state.catalog.find((c) => c.id === model)?.name ?? model
  const requests = latest?.requests ?? []
  const call = requests.at(-1)
  const live = running && !!call && !call.end && !r.cancelRequestedAt
  const sources = r.results.flatMap((m) =>
    (m.requests ?? []).flatMap((req) =>
      req.files ? [{ model: m.model, files: req.files, plan: req.plan }] : [],
    ),
  )
  const selection = sources.find((s) => s.model === model)
  const readings = selection?.files
  const sections = r.results.flatMap((m) =>
    [
      ...(m.reviews ?? []),
      ...(m.analysis
        ? [{ title: r.plan.comprehensive ? 'Priorities and roadmap' : 'Analysis', analysis: m.analysis }]
        : []),
    ].map((s) => ({ ...s, model: m.model })),
  )
  const totals = charges(r.results)
  const tokens = r.results.reduce((sum, m) => sum + m.usage.input + m.usage.output, 0)
  const found = issues(r.baseline).length + (r.repository?.findings.length ?? 0)
  const lastOutput = call?.lastOutput
  const quiet = live && now - (lastOutput ?? call.start) >= 30000
  const stalled = quiet && now - (call.lastPacket ?? call.start) >= 30000
  const local = !latest && running
  const phase = call?.phase
  const plan =
    phase && phase !== 'selection' && phase !== 'roadmap' && phase !== 'revision' && phase !== 'correction'
      ? selection?.plan?.[phase]
      : undefined
  const stages: ('local' | ModelPhase)[] = ['local']
  if (r.plan.source && (!call || requests.some((x) => x.phase === 'selection'))) stages.push('selection')
  if (r.plan.comprehensive) stages.push('engineering', 'design', 'roadmap')
  else stages.push('analysis')
  for (const request of requests) {
    if ((request.phase === 'correction' || request.phase === 'revision') && stages.at(-1) !== request.phase)
      stages.push(request.phase)
  }
  const title =
    r.cancelRequestedAt && running
      ? 'Stopping the audit'
      : !running
        ? (
            {
              completed: r.plan.prove
                ? r.proposals.some((p) => p.verdict?.verified)
                  ? 'Fix verified'
                  : 'No verified fix'
                : 'Audit complete',
              partial: 'Partial results',
              cancelled: 'Audit cancelled',
              interrupted: 'Audit interrupted',
              failed: 'Audit failed',
            } as Record<string, string>
          )[r.status]
        : r.status === 'queued'
          ? 'Waiting for the worker'
          : local
            ? r.plan.prove
              ? 'Reproducing the issue'
              : 'Collecting evidence'
            : !live
              ? r.plan.prove && r.proposals.length
                ? 'Testing the patch'
                : 'Processing results'
              : stalled
                ? 'Waiting for Fortytwo'
                : quiet
                  ? 'Waiting for model output'
                  : statusText[call.status]
  const scope = live
    ? focus[call.phase]
    : running
      ? (r.events.at(-1)?.message ?? 'Local checks run before model requests.')
      : latest?.error ||
        r.error ||
        (r.status === 'cancelled'
          ? 'No further requests will be made for this audit.'
          : r.events.at(-1)?.message)
  const mark =
    r.status === 'cancelled' ? (
      <CircleStop />
    ) : quiet || latest?.error || r.status === 'failed' ? (
      <CircleAlert />
    ) : running ? (
      <Radio />
    ) : (
      <Check />
    )
  const historical = !running && !call
  return (
    <section className="panel modelWatch" aria-label="Model activity">
      <div className="watchHeader spread wrapLine">
        <div className="flex">
          <img src="/mark.svg" width="32" height="32" alt="" />
          <div>
            <h2>{modelName}</h2>
            <small>
              Fortytwo
              {r.plan.models.length > 1 &&
                ' · Model ' + (r.plan.models.indexOf(model) + 1) + ' of ' + r.plan.models.length}
              {call && ' · Request ' + requests.length + ' · ' + call.effort + ' effort'}
            </small>
          </div>
        </div>
        <div className="watchTime flex">
          <Timer /> <span>Audit time</span> <time>{duration(now - r.start)}</time>
        </div>
      </div>
      {!historical && (
        <ol className="watchSteps" aria-label="Review stages">
          {stages.map((stage, i) => {
            const done =
              stage === 'local'
                ? !!latest
                : stage === 'selection'
                  ? !!readings
                  : stage === 'engineering'
                    ? !!latest?.reviews?.[0]
                    : stage === 'design'
                      ? !!latest?.reviews?.[1]
                      : !!latest?.analysis || i < stages.length - 1
            const current = !done && (phase ?? 'local') === stage
            return (
              <li
                key={stage + i}
                aria-current={current && running ? 'step' : undefined}
                className={done ? 'done' : current ? (running ? 'now' : 'halted') : ''}
              >
                <span>{done ? <Check /> : i + 1}</span>
                {stage === 'local' ? 'Local checks' : names[stage]}
              </li>
            )
          })}
        </ol>
      )}
      <div className="watchBody">
        <div className="watchState">
          <h3 role="status" className={quiet || latest?.error ? 'amber' : live ? 'cyan' : ''}>
            {mark}
            {title}
          </h3>
          {live && plan ? (
            <p>
              <strong className="blue">Review plan · </strong>
              <span>{plan}</span>
            </p>
          ) : (
            <p>{scope}</p>
          )}
          {live && (
            <div className="lastSignal">
              <span>
                Request <time>{duration(now - call.start)}</time>
              </span>
              <span>Last output {lastOutput ? ago(now - lastOutput) : 'pending'}</span>
              {call.lastPacket && <span>Last packet {ago(now - call.lastPacket)}</span>}
            </div>
          )}
          {quiet && (
            <p className="amber">
              {stalled
                ? 'No stream data in the last 30 seconds. The request is still open.'
                : 'The connection is open. No model output has arrived in the last 30 seconds.'}
            </p>
          )}
        </div>
        <div className="watchStats">
          <div>
            <small>Reasoning updates</small>
            <strong>{call ? number(call.reasoningUpdates) : '—'}</strong>
          </div>
          <div>
            <small>Answer characters</small>
            <strong>{call ? number(call.answerChars) : '—'}</strong>
          </div>
          <div>
            <small>Reported tokens</small>
            <strong>{tokens ? number(tokens) : '—'}</strong>
          </div>
          <div>
            <small>Estimated spend</small>
            <strong>{cost(totals.cost)}</strong>
          </div>
        </div>
      </div>
      <div className="watchFooter spread wrapLine">
        <button className="link" onClick={() => go('Findings')}>
          {found} measured {found === 1 ? 'finding' : 'findings'} <ArrowRight />
        </button>
        <span>
          {totals.reserved > 0 ? cost(totals.reserved) + ' held · ' : ''}
          {workspaceFunds(state)}
        </span>
      </div>
      {sources.map(({ model, files: readings, plan }) => (
        <details className="watchSources" key={model}>
          <summary>
            <span>
              <FileCode2 />{' '}
              {r.plan.models.length > 1 && (state.catalog.find((c) => c.id === model)?.name ?? model) + ' · '}
              {r.project.kind === 'repository' ? 'inspect_repo' : 'inspect_index'} · {readings.length}{' '}
              {readings.length === 1 ? 'excerpt' : 'excerpts'} selected
            </span>
            <ChevronDown />
          </summary>
          <div>
            {readings.map((source, i) => (
              <code key={i}>
                {source.file}
                {source.line && ' · lines ' + source.line + '–' + source.lastLine}
                {source.partial && ' · partial'}
              </code>
            ))}
          </div>
          {plan && (
            <div>
              {Object.entries(plan).map(([key, text]) => (
                <p key={key}>
                  <strong>{names[key as ModelPhase]} · </strong>
                  {text}
                </p>
              ))}
            </div>
          )}
        </details>
      ))}
      {sections.map(({ title, model, analysis }) => (
        <details key={model + title} className="watchReview">
          <summary>
            <span>
              <Check />
              {r.plan.models.length > 1 && (state.catalog.find((c) => c.id === model)?.name ?? model) + ' · '}
              {title} · {analysis.hypotheses.length}{' '}
              {analysis.hypotheses.length === 1 ? 'hypothesis' : 'hypotheses'}
            </span>
            <ChevronDown />
          </summary>
          <div className="stack">
            <p>{analysis.summary}</p>
            {analysis.hypotheses.map((h, i) => (
              <div key={i}>
                <h4>
                  {h.title} · {h.impact} impact
                </h4>
                <p>{h.cause}</p>
                <p>{h.recommendation}</p>
              </div>
            ))}
            <div>
              <button className="link" onClick={() => go('Findings')}>
                View findings and suggested checks <ArrowRight />
              </button>
            </div>
          </div>
        </details>
      ))}
      <RequestLog run={r} now={now} />
    </section>
  )
}
