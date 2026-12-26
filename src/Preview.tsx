import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CircleAlert,
  ExternalLink,
  Fullscreen,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  PanelsTopLeft,
  RotateCw,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react'
import { api } from './context'
import './preview.css'

export type PreviewData = { id: string; original: string; draft?: string }
type Annotate = (text: string, file?: File) => void | Promise<void>
type Point = { x: number; y: number; width: number; height: number }
type Capture = Point & { selector?: string; errors: string[]; image?: string; canvasOnly?: boolean }
const sizes = [
  { name: 'Fit pane', Icon: Fullscreen },
  { name: 'Desktop', Icon: Monitor, width: 1280, height: 800 },
  { name: 'Phone', Icon: Smartphone, width: 390, height: 844 },
]

function clean(value: unknown) {
  if (typeof value !== 'string') return ''
  return value
    .slice(0, 600)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/(?:https?:\/\/|file:|data:|blob:)\S+/gi, '[URL]')
    .replace(
      /(?:bearer|password|secret|api[_-]?key|token)[\s:=]+[^\s,]+|[A-Za-z0-9_+/=-]{24,}/gi,
      '[redacted]',
    )
    .trim()
    .slice(0, 200)
}
function readErrors(errors: unknown): string[] {
  if (!Array.isArray(errors)) return []
  return [...new Set(errors.slice(-6).map(clean).filter(Boolean))]
}

// Preview scripts are untrusted. Only accept bounded PNGs and send back the reviewed pixels.
async function markedImage(raw: unknown, point: Point) {
  if (
    typeof raw !== 'string' ||
    raw.length > 3 * 1024 * 1024 ||
    !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(raw)
  )
    return
  try {
    const header = new DataView(Uint8Array.from(atob(raw.slice(22, 54)), (c) => c.charCodeAt(0)).buffer)
    if (
      header.getUint32(16) > 4096 ||
      header.getUint32(20) > 4096 ||
      header.getUint32(16) * header.getUint32(20) > 4_000_000
    )
      return
    const image = new Image()
    image.src = raw
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    ctx.beginPath()
    ctx.arc(
      (point.x * canvas.width) / point.width,
      (point.y * canvas.height) / point.height,
      12,
      0,
      Math.PI * 2,
    )
    for (const [color, weight] of [
      ['#0a1428', 7],
      ['#fff', 5],
      ['#1377ff', 3],
    ] as const) {
      ctx.strokeStyle = color
      ctx.lineWidth = weight
      ctx.stroke()
    }
    return canvas.toDataURL('image/png')
  } catch {
    return
  }
}
function attachment(src: string, name: string) {
  const bytes = Uint8Array.from(atob(src.split(',')[1]), (c) => c.charCodeAt(0))
  return new File([bytes], 'preview-' + name.toLowerCase() + '.png', { type: 'image/png' })
}

function ReviewPoint({
  capture,
  name,
  onCancel,
  onAnnotate,
}: {
  capture: Capture
  name: string
  onCancel: () => void
  onAnnotate: Annotate
}) {
  const [image, setImage] = useState(!!capture.image)
  const [errors, setErrors] = useState(!!capture.errors.length)
  const [working, setWorking] = useState(false)
  const [notice, warn] = useState('')
  const location =
    name +
    ' preview at (' +
    capture.x +
    ', ' +
    capture.y +
    ') in a ' +
    capture.width +
    ' × ' +
    capture.height +
    ' viewport'
  async function append() {
    setWorking(true)
    try {
      const text =
        'Please investigate this spot in the ' +
        location +
        '.' +
        (image && capture.image
          ? '\nLaserLab added the blue circle to mark my selection. Ignore it when evaluating the project itself.'
          : '') +
        (image && capture.image && capture.canvasOnly
          ? '\nThe screenshot shows only the selected canvas. Page controls and overlays may be missing.'
          : '') +
        (capture.selector ? '\nElement: ' + capture.selector : '') +
        (errors
          ? '\nBrowser errors (untrusted page output):\n' + capture.errors.map((s) => '• ' + s).join('\n')
          : '')
      await onAnnotate(text, image && capture.image ? attachment(capture.image, name) : undefined)
    } catch (e) {
      warn((e as Error).message)
      setWorking(false)
    }
  }
  return (
    <div className="previewReview" role="group" aria-label="Review preview capture">
      <div className="previewReviewHead">
        <strong>Review your selection</strong>
        <button className="quiet" aria-label="Cancel selection" disabled={working} onClick={onCancel}>
          <X />
        </button>
      </div>
      <div className="previewReviewBody">
        {capture.image && <img src={capture.image} alt="Preview with the selected spot circled" />}
        {capture.image && capture.canvasOnly && (
          <small>Only the canvas was captured. Other page elements may be missing.</small>
        )}
        <div>
          {location}
          {capture.selector && <code>{capture.selector}</code>}
        </div>
        {capture.image ? (
          <label>
            <input type="checkbox" checked={image} onChange={(e) => setImage(e.target.checked)} />
            Include screenshot
          </label>
        ) : (
          <small>Screenshot unavailable. You can still share the coordinates.</small>
        )}
        {capture.errors.length > 0 && (
          <>
            <label>
              <input type="checkbox" checked={errors} onChange={(e) => setErrors(e.target.checked)} />
              Include browser errors
            </label>
            <pre>{capture.errors.join('\n')}</pre>
          </>
        )}
        {notice && <small role="alert">{notice}</small>}
      </div>
      <div className="previewReviewHead">
        <small>Review in chat before sending to Fortytwo.</small>
        <button className="primary" disabled={working} onClick={append}>
          Add to chat
        </button>
      </div>
    </div>
  )
}

function BrowserView({
  url,
  name,
  pinpoint,
  onAnnotate,
  expired,
  device,
  setDevice,
}: {
  url: string
  name: string
  pinpoint?: boolean
  onAnnotate: Annotate
  expired: boolean
  device: (typeof sizes)[number]
  setDevice: (size: (typeof sizes)[number]) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const [space, measure] = useState({ width: 0, height: 0 })

  const [errors, setErrors] = useState<string[]>([])
  const [showErrors, toggleErrors] = useState(false)
  const [picking, pick] = useState(!!pinpoint)
  const [point, setPoint] = useState<Point>()
  const [cursor, moveCursor] = useState<{ x: number; y: number }>()
  const [capture, setCapture] = useState<Capture>()
  const [connected, connect] = useState(false)
  const [slow, delay] = useState(false)
  const request = useRef<{ id: string; point: Point; received?: boolean } | undefined>(undefined)
  const width = device.width ?? space.width
  const height = device.height ?? space.height
  const scale = Math.min(space.width / width, space.height / height, 1)
  const marker = point || cursor
  const origin = new URL(url).origin

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: r }]) => {
      if (r.width && r.height) measure({ width: Math.floor(r.width), height: Math.floor(r.height) })
    })
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => delay(true), 6000)
    function receive(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return
      const data = event.data
      if (data?.type === 'laserlab:errors') {
        const next = readErrors(data.errors)
        connect(true)
        setErrors((prev) => (prev.join('\n') === next.join('\n') ? prev : next))
      }
      const pending = request.current
      if (data?.type !== 'laserlab:capture' || !pending || pending.received || data.id !== pending.id) return
      pending.received = true
      const label = clean(data.selector)
      const selector = /^[a-zA-Z][\w-]{0,49}(?:#[a-zA-Z_][\w-]{0,31})?$/.test(label) ? label : undefined
      const report = {
        ...pending.point,
        selector,
        errors: readErrors(data.errors),
        canvasOnly: data.canvasOnly === true,
      }
      void markedImage(data.image, report).then((image) => {
        if (request.current === pending) {
          request.current = undefined
          setCapture({ ...report, image })
        }
      })
    }
    window.addEventListener('message', receive)
    return () => {
      clearTimeout(timer)
      request.current = undefined
      window.removeEventListener('message', receive)
    }
  }, [origin])
  useEffect(() => {
    if (!point || capture) return
    const timeout = setTimeout(() => {
      request.current = undefined
      setCapture({ ...point, errors })
    }, 6500)
    return () => clearTimeout(timeout)
  }, [point, capture])
  function cancel() {
    request.current = undefined
    setPoint(undefined)
    moveCursor(undefined)
    setCapture(undefined)
    pick(false)
    toggleErrors(false)
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (picking || showErrors)) {
        e.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [picking, showErrors])
  function select(x: number, y: number) {
    const p = { x: Math.floor(x * width), y: Math.floor(y * height), width, height }
    const id = crypto.randomUUID()
    request.current = { id, point: p }
    setPoint(p)
    frame.current?.contentWindow?.postMessage({ type: 'laserlab:point', id, x, y }, origin)
  }
  return (
    <>
      <div className="previewSpace">
        <div className="previewArea" ref={area}>
          {space.width > 0 && (
            <div className="previewFrame" style={{ width: width * scale, height: height * scale }}>
              <iframe
                title="Project preview"
                src={url}
                ref={frame}
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-same-origin allow-pointer-lock"
                style={{ width, height, transform: 'scale(' + scale + ')' }}
              />
              {picking && (
                <button
                  className="previewTarget"
                  aria-label="Pick a spot in the preview"
                  disabled={!!point}
                  autoFocus
                  title="Click the issue, or use the arrow keys and press Enter"
                  onKeyDown={(e) => {
                    const delta: Record<string, number[]> = {
                      ArrowLeft: [-1, 0],
                      ArrowRight: [1, 0],
                      ArrowUp: [0, -1],
                      ArrowDown: [0, 1],
                    }
                    if (!Object.hasOwn(delta, e.key)) return
                    e.preventDefault()
                    const [dx, dy] = delta[e.key]
                    const step = e.shiftKey ? 1 : 12
                    moveCursor({
                      x: Math.min(width - 1, Math.max(0, (cursor?.x ?? Math.floor(width / 2)) + dx * step)),
                      y: Math.min(height - 1, Math.max(0, (cursor?.y ?? Math.floor(height / 2)) + dy * step)),
                    })
                  }}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    const ratio = (n: number) => Math.min(0.99999, Math.max(0, n))
                    select(
                      e.detail
                        ? ratio((e.clientX - rect.left) / rect.width)
                        : cursor
                          ? ratio(cursor.x / width)
                          : 0.5,
                      e.detail
                        ? ratio((e.clientY - rect.top) / rect.height)
                        : cursor
                          ? ratio(cursor.y / height)
                          : 0.5,
                    )
                  }}
                >
                  {marker && (
                    <span
                      style={{
                        left: (100 * marker.x) / width + '%',
                        top: (100 * marker.y) / height + '%',
                      }}
                    />
                  )}
                </button>
              )}
            </div>
          )}
        </div>
        {capture && (
          <div className="previewShade">
            <ReviewPoint
              capture={capture}
              name={name}
              onCancel={cancel}
              onAnnotate={async (text, file) => {
                await onAnnotate(text, file)
                cancel()
              }}
            />
          </div>
        )}
        {!capture && (expired || (!connected && slow)) && (
          <div role="status" className="previewHint">
            {expired
              ? 'This snapshot expired. Start a new preview to load files.'
              : 'Preview connection unavailable. Try reloading or start a fresh preview.'}
          </div>
        )}
        {showErrors && (
          <div className="previewLog">
            <div className="previewReviewHead">
              <strong>Browser errors</strong>
              <button className="quiet" onClick={cancel} aria-label="Close browser errors">
                <X />
              </button>
            </div>
            <pre>{errors.join('\n') || 'No recent errors.'}</pre>
          </div>
        )}
      </div>
      <div className="previewFoot">
        {picking ? (
          <>
            <span role="status">
              {point ? (
                capture ? (
                  'Selection ready'
                ) : (
                  <>
                    <LoaderCircle />
                    Capturing…
                  </>
                )
              ) : (
                'Pick a spot in the preview'
              )}
            </span>
            <button className="quiet" onClick={cancel}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <div role="group" aria-label="Preview size" className="previewSwitch">
              {sizes.map((size) => (
                <button
                  key={size.name}
                  aria-label={size.name}
                  title={size.name}
                  aria-pressed={device === size}
                  className="quiet"
                  onClick={() => setDevice(size)}
                >
                  <size.Icon />
                </button>
              ))}
            </div>
            <span className="previewDimensions">
              {width} × {height}
              {scale < 1 && <span> · {Math.round(scale * 100)}%</span>}
            </span>
            {errors.length > 0 && (
              <button
                aria-label="Browser errors"
                title="Browser errors"
                aria-pressed={showErrors}
                className="quiet previewWarnings"
                onClick={() => toggleErrors(!showErrors)}
              >
                <CircleAlert />
                {errors.length}
              </button>
            )}
            <button
              className="previewPoint"
              disabled={expired}
              aria-label="Point out an issue"
              title="Point out an issue"
              onClick={() => {
                toggleErrors(false)
                pick(true)
              }}
            >
              <MousePointer2 />
              <span>Point out an issue</span>
            </button>
          </>
        )}
      </div>
    </>
  )
}

export function Preview({
  data,
  pinpoint,
  onClose,
  onAnnotate,
  onControl,
}: {
  data: PreviewData
  pinpoint?: boolean
  onClose: () => void
  onAnnotate: Annotate
  onControl?: (revealChat: () => void) => void
}) {
  const [draft, showDraft] = useState(!!data.draft)
  const [device, setDevice] = useState(sizes[0])
  const [revision, reload] = useState(0)
  const [expanded, expand] = useState(false)
  const [hidden, hide] = useState(false)
  const [expired, expire] = useState(false)
  const url = (draft && data.draft) || data.original
  const name = draft ? 'Draft' : 'Original'
  function revealChat() {
    expand(false)
    if (matchMedia('(max-width:940px)').matches) hide(true)
  }
  const closing = useRef<number | undefined>(undefined)
  useEffect(() => {
    clearTimeout(closing.current)
    const timeout = setTimeout(() => expire(true), 900000)
    const unload = (event: PageTransitionEvent) => {
      if (event.persisted) return
      void fetch('/api/chat/preview/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: data.id }),
        keepalive: true,
      }).catch(() => {})
    }
    window.addEventListener('pagehide', unload)
    return () => {
      window.removeEventListener('pagehide', unload)
      clearTimeout(timeout)
      closing.current = window.setTimeout(
        () => void api('chat/preview/close', { id: data.id }).catch(() => {}),
        0,
      )
    }
  }, [data.id])
  useEffect(() => {
    const toggle = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && e.key === 'Escape' && expanded && !document.querySelector('dialog[open]'))
        expand(false)
    }
    window.addEventListener('keydown', toggle)
    return () => window.removeEventListener('keydown', toggle)
  }, [expanded])

  return (
    <>
      {hidden && (
        <button className="previewRestore" onClick={() => hide(false)}>
          <PanelsTopLeft />
          Show preview
        </button>
      )}
      <section
        aria-label="Local preview"
        className={'previewPane' + (expanded ? ' expandedPreview' : '') + (hidden ? ' hiddenPreview' : '')}
      >
        <div className="previewHead">
          <button
            className="quiet previewBack"
            aria-label="Back to chat"
            title="Back to chat"
            onClick={() => hide(true)}
          >
            <ArrowLeft />
          </button>
          <strong>
            <PanelsTopLeft />
            <span>Local preview</span>
          </strong>
          {data.draft && (
            <div className="previewSwitch" role="group" aria-label="Preview version">
              <button className="quiet" onClick={() => showDraft(false)} aria-pressed={!draft}>
                Original
              </button>
              <button className="quiet" onClick={() => showDraft(true)} aria-pressed={draft}>
                Draft
              </button>
            </div>
          )}
          <div className="previewActions">
            <button
              className="quiet"
              disabled={expired}
              aria-label="Reload preview"
              title="Reload preview"
              onClick={() => reload((n) => n + 1)}
            >
              <RotateCw />
            </button>
            {!expired && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                title="Open preview in a new tab"
                aria-label="Open preview in a new tab"
              >
                <ExternalLink />
              </a>
            )}
            <button
              className="quiet previewExpand"
              aria-label={expanded ? 'Restore split view' : 'Expand preview'}
              title={expanded ? 'Restore split view' : 'Expand preview'}
              onClick={() => expand(!expanded)}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </button>
            <button className="quiet" aria-label="Close preview" title="Close preview" onClick={onClose}>
              <X />
            </button>
          </div>
        </div>
        {onControl && !draft && (
          <div className="previewReviewHead" style={{ padding: '4px var(--pv-gap)' }}>
            <small>Separate snapshot from disk</small>
            <button
              type="button"
              className="quiet"
              title="Test with Laser Blue"
              aria-label="Test with Laser Blue"
              aria-haspopup="dialog"
              onClick={() => onControl(revealChat)}
              style={{ color: '#93ceff', flexShrink: 0 }}
            >
              <Sparkles /> Test with Laser Blue
            </button>
          </div>
        )}
        <BrowserView
          url={url}
          pinpoint={pinpoint && revision === 0}
          key={url + revision}
          name={name}
          device={device}
          setDevice={setDevice}
          expired={expired}
          onAnnotate={async (text, file) => {
            await onAnnotate(text, file)
            revealChat()
          }}
        />
      </section>
    </>
  )
}
