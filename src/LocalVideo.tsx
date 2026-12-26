import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Play, RefreshCw, RotateCcw } from 'lucide-react'
import './localVideo.css'

type Props = { src: string; label: string }
type Status = 'ready' | 'waiting' | 'playing' | 'ended' | 'buffering' | 'error'

export function LocalVideo(props: Props) {
  const [mobile] = useState(
    () => window.matchMedia('(pointer: coarse) and (max-width: 960px), (max-width: 700px)').matches,
  )
  return <Player key={props.src} {...props} mobile={mobile} />
}

function Player({ src, label, mobile }: Props & { mobile: boolean }) {
  const stream = mobile ? src + '?view=phone' : src
  const id = src.split('/').pop()
  const ref = useRef<HTMLVideoElement>(null)
  const [status, setStatus] = useState<Status>('ready')
  const fallback = useRef<AbortController | null>(null)
  const memory = useRef('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      fallback.current?.abort()
      if (memory.current) URL.revokeObjectURL(memory.current)
    },
    [],
  )

  function update(state: Status) {
    clearTimeout(timer.current)
    setStatus(state)
  }

  // Some mobile players cannot open the range stream. Retry short clips once
  // from an authenticated, size-limited copy kept only for this player.
  async function recover() {
    const video = ref.current
    if (!video || fallback.current) return
    if (memory.current || !/^\/api\/local-media\/download\/[a-f0-9-]+$/.test(src)) {
      update('error')
      return
    }
    const resume = !video.paused
    const controller = new AbortController()
    fallback.current = controller
    update('buffering')
    const timeout = window.setTimeout(() => controller.abort(), 20000)
    try {
      const response = await fetch(src + '?view=phone', {
        signal: controller.signal,
        mode: 'same-origin',
        redirect: 'error',
      })
      const size = Number(response.headers.get('content-length'))
      if (
        response.status !== 200 ||
        response.headers.get('content-type') !== 'video/mp4' ||
        !(size > 0 && size <= 32 * 1024 * 1024)
      ) {
        controller.abort()
        throw Error()
      }
      const file = await response.blob()
      if (file.size !== size || controller.signal.aborted) throw Error()
      if (ref.current !== video || (!video.paused && video.readyState >= 3)) return
      const position = video.currentTime
      memory.current = URL.createObjectURL(file)
      video.src = memory.current
      if (position > 0) video.currentTime = position
      update('ready')
      if (resume) start()
    } catch {
      if (ref.current === video && (video.paused || video.readyState < 3)) update('error')
    } finally {
      clearTimeout(timeout)
      fallback.current = null
    }
  }

  function waitForFrames() {
    if (fallback.current && !memory.current) return
    update('waiting')
    timer.current = window.setTimeout(() => void recover(), 8000)
  }

  function start() {
    const video = ref.current
    if (!video) return
    if (status === 'error') {
      if (memory.current) URL.revokeObjectURL(memory.current)
      memory.current = ''
      video.src = stream
      video.load()
    }
    if (video.ended) video.currentTime = 0
    waitForFrames()
    // Keep play() inside the original tap, including when metadata is still loading.
    void video.play().catch((e: DOMException) => {
      if (ref.current !== video || e.name === 'AbortError') return
      if (e.name === 'NotAllowedError') update('ready')
      else void recover()
    })
  }
  const error = status === 'error'
  const ended = status === 'ended'
  const Icon = error ? RefreshCw : ended ? RotateCcw : Play
  return (
    <div className="llPlayer">
      <video
        ref={ref}
        aria-label={label}
        src={stream}
        poster={mobile ? src + '?view=cover' : undefined}
        playsInline
        controls
        preload={mobile ? 'auto' : 'metadata'}
        onPlay={() => {
          waitForFrames()
        }}
        onWaiting={(e) => {
          if (!e.currentTarget.paused) waitForFrames()
        }}
        onPlaying={() => update('playing')}
        onPause={(e) => {
          if (!fallback.current && !e.currentTarget.error && e.currentTarget.paused)
            update(e.currentTarget.ended ? 'ended' : 'ready')
        }}
        onEnded={() => update('ended')}
        onError={() => void recover()}
      />
      {(status === 'ready' || ended || error) && (
        <button
          type="button"
          className="llPlay"
          aria-label={error ? 'Retry video' : ended ? 'Replay video' : 'Play video'}
          onClick={start}
        >
          <span>
            <Icon fill={ended || error ? 'none' : 'currentColor'} />
          </span>
        </button>
      )}
      {status !== 'playing' && (
        <a className="llOpenVideo" href={'/lab?watch=' + id} target="_blank" rel="noopener noreferrer">
          <ExternalLink aria-hidden="true" />
          Open player
        </a>
      )}
      {(status === 'waiting' || status === 'buffering' || error) && (
        <span className="llPlaybackStatus" role="status">
          {error ? 'Couldn’t play here. Try Open player.' : 'Loading video…'}
        </span>
      )}
    </div>
  )
}
