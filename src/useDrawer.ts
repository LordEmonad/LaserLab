import { useLayoutEffect, useRef, useState } from 'react'
import './drawer.css'

type Surface = 'chat' | 'workspace'
const narrow = window.matchMedia('(max-width: 960px)')
const interactive = [
  'input',
  'textarea',
  'select',
  '[contenteditable]',
  '[role=slider]',
  '[role=tablist]',
  'dialog',
  'pre',
  'code',
  'canvas',
  'iframe',
  'video',
  'audio',
  'img',
  '.composer',
  '.attached',
  '.previewPane',
  '.lmStage',
  '.llPlayer',
  '.jumpDown',
  '.chatSheet',
  '.projectMap',
  '.igStage',
  '.imgnTurn',
  '.lcCard',
  '.comparison',
  '.hunkPick',
].join(',')
const focusables = 'button:not(:disabled), a[href], [tabindex="0"], input:not(:disabled)'
const modalOpen = () => !!document.querySelector('dialog[open]')

/** Keep swipe tracking local to the visible screen. Never capture a scroll, pinch or control drag. */
function gestures(root: HTMLElement, drawer: HTMLElement, open: boolean, commit: (open: boolean) => void) {
  let start: { x: number; y: number; time: number; dx: number; tracking: boolean } | undefined
  const reset = () => {
    if (!start) return
    root.removeEventListener('touchmove', drag)
    start = undefined
    delete root.dataset.drawerDrag
    root.style.removeProperty('--drawer-x')
    root.style.removeProperty('--drawer-dim')
  }
  const begin = (e: TouchEvent) => {
    if (start) reset()
    if (
      e.touches.length !== 1 ||
      modalOpen() ||
      (window.visualViewport?.scale ?? 1) > 1.02 ||
      !window.getSelection()?.isCollapsed
    )
      return
    const el = e.target
    if (!(el instanceof Element) || el.closest(interactive)) return
    const { clientX: x, clientY: y } = e.touches[0]
    if (open) {
      if (!drawer.contains(el) && !el.closest('.shadeSide,.dim')) return
    } else {
      // Leave the native screen edge and horizontal scroll surfaces alone.
      if (
        x < 24 ||
        x > 72 ||
        el.closest('button,a,summary,label,[role=button]') ||
        root.querySelector('.previewPane:not(.hiddenPreview)')
      )
        return
      for (let node: Element | null = el; node && node !== root; node = node.parentElement)
        if (
          node.scrollWidth > node.clientWidth + 1 &&
          /^(scroll|auto)$/.test(getComputedStyle(node).overflowX)
        )
          return
    }
    start = { x, y, time: e.timeStamp, dx: 0, tracking: false }
    // Do not put a blocking touchmove listener on unrelated scrolling surfaces.
    root.addEventListener('touchmove', drag, { passive: false })
  }
  const drag = (e: TouchEvent) => {
    if (!start) return
    if (!e.cancelable || e.touches.length !== 1 || modalOpen() || (window.visualViewport?.scale ?? 1) > 1.02)
      return reset()
    const dx = (e.touches[0].clientX - start.x) * (open ? -1 : 1)
    const dy = Math.abs(e.touches[0].clientY - start.y)
    if (!start.tracking) {
      if (Math.max(Math.abs(dx), dy) < 8) return
      if (dx < dy * 1.5 || dx <= 0) return reset()
      start.tracking = true
      root.dataset.drawerDrag = ''
    }
    e.preventDefault()
    const width = drawer.offsetWidth
    start.dx = Math.min(width, Math.max(0, dx))
    const hidden = open ? start.dx : width - start.dx
    root.style.setProperty('--drawer-x', -hidden + 'px')
    root.style.setProperty('--drawer-dim', String(1 - hidden / width))
  }
  const end = (e: TouchEvent) => {
    if (start?.tracking && !e.touches.length && !modalOpen()) {
      if (e.cancelable) e.preventDefault()
      const speed = start.dx / Math.max(1, e.timeStamp - start.time)
      const vertical = Math.abs((e.changedTouches[0]?.clientY ?? start.y) - start.y)
      if (start.dx > vertical && (start.dx >= drawer.offsetWidth * 0.34 || (start.dx >= 42 && speed > 0.55)))
        commit(!open)
    }
    reset()
  }
  root.addEventListener('touchstart', begin, { passive: true })
  root.addEventListener('touchend', end)
  root.addEventListener('touchcancel', reset)
  return () => {
    reset()
    root.removeEventListener('touchstart', begin)
    root.removeEventListener('touchend', end)
    root.removeEventListener('touchcancel', reset)
  }
}
export function useDrawer(surface: Surface, active = true) {
  const id = surface + 'Drawer'
  const [root, rootRef] = useState<HTMLDivElement | null>(null)
  const [mobile, resize] = useState(narrow.matches)
  const [collapsed, collapse] = useState(false)
  const wasCollapsed = useRef(false)
  const [opened, open] = useState(false)
  const sidebar = mobile ? opened : collapsed
  const visible = mobile ? opened : !collapsed
  const toggle = mobile ? open : collapse
  useLayoutEffect(() => {
    const breakpoint = () => {
      open(false)
      resize(narrow.matches)
    }
    narrow.addEventListener('change', breakpoint)
    if (narrow.matches !== mobile) breakpoint()
    return () => narrow.removeEventListener('change', breakpoint)
  }, [mobile])

  useLayoutEffect(() => {
    if (!root || !active) return
    const drawer = root.querySelector<HTMLElement>('#' + id)
    const trigger = root.querySelector<HTMLElement>('[aria-controls="' + id + '"]')
    const main = root.querySelector<HTMLElement>(surface === 'chat' ? '.studioMain' : ':scope > .main')
    if (!drawer || !trigger || !main) return
    const focus = (el: HTMLElement) => el.focus({ preventScroll: true })
    const first = () =>
      drawer.querySelector<HTMLElement>('[data-close-drawer],[aria-label="Hide sidebar"]') ?? drawer
    if (!mobile) {
      if (collapsed) focus(trigger)
      else if (wasCollapsed.current) focus(first())
      wasCollapsed.current = collapsed
      return
    }
    const stop = gestures(root, drawer, opened, open)
    if (!opened) return stop
    main.inert = true
    focus(first())
    const keys = (e: KeyboardEvent) => {
      if (e.defaultPrevented || modalOpen()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        open(false)
      } else if (e.key === 'Tab') {
        const items = Array.from(drawer.querySelectorAll<HTMLElement>(focusables)).filter(
          (el) => !!el.getClientRects().length && el.tabIndex >= 0,
        )
        const target = e.shiftKey ? items.at(-1) : items[0]
        if (
          !drawer.contains(document.activeElement) ||
          document.activeElement === (e.shiftKey ? items[0] : items.at(-1))
        ) {
          e.preventDefault()
          focus(target ?? first())
        }
      }
    }
    document.addEventListener('keydown', keys)
    return () => {
      stop()
      document.removeEventListener('keydown', keys)
      main.inert = false
      if (!modalOpen() && narrow.matches) focus(trigger)
    }
  }, [root, id, active, opened, collapsed, mobile, surface])
  return {
    sidebar,
    toggle,
    rootRef,
    drawerProps: {
      id,
      inert: !visible,
      tabIndex: -1,
      'aria-label': surface === 'chat' ? 'Chat navigation' : 'Workspace navigation',
      role: mobile && opened ? 'dialog' : 'navigation',
      'aria-modal': mobile && opened ? true : undefined,
    },
    triggerProps: { 'aria-controls': id, 'aria-expanded': visible },
  }
}
