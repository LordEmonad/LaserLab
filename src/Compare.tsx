import { useState, useEffect, useRef } from 'react'
import { MoveHorizontal, ExternalLink } from 'lucide-react'
import { type Sample, type Run, stats } from '../shared'
import { Panel, Devices, Empty, api, img, uid, useLab } from './context'

function useComparison() {
  const { state, run, device, error, selection, pick } = useLab(),
    r = run!
  const past = state.history.filter(
    (h) =>
      h.id !== r.id &&
      h.project.id === r.project.id &&
      h.status === 'completed' &&
      h.plan.devices.includes(device),
  )
  const choices = [
    ...r.proposals.map((p, i) => ({ label: 'Change ' + (i + 1) + ' · ' + p.author, value: String(i) })),
    ...past.map((h) => ({ label: 'Audit ' + uid(h.id), value: h.id })),
  ]
  const [other, set] = useState<Run>()
  const selected = choices.find((v) => v.value === selection)?.value ?? choices[0]?.value
  const prior = past.find((h) => h.id === selected)
  useEffect(() => {
    let alive = true
    if (prior)
      api<Run>('runs/' + prior.id)
        .then((v) => {
          if (alive) set(v)
        })
        .catch((e) => error(e.message))
    return () => {
      alive = false
    }
  }, [selected])
  const second = prior && other?.id === selected ? other : r
  const a = r.baseline.filter((s) => s.device === device)
  const b = (
    prior ? (second === r ? [] : second.baseline) : (r.proposals[Number(selected)]?.samples ?? [])
  ).filter((s) => s.device === device)
  const title = prior ? 'Other build' : 'Candidate'
  const bar = (
    <div className="spread wrapLine">
      <Devices />
      {choices.length > 0 ? (
        <label className="flex">
          Compare with
          <select value={selected} onChange={(e) => pick(e.target.value)}>
            {choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <span className="muted">Run another audit to compare builds.</span>
      )}
    </div>
  )
  return { a, b, r, second, title, bar }
}
type Key = keyof Sample['metrics']
const names: Record<Key, string> = {
  loadMs: 'Page load',
  lcpMs: 'Largest contentful paint',
  inpMs: 'Interaction to next paint',
  cls: 'Cumulative layout shift',
  fcpMs: 'First contentful paint',
  ttfbMs: 'Time to first byte',
  jsMs: 'JavaScript',
  renderMs: 'Layout and styles',
  fps: 'Frames per second',
  frameP95Ms: 'Frame time · p95',
  slowFrames: 'Frames over 33 ms',
  heapMB: 'JS heap',
  bytes: 'Initial payload',
  requests: 'Initial requests',
  longTasks: 'Long tasks',
}
const fmt = (n: number | null, k: Key) =>
  n == null
    ? '—'
    : k === 'bytes'
      ? (n / 1024).toFixed(1) + ' KiB'
      : k === 'cls'
        ? n.toFixed(3)
        : k.endsWith('Ms')
          ? n.toFixed(1) + ' ms'
          : k === 'heapMB'
            ? n.toFixed(1) + ' MiB'
            : k === 'fps'
              ? n.toFixed(1) + ' fps'
              : n.toLocaleString()
export function Performance() {
  const { a, b, title, bar } = useComparison()
  const [key, choose] = useState<Key>('loadMs')
  const top = Math.max(0.001, ...[...a, ...b].map((s) => s.metrics[key] ?? 0))
  function span(samples: Sample[], k: Key) {
    const s = stats(samples, k)
    return (
      <>
        {fmt(s.median, k)}
        {s.n > 0 && (
          <small>
            {s.n > 1 ? fmt(s.min, k) + ' – ' + fmt(s.max, k) + ' · ' : ''}n = {s.n}
          </small>
        )}
      </>
    )
  }
  return (
    <div className="stack">
      {bar}
      {!a.length ? (
        <Empty title="No samples on this viewport yet" />
      ) : (
        <>
          <Panel
            title={names[key]}
            tools={
              <select value={key} aria-label="Metric" onChange={(e) => choose(e.target.value as Key)}>
                {Object.entries(names).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            }
          >
            <div className="pad stack">
              <div className="legend flex">
                <span>
                  <i />
                  Baseline
                </span>
                <span>
                  <i />
                  {title}
                </span>
              </div>
              <div className="bars">
                {Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (
                  <div key={i} className="barGroup">
                    <code>#{i + 1}</code>
                    <div>
                      {[a[i], b[i]].map(
                        (s, j) =>
                          s && (
                            <div key={j} className="bar" title={fmt(s.metrics[key], key)}>
                              <b style={{ width: ((s.metrics[key] ?? 0) / top) * 100 + '%' }} />
                              <span>{fmt(s.metrics[key], key)}</span>
                            </div>
                          ),
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Panel>
          <Panel title="Median and range" tools={<span className="tag">Synthetic lab data</span>}>
            <div className="scroll">
              <table className="metricsTable">
                <thead>
                  <tr>
                    <th>Measurement</th>
                    <th>Baseline</th>
                    <th>{title}</th>
                    <th>Delta</th>
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(names) as Key[]).map((k) => {
                    const x = stats(a, k).median,
                      y = stats(b, k).median,
                      d = x != null && y != null ? y - x : null
                    return (
                      <tr className={key === k ? 'highlight' : ''} key={k}>
                        <td>
                          <button
                            className="link"
                            onClick={() => {
                              choose(k)
                              window.scrollTo(0, 0)
                            }}
                          >
                            {names[k]}
                          </button>
                        </td>
                        <td>{span(a, k)}</td>
                        <td>{span(b, k)}</td>
                        <td className={d ? ((k === 'fps' ? d : -d) > 0 ? 'green' : 'amber') : ''}>
                          {d != null && d > 0 ? '+' : ''}
                          {fmt(d, k)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
          <p>
            Each sample uses a fresh browser. Missing metrics appear as dashes. Interaction timings reflect
            the scripted flow. Field Web Vitals require real visitors.
          </p>
          <Panel title="Largest requests · first sample">
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Path</th>
                    <th>Type</th>
                    <th>Bytes</th>
                  </tr>
                </thead>
                <tbody>
                  {[...a[0].network]
                    .sort((a, b) => b.bytes - a.bytes)
                    .slice(0, 10)
                    .map((t, i) => (
                      <tr key={i}>
                        <td>{t.path}</td>
                        <td>{t.type}</td>
                        <td>{t.bytes.toLocaleString()}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  )
}
function Shot({ r, s, label, annotate = false }: { r: Run; s: Sample; label: string; annotate?: boolean }) {
  return (
    <figure>
      <div className="shot">
        <img src={img(r, s)} alt={label} />
        {annotate &&
          s.findings.map(
            (f, i) =>
              f.rect && (
                <span
                  key={i}
                  className="box"
                  title={f.title}
                  style={{
                    left: (f.rect.x * 100) / s.width + '%',
                    top: (f.rect.y * 100) / s.height + '%',
                    width: (f.rect.width * 100) / s.width + '%',
                    height: (f.rect.height * 100) / s.height + '%',
                  }}
                >
                  {i + 1}
                </span>
              ),
          )}
        {annotate &&
          s === r.baseline[0] &&
          r.results
            .flatMap((m) => m.analysis?.hypotheses ?? [])
            .map(
              (h, i) =>
                h.x != null &&
                h.y != null && (
                  <span title={h.title} key={i} className="point" style={{ left: h.x + '%', top: h.y + '%' }}>
                    AI
                  </span>
                ),
            )}
      </div>
      <figcaption className="spread">
        {label} · {s.width} × {s.height}
        <a className="link" href={img(r, s)} target="_blank" rel="noreferrer">
          PNG <ExternalLink />
        </a>
      </figcaption>
    </figure>
  )
}
function Difference({ left, right }: { left: string; right: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [delta, set] = useState('')
  useEffect(() => {
    let live = true
    set('Comparing…')
    Promise.all(
      [left, right].map((src) => {
        const i = new Image()
        i.src = src
        return i.decode().then(() => i)
      }),
    )
      .then(([a, b]) => {
        const c = ref.current
        if (!c || !live) return
        c.width = a.width
        c.height = a.height
        const ctx = c.getContext('2d', { willReadFrequently: true })!
        function data(i: HTMLImageElement) {
          ctx.drawImage(i, 0, 0)
          return ctx.getImageData(0, 0, c!.width, c!.height)
        }
        const x = data(a),
          y = data(b)
        let count = 0
        for (let i = 0; i < x.data.length; i += 4) {
          const changed = Math.max(...[0, 1, 2].map((k) => Math.abs(x.data[i + k] - y.data[i + k]))) > 32
          if (changed) count++
          for (let j = 0; j < 3; j++) x.data[i + j] = changed ? [255, 60, 91][j] : x.data[i + j] * 0.4
        }
        ctx.putImageData(x, 0, 0)
        set(
          ((count * 100) / (c.width * c.height)).toFixed(3) +
            '% changed · red pixels differ by more than 32 levels in at least one color channel',
        )
      })
      .catch(() => set('Unable to compare these images.'))
    return () => {
      live = false
    }
  }, [left, right])
  return (
    <figure>
      <canvas ref={ref} />
      <figcaption>{delta}</figcaption>
    </figure>
  )
}
export function Visual() {
  const { a, b, r, second, title, bar } = useComparison()
  const [mode, set] = useState('Slider'),
    [pos, move] = useState(50),
    [index, choose] = useState(0)
  const first = a[index] ?? a[0],
    after = b[index] ?? b[0]
  const options = ['Slider', 'Side by side', 'Difference', 'Annotations', 'Responsive']
  const m = !after && options.indexOf(mode) < 3 ? 'Annotations' : mode
  return (
    <div className="stack">
      {bar}
      <Panel
        title="Viewport comparison"
        tools={
          a.length > 1 ? (
            <select aria-label="Sample number" value={index} onChange={(e) => choose(+e.target.value)}>
              {a.map((_, i) => (
                <option value={i} key={i}>
                  Sample {i + 1}
                </option>
              ))}
            </select>
          ) : null
        }
      >
        <div className="pad stack">
          <div className="switch modes">
            {options.map((k, i) => (
              <button disabled={!after && i < 3} key={k} aria-pressed={k === m} onClick={() => set(k)}>
                {k}
              </button>
            ))}
          </div>
          {!first ? (
            <Empty title="Waiting for screenshots" />
          ) : m === 'Responsive' ? (
            <div className="gallery">
              {r.plan.devices.map((d) => {
                const s = r.baseline.filter((v) => v.device === d)[index]
                return s ? <Shot key={d} r={r} s={s} label={d} /> : null
              })}
            </div>
          ) : m === 'Annotations' ? (
            <>
              <Shot annotate r={r} s={first} label="Baseline" />
              {first.findings.map(
                (f, i) =>
                  f.rect && (
                    <p key={i}>
                      {i + 1} · {f.title} {f.selector}
                    </p>
                  ),
              )}
              {!first.findings.some((f) => f.rect) && (
                <p>No measured issue boxes within this viewport. Offscreen controls appear in Findings.</p>
              )}
            </>
          ) : m === 'Side by side' ? (
            <div className="gallery">
              <Shot r={r} s={first} label="Baseline" />
              <Shot r={second} s={after} label={title} />
            </div>
          ) : m === 'Difference' ? (
            <Difference left={img(r, first)} right={img(second, after)} />
          ) : (
            <figure>
              <div className="shot slider">
                <img src={img(second, after)} alt={title} />
                <img
                  src={img(r, first)}
                  alt="Baseline"
                  style={{ clipPath: 'inset(0 ' + (100 - pos) + '% 0 0)' }}
                />
                <b style={{ left: pos + '%' }}>
                  <MoveHorizontal />
                </b>
                <input
                  aria-label="Comparison slider"
                  type="range"
                  value={pos}
                  onChange={(e) => move(+e.target.value)}
                />
              </div>
              <figcaption className="spread">
                Baseline<span>{title}</span>
              </figcaption>
            </figure>
          )}
        </div>
      </Panel>
    </div>
  )
}
