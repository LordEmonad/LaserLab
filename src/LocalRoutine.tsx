import { LocalVideo } from './LocalVideo'
import { checkLocalPC } from './localStatus'
import { lazy, Suspense, useEffect, useState } from 'react'
import {
  AudioLines,
  Check,
  CircleAlert,
  Clapperboard,
  Cpu,
  Download,
  Image,
  Library,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react'
import type { LocalJob, LocalKind, LocalResult, LocalStatus } from '../localMedia'
import { api } from './context'
import './localRoutine.css'

const LibraryDialog = lazy(() => import('./LocalLibrary').then((m) => ({ default: m.LocalLibrary })))
const formats = {
  image: {
    icon: Image,
    title: 'Image',
    model: 'H3',
    placeholder: 'A sunlit observatory on a cliff above the clouds, painted in cool blues.',
  },
  video: {
    icon: Clapperboard,
    title: 'Video',
    model: 'H3',
    placeholder: 'Follow Sol across a pier as the sun rises over a silver ocean.',
  },
  music: {
    icon: AudioLines,
    title: 'Music',
    model: 'Music 3',
    placeholder: 'Describe the mood, sound and instrumentation.',
  },
}

export function formatName(kind: LocalKind) {
  const { model, title } = formats[kind]
  return kind === 'music' ? model : model + ' ' + title.toLowerCase()
}

export function LocalRoutineFields({
  kind,
  seconds,
  choose,
  prompt,
  onPrompt,
  ready,
}: {
  kind: LocalKind
  seconds: 5 | 10
  choose: (kind: LocalKind) => void
  prompt: string
  onPrompt: (value: string) => void
  ready: (value: boolean) => void
}) {
  const [status, setStatus] = useState<LocalStatus>()
  const [attempt, retry] = useState(0)
  const [error, warn] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    ready(false)
    setStatus(undefined)
    warn('')
    void checkLocalPC(controller.signal)
      .then((s) => {
        if (!controller.signal.aborted) {
          setStatus(s)
          ready(!!s[kind])
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(e.message)
      })
    return () => controller.abort()
  }, [kind, attempt, ready])
  const checking = !status && !error
  const enabled = status?.[kind]
  const reason =
    error ||
    (kind === 'music' ? status?.musicReason : status?.h3Reason) ||
    'Set up this model on the host PC before scheduling.'
  return (
    <div className="lrFields">
      <div className="lrFormats" role="group" aria-label="Local output">
        {(Object.keys(formats) as LocalKind[]).map((k) => {
          const { icon: Icon, title, model } = formats[k]
          return (
            <button
              type="button"
              key={k}
              aria-label={formatName(k)}
              aria-pressed={kind === k}
              onClick={() => choose(k)}
            >
              <Icon />
              <span>
                {title}
                <small>{model}</small>
              </span>
              {kind === k && <Check />}
            </button>
          )
        })}
      </div>
      <div className={'lrReady ' + (enabled ? 'available' : checking ? '' : 'missing')} role="status">
        {checking ? <LoaderCircle /> : enabled ? <Cpu /> : <CircleAlert />}
        <span>
          {checking
            ? 'Checking your PC…'
            : enabled
              ? formatName(kind) + ' is available on the host PC. Uses no cloud credits.'
              : reason}
        </span>
        {!checking && !enabled && (
          <button type="button" aria-label="Check local model again" onClick={() => retry(attempt + 1)}>
            <RefreshCw />
            Retry
          </button>
        )}
      </div>
      <label>
        Prompt
        <textarea
          name="prompt"
          required
          maxLength={4000}
          value={prompt}
          onChange={(e) => onPrompt(e.target.value)}
          rows={4}
          placeholder={formats[kind].placeholder}
        />
      </label>
      {kind === 'video' && (
        <small>{seconds} seconds · Portrait 9:16 · Each run uses the same saved script.</small>
      )}
      {kind === 'music' && (
        <small>
          Use a description for an instrumental. To include your own words, start a new line with{' '}
          <code>Lyrics:</code> and paste them below. Rendering can take 15–30 minutes.
        </small>
      )}
    </div>
  )
}

export function LocalLibraryButton({
  id,
  reuse,
  refresh,
}: {
  id?: string
  reuse: (job: LocalJob) => void
  refresh?: () => void
}) {
  const [show, open] = useState(false)
  return (
    <>
      <button type="button" className="lrOpen" onClick={() => open(true)}>
        <Library />
        {id ? 'Open in library' : 'Local library'}
      </button>
      {show && (
        <Suspense fallback={<small role="status">Opening library…</small>}>
          <LibraryDialog
            jobId={id}
            onRoutine={reuse}
            onClose={() => {
              open(false)
              refresh?.()
            }}
          />
        </Suspense>
      )}
    </>
  )
}

export function LocalRoutineResult({ media, reuse }: { media: LocalResult; reuse: (job: LocalJob) => void }) {
  const [state, show] = useState<'loading' | 'ready' | 'missing' | 'unsupported'>('loading')
  const [version, refresh] = useState(0)
  useEffect(() => {
    // A run record outlives the generated file if it was removed from the library.
    const controller = new AbortController()
    void api<LocalJob>('local-media/jobs/' + encodeURIComponent(media.id), undefined, controller.signal)
      .then((j) => {
        if (!controller.signal.aborted) show(j.result?.id === media.id ? 'ready' : 'missing')
      })
      .catch(() => {
        if (!controller.signal.aborted) show('missing')
      })
    return () => controller.abort()
  }, [media.id, version])
  const { icon: Icon, title } = formats[media.kind]
  const unsupported = () => show('unsupported')
  if (state === 'loading') return <small role="status">Checking library…</small>
  return (
    <div className="lrResult">
      <div className="lrTitle">
        <Icon />
        <strong>{formatName(media.kind)}</strong>
        <small>{(media.bytes / 1048576).toFixed(2)} MiB</small>
      </div>
      {state === 'missing' ? (
        <small role="status">
          This result is unavailable. Check the local library to see which files are still saved.
        </small>
      ) : state === 'unsupported' ? (
        <small role="status">This browser couldn’t preview the file. Try downloading it.</small>
      ) : media.kind === 'image' ? (
        <img src={media.url} alt="Scheduled image result" onError={unsupported} />
      ) : media.kind === 'video' ? (
        <LocalVideo src={media.url} label="Scheduled video result" />
      ) : (
        <audio
          src={media.url}
          aria-label="Scheduled music result"
          controls
          preload="none"
          onError={unsupported}
        />
      )}
      <div className="lrActions">
        <LocalLibraryButton
          id={state !== 'missing' ? media.id : undefined}
          reuse={reuse}
          refresh={() => refresh(version + 1)}
        />
        {state !== 'missing' && (
          <a className="btn" download href={media.download}>
            <Download />
            Download {title.toLowerCase()}
          </a>
        )}
      </div>
    </div>
  )
}
