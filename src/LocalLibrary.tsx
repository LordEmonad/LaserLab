import { useViewerSwipe } from './useViewerSwipe'
import { LocalVideo } from './LocalVideo'
import { LocalInspection } from './LocalInspection'
import { musicPrompt, splitSong } from '../musicBrief'
import { checkLocalPC } from './localStatus'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AudioLines,
  CalendarClock,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Cloud,
  Columns2,
  Copy,
  Share,
  MessageSquare,
  Cpu,
  Download,
  Expand,
  Film,
  Plus,
  ArrowLeft,
  ChevronLeft,
  CheckCircle2,
  Heart,
  LayoutGrid,
  Play,
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Image as ImageIcon,
  ImagePlus,
  LoaderCircle,
  Minimize2,
  PencilLine,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import type { LocalJob, LocalKind, LocalStatus } from '../localMedia'
import { formatH3 } from '../h3Prompt'
import { H3Direction, useH3Direction } from './H3Direction'
import { api, useLab } from './context'
import { onLiveUpdate } from './liveEvents'
import { file, saveArchive, archiveLimit } from './localFiles'
import { LocalCompare } from './LocalCompare'
import { canReference, filesize, isStill, stamp, versions, type Still } from './stillVersions'
import './localLibrary.css'

const modes = {
  image: {
    name: 'Image',
    icon: ImageIcon,
    engine: 'MiniMax H3',
    example: 'Describe a subject, lighting and composition…',
  },
  video: {
    name: 'Video',
    icon: Film,
    engine: 'MiniMax H3',
    example: 'Describe the scene, motion and camera movement…',
  },
  music: {
    name: 'Music',
    icon: AudioLines,
    engine: 'MiniMax Music 3',
    example: 'Describe the sound, instruments and mood…',
  },
}
const kinds: LocalKind[] = ['image', 'video', 'music']
// Every compiled local script starts with the same section heading. Use the
// scene brief to distinguish history rows, while retaining the exact job text.
function brief(job: LocalJob) {
  if (job.kind === 'image')
    return job.imageTitle || /^Scene:\s*(.+)$/im.exec(job.prompt)?.[1]?.trim() || job.prompt
  if (job.kind !== 'video' || !job.prompt.startsWith('subject_definitions:')) return job.prompt
  const summary = /^summary:\s*(?:\[reference generation\]\s*)?([^\r\n]+)/im.exec(job.prompt)
  return summary?.[1]?.trim() || job.prompt
}
const labels = {
  queued: 'Queued',
  running: 'Running',
  failed: 'Failed',
  cancelled: 'Stopped',
  complete: 'Complete',
}
const active = (job: LocalJob) => job.status === 'queued' || job.status === 'running'
const message = (e: unknown) => (e instanceof Error ? e.message : 'Unable to reach the local service.')
const modeReason = (status: LocalStatus, kind: LocalKind) =>
  (kind === 'music' ? status.musicReason : status.h3Reason) || 'This model is not configured on this PC.'
function ShareFile({ job }: { job: LocalJob }) {
  const result = file(job)
  const [loading, setLoading] = useState(false)
  const [hint, report] = useState('')
  const prepared = useRef<File | null>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  if (!result || result.bytes > 32 * 1024 * 1024 || !navigator.share || !navigator.canShare) return null
  const ext = { image: 'png', video: 'mp4', music: 'flac' }[job.kind]
  const name = 'LaserLab-' + job.id.slice(0, 8) + '.' + ext
  const type = result.mime
  if (!navigator.canShare({ files: [new File([' '], name, { type })] })) return null
  const share = async () => {
    if (loading) return
    const controller = new AbortController()
    request.current = controller
    report('')
    setLoading(true)
    try {
      let item = prepared.current
      if (!item) {
        const r = await fetch(result.url, {
          mode: 'same-origin',
          redirect: 'error',
          signal: controller.signal,
        })
        if (!r.ok || Number(r.headers.get('content-length')) !== result.bytes) throw Error()
        const blob = await r.blob()
        if (blob.size !== result.bytes || blob.type !== type) throw Error()
        item = new File([blob], name, { type })
        prepared.current = item
      }
      controller.signal.throwIfAborted()
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        report('Ready. Tap Share again.')
        return
      }
      await navigator.share({ files: [item] })
    } catch (e) {
      if (!controller.signal.aborted && !(e instanceof DOMException && e.name === 'AbortError'))
        report('Use Download to save this file.')
    } finally {
      setLoading(false)
    }
  }
  return (
    <button
      aria-label="Share original"
      title="Share original"
      className="lmIcon lmShare"
      onClick={() => void share()}
      disabled={loading}
    >
      {loading ? <LoaderCircle className="lmSpin" /> : <Share />}
      {hint && <span role="status">{hint}</span>}
    </button>
  )
}
function CopyPrompt({ text }: { text: string }) {
  const [state, set] = useState('')
  useEffect(() => {
    if (!state) return
    const timer = setTimeout(() => set(''), 2100)
    return () => clearTimeout(timer)
  }, [state])
  return (
    <button
      type="button"
      title="Copy prompt"
      aria-label="Copy prompt"
      className="lmIcon"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('Copied')
        } catch {
          set('Select the prompt to copy it.')
        }
      }}
    >
      {state === 'Copied' ? <Check /> : <Copy />}
      {state && <span role="status">{state}</span>}
    </button>
  )
}
function Output({ job }: { job: LocalJob }) {
  const [failed, fail] = useState(false)
  const result = file(job)
  const Icon = modes[job.kind].icon
  if (!result || failed) {
    const recovery =
      job.provider === 'codex'
        ? 'Check your ChatGPT connection in Providers.'
        : 'Try another prompt or check the local runtime.'
    const detail =
      job.status === 'complete'
        ? 'The saved file could not be opened.'
        : job.error || job.progress || (job.status === 'failed' && recovery)
    return (
      <div className="lmState" role="status">
        <CircleAlert />
        <strong>{job.status === 'complete' ? 'File unavailable' : labels[job.status]}</strong>
        {detail && <small>{detail}</small>}
        {failed && (
          <button type="button" onClick={() => fail(false)}>
            <RefreshCw />
            Retry preview
          </button>
        )}
      </div>
    )
  }
  const source = { src: result.url, onError: () => fail(true) }
  if (job.kind === 'image')
    return <img {...source} alt={job.provider === 'codex' ? 'ChatGPT image' : 'Local image'} />
  if (job.kind === 'video') return <LocalVideo src={result.url} label="Local video" />
  return (
    <div className="lmState lmTrack">
      <div className="lmOrbit">
        <Icon />
      </div>
      <strong>{modes[job.kind].engine}</strong>
      <audio {...source} aria-label="Local music" controls preload="metadata" />
    </div>
  )
}
function Progress({ job }: { job: LocalJob }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - job.created) / 1000))
  const progress = job.progress.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/)
  const value = progress ? Math.min(100, Number(progress[1])) : undefined
  const Icon = job.status === 'queued' ? Clock3 : modes[job.kind].icon
  return (
    <div className="lmState lmWorking">
      <div className="lmOrbit">
        <Icon />
      </div>
      <strong role="status">{job.progress || labels[job.status]}</strong>
      <div
        role="progressbar"
        aria-label={job.provider === 'codex' ? 'ChatGPT generation progress' : 'Local generation progress'}
        aria-valuenow={value}
      >
        <i style={{ width: value === undefined ? undefined : value + '%' }} />
      </div>
      <small>
        {Math.floor(seconds / 60)}m {String(seconds % 60).padStart(2, '0')}s since submission ·{' '}
        {job.provider === 'codex' ? 'Hosted by ChatGPT' : 'Runs on this PC'}
      </small>
    </div>
  )
}

type View = 'gallery' | 'preview' | 'create' | 'compare'
type Filter = 'all' | LocalKind | 'favorite' | 'active'
const filters: [Filter, string][] = [
  ['all', 'All'],
  ['image', 'Images'],
  ['video', 'Videos'],
  ['music', 'Music'],
  ['favorite', 'Favorites'],
]
function Thumb({ job }: { job: LocalJob }) {
  const result = file(job)
  const [fallback, fail] = useState(0)
  const Icon = modes[job.kind].icon
  if (result && job.kind !== 'music' && fallback < 2)
    return (
      <img
        alt=""
        loading="lazy"
        decoding="async"
        src={result.url + (fallback === 0 ? '?view=thumb' : job.kind === 'video' ? '?view=cover' : '')}
        onError={() => fail((n) => n + 1)}
      />
    )
  return (
    <span className={'lmPlaceholder lm' + job.kind}>
      {active(job) ? <LoaderCircle className="lmSpin" /> : <Icon />}
      {job.status === 'complete' ? modes[job.kind].name : labels[job.status]}
    </span>
  )
}

function HeartButton({
  job,
  pending,
  save,
}: {
  job: LocalJob
  pending: boolean
  save: (j: LocalJob) => void
}) {
  const label = job.favorite ? 'Remove from favorites' : 'Add to favorites'
  return (
    <button
      className="lmIcon lmHeart"
      aria-label={label}
      title={label}
      aria-pressed={!!job.favorite}
      disabled={pending}
      onClick={() => save(job)}
    >
      <Heart fill={job.favorite ? 'currentColor' : 'none'} />
    </button>
  )
}
export function LocalLibrary({
  jobId,
  onClose,
  onRoutine,
  onChat,
}: {
  jobId?: string
  onClose: () => void
  onRoutine?: (job: LocalJob) => void
  onChat?: (id: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [status, setStatus] = useState<LocalStatus>()
  const { state } = useLab()
  const [seconds, setSeconds] = useState<5 | 10>(state.studio?.values.seconds ?? 5)
  const [jobs, list] = useState<LocalJob[]>()
  const [selected, select] = useState(jobId)
  const [kind, choose] = useState<LocalKind>('image')
  const [options, setOptions] = useH3Direction()
  const [drafts, setDrafts] = useState({ image: '', video: '', music: '' })
  const [query, search] = useState('')
  const [remove, confirm] = useState('')
  const [big, expand] = useState(false)
  const [issue, alert] = useState('')
  const [loadError, warn] = useState('')
  const [runtimeError, caution] = useState('')
  const [revision, reload] = useState(0)
  const [pending, send] = useState('')
  const [checking, check] = useState(true)
  const first = useRef(true)

  const confirmation = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLElement>(null)
  const gallery = useRef<HTMLDivElement>(null)
  const [view, show] = useState<View>(jobId ? 'preview' : 'gallery')
  const [filter, filterBy] = useState<Filter>('all')
  const [oldest, sort] = useState(false)
  const [picking, pick] = useState(false)
  const [picked, mark] = useState<string[]>([])
  const [comparison, setComparison] = useState<{ ids: string[]; fromPreview: boolean }>()
  const [imageSource, setSource] = useState<{ id: string; chatId: string }>()
  const [saving, savingNow] = useState<number | null>(null)
  const exporting = useRef<AbortController | null>(null)
  const job = jobs?.find((j) => j.id === selected)
  const hosted = job?.provider === 'codex'
  const result = job && file(job)
  const available = status?.[kind]
  const waiting = jobs?.filter(active).length ?? 0
  const needle = query.trim().toLowerCase()
  const rows = (jobs ?? []).filter((j) => {
    if (
      filter === 'active'
        ? !active(j)
        : filter === 'favorite'
          ? !j.favorite
          : filter !== 'all' && j.kind !== filter
    )
      return false
    return (
      !needle ||
      [
        j.imageTitle,
        j.prompt,
        j.provider === 'codex' ? 'ChatGPT Image Hosted Codex' : modes[j.kind].engine,
        j.codexModel,
        modes[j.kind].name,
        labels[j.status],
        stamp(j.created),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    )
  })
  if (oldest) rows.reverse()
  const index = rows.findIndex((x) => x.id === selected)
  const usable = rows.filter((j) => file(j))
  const chosen = usable.filter((j) => picked.includes(j.id))
  const pair = versions(chosen)
  const hasOtherStill = view === 'preview' && jobs?.some((j) => j.id !== selected && isStill(j))
  const comparing =
    view === 'compare' && comparison
      ? versions((jobs ?? []).filter((j) => comparison.ids.includes(j.id)))
      : undefined
  const linked =
    job?.referenceId && job.chatId
      ? jobs?.find((j) => j.id === job.referenceId && j.chatId === job.chatId && isStill(j))
      : undefined
  const previous = linked && job ? versions([linked, job]) : undefined
  const requested = kind === 'image' ? imageSource : undefined
  const reference =
    requested &&
    jobs?.find(
      (j) =>
        j.id === requested.id && j.chatId === requested.chatId && j.provider !== 'codex' && canReference(j),
    )
  const bytes = chosen.reduce((sum, j) => sum + j.result!.bytes, 0)
  const allPicked = chosen.length === usable.length && chosen.length > 0
  function exitPicking() {
    exporting.current?.abort()
    pick(false)
    mark([])
    alert('')
  }
  function toggle(id: string) {
    mark((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }
  async function downloadSelection() {
    if (exporting.current || !chosen.length) return
    const controller = new AbortController()
    exporting.current = controller
    savingNow(0)
    alert('')
    try {
      await saveArchive(chosen, controller.signal, savingNow)
      exitPicking()
    } catch (e) {
      if (!controller.signal.aborted) alert(message(e))
    } finally {
      exporting.current = null
      savingNow(null)
    }
  }
  useEffect(() => () => exporting.current?.abort(), [])
  async function favorite(j: LocalJob) {
    if (pending) return
    send('favorite')
    alert('')
    try {
      const next = await api<LocalJob>('local-media/favorite', { id: j.id, favorite: !j.favorite })
      list((prev) => prev?.map((item) => (item.id === j.id ? next : item)))
      if (view === 'preview' && filter === 'favorite' && !next.favorite) browse()
    } catch (e) {
      alert(message(e))
    } finally {
      send('')
    }
  }
  function browse() {
    confirm('')
    expand(false)
    alert('')
    show('gallery')
    requestAnimationFrame(() => {
      const target = Array.from(
        gallery.current?.querySelectorAll<HTMLButtonElement>('.lmOpenTile') ?? [],
      ).find((el) => el.dataset.id === selected)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    })
  }
  function focusJob(id: string) {
    select(id)
    show('preview')
    confirm('')
    expand(false)
    alert('')
    requestAnimationFrame(() => stage.current?.focus({ preventScroll: true }))
  }
  function compare(images: [Still, Still]) {
    setComparison({ ids: images.map((j) => j.id), fromPreview: view === 'preview' })
    if (view === 'gallery') select(images[0].id)
    show('compare')
    expand(false)
    alert('')
    confirm('')
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>('header button')?.focus())
  }
  function chooseSecond(j: LocalJob) {
    pick(true)
    mark([j.id])
    search('')
    filterBy('image')
    browse()
  }
  function move(direction: number) {
    if (index < 0 || rowBusy || rows.length < 2) return
    const next = rows[(index + direction + rows.length) % rows.length]
    select(next.id)
    alert('')
  }
  const rowBusy = !!pending || !!remove
  const paging = view === 'preview' && index >= 0 && rows.length > 1
  const prompt = drafts[kind]
  const source = prompt.trim()
  const video = kind === 'video'
  const swipe = useViewerSwipe(paging && !rowBusy ? selected : undefined, move)
  const reviewed =
    video && source ? formatH3(source, options, { local: true, seconds, reference: true }) : source
  const canStart =
    available &&
    !checking &&
    !pending &&
    !!source &&
    !!reviewed &&
    reviewed.length <= 4000 &&
    waiting < 12 &&
    (!requested || !!reference)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    check(true)
    void checkLocalPC(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        setStatus(next)
        caution('')
        if (first.current) {
          first.current = false
          choose(kinds.find((k) => next[k]) ?? 'image')
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setStatus(undefined)
          caution(message(e))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) check(false)
      })
    return () => controller.abort()
  }, [revision])
  // Poll only while the library is open. A mutation suspends the old read so it
  // cannot restore a deleted file or overwrite a newer job with stale progress.
  useEffect(() => {
    if (pending) return
    const controller = new AbortController()
    let timer: number | undefined
    let burst: number | undefined
    let running = false
    let queued = false
    async function read() {
      if (running) {
        queued = true
        return
      }
      running = true
      clearTimeout(timer)
      timer = undefined
      let interval = 7500
      try {
        const next = await api<LocalJob[]>('local-media/history', undefined, controller.signal)
        if (controller.signal.aborted) return
        list(next)
        mark((ids) => ids.filter((id) => next.some((j) => j.id === id)))
        warn('')
        interval = next.some(active) ? 1350 : 7500
      } catch (e) {
        if (!controller.signal.aborted) warn(message(e))
      } finally {
        running = false
        if (!controller.signal.aborted) {
          if (queued) {
            queued = false
            void read()
          } else timer = window.setTimeout(read, interval)
        }
      }
    }
    const off = onLiveUpdate(() => {
      if (burst) return
      burst = window.setTimeout(() => {
        burst = undefined
        void read()
      }, 200)
    })
    void read()
    return () => {
      off()
      controller.abort()
      clearTimeout(timer)
      clearTimeout(burst)
    }
  }, [pending, revision])
  useEffect(() => {
    if (remove) confirmation.current?.scrollIntoView({ block: 'nearest' })
  }, [remove])
  const change = (k: LocalKind, value: string) => setDrafts((old) => ({ ...old, [k]: value }))
  const editScript = (value: string) => {
    change('video', value)
    requestAnimationFrame(() => {
      editor.current?.focus()
      editor.current?.setSelectionRange(0, 0)
      editor.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  async function run(action: 'start' | 'cancel' | 'delete') {
    if (pending || (!job && action !== 'start')) return
    if (action === 'start' && !canStart) return
    send(action)
    alert('')
    try {
      if (action === 'delete' && job) {
        const id = job.id
        await api('local-media/delete', { id })
        list((old) => old?.filter((j) => j.id !== id))
        window.dispatchEvent(new CustomEvent('local-media-deleted', { detail: id }))
        confirm('')
        select(undefined)
        browse()
      } else {
        const next = await api<LocalJob>(
          'local-media/' + action,
          action === 'start'
            ? {
                id: crypto.randomUUID(),
                kind,
                prompt: reviewed,
                ...(video ? { seconds } : {}),
                ...(reference ? { chatId: reference.chatId, referenceId: reference.id } : {}),
              }
            : { id: job!.id },
        )
        list((old) => [next, ...(old ?? []).filter((j) => j.id !== next.id)])
        if (action === 'start') {
          if (kind === 'image') setSource(undefined)
          change(kind, '')
          if (video && options.raw) setOptions({ ...options, raw: false })
          search('')
          filterBy('all')
        }
        focusJob(next.id)
      }
    } catch (e) {
      alert(message(e))
    } finally {
      send('')
    }
  }
  const refresh = () => {
    alert('')
    reload((n) => n + 1)
  }
  const reuse = (j: LocalJob, withReference = false) => {
    // This editor always submits to a local generator. Hosted edits need fresh approval in chat.
    if (j.provider === 'codex' || (withReference && !canReference(j))) return
    // An outstanding readiness check must not switch an explicit image edit to
    // another available medium.
    first.current = false
    if (j.kind === 'image')
      setSource(withReference && canReference(j) ? { id: j.id, chatId: j.chatId } : undefined)
    if (picking) exitPicking()
    show('create')
    choose(j.kind)
    if (j.kind === 'video') setSeconds(j.seconds ?? 5)
    if (j.kind === 'video') setOptions({ ...options, raw: true })
    change(j.kind, j.prompt)
    expand(false)
    alert('')
    confirm('')
    requestAnimationFrame(() => {
      editor.current?.focus()
      if (withReference) editor.current?.select()
      editor.current?.scrollIntoView({ block: 'center' })
    })
  }

  function revise(job: LocalJob, note: string) {
    if (pending || job.provider === 'codex') return
    const original = job.prompt
    const song = splitSong(original)
    const prompt =
      job.kind === 'music'
        ? musicPrompt(song.caption + ' ' + note, song.lyrics)
        : job.kind === 'video' && /^summary:.+/im.test(original)
          ? original.replace(/^summary:.+/im, (line) => line.trimEnd() + ' ' + note)
          : original + '\n' + note
    if (prompt.length > 4000) {
      alert('This change would exceed 4,000 characters. Shorten the prompt before adding the suggestion.')
      return
    }
    if (
      drafts[job.kind] &&
      drafts[job.kind] !== original &&
      drafts[job.kind] !== prompt &&
      !window.confirm('Replace the unsent draft in this local editor? The saved result will stay unchanged.')
    )
      return
    reuse({ ...job, prompt })
  }
  const openChat = onChat
    ? (id: string) => {
        onClose()
        onChat(id)
      }
    : undefined
  const ResultIcon = hosted ? Cloud : job ? modes[job.kind].icon : ImageIcon
  const isGallery = view === 'gallery'
  const backToPreview = view === 'compare' && comparison?.fromPreview && job
  const leaveView = () => (backToPreview ? focusJob(backToPreview.id) : browse())
  const back = () => {
    if (remove) confirm('')
    else if (big) expand(false)
    else if (!isGallery) leaveView()
    else if (picking) exitPicking()
    else onClose()
  }
  return createPortal(
    <dialog
      ref={dialog}
      aria-label="Local library"
      className={'lmLibrary' + (big ? ' lmExpanded' : '')}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        back()
      }}
      onKeyDown={(e) => {
        if (
          !paging ||
          e.altKey ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.defaultPrevented ||
          e.target instanceof HTMLVideoElement ||
          e.target instanceof HTMLAudioElement
        )
          return
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          move(e.key === 'ArrowRight' ? 1 : -1)
        }
      }}
    >
      <header>
        {isGallery ? (
          <span className="lmMark">
            <LayoutGrid />
          </span>
        ) : (
          <button
            type="button"
            className="lmIcon"
            aria-label={backToPreview ? 'Back to preview' : 'Back to gallery'}
            onClick={leaveView}
          >
            <ArrowLeft />
          </button>
        )}
        <h2>
          {isGallery ? (
            'Local library'
          ) : view === 'create' ? (
            'Create locally'
          ) : view === 'compare' ? (
            'Compare'
          ) : index < 0 ? (
            'Preview'
          ) : (
            <span aria-live="polite" aria-atomic="true" className="lmPosition">
              {index + 1} <span>of</span> {rows.length}
            </span>
          )}
        </h2>
        {isGallery && (
          <small className="lmCount">
            {jobs
              ? jobs.length + ' item' + (jobs.length === 1 ? '' : 's') + ' stored on this PC'
              : 'Loading…'}
          </small>
        )}
        {isGallery && !picking && (
          <>
            <button
              className="lmIcon lmRefresh"
              title="Refresh local library"
              aria-label="Refresh local library"
              disabled={checking || !!pending}
              onClick={refresh}
            >
              <RefreshCw className={checking ? 'lmSpin' : ''} />
            </button>
            <button
              className="lmPrimary"
              disabled={!!pending}
              onClick={() => {
                show('create')
                alert('')
              }}
            >
              <Plus />
              Create
            </button>
          </>
        )}
        {view === 'preview' && job && result && <HeartButton job={job} pending={!!pending} save={favorite} />}
        {((view === 'preview' && result) || comparing) && (
          <button
            type="button"
            aria-label={big ? 'Exit expanded view' : 'Expand output'}
            title={big ? 'Exit expanded view' : 'Expand output'}
            className="lmIcon"
            onClick={() => expand(!big)}
          >
            {big ? <Minimize2 /> : <Expand />}
          </button>
        )}
        <button type="button" className="lmIcon" aria-label="Close local library" onClick={onClose}>
          <X />
        </button>
      </header>
      {(issue || loadError || runtimeError) && (
        <div className="lmWarning" role="alert">
          <CircleAlert />
          {issue || loadError || runtimeError}
          <button type="button" disabled={!!pending} onClick={refresh}>
            Refresh
          </button>
        </div>
      )}

      <section className="lmGallery" hidden={!isGallery} aria-label="Gallery">
        <div className="lmToolbar">
          <nav aria-label="Media filters">
            {[
              ...filters,
              ...(waiting || filter === 'active'
                ? [['active', 'Queue · ' + waiting] as [Filter, string]]
                : []),
            ].map(([key, label]) => (
              <button
                key={key}
                disabled={saving !== null}
                aria-pressed={filter === key}
                aria-label={label}
                title={label}
                onClick={() => {
                  filterBy(key)
                  mark([])
                  alert('')
                  gallery.current?.scrollTo(0, 0)
                }}
              >
                {key === 'favorite' ? (
                  <>
                    <Heart />
                    <span>Favorites</span>
                  </>
                ) : (
                  label
                )}
              </button>
            ))}
          </nav>
          <div className="lmToolsBar">
            <label className="lmSearch">
              <Search />
              <input
                type="search"
                placeholder="Search"
                aria-label="Search local history"
                value={query}
                disabled={saving !== null}
                onChange={(e) => {
                  search(e.target.value)
                  mark([])
                  gallery.current?.scrollTo(0, 0)
                }}
              />
            </label>
            <button
              className="lmIcon"
              disabled={saving !== null}
              onClick={() => sort(!oldest)}
              aria-label={oldest ? 'Sort newest first' : 'Sort oldest first'}
              title={oldest ? 'Sort newest first' : 'Sort oldest first'}
            >
              {oldest ? <ArrowUpWideNarrow /> : <ArrowDownWideNarrow />}
            </button>
            <button
              className="lmSelect"
              aria-pressed={picking}
              disabled={!picking && !usable.length}
              onClick={() => (picking ? exitPicking() : pick(true))}
            >
              {picking ? <X /> : <CheckCircle2 />}
              {picking ? 'Cancel' : 'Select'}
            </button>
          </div>
        </div>
        <div className="lmScroll" ref={gallery}>
          {!rows.length ? (
            <div className="lmState lmEmpty">
              <div className="lmOrbit">
                {!jobs ? (
                  <LoaderCircle className="lmSpin" />
                ) : needle ? (
                  <Search />
                ) : filter === 'favorite' ? (
                  <Heart />
                ) : (
                  <ImageIcon />
                )}
              </div>
              <strong>
                {!jobs
                  ? loadError
                    ? 'Library unavailable'
                    : 'Opening library…'
                  : !jobs.length
                    ? 'Your first creation starts here'
                    : needle
                      ? 'No matching prompts'
                      : filter === 'favorite'
                        ? 'No favorites yet'
                        : filter === 'active'
                          ? 'The queue is empty'
                          : 'No ' + filter + ' yet'}
              </strong>
              {jobs && (needle || filter !== 'all') && (
                <button
                  onClick={() => {
                    search('')
                    filterBy('all')
                    mark([])
                  }}
                >
                  Show all media
                </button>
              )}
              {jobs && !jobs.length && !needle && filter === 'all' && (
                <button className="lmPrimary" onClick={() => show('create')}>
                  <Plus />
                  Create on this PC
                </button>
              )}
            </div>
          ) : (
            <div className="lmHistory" aria-label="Local history">
              {rows.map((j) => {
                const summary = brief(j).slice(0, 120)
                const title = (j.provider === 'codex' ? 'Hosted by ChatGPT · ' : '') + summary
                const checked = picked.includes(j.id)
                const ready = !!file(j)
                return (
                  <article className="lmTile" key={j.id} data-picked={picking && checked}>
                    <button
                      type="button"
                      className="lmOpenTile"
                      data-id={j.id}
                      title={title}
                      aria-label={
                        (picking ? 'Select ' : 'Open ') +
                        modes[j.kind].name +
                        ' · ' +
                        title +
                        ' · ' +
                        labels[j.status]
                      }
                      aria-pressed={picking ? checked : undefined}
                      disabled={picking && (!ready || saving !== null)}
                      onClick={() => (picking ? toggle(j.id) : focusJob(j.id))}
                    >
                      <Thumb job={j} />
                      {j.provider === 'codex' && <span className="lmDuration">ChatGPT</span>}
                      {picking && ready && <span className="lmPick">{checked && <Check />}</span>}
                      {ready && j.kind === 'video' && (
                        <span className="lmDuration">
                          <Play fill="currentColor" />
                          {j.seconds ?? 5}s
                        </span>
                      )}
                      <span className={'lmCaption' + (j.kind === 'music' || !ready ? ' lmVisible' : '')}>
                        <span>{summary}</span>
                        <small>{stamp(j.created)}</small>
                      </span>
                    </button>
                    {!picking && ready && <HeartButton job={j} pending={!!pending} save={favorite} />}
                  </article>
                )
              })}
            </div>
          )}
        </div>
        {picking && (
          <div className="lmBulk" data-compare={!!pair}>
            <button
              disabled={!usable.length || saving !== null}
              onClick={() => mark(allPicked ? [] : usable.map((x) => x.id))}
            >
              {allPicked ? 'Clear' : 'Select all'}
            </button>
            <small role="status">
              {chosen.length} selected{bytes ? ' · ' + filesize(bytes) : ''}
              {bytes > archiveLimit ? ' · Max 96 MiB' : ''}
              {chosen.length < 2 && chosen.every(isStill) && usable.filter(isStill).length >= 2 && (
                <span>{chosen.length ? 'Pick one more image to compare' : 'Pick two images to compare'}</span>
              )}
            </small>
            {pair && (
              <button disabled={saving !== null} className="lvCompareButton" onClick={() => compare(pair)}>
                <Columns2 />
                Compare
              </button>
            )}
            <button
              className="lmPrimary"
              disabled={saving !== null || !chosen.length || bytes > archiveLimit}
              onClick={() => void downloadSelection()}
            >
              {saving !== null ? (
                <>
                  <LoaderCircle className="lmSpin" />
                  {saving}/{chosen.length}
                </>
              ) : (
                <>
                  <Download />
                  Download ZIP
                </>
              )}
            </button>
          </div>
        )}
      </section>
      {view === 'compare' &&
        (comparing ? (
          <LocalCompare pair={comparing} reuse={reuse} openChat={openChat} />
        ) : (
          <div className="lmState lmEmpty" role="alert">
            <strong>One of these images is no longer available.</strong>
            <button onClick={browse}>Return to library</button>
          </div>
        ))}
      {view === 'create' && (
        <div className="lmCreateWrap">
          {' '}
          <section className={'lmCreate' + (video ? ' lmVideoDraft' : '')} aria-label="Create locally">
            <div className="lmRow">
              <Cpu />
              <strong>On this PC</strong>
            </div>
            <div className="lmModes" role="group" aria-label="Local mode">
              {kinds.map((k) => {
                const Mode = modes[k].icon
                return (
                  <button
                    type="button"
                    key={k}
                    aria-pressed={kind === k}
                    disabled={pending === 'start'}
                    onClick={() => {
                      choose(k)
                      alert('')
                    }}
                  >
                    <Mode />
                    {modes[k].name}
                  </button>
                )
              })}
            </div>
            <div className="lmDraftFields">
              <div className="lmRow lmModel">
                <span>{modes[kind].engine}</span>
                <small className={available && !checking ? 'lmReady' : ''}>
                  {checking ? 'Checking…' : available ? 'Ready' : status ? 'Setup needed' : 'Unavailable'}
                </small>
              </div>
              {requested && (
                <div className="lvReference" role="group" aria-label="Local reference">
                  {reference && <Thumb job={reference} />}
                  <div>
                    <strong>{reference?.imageTitle || 'Local reference'}</strong>
                    {reference ? (
                      <small>
                        Only this still guides H3 on your PC. The revision stays in its original chat.
                      </small>
                    ) : (
                      <small role="alert">
                        This still is unavailable. Remove it or choose another reference.
                      </small>
                    )}
                  </div>
                  <button
                    disabled={!!pending}
                    className="lmIcon"
                    aria-label="Remove reference"
                    title="Remove reference"
                    onClick={() => setSource(undefined)}
                  >
                    <X />
                  </button>
                </div>
              )}
              <label className="lmPrompt">
                <textarea
                  aria-label="Local prompt"
                  ref={editor}
                  value={prompt}
                  onChange={(e) => {
                    change(kind, e.target.value)
                    if (video && options.raw && !e.target.value) setOptions({ ...options, raw: false })
                  }}
                  placeholder={reference ? 'Describe what to change and what to keep…' : modes[kind].example}
                  maxLength={video ? undefined : 4000}
                  aria-invalid={reviewed.length > 4000}
                  readOnly={pending === 'start'}
                  rows={video ? 3 : 4}
                />
                <small>{video ? 'Compiled · ' + reviewed.length : prompt.length} / 4,000</small>
              </label>
              {video && (
                <H3Direction
                  options={options}
                  onChange={setOptions}
                  onUse={editScript}
                  prompt={source}
                  local
                  seconds={seconds}
                  onSeconds={setSeconds}
                  reference
                  disabled={!!pending}
                />
              )}
              {status && !available && !checking && (
                <div className="lmSetup">
                  <CircleAlert />
                  <small>{modeReason(status, kind)}</small>
                </div>
              )}
              {kind === 'music' && (
                <small>
                  For vocals, add a new line starting with “Lyrics:” and your own words. First renders may
                  take several minutes.
                </small>
              )}
            </div>
            <button
              type="button"
              className="lmGenerate"
              disabled={!canStart}
              onClick={() => void run('start')}
            >
              {pending === 'start' ? <LoaderCircle className="lmSpin" /> : <Sparkles />}Generate locally
            </button>
            <small>
              {waiting >= 12
                ? 'Queue full. Wait for a job to finish.'
                : waiting
                  ? waiting + ' active or queued. New jobs run in order.'
                  : 'No API credits. Jobs keep running when you close the library.'}
            </small>
          </section>
        </div>
      )}
      {view === 'preview' && (
        <section
          ref={stage}
          tabIndex={-1}
          className="lmOutput"
          aria-label={hosted ? 'ChatGPT output' : 'Local output'}
        >
          <div className="lmCanvas">
            <div ref={swipe} className={'lmStage' + (result ? ' lmFull' : '')}>
              {job ? (
                active(job) ? (
                  <Progress key={job.id} job={job} />
                ) : (
                  <Output key={job.id} job={job} />
                )
              ) : (
                <div className="lmState">
                  <strong>{!jobs ? 'Opening library…' : 'Item unavailable'}</strong>
                  <button onClick={browse}>Back to gallery</button>
                </div>
              )}
            </div>
            {paging && (
              <>
                <button
                  className="lmPrev lmIcon"
                  aria-label="Previous item"
                  disabled={rowBusy}
                  onClick={() => move(-1)}
                >
                  <ChevronLeft />
                </button>
                <button
                  className="lmNext lmIcon"
                  aria-label="Next item"
                  disabled={rowBusy}
                  onClick={() => move(1)}
                >
                  <ChevronRight />
                </button>
              </>
            )}
          </div>
          {job && (
            <div key={job.id} className="lmInfo">
              <div className="lmRow lmTitle">
                <ResultIcon />
                <div>
                  <strong>
                    {job.imageTitle ||
                      (hosted
                        ? 'ChatGPT Image'
                        : job.kind === 'music'
                          ? 'Music 3'
                          : 'H3 ' + modes[job.kind].name)}
                    {job.kind === 'video' ? ' · ' + (job.seconds ?? 5) + ' s' : ''}
                  </strong>
                  {hosted && <small>Hosted by ChatGPT{job.codexModel ? ' · ' + job.codexModel : ''}</small>}
                  <small>
                    {stamp(job.created)}
                    {result ? ' · ' + filesize(result.bytes) : ' · ' + labels[job.status]}
                  </small>
                </div>
                {result && <ShareFile key={job.id} job={job} />}
                {result && (
                  <a className="btn lmPrimary" href={result.download} download>
                    <Download />
                    Download
                  </a>
                )}
                {active(job) && (
                  <button type="button" disabled={!!pending} onClick={() => void run('cancel')}>
                    <Square />
                    Stop
                  </button>
                )}
              </div>
              {result && (
                <LocalInspection
                  job={job}
                  edit={hosted || rowBusy ? undefined : (note) => revise(job, note)}
                />
              )}
              <div className="lmActions">
                {isStill(job) && ((!hosted && canReference(job)) || hasOtherStill) && (
                  <div className="lvActions">
                    {hasOtherStill && (
                      <button
                        type="button"
                        disabled={rowBusy}
                        onClick={() => (previous ? compare(previous) : chooseSecond(job))}
                      >
                        <Columns2 />
                        {previous ? 'Compare with source' : 'Compare'}
                      </button>
                    )}
                    {!hosted && canReference(job) && (
                      <button type="button" disabled={rowBusy} onClick={() => reuse(job, true)}>
                        <ImagePlus />
                        Use as reference
                      </button>
                    )}
                  </div>
                )}
                <div className="lmRow lmTools">
                  {hosted ? (
                    job.chatId &&
                    openChat && (
                      <button type="button" disabled={!!pending} onClick={() => openChat(job.chatId!)}>
                        <MessageSquare />
                        Open original chat
                      </button>
                    )
                  ) : (
                    <button type="button" disabled={!!pending} onClick={() => reuse(job)}>
                      <PencilLine />
                      Reuse prompt
                    </button>
                  )}
                  {!hosted && result && onRoutine && (
                    <button
                      type="button"
                      disabled={!!pending}
                      onClick={() => {
                        onClose()
                        onRoutine(job)
                      }}
                    >
                      <CalendarClock />
                      Make routine
                    </button>
                  )}

                  {!active(job) && (
                    <button
                      type="button"
                      className="lmIcon"
                      aria-label="Delete"
                      title="Delete"
                      disabled={!!pending}
                      onClick={() => confirm(remove === job.id ? '' : job.id)}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
                {remove === job.id && (
                  <div className="lmConfirm" ref={confirmation}>
                    <small>
                      Delete this job{result ? ' and its file' : ''} from this PC? This cannot be undone.
                    </small>
                    <div className="lmRow">
                      <button type="button" onClick={() => confirm('')}>
                        Cancel
                      </button>
                      <button type="button" disabled={!!pending} onClick={() => void run('delete')}>
                        Delete permanently
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div className="lmPromptInfo">
                <details open={matchMedia('(min-width:781px)').matches}>
                  <summary>
                    Prompt <ChevronRight />
                  </summary>
                  <p tabIndex={0}>{job.prompt}</p>
                </details>
                <CopyPrompt text={job.prompt} />
                {!hosted && job.chatId && openChat && (
                  <button
                    className="lmIcon lmSourceChat"
                    title="Open original chat"
                    aria-label="Open original chat"
                    onClick={() => openChat(job.chatId!)}
                  >
                    <MessageSquare />
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </dialog>,
    document.body,
  )
}
