import { useEffect, useEffectEvent, useRef } from 'react'

// Native media controls live in the browser's shadow DOM. Leave the entire
// player alone so a seek, scrub or volume change never replaces the output.
const interactive = 'button, a, input, select, textarea, audio, video, [role="slider"], [contenteditable]'
const zoomed = () => (window.visualViewport?.scale ?? 1) > 1

export function useViewerSwipe(activeId: string | undefined, step: (delta: number) => void) {
  const stage = useRef<HTMLDivElement>(null)
  const advance = useEffectEvent(step)
  useEffect(() => {
    const area = stage.current
    if (!area || !activeId) return
    let origin: Touch | undefined
    function reset() {
      origin = undefined
    }
    function start(event: TouchEvent) {
      reset()
      if (event.touches.length !== 1 || zoomed() || event.defaultPrevented) return
      if (!(event.target instanceof Element) || event.target.closest(interactive)) return
      const t = event.touches[0]
      // The very edge belongs to browser back and forward gestures.
      if (t.clientX > 18 && t.clientX < window.innerWidth - 18) origin = t
    }
    function drag(event: TouchEvent) {
      if (!origin) return
      const t = event.touches[0]
      if (event.touches.length !== 1 || zoomed() || t.identifier !== origin.identifier) return reset()
      const dx = Math.abs(t.clientX - origin.clientX)
      const dy = Math.abs(t.clientY - origin.clientY)
      if (dy > 10 && dy >= dx) return reset()
      // A native horizontal fling can swallow the next tap. Leave vertical
      // scroll and pinch zoom untouched.
      if (dx > 8 && dx > dy * 1.6 && event.cancelable) event.preventDefault()
    }
    function end(event: TouchEvent) {
      const from = origin
      reset()
      const t = event.changedTouches[0]
      if (!from || !t || t.identifier !== from.identifier || event.touches.length || zoomed()) return
      const dx = t.clientX - from.clientX
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(t.clientY - from.clientY) * 1.6)
        advance(dx < 0 ? 1 : -1)
    }
    area.addEventListener('touchstart', start, { passive: true })
    area.addEventListener('touchmove', drag, { passive: false })
    area.addEventListener('touchcancel', reset)
    area.addEventListener('touchend', end)
    return () => {
      area.removeEventListener('touchstart', start)
      area.removeEventListener('touchmove', drag)
      area.removeEventListener('touchcancel', reset)
      area.removeEventListener('touchend', end)
    }
  }, [activeId])
  return stage
}
