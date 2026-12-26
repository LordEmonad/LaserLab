import { Check, ChevronDown, CircleAlert, Copy, PencilLine, ScanLine } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { LocalJob } from '../localMedia'
import type { MediaInspection } from '../server/mediaInspection'
import { api } from './context'
import './localInspection.css'

type Report = MediaInspection | { unavailable: string }

function Correction({
  note,
  revision,
  edit,
}: MediaInspection['issues'][number] & { edit?: (change: string) => void }) {
  const [copy, copied] = useState<'done' | 'manual'>()
  return (
    <div className="miIssue">
      <strong>{note}</strong>
      <p>{revision}</p>
      {edit ? (
        <button type="button" onClick={() => edit(revision)}>
          <PencilLine />
          Review revised prompt
        </button>
      ) : (
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(revision)
              copied('done')
            } catch {
              copied('manual')
            }
          }}
        >
          {copy === 'done' ? <Check /> : <Copy />}
          {copy === 'done'
            ? 'Copied'
            : copy === 'manual'
              ? 'Select the text above to copy'
              : 'Copy suggestion'}
        </button>
      )}
    </div>
  )
}

const time = (s: number) => s.toFixed(1) + ' s'
const db = (level: number) => level.toFixed(1) + ' dBFS'
function details({ visual: v, sound: a, seconds, format }: MediaInspection) {
  const summary = [
    format,
    v && v.width + ' × ' + v.height,
    seconds && time(seconds),
    !v && a && a.rate / 1000 + ' kHz',
  ]
    .filter(Boolean)
    .join(' · ')
  const rows: [string, string][] = []
  if (v) {
    if (format === 'MP4') rows.push(['Sampled frames', String(v.frames)])
    rows.push(
      ['Brightness', Math.round((v.brightness / 255) * 100) + '%'],
      ['Contrast (RMS)', Math.round((v.contrast / 255) * 100) + '%'],
    )
  }
  if (a) {
    rows.push(
      [
        'Audio',
        (a.channels === 1 ? 'Mono' : a.channels === 2 ? 'Stereo' : a.channels + ' channels') +
          ' · ' +
          a.rate / 1000 +
          ' kHz',
      ],
      ['Average (RMS)', db(a.rms)],
      ['Peak', db(a.peak)],
      ['Near silence', time(a.quietSeconds)],
    )
  } else if (format === 'MP4') rows.push(['Audio', 'No track'])
  return { summary, rows }
}

export function LocalInspection({ job, edit }: { job: LocalJob; edit?: (change: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [report, set] = useState<Report>()
  const [retry, again] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const controller = new AbortController()
    set(undefined)
    function run() {
      void api<Report>('local-media/inspect/' + encodeURIComponent(job.id), undefined, controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) set(value)
        })
        .catch(() => {
          if (!controller.signal.aborted)
            set({ unavailable: 'The file check did not finish. Check your connection and try again.' })
        })
    }
    // Only inspect visible results. Reopening a long conversation must not
    // decode every item in the history.
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        run()
      },
      { rootMargin: '240px' },
    )
    observer.observe(el)
    return () => {
      observer.disconnect()
      controller.abort()
    }
  }, [job.id, retry])
  const result = report && 'format' in report ? report : undefined
  const data = result && details(result)
  const review = result?.issues.length
  return (
    <div className={'miCheck' + (review ? ' miReview' : '')} ref={ref}>
      {!report ? (
        <div className="miWaiting">
          <ScanLine />
          Checking file locally…
        </div>
      ) : (
        <details>
          <summary aria-label="Local file checks">
            {review ? <CircleAlert /> : <ScanLine />}
            <span>{data?.summary ?? 'File check unavailable'}</span>
            {result && <b>{review ? 'Review' : 'Checked'}</b>}
            <ChevronDown />
          </summary>
          <div className="miBody">
            {'unavailable' in report ? (
              <>
                <p>{report.unavailable}</p>
                <button type="button" onClick={() => again(retry + 1)}>
                  Try again
                </button>
              </>
            ) : (
              <>
                {report.issues.map((issue) => (
                  <Correction key={issue.note} {...issue} edit={edit} />
                ))}
                {!!report.matches.length && (
                  <div className="miMatches">
                    <Check /> {report.matches.join(' · ')}
                  </div>
                )}
                <dl>
                  {data?.rows.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="miNote">
                  Checked on this PC. {report.visual && 'Brightness and contrast use sampled pixels. '}
                  {report.sound && 'Near silence counts gaps of 0.5 s or longer below −55 dBFS.'}
                </p>
              </>
            )}
          </div>
        </details>
      )}
    </div>
  )
}
