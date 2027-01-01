import { LocalVideo } from './LocalVideo'
import { LocalInspection } from './LocalInspection'
import { durationInText, type LocalSeconds } from '../localMedia'
import { checkLocalPC } from './localStatus'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  CalendarClock,
  Check,
  Clapperboard,
  Cloud,
  Cpu,
  Download,
  Image,
  LoaderCircle,
  Music2,
  RefreshCw,
} from 'lucide-react'
import type { LocalJob, LocalKind, LocalStatus } from '../localMedia'
import type { ChatTurn } from '../chat'
import type { LocalRoute } from '../localHandoff'
import { formatH3, localCast } from '../h3Prompt'
import { H3Direction, useH3Direction } from './H3Direction'
import { api } from './context'
import { onLiveUpdate } from './liveEvents'
import './localComposer.css'

export const localModels = {
  image: { name: 'H3 Image', Icon: Image },
  video: { name: 'H3 Video', Icon: Clapperboard },
  music: { name: 'Music 3', Icon: Music2 },
}
const kinds: LocalKind[] = ['image', 'video', 'music']
export type LocalRequest = {
  referenceId?: string
  seconds?: LocalSeconds
  kind: LocalKind
  prompt: string
  id: string
}
export type LocalChatJob = LocalJob & { sourcePrompt?: string }

export function useStatus() {
  const [status, setStatus] = useState<LocalStatus>()
  const [error, warn] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    warn('')
    setStatus(undefined)
    void checkLocalPC(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setStatus(value)
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(e.message)
      })
    return () => controller.abort()
  }, [attempt])
  return { status, error, refresh: () => retry((n) => n + 1) }
}

export function LocalModels({ active, choose }: { active?: LocalKind; choose: (kind: LocalKind) => void }) {
  const { status, error } = useStatus()
  return (
    <section className="lcModels" aria-label="Local models">
      <div className="lcTitle">
        <Cpu /> On this computer <small>Local only</small>
      </div>
      <div className="lcChoices">
        {kinds.map((kind) => {
          const { name, Icon } = localModels[kind]
          return (
            <button key={kind} aria-label={name} aria-pressed={active === kind} onClick={() => choose(kind)}>
              <Icon />
              {name}
              <small>
                {status ? (status[kind] ? 'Ready' : 'Setup needed') : error ? 'Unavailable' : 'Checking…'}
              </small>
              {active === kind && <Check aria-hidden="true" />}
            </button>
          )
        })}
      </div>
    </section>
  )
}

import { musicPrompt, splitSong } from '../musicBrief'
export function LocalReview({
  approvalId,
  priorStills = [],
  suggestStill,
  planned,
  draftSong,
  writer,
  kind,
  origin,
  requested,
  saved,
  prompt,
  pending,
  submit,
  library,
}: {
  approvalId?: string
  priorStills?: LocalJob[]
  suggestStill?: boolean
  planned?: { montage: boolean; consistency: boolean }
  draftSong?: (caption: string) => Promise<void>
  writer?: string
  kind: LocalKind
  origin?: LocalRoute['source']
  requested?: LocalSeconds
  saved?: LocalRoute['saved']
  prompt: string
  pending: boolean
  submit: (task: LocalRequest) => void
  library: () => void
}) {
  const [sourceId, chooseSource] = useState(suggestStill ? priorStills[0]?.id : undefined)
  const reference = priorStills.find((j) => j.id === sourceId)
  const [options, setOptions] = useH3Direction(planned ? { ...planned, raw: true } : saved)
  const [seconds, setSeconds] = useState<LocalSeconds>(
    () => requested ?? saved?.seconds ?? durationInText(prompt) ?? 5,
  )
  // This editor is confined to review. Closing it leaves the chat draft untouched.
  const [script, editScript] = useState<string | undefined>(origin === 'missing' ? '' : undefined)
  const { status, error, refresh } = useStatus()
  const { name, Icon } = localModels[kind]
  const video = kind === 'video'
  const music = kind === 'music'
  const [song] = useState(() => splitSong(music ? prompt : ''))
  const [caption, describe] = useState(song.caption)
  const [lyrics, editLyrics] = useState(song.lyrics)
  const [vocals, sing] = useState(() => {
    if (planned) return !!song.lyrics
    return (
      origin === 'missing' ||
      song.marked ||
      !!song.lyrics ||
      (/\b(?:song|lyrics|vocals?|sing|singing|rap|anthem)\b/i.test(song.caption) &&
        !/\b(?:instrumental|no vocals?|without vocals?)\b/i.test(song.caption))
    )
  })
  const editing = script !== undefined
  // Restore the original switches only when they reproduce the saved script byte for byte.
  const canRecompile =
    !planned &&
    saved &&
    saved.kind === kind &&
    video &&
    formatH3(saved.brief, saved, { local: true, seconds: saved.seconds ?? 5, reference: true }) === prompt
  const source = (editing ? script : canRecompile ? saved.brief : prompt).trim()
  const value = music
    ? musicPrompt(caption, vocals ? lyrics : '')
    : video && source
      ? formatH3(source, options, { local: true, seconds, reference: true })
      : source
  const id = useMemo(() => approvalId ?? crypto.randomUUID(), [approvalId, kind, value, seconds])
  const unavailable = status && !status[kind]
  const reason = kind === 'music' ? status?.musicReason : status?.h3Reason
  const warning =
    error ||
    (sourceId && !reference
      ? 'This reference is no longer available. Choose another image or clear it.'
      : unavailable
        ? reason || 'Install this model on the host computer first.'
        : music && !caption.trim()
          ? 'Describe the sound or theme first.'
          : music && vocals && !lyrics.trim()
            ? 'Add lyrics for vocals or choose Instrumental.'
            : !value
              ? 'Add a prompt first.'
              : !video && value.length > 4000
                ? 'Shorten the prompt to 4,000 characters.'
                : '')
  const canStart = !pending && status?.[kind] && !!value && !warning && value.length <= 4000
  return (
    <section className={'lcReview' + (video ? ' lcVideoReview' : '')} aria-label="Local request">
      <div className="lcTitle">
        <Icon />
        {name}
        <small>Local GPU</small>
      </div>
      {planned && <div className="lcSource">Prepared in this chat · Edit before rendering</div>}
      {!planned && origin && !music && (
        <div className="lcSource">
          {origin === 'draft'
            ? 'From your saved local draft'
            : origin === 'original'
              ? 'Rebuilt from your original brief'
              : origin === 'script'
                ? 'From the preceding prompt'
                : 'No matching draft in this conversation. Paste or describe your scene below.'}
        </div>
      )}
      {kind === 'image' && (priorStills.length > 0 || sourceId) && (
        <section className="lcReferences" aria-label="Local reference">
          <strong>Use a still from this chat</strong>
          <div>
            <button
              type="button"
              aria-pressed={!sourceId}
              disabled={pending}
              onClick={() => chooseSource(undefined)}
            >
              Text only
            </button>
            {priorStills.map((j, i) => (
              <button
                type="button"
                key={j.id}
                disabled={pending}
                aria-label={'Use image ' + (priorStills.length - i) + ' as reference'}
                aria-pressed={sourceId === j.id}
                onClick={() => chooseSource(j.id)}
              >
                <img src={'/api/local-media/download/' + j.id + '?view=thumb'} alt="" />
              </button>
            ))}
          </div>
          <small>
            {sourceId
              ? 'Only this still guides the edit. It stays on your GPU and replaces installed character references.'
              : 'The local model uses the prompt and any matching installed character references.'}
          </small>
        </section>
      )}
      {video && <CastInfo text={value} seconds={seconds} />}
      {music ? (
        <div className="lcSongEditor">
          {!planned && origin === 'script' && (
            <div className="lcSource">Style and lyrics from your chat · Edit before rendering</div>
          )}
          {origin === 'missing' && (
            <div className="lcSource">
              No complete song found in the latest messages. Add a brief or paste your lyrics below.
            </div>
          )}
          <div className="lcSongMode" role="group" aria-label="Song type">
            <button type="button" disabled={pending} aria-pressed={vocals} onClick={() => sing(true)}>
              Vocals
            </button>
            <button type="button" disabled={pending} aria-pressed={!vocals} onClick={() => sing(false)}>
              Instrumental
            </button>
          </div>
          <label className="lcScript">
            Style and sound
            <textarea
              rows={3}
              aria-label="Style and sound"
              disabled={pending}
              value={caption}
              placeholder="Describe the genre, mood, instruments or idea…"
              onChange={(e) => describe(e.target.value)}
            />
          </label>
          {vocals && (
            <>
              <label className="lcScript">
                Lyrics
                <textarea
                  rows={lyrics ? 7 : 4}
                  aria-label="Song lyrics"
                  disabled={pending}
                  value={lyrics}
                  placeholder="Paste your lyrics here, including any verse and chorus labels."
                  onChange={(e) => editLyrics(e.target.value)}
                />
              </label>
              {!lyrics.trim() && draftSong && (
                <div className="lcWriteLyrics">
                  <button
                    type="button"
                    disabled={pending || !caption.trim() || caption.length > 4000}
                    onClick={() => draftSong(caption)}
                  >
                    Draft lyrics with {writer}
                  </button>
                  <small>
                    Optional · Sends the brief and chat context to Fortytwo using your chat budget. Review the
                    result before rendering.
                  </small>
                </div>
              )}
            </>
          )}
          <small>
            {value.length.toLocaleString()} / 4,000 characters · {vocals ? 'With vocals' : 'No vocals'}
          </small>
        </div>
      ) : editing ? (
        <div className="lcScript">
          <div className="lcTitle">
            <label htmlFor="local-h3-script">{video ? 'Video script' : 'Image prompt'}</label>
            <button
              type="button"
              className="quiet"
              disabled={pending}
              onClick={() => {
                editScript(origin === 'missing' ? '' : undefined)
                setOptions(planned ? { ...planned, raw: true } : { ...options, raw: false })
              }}
            >
              {origin === 'missing' ? 'Clear' : 'Restore draft'}
            </button>
          </div>
          <textarea
            id="local-h3-script"
            autoFocus
            spellCheck={false}
            rows={7}
            readOnly={pending}
            aria-invalid={value.length > 4000}
            value={script}
            onChange={(e) => editScript(e.target.value)}
          />
          <small>Edits apply to this generation only. Closing review keeps your original draft.</small>
        </div>
      ) : video && (planned || (!canRecompile && origin === 'draft')) ? null : (
        <div className="lcPrompt" tabIndex={0} aria-label="Local prompt">
          {source}
        </div>
      )}
      {kind === 'image' && !editing && (
        <button type="button" className="quiet" onClick={() => editScript(source)}>
          Edit prompt
        </button>
      )}
      {video && (
        <H3Direction
          key={editing ? 'custom' : 'preview'}
          options={options}
          onChange={setOptions}
          onUse={editing ? undefined : editScript}
          prompt={source}
          local
          seconds={seconds}
          onSeconds={setSeconds}
          reference
          openPreview={!editing}
          disabled={pending}
        />
      )}
      <small>
        {planned
          ? 'Chat usage applies to the brief. Rendering runs on your GPU without additional provider credits.'
          : 'Only this prompt goes to the local GPU. Your chat history, attachments and project files stay out. No cloud credits are used.'}
      </small>
      <small>
        {kind === 'music'
          ? 'Music 3 can take 15–30 minutes. Keep the PC awake.'
          : 'The first run may take a few minutes while the model loads.'}{' '}
        Results are saved in Local library.
      </small>
      {warning && (
        <small role="alert" className="amber">
          {warning}
        </small>
      )}
      {(unavailable || error) && (
        <div className="lcLinks">
          <button className="quiet" onClick={refresh}>
            <RefreshCw />
            Check again
          </button>
          <button className="quiet" onClick={library}>
            Local library
            <ArrowUpRight />
          </button>
        </div>
      )}
      <button
        className="lcStart"
        aria-label="Generate locally"
        disabled={!canStart}
        onClick={() => {
          if (canStart)
            submit({
              id,
              kind,
              prompt: value,
              ...(reference ? { referenceId: reference.id } : {}),
              ...(video ? { seconds } : {}),
            })
        }}
      >
        {pending || (!status && !error) ? <LoaderCircle /> : <Cpu />}
        {pending ? 'Starting…' : !status && !error ? 'Checking your PC…' : 'Generate locally'}
      </button>
    </section>
  )
}

function LocalProgress({ job, retrying }: { job: LocalJob; retrying: boolean }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, Math.floor((now - job.created) / 1000))
  const percent = job.progress.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/)
  return (
    <div className="lcWorking">
      <div className="lcProgress" role="status">
        <LoaderCircle />
        {retrying ? 'Reconnecting to LaserLab…' : job.progress || job.status}
      </div>
      <progress
        aria-label={job.provider === 'codex' ? 'ChatGPT generation progress' : 'Local generation progress'}
        max={100}
        value={percent ? Math.min(100, Number(percent[1])) : undefined}
      />
      <small>
        {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')} since queued · Check progress or
        stop in Local library
      </small>
    </div>
  )
}

export function LocalTurn({
  initial,
  retryImage,
  library,
  routine,
  prepared,
  onStatus,
}: {
  retryImage?: () => void
  onStatus?: (job: LocalJob) => void
  prepared?: boolean
  initial: LocalChatJob
  library: (id: string) => void
  routine: (job: LocalJob) => void
}) {
  const [job, setJob] = useState<LocalJob>(initial)
  const [stopping, stop] = useState(false)
  const [cancelError, setCancelError] = useState('')
  async function cancelImage() {
    if (stopping) return
    stop(true)
    setCancelError('')
    try {
      const result = await api<LocalJob>('local-media/cancel', { id: initial.id })
      if (result.status !== 'running' && result.status !== 'queued') {
        setJob(result)
        onStatus?.(result)
      }
    } catch {
      stop(false)
      setCancelError('Could not confirm cancellation. Check the library before retrying.')
    }
  }
  const [retrying, retry] = useState(false)
  const [failed, fail] = useState(false)
  const active = job.status === 'queued' || job.status === 'running'
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const signal = controller.signal
    let timer: number | undefined
    let burst: number | undefined
    let running = false
    let queued = false
    async function update() {
      if (running) {
        queued = true
        return
      }
      running = true
      clearTimeout(timer)
      timer = undefined
      let done = false
      try {
        const latest = await api<LocalJob>(
          'local-media/jobs/' + encodeURIComponent(initial.id),
          undefined,
          signal,
        )
        if (signal.aborted) return
        setJob(latest)
        if (latest.status !== 'queued' && latest.status !== 'running') onStatus?.(latest)
        retry(false)
        done = latest.status !== 'queued' && latest.status !== 'running'
      } catch {
        if (signal.aborted) return
        retry(true)
      } finally {
        running = false
      }
      if (signal.aborted || done) return
      if (queued) {
        queued = false
        void update()
        return
      }
      timer = window.setTimeout(update, document.hidden ? 5000 : 1200)
    }
    const off = onLiveUpdate(() => {
      if (burst) return
      burst = window.setTimeout(() => {
        burst = undefined
        void update()
      }, 200)
    })
    void update()
    return () => {
      off()
      controller.abort()
      clearTimeout(timer)
      clearTimeout(burst)
    }
  }, [active, initial.id])
  const { name, Icon } = localModels[job.kind]
  const hosted = job.provider === 'codex'
  // Only the authenticated local download route may supply a preview.
  const path = '/api/local-media/download/' + encodeURIComponent(job.id)
  const url =
    job.status === 'complete' &&
    job.result?.id === job.id &&
    job.result.kind === job.kind &&
    job.result.url === path &&
    job.result.download === path + '?download=1'
      ? path
      : undefined
  return (
    <section className="turn lcTurn" aria-label={(hosted ? 'ChatGPT ' : 'Local ') + job.kind}>
      {!prepared && (
        <div className="userLine">
          <div className="lcMessage">{initial.sourcePrompt ?? job.prompt}</div>
        </div>
      )}
      <div className="lcCard">
        <div className="lcTitle">
          <Icon />
          {hosted ? 'ChatGPT Image' : name}
          {job.kind === 'video' ? ' · ' + (job.seconds ?? 5) + ' s' : ''}
          <small title={hosted ? job.codexModel : undefined}>
            {hosted ? <Cloud /> : <Cpu />}
            {hosted ? 'Hosted' : 'Local'}
          </small>
        </div>
        {job.referenceId && (
          <small className="lcSource">
            {hosted ? 'ChatGPT image edit · 1 reference' : 'Guided by a previous still · Local reference'}
          </small>
        )}
        {active ? (
          <LocalProgress job={job} retrying={retrying} />
        ) : url && !failed ? (
          job.kind === 'image' ? (
            <img alt={hosted ? 'ChatGPT image' : 'Local generation'} src={url} onError={() => fail(true)} />
          ) : job.kind === 'video' ? (
            <LocalVideo src={url} label="Local generation" />
          ) : (
            <audio
              aria-label="Local generation"
              controls
              preload="metadata"
              src={url}
              onError={() => fail(true)}
            />
          )
        ) : (
          <div className="lcProgress" role="status">
            {failed || job.status === 'complete'
              ? 'Preview unavailable. Check Local library.'
              : job.error || job.progress || job.status}
          </div>
        )}
        {active && cancelError && <small role="alert">{cancelError}</small>}
        {url && <LocalInspection job={job} />}
        <div className="lcLinks">
          {hosted && active && (
            <button className="quiet" disabled={stopping} onClick={() => void cancelImage()}>
              {stopping ? 'Stopping…' : 'Stop generation'}
            </button>
          )}
          {hosted && retryImage && (job.status === 'failed' || job.status === 'cancelled') && (
            <button className="quiet" onClick={retryImage}>
              <RefreshCw />
              Review and retry
            </button>
          )}
          <button className="quiet" onClick={() => library(job.id)}>
            Open in library
            <ArrowUpRight />
          </button>
          {!hosted && job.status === 'complete' && (
            <button
              className="quiet"
              title="Open an editable routine with this model and prompt. Files and earlier messages stay out."
              onClick={() => routine(job)}
            >
              <CalendarClock /> Make routine
            </button>
          )}
          {url && (
            <a href={url + '?download=1'} download>
              <Download /> Download
            </a>
          )}
        </div>
      </div>
    </section>
  )
}

function CastInfo({ text, seconds = 5 }: { text: string; seconds?: LocalSeconds }) {
  const refs = text.match(/^[ \t]*<Picture\s+\d+>.*$/gim)
  const cast = localCast(refs?.join('\n') ?? text)
  return (
    <div className="lcCast">
      <span>{seconds} s · 9:16</span>
      {cast.sol && <span>Sol · 5 refs</span>}
      {cast.pip && <span>Pip · 4 refs</span>}
    </div>
  )
}

export function DraftTurn({
  turn,
  disabled,
  review,
}: {
  turn: ChatTurn
  disabled: boolean
  review: () => void
}) {
  const [copied, setCopied] = useState('')
  const draft = turn.localDraft!
  const { Icon, name } = localModels[draft.kind]
  const shots = [...turn.answer.matchAll(/^\[Shot \d+\] ([\d.–]+s)  (.+)$/gm)]
  const [open, setOpen] = useState(false)
  return (
    <section className="turn lcTurn" aria-label="Local prompt draft">
      <div className="userLine">
        <div className="lcMessage">{turn.prompt}</div>
      </div>
      <div className="lcCard lcDraft">
        <div className="lcTitle">
          <Icon />
          {name} {draft.batch ? '· ' + draft.batch.length + ' prompts' : 'draft'}
          <small>
            <Cpu />
            Local
          </small>
        </div>
        {draft.kind === 'video' && <CastInfo text={turn.answer} seconds={draft.seconds} />}
        <strong>{draft.brief}</strong>
        {shots.map(([, time, action]) => (
          <div className="lcBeat" key={time}>
            <span>{time}</span>
            <div>{action}</div>
          </div>
        ))}
        <details
          open={open || (!draft.batch && !shots.length)}
          onToggle={(e) => setOpen(e.currentTarget.open)}
        >
          <summary>{draft.batch ? 'View all prompts' : 'Full prompt'}</summary>
          <pre>{turn.answer}</pre>
        </details>
        <div className="lcLinks">
          <button
            className="quiet"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(turn.answer)
                setCopied('Copied')
              } catch {
                setOpen(true)
                setCopied('Select the prompt to copy')
              }
            }}
          >
            {copied || 'Copy prompt'}
          </button>
          <button className="lcStart" disabled={disabled} onClick={review}>
            Review {draft.batch ? draft.batch.length + ' images' : draft.kind}
            <ArrowUpRight />
          </button>
        </div>
        <small>
          {draft.batch
            ? 'Say “Make them all” to review the set.'
            : 'Draft only · Say “make it” to review before generating.'}
        </small>
      </div>
    </section>
  )
}
