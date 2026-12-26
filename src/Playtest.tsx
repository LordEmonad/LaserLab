import { useEffect, useState } from 'react'
import { MonitorPlay, Smartphone, Check, CircleAlert, ChevronDown } from 'lucide-react'
import type { PlayReport } from '../playtest'
import { api } from './context'
import './playtest.css'

function BrowserFrames({ chat, turn, report }: { chat: string; turn: string; report: PlayReport }) {
  const [frames, set] = useState<string[]>([])
  const [error, warn] = useState(false)
  const [selected, select] = useState<number>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const ctrl = new AbortController()
    warn(false)
    api<{ frames: string[] }>('chat/' + chat + '/plays/' + turn + '/' + report.id, undefined, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted) return
        if (!data.frames?.some(Boolean)) warn(true)
        else set(data.frames)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) warn(true)
      })
    return () => ctrl.abort()
  }, [report.id, chat, turn, attempt])
  if (error)
    return (
      <button type="button" onClick={() => retry((n) => n + 1)}>
        Couldn’t load captures · Retry
      </button>
    )
  if (!frames.length) return <small role="status">Loading captured frames…</small>
  const label = (i: number) => (i < 2 ? 'Desktop' : 'Phone') + (i % 2 ? ' after input' : ' at load')
  return (
    <>
      <div className="playFrames">
        {frames.map((f, i) =>
          f ? (
            <button
              type="button"
              key={i}
              className="quiet"
              aria-pressed={selected === i}
              onClick={() => select(selected === i ? undefined : i)}
            >
              <img alt={label(i)} src={f} />
              <span>{label(i)}</span>
            </button>
          ) : null,
        )}
      </div>
      {selected !== undefined && (
        <div className="playZoom">
          <img alt={'Full ' + label(selected)} src={frames[selected]} />
          <a href={frames[selected]} download={'laserlab-' + label(selected).replaceAll(' ', '-') + '.jpg'}>
            Download frame
          </a>
        </div>
      )}
    </>
  )
}
function Pass({
  chat,
  turn,
  report,
  index,
}: {
  chat: string
  turn: string
  report: PlayReport
  index: number
}) {
  const [open, toggle] = useState(false)
  const count = report.views.reduce((n, v) => n + v.findings.length, 0)
  return (
    <div className="playPass">
      <button type="button" className="quiet playRow" onClick={() => toggle((v) => !v)} aria-expanded={open}>
        {count || report.problem ? <CircleAlert className="amber" /> : <Check className="green" />}
        <span>
          <b>
            {report.draft ? 'Draft' : 'Project'} · Pass {index + 1}
            {report.superseded ? ' · Earlier version' : ''}
          </b>
          <small>
            {report.problem
              ? 'Test incomplete'
              : report.views.map((v) => v.device).join(' + ') +
                ' · ' +
                (count ? count + (count === 1 ? ' finding' : ' findings') : 'No issues detected')}
          </small>
        </span>
        <ChevronDown />
      </button>
      {open && (
        <div className="playDetail">
          {report.problem && <p className="amber">{report.problem}</p>}
          {report.views.map((v) => (
            <div key={v.device} className="playDevice">
              <b>
                {v.device === 'Phone' ? <Smartphone /> : <MonitorPlay />} {v.device} · {v.width} × {v.height}
              </b>
              <small>{v.actions.join(' → ') || 'No input completed'}</small>
              {v.findings.map((f, i) => (
                <small key={i} className="amber">
                  {f}
                </small>
              ))}
              <small>
                {v.captured ? (v.changed ? 'Frames differ' : 'Frames match') : 'Frames unavailable'} ·{' '}
                {v.errors} script errors
              </small>
            </div>
          ))}
          {report.views.some((v) => v.captured) && <BrowserFrames chat={chat} turn={turn} report={report} />}
          <small>
            {report.version} · {(report.elapsed / 1000).toFixed(1)}s ·{' '}
            {report.compact
              ? 'Combined preview included for the local model'
              : report.shared
                ? 'Images included in model context'
                : 'Images kept on this PC'}
          </small>
        </div>
      )}
    </div>
  )
}
export function PlayResults({ chat, turn, reports }: { chat: string; turn: string; reports: PlayReport[] }) {
  return (
    <section className="playResults" aria-label="Browser test results">
      <strong>
        <MonitorPlay /> Browser tests
      </strong>
      {reports.map((r, index) => (
        <Pass key={r.id} chat={chat} turn={turn} report={r} index={index} />
      ))}
    </section>
  )
}
