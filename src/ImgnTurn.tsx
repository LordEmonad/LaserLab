import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  CircleAlert,
  Clapperboard,
  Coins,
  Download,
  ExternalLink,
  Film,
  Image,
  Maximize2,
  MessageSquare,
  RotateCw,
  X,
} from 'lucide-react'
import type { ChatTurn } from '../chat'
import './imgnTurn.css'

type Actions = {
  busy: boolean
  onAnimate?: (url: string, video: boolean) => void
}
const labels = { image: 'Image', video: 'Video', text: 'Chat' }
const icons = { image: Image, video: Film, text: MessageSquare }

// Revalidate persisted URLs as well as new results, before any browser request.
function isMediaUrl(raw: string) {
  if (
    typeof raw !== 'string' ||
    raw.length > 8192 ||
    !/^(?:https:\/\/)(?:[a-z0-9-]+\.)*imgnai\.com(?::443)?\//i.test(raw) ||
    /[\s\\]/.test(raw)
  )
    return false
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === 'imgnai.com' || url.hostname.endsWith('.imgnai.com'))
    )
  } catch {
    return false
  }
}
function Pending({ t }: { t: ChatTurn }) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const kind = t.imgn!.kind
  const Icon = icons[kind]
  return (
    <div className="igMaking">
      <div className="igPulse" aria-hidden="true">
        <span />
        <span />
        <Icon />
      </div>
      <strong role="status">{t.status || 'Preparing ' + labels[kind].toLowerCase()}</strong>
      <small>imgnAI · {Math.max(0, Math.floor((now - t.start) / 1000))}s elapsed</small>
      <div className="igProgress" role="progressbar" aria-label="Generation in progress" />
    </div>
  )
}
function Viewer({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="igViewer"
      aria-label="Media viewer"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      {children}
    </dialog>,
    document.body,
  )
}
function Media({
  url,
  video,
  index,
  busy,
  onAnimate,
}: { url: string; video: boolean; index: number } & Actions) {
  const name = (video ? 'video ' : 'image ') + (index + 1)
  const [expanded, expand] = useState(false)
  const [attempt, retry] = useState(0)
  const [failed, fail] = useState(false)
  const [size, measure] = useState('')
  const player = useRef<HTMLVideoElement>(null)
  const viewer = useRef<HTMLVideoElement>(null)
  const open = () => {
    player.current?.pause()
    expand(true)
  }
  const close = () => {
    const current = viewer.current
    if (current && player.current && current.readyState) player.current.currentTime = current.currentTime
    current?.pause()
    expand(false)
  }
  const links = (
    <>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        aria-label={'Open ' + name}
        title="Open original in a new tab"
      >
        <ExternalLink />
        <span>Open</span>
      </a>
      <a
        href={url}
        download
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        aria-label={'Download ' + name}
        title="Download original. If it opens in a tab, use Save As."
      >
        <Download />
        <span>Download</span>
      </a>
    </>
  )
  // The application also sends Referrer-Policy: no-referrer for video and source requests.
  const props = { src: url, referrerPolicy: 'no-referrer' as const, onError: () => fail(true) }
  const content = (modal: boolean) =>
    video ? (
      <video
        {...props}
        ref={modal ? viewer : player}
        controls
        playsInline
        preload="metadata"
        aria-label={'Generated ' + name}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          if (modal && player.current) v.currentTime = player.current.currentTime
          measure(
            v.videoWidth +
              ' × ' +
              v.videoHeight +
              (Number.isFinite(v.duration) ? ' · ' + Number(v.duration.toFixed(1)) + 's' : ''),
          )
        }}
      />
    ) : (
      <img
        {...props}
        alt={'Generated ' + name}
        decoding="async"
        onClick={modal ? undefined : open}
        onLoad={(e) => measure(e.currentTarget.naturalWidth + ' × ' + e.currentTarget.naturalHeight)}
      />
    )
  const issue = (
    <div className="igMissing" role="status">
      <CircleAlert />
      <strong>Preview unavailable</strong>
      <small>The link may have expired. Check your connection or your imgnAI history.</small>
      <button
        type="button"
        onClick={() => {
          fail(false)
          measure('')
          retry((n) => n + 1)
        }}
      >
        <RotateCw />
        Retry preview
      </button>
    </div>
  )
  return (
    <div className="imgnMedia">
      <div className={'igTurnFrame' + (!size && !failed ? ' igMediaLoading' : '')} key={attempt}>
        {failed ? (
          issue
        ) : (
          <>
            {content(false)}
            <button
              type="button"
              className="igExpand"
              aria-label={'Expand ' + name}
              title="View full screen"
              aria-haspopup="dialog"
              onClick={open}
            >
              <span>
                <Maximize2 />
              </span>
            </button>
          </>
        )}
      </div>
      <div className="igMediaTools">
        {onAnimate && (
          <button type="button" className="igRework" disabled={busy} onClick={() => onAnimate(url, video)}>
            <Clapperboard />
            {video ? 'Remix video' : 'Animate'}
          </button>
        )}
        {size && !failed && <small>{size}</small>}
        {links}
      </div>
      {expanded && (
        <Viewer close={close}>
          <div className="igMediaTools">
            <img src="/imgnai-wordmark.png" width="86" alt="imgnAI" />
            <small>{size}</small>
            {links}
            <button type="button" aria-label="Close media viewer" title="Close" onClick={close}>
              <X />
            </button>
          </div>
          {failed ? issue : content(true)}
        </Viewer>
      )}
    </div>
  )
}
export function ImgnTurn({ t, children, busy, onAnimate }: { t: ChatTurn; children: ReactNode } & Actions) {
  const { kind, name, credits, urls = [] } = t.imgn!
  const media = kind === 'text' ? [] : urls.filter(isMediaUrl)
  const charge =
    typeof credits === 'number' && Number.isFinite(credits) && credits >= 0
      ? credits + (credits === 1 ? ' credit' : ' credits')
      : 'Credits unknown'
  return (
    <section className="imgnTurn" aria-label={'imgnAI ' + labels[kind].toLowerCase()}>
      <div className="igTurnHead">
        <img src="/imgnai-mark.png" width="27" height="27" alt="imgnAI" />
        <strong>{name}</strong>
        <span>{labels[kind]}</span>
        {!!t.end && (
          <span className="igCharged">
            <Coins />
            {charge}
          </span>
        )}
      </div>
      {!t.end && !media.length && !t.answer && <Pending t={t} />}
      {media.map((url, index) => (
        <Media
          key={url + index}
          url={url}
          video={kind === 'video'}
          index={index}
          busy={busy}
          onAnimate={onAnimate}
        />
      ))}
      {!!t.end && !t.error && !media.length && kind !== 'text' && (
        <small className="igTurnNote">No supported media link is available. Check your imgnAI history.</small>
      )}
      {children && <div className="igTurnText">{children}</div>}
    </section>
  )
}
