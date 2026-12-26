// The iOS keyboard can pan and shrink the visual viewport while the layout
// viewport stays unchanged. Keep the chat pinned to the visible surface.
const viewport = window.visualViewport
if (location.pathname === '/lab' && viewport) {
  const narrow = matchMedia('(max-width: 960px)')
  const root = document.documentElement
  let scheduled = false
  const update = () => {
    scheduled = false
    if (!narrow.matches || viewport.scale > 1.02) {
      root.style.removeProperty('--ll-top')
      root.style.removeProperty('--ll-height')
      return
    }
    root.style.setProperty('--ll-top', Math.max(0, Math.round(viewport.offsetTop)) + 'px')
    root.style.setProperty('--ll-height', Math.floor(viewport.height) + 'px')
  }
  const sync = () => {
    if (!scheduled) requestAnimationFrame(update)
    scheduled = true
  }
  viewport.addEventListener('resize', sync)
  viewport.addEventListener('scroll', sync)
  narrow.addEventListener('change', sync)
  window.addEventListener('pageshow', sync)
  update()
}
export {}
