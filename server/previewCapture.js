// Served only in a temporary preview. The parent treats every report as untrusted.
;(() => {
  const bridge = document.currentScript
  const parentOrigin = bridge.dataset.parent
  const renderer = bridge.src + '.canvas.js'
  bridge.remove()
  if (window === window.parent || !parentOrigin) return
  const send = (message) => window.parent.postMessage(message, parentOrigin)
  const errors = []
  function announce() {
    send({ type: 'laserlab:errors', errors })
  }
  function report(value) {
    if (errors.length >= 6 || typeof value !== 'string') return
    value = value.slice(0, 1024)
    if (
      /(?:bearer|passw(?:or)?d|authorization|secret|api[-_ ]?key|private key|token|session|cookie|eyJ[\w-]{8,}|sk-[\w-]{10,}|[\w-]{40,})/i.test(
        value,
      )
    )
      value = 'Error details hidden because they may contain credentials.'
    const clean = value
      .replace(/(?:\w+:\/\/|[a-z]:[\\/])\S+/gi, '[location]')
      .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '[id]')
      .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
      .slice(0, 200)
    if (!clean || errors.includes(clean)) return
    errors.push(clean)
    announce()
  }
  window.addEventListener(
    'error',
    (event) => {
      if (event.message) {
        const file = event.filename?.split('?')[0]?.split('/').pop()
        const where = file && /^[\w.-]{1,64}\.(?:[cm]?js|html?)$/i.test(file) ? file + ':' : ''
        report((event.lineno ? where + event.lineno + ' · ' : '') + event.message)
      } else if (event.target instanceof Element) {
        report('Could not load ' + event.target.localName + ' resource.')
      }
    },
    true,
  )
  window.addEventListener('unhandledrejection', (event) => {
    const error = event.reason
    report(typeof error === 'string' ? error : error?.message || 'Unhandled promise rejection.')
  })
  const log = console.error.bind(console)
  console.error = (...args) => {
    log(...args)
    report(
      typeof args[0] === 'string' ? args[0] : args[0] instanceof Error ? args[0].message : 'Console error.',
    )
  }
  announce()

  window.addEventListener('load', announce, { once: true })

  // Load the renderer only after a user explicitly marks a problem.
  let loadRenderer
  function load() {
    if (!loadRenderer)
      loadRenderer = new Promise((resolve, reject) => {
        const tag = document.createElement('script')
        tag.src = renderer
        tag.onload = () => {
          tag.remove()
          resolve(window.html2canvas)
        }
        tag.onerror = reject
        document.head.appendChild(tag)
      })
    return loadRenderer
  }
  function png(canvas) {
    const data = canvas.toDataURL('image/png')
    if (data.length <= 3_000_000 && data.startsWith('data:image/png;base64,')) return data
  }
  // Some WebGL back buffers contain nothing after presentation. A blue
  // marker on a black rectangle would look successful but provide no evidence.
  function hasPixels(canvas, rect, scale) {
    const x = Math.max(0, Math.ceil(rect.left * scale))
    const y = Math.max(0, Math.ceil(rect.top * scale))
    const w = Math.min(canvas.width, Math.floor(rect.right * scale)) - x
    const h = Math.min(canvas.height, Math.floor(rect.bottom * scale)) - y
    if (w <= 0 || h <= 0) return false
    const { data } = canvas.getContext('2d').getImageData(x, y, w, h)
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 3] && (data[i] || data[i + 1] || data[i + 2])) return true
    return false
  }
  const excluded = 'iframe,object,embed,input,textarea,select,[contenteditable],[data-html2canvas-ignore]'
  // A canvas game can replace itself with a pause menu the instant it loses
  // focus. Capture its visible playing surface before focus leaves the iframe.
  // Ordinary pages still inspect the actual element the user points at.
  function playingSurface(width, height) {
    let surface
    let area = 0
    for (const canvas of document.querySelectorAll('canvas')) {
      if (canvas.closest(excluded)) continue
      const r = canvas.getBoundingClientRect()
      const left = Math.max(0, r.left),
        top = Math.max(0, r.top)
      const right = Math.min(width, r.right),
        bottom = Math.min(height, r.bottom)
      if (right <= left || bottom <= top || (right - left) * (bottom - top) <= area) continue
      const x = (left + right) / 2,
        y = (top + bottom) / 2
      if (!document.elementsFromPoint(x, y).includes(canvas)) continue
      area = (right - left) * (bottom - top)
      surface = { canvas, x, y, bounds: [left, top, right, bottom] }
    }
    return surface
  }
  async function capture(width, height, target, x, y) {
    const scale = Math.min(1, 1200 / width, 1200 / height, Math.sqrt(680000 / (width * height)))
    const game = target instanceof HTMLCanvasElement && !target.closest(excluded)
    let frame
    try {
      const render = await load()
      // A transparent game HUD can receive the click instead of the canvas.
      // Clone after the next draw, before a WebGL back buffer can clear.
      if (document.querySelector('canvas')) await new Promise(requestAnimationFrame)
      const rect = game && target.getBoundingClientRect()
      const canvas = await render(document.documentElement, {
        width,
        height,
        x: window.scrollX,
        y: window.scrollY,
        scale,
        logging: false,
        imageTimeout: 2000,
        allowTaint: false,
        ignoreElements: (el) => el.matches(excluded),
        onclone(copy) {
          frame = copy.defaultView?.frameElement
          // Page fades restart in the renderer's private document. A transparent
          // ancestor produces a valid but blank PNG. Walk both trees together
          // so that anonymous wrappers retain the live opacity too.
          let peer = (target?.id && copy.getElementById(target.id)) || copy.elementFromPoint(x, y)
          if (rect) {
            const clone = peer?.getBoundingClientRect()
            // Excluding private fields can shift the game in the clone.
            if (
              peer?.localName !== 'canvas' ||
              ['left', 'top', 'width', 'height'].some((key) => Math.abs(rect[key] - clone[key]) > 1)
            )
              throw Error('Canvas moved during capture.')
          }
          for (let el = target; el; el = el.parentElement) {
            if (el === document.body) peer = copy.body
            if (el === document.documentElement) peer = copy.documentElement
            if (peer?.localName === el.localName)
              peer.style.setProperty('opacity', getComputedStyle(el).opacity, 'important')
            peer = peer?.parentElement
          }
        },
      })
      if (rect && !hasPixels(canvas, rect, scale)) return
      return { image: png(canvas) }
    } catch {
      // Unsupported CSS can prevent DOM rendering. Keep canvas game coordinates
      // relative to the viewport. Wait for a fresh draw after the failed clone.
      if (!game || !target.isConnected) return
      await new Promise(requestAnimationFrame)
      if (document.elementFromPoint(x, y) !== target || target.closest(excluded)) return
      const rect = target.getBoundingClientRect()
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(width * scale)
      canvas.height = Math.floor(height * scale)
      const context = canvas.getContext('2d')
      context.scale(scale, scale)
      context.drawImage(target, rect.left, rect.top, rect.width, rect.height)
      if (!hasPixels(canvas, rect, scale)) return
      return { image: png(canvas), canvasOnly: true }
    } finally {
      // html2canvas only removes its temporary iframe on success.
      if (frame?.classList.contains('html2canvas-container')) frame.remove()
    }
  }
  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || event.origin !== parentOrigin) return
    const data = event.data
    if (data?.type !== 'laserlab:point' || typeof data.id !== 'string' || !/^[\da-f-]{36}$/i.test(data.id))
      return
    if (![data.x, data.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return
    const width = window.innerWidth,
      height = window.innerHeight
    const surface = data.freeze === true && playingSurface(width, height)
    if (data.freeze === true && !surface) {
      send({ type: 'laserlab:capture', id: data.id, errors })
      return
    }
    const x = surface ? surface.x : Math.min(width - 1, Math.floor(width * data.x))
    const y = surface ? surface.y : Math.min(height - 1, Math.floor(height * data.y))
    const target = surface ? surface.canvas : document.elementFromPoint(x, y)
    const selector =
      (target?.localName || 'page').slice(0, 50) +
      (/^[a-zA-Z_][\w-]{0,31}$/.test(target?.id || '') ? '#' + target.id : '')
    let snapshot
    try {
      snapshot = await Promise.race([
        capture(width, height, target, x, y),
        new Promise((resolve) => setTimeout(resolve, 4500)),
      ])
    } catch {
      /* Keep the location when capture is unavailable. */
    }
    send({
      type: 'laserlab:capture',
      id: data.id,
      x,
      y,
      width,
      height,
      selector,
      errors,
      bounds: surface ? surface.bounds : undefined,
      ...snapshot,
    })
  })
})()
