import { useEffect, useState } from 'react'

const key = 'laserlab.lastUiUpdate'
const modulePath = (doc: Document) =>
  doc.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src')
const sheet = (doc: Document) => doc.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')

function swapStyles(current: HTMLLinkElement, href: string) {
  return new Promise<void>((done) => {
    const next = current.cloneNode(false) as HTMLLinkElement
    const finish = (success: boolean) => {
      clearTimeout(timer)
      next.onload = next.onerror = null
      if (success) {
        next.media = 'all'
        current.remove()
      } else next.remove()
      done()
    }
    const timer = setTimeout(() => finish(false), 15000)
    next.media = 'not all'
    next.onload = () => finish(true)
    next.onerror = () => finish(false)
    next.href = href
    current.after(next)
  })
}

// CSS is one versioned sheet. Never run a second JS bundle over the mounted app.
export function useUiUpdates(enabled: boolean) {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const running = modulePath(document)
    if (!enabled || !running?.startsWith('/assets/')) return
    let stopped = false,
      pending = false,
      touched = Date.now()
    const touch = () => {
      touched = Date.now()
    }
    const check = async () => {
      if (pending || stopped || document.hidden) return
      pending = true
      try {
        const res = await fetch('/lab', {
          cache: 'no-store',
          redirect: 'error',
          mode: 'same-origin',
          signal: AbortSignal.timeout(9000),
        })
        if (!res.ok || !res.headers.get('content-type')?.startsWith('text/html')) return
        const html = await res.text()
        if (stopped || html.length > 32768) return
        const doc = new DOMParser().parseFromString(html, 'text/html')
        const script = modulePath(doc),
          current = sheet(document),
          href = sheet(doc)?.getAttribute('href')
        if (
          !script ||
          !/^\/assets\/index-[\w-]+\.js$/.test(script) ||
          !current ||
          !href ||
          !/^\/assets\/[\w-]+\.css$/.test(href)
        )
          return
        setAvailable(script !== running)
        if (script === running) {
          sessionStorage.removeItem(key)
          if (current.getAttribute('href') !== href) await swapStyles(current, href)
        } else if (
          !document.hidden &&
          Date.now() - touched >= 15000 &&
          document.querySelector('[data-idle-reload]') &&
          !document.querySelector(
            'dialog[open], [role="dialog"], iframe, textarea:focus, input:focus, [contenteditable]:focus',
          ) &&
          !window.getSelection()?.toString() &&
          sessionStorage.getItem(key) !== script
        ) {
          // A stale proxy response must never create a reload loop.
          sessionStorage.setItem(key, script)
          location.reload()
        }
      } catch {
        // A sleeping laptop or a network switch is normal. Keep the last good UI.
      } finally {
        pending = false
      }
    }
    const activity = ['keydown', 'input', 'pointerdown', 'touchstart', 'wheel', 'scroll']
    for (const event of activity) document.addEventListener(event, touch, { capture: true, passive: true })
    const resumed = () => {
      touch()
      void check()
    }
    document.addEventListener('visibilitychange', resumed)
    window.addEventListener('online', resumed)
    window.addEventListener('pageshow', resumed)
    const interval = setInterval(check, 30000)
    return () => {
      stopped = true
      clearInterval(interval)
      for (const event of activity) document.removeEventListener(event, touch, true)
      document.removeEventListener('visibilitychange', resumed)
      window.removeEventListener('online', resumed)
      window.removeEventListener('pageshow', resumed)
    }
  }, [enabled])
  return enabled && available
}
