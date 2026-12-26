import { useLayoutEffect, type RefObject } from 'react'

// Drag from the sheet heading only. Fields, media, scrollers and nested dialogs
// retain their native gestures. Keep the existing Cancel handler authoritative.
export function useSheetSwipe(ref: RefObject<HTMLDialogElement | null>, locked = false) {
  useLayoutEffect(() => {
    const dialog = ref.current
    const grip = dialog?.querySelector<HTMLElement>('[data-sheet-handle]')
    if (!dialog || !grip || locked) return
    let drag: { pointer: number; x: number; y: number; time: number } | undefined
    let dirty = false
    let leaving = false
    let timer: number | undefined
    const changed = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.matches('textarea,input:not([type=search]),select'))
        dirty = true
    }
    const reset = () => {
      drag = undefined
      delete dialog.dataset.dragging
      dialog.style.removeProperty('--sheet-pull')
    }
    const start = (e: PointerEvent) => {
      if (
        leaving ||
        e.pointerType !== 'touch' ||
        !e.isPrimary ||
        !matchMedia('(max-width:960px)').matches ||
        (window.visualViewport?.scale ?? 1) > 1.02 ||
        !(e.target instanceof Element) ||
        e.target.closest('button,a,input,select,textarea,summary,[contenteditable],[role="button"]')
      )
        return
      drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp }
      grip.setPointerCapture(e.pointerId)
    }
    const move = (e: PointerEvent) => {
      if (!drag || drag.pointer !== e.pointerId) return
      const dy = e.clientY - drag.y
      if (!dialog.dataset.dragging && (dy < -5 || Math.abs(e.clientX - drag.x) > Math.max(10, dy))) {
        reset()
        return
      }
      if (dy < 5 && !dialog.dataset.dragging) return
      dialog.dataset.dragging = 'true'
      dialog.style.setProperty('--sheet-pull', Math.max(0, dy) + 'px')
    }
    const end = (e: PointerEvent) => {
      if (!drag || drag.pointer !== e.pointerId) return
      const dy = e.clientY - drag.y
      const velocity = dy / Math.max(1, e.timeStamp - drag.time)
      if (
        !dialog.dataset.dragging ||
        Math.abs(e.clientX - drag.x) > dy ||
        (window.visualViewport?.scale ?? 1) > 1.02 ||
        (dy < Math.min(108, dialog.offsetHeight * 0.28) && !(dy > 40 && velocity > 0.58))
      ) {
        reset()
        return
      }
      if (dirty && !window.confirm('Close this panel? Unsaved changes inside it may be lost.')) {
        reset()
        return
      }
      drag = undefined
      delete dialog.dataset.dragging
      leaving = true
      dialog.style.setProperty('--sheet-pull', '105%')
      timer = window.setTimeout(
        () => {
          if (dialog.open) dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
          leaving = false
          reset()
        },
        matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160,
      )
    }
    // Keep a committed drag out of native fling detection. Otherwise Chromium
    // may take the next tap as a request to stop scrolling.
    const scrolled = (e: TouchEvent) => {
      if (e.touches.length === 1 && (drag || leaving) && e.cancelable) e.preventDefault()
    }
    // A second finger may land outside the handle. Don't turn a pinch into a dismissal.
    const fingers = (e: TouchEvent) => {
      if (drag && e.touches.length !== 1) reset()
    }
    const cancel = () => {
      if (!leaving) reset()
    }
    dialog.addEventListener('input', changed)
    document.addEventListener('touchstart', fingers, { capture: true, passive: true })
    grip.addEventListener('touchmove', scrolled, { passive: false })
    grip.addEventListener('pointerdown', start)
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', end)
    grip.addEventListener('pointercancel', cancel)
    grip.addEventListener('lostpointercapture', cancel)
    return () => {
      clearTimeout(timer)
      reset()
      dialog.removeEventListener('input', changed)
      document.removeEventListener('touchstart', fingers, true)
      grip.removeEventListener('touchmove', scrolled)
      grip.removeEventListener('pointerdown', start)
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', end)
      grip.removeEventListener('pointercancel', cancel)
      grip.removeEventListener('lostpointercapture', cancel)
    }
  }, [locked, ref])
}
