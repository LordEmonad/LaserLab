import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, Play, RefreshCw } from 'lucide-react'
import './watch.css'

type Mode = 'buffer' | 'stream' | 'original'

// A separate, native player, independent of chat, dialog focus and scrolling.
// On a phone, load the complete clip before the first tap. This avoids media
// range requests and preserves the user's gesture for the native play control.
export default function Watch({ id }: { id: string }) {
  const src = '/api/local-media/download/' + id
  const phone = src + '?view=phone'
  const [mode, setMode] = useState<Mode>('buffer')
  const [blob, setBlob] = useState('')
  const [failed, setFailed] = useState(false)
  const [locked, setLocked] = useState(false)
  const [attempt, retry] = useState(0)
  const player = useRef<HTMLVideoElement>(null)
  const [paused, setPaused] = useState(true)
  const [slow, setSlow] = useState(false)
  const video = mode === 'buffer' ? blob : mode === 'stream' ? phone : src
  useEffect(() => {
    if (mode !== 'buffer') return
    let alive = true
    let local = ''
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 20000)
    async function buffer() {
      try {
        const r = await fetch(phone, { mode: 'same-origin', redirect: 'error', signal: controller.signal })
        if (!alive) return
        if (r.status === 401 || r.status === 403) {
          setLocked(true)
          return
        }
        const size = Number(r.headers.get('content-length'))
        if (
          !r.ok ||
          !(size > 0 && size <= 32 * 1024 * 1024) ||
          r.headers.get('content-type') !== 'video/mp4'
        ) {
          controller.abort()
          throw Error()
        }
        const file = await r.blob()
        if (!alive) return
        if (file.size !== size) throw Error()
        local = URL.createObjectURL(file)
        setBlob(local)
      } catch {
        if (alive) setMode('stream')
      } finally {
        clearTimeout(timeout)
      }
    }
    void buffer()
    return () => {
      alive = false
      controller.abort()
      clearTimeout(timeout)
      if (local) URL.revokeObjectURL(local)
    }
  }, [mode, phone, attempt])

  function select(next: Mode) {
    setFailed(false)
    setPaused(true)
    setSlow(false)
    setBlob('')
    setMode(next)
    retry((n) => n + 1)
  }

  return (
    <main className="watchPage">
      <header>
        <a href="/lab">
          <ArrowLeft />
          LaserLab
        </a>
        <span>Local video</span>
      </header>
      <section aria-label="Video player">
        {locked ? (
          <p role="alert">Reconnect to your private workspace and reopen the video.</p>
        ) : failed ? (
          <p role="alert">This browser couldn’t play the video. Try saving the MP4 to your phone.</p>
        ) : video ? (
          <video
            key={mode + attempt}
            ref={player}
            onPlay={() => setPaused(false)}
            onPause={() => setPaused(true)}
            src={video}
            poster={src + '?view=cover'}
            playsInline
            controls
            preload="auto"
            aria-label="Local video"
            onPlaying={() => setSlow(false)}
            onStalled={() => setSlow(true)}
            onError={() => {
              if (mode === 'buffer') select('stream')
              else if (mode === 'stream') select('original')
              else setFailed(true)
            }}
          />
        ) : (
          <p role="status">Loading video from your PC…</p>
        )}
        {paused && video && !locked && !failed && (
          <button
            className="watchPlay"
            type="button"
            aria-label="Play video"
            onClick={() => {
              const el = player.current
              if (el)
                void el.play().catch(() => {
                  if (player.current === el) setSlow(true)
                })
            }}
          >
            <Play fill="currentColor" />
          </button>
        )}
      </section>
      <footer>
        {slow && !failed && <p role="status">If playback stalls, try the other version.</p>}
        {failed || locked ? (
          <button
            onClick={() => {
              setLocked(false)
              select('buffer')
            }}
          >
            <RefreshCw />
            Retry
          </button>
        ) : (
          <button onClick={() => select(mode === 'original' ? 'buffer' : 'original')}>
            <RefreshCw />
            {mode === 'original' ? 'Phone version' : 'Play original'}
          </button>
        )}
        <a download href={phone + '&save=1'}>
          <Download />
          Save MP4
        </a>
      </footer>
    </main>
  )
}
