// Reuse the element unlocked by a speaker test or manual replay. Mic startup
// must not play media while the phone is activating its recording track.
function silence() {
  const bytes = new ArrayBuffer(44 + 1600)
  const view = new DataView(bytes)
  const tag = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, bytes.byteLength - 8, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, bytes.byteLength - 44, true)
  return new Blob([bytes], { type: 'audio/wav' })
}
// A previous recording can leave a phone in call mode. Restore its original
// routing before another recording opens, including on cancellation.
function mediaRoute() {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
    if (session) {
      const original = session.type
      session.type = 'playback'
      return () => {
        try {
          if (session.type === 'playback') session.type = original
        } catch {}
      }
    }
  } catch {}
}

export class ReplyAudio {
  private restore?: () => void
  constructor(public alternate = false) {}
  private player = new Audio()
  private url = ''
  private active?: AbortController
  private release() {
    const player = this.player
    player.onended = player.ontimeupdate = player.onerror = null
    player.pause()
    if (player.hasAttribute('src')) {
      player.removeAttribute('src')
      player.load()
    }
    if (this.url) {
      URL.revokeObjectURL(this.url)
      this.url = ''
    }
  }
  prime() {
    this.stop()
    this.player.setAttribute('playsinline', '')
    this.player.src = this.url = URL.createObjectURL(silence())
    void this.player.play().catch(() => {})
  }
  stop() {
    this.active?.abort()
    this.active = undefined
    this.restore?.()
    this.restore = undefined
    this.release()
  }
  async play(
    text: string,
    started: () => void,
    voice?: string,
    context?: AudioContext | null,
    sample?: { clip: Blob; url: string },
  ) {
    const controller = (this.active = new AbortController())
    const { signal } = controller
    try {
      // Test samples are already on the device. Keep play() on the tap's
      // call stack so the actual clip gets the user gesture.
      let clip = sample?.clip
      if (!clip) {
        const r = await fetch('/api/voice/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice }),
          signal,
        })
        if (!r.ok || !r.headers.get('content-type')?.startsWith('audio/wav'))
          throw Error('PC voice unavailable')
        clip = await r.blob()
      }
      signal.throwIfAborted()
      if (clip.size <= 44) throw Error('Empty reply audio')
      this.release()
      this.restore = mediaRoute()
      // Retry the same bytes through the other player only if the first
      // never advanced. Never replay a phrase the listener has already heard.
      const order = context ? (this.alternate ? [context, null] : [null, context]) : [null]
      let began = false
      for (const output of order) {
        try {
          await this.playClip(clip, output, signal, sample?.url, () => {
            began = true
            started()
          })
          return
        } catch (e) {
          if (signal.aborted || began || output === order.at(-1)) throw e
          this.release()
        }
      }
    } finally {
      if (this.active === controller) {
        this.active = undefined
        this.restore?.()
        this.restore = undefined
        this.release()
      }
    }
  }
  private playClip(
    clip: Blob,
    context: AudioContext | null,
    signal: AbortSignal,
    sampleURL: string | undefined,
    started: () => void,
  ) {
    const player = this.player
    return new Promise<void>((resolve, reject) => {
      let finished = false,
        playing = false,
        previous = 0,
        advanced = performance.now()
      let source: AudioBufferSourceNode | undefined
      const cancel = () => end(signal.reason)
      // Some phone interruptions suspend playback without raising an error or
      // firing ended. A stalled clip must never reopen the microphone.
      const check = window.setInterval(() => {
        const time = context ? (source ? context.currentTime : 0) : player.currentTime
        if (time > previous) {
          advanced = performance.now()
          previous = time
          start()
        } else if (performance.now() - advanced >= 4000) end(Error('Player stalled'))
      }, 100)
      function end(error?: unknown) {
        if (finished) return
        finished = true
        clearInterval(check)
        signal.removeEventListener('abort', cancel)
        if (source) {
          source.onended = null
          source.disconnect()
          try {
            source.stop()
          } catch {}
        }
        if (error) reject(error)
        else resolve()
      }
      function start() {
        if (finished || playing || signal.aborted) return
        playing = true
        started()
      }
      signal.addEventListener('abort', cancel, { once: true })
      if (context) {
        // resume() can hang indefinitely after an iOS audio interruption.
        // Guard both it and decode against late resolution after a retry.
        const resume = context.state === 'running' ? Promise.resolve() : context.resume()
        void Promise.all([resume, clip.arrayBuffer().then((bytes) => context.decodeAudioData(bytes))])
          .then(([, buffer]) => {
            if (finished) return
            source = context.createBufferSource()
            source.buffer = buffer
            source.connect(context.destination)
            const before = (previous = context.currentTime)
            source.onended = () => {
              if (context.currentTime <= before) return end(Error('No audio played'))
              start()
              end()
            }
            source.start()
          })
          .catch(end)
        return
      }
      player.onerror = () => end(Error('Cannot play reply audio'))
      player.ontimeupdate = () => {
        if (player.currentTime > 0 && !player.paused) start()
      }
      player.onended = () => {
        if (player.currentTime <= 0) return end(Error('No audio played'))
        start()
        end()
      }
      player.setAttribute('playsinline', '')
      // WebKit can reject blob: playback even for supported codecs. Only
      // prepackaged introductions have a URL. Private replies stay in memory.
      player.src = sampleURL ?? (this.url = URL.createObjectURL(clip))
      void player.play().catch(end)
    })
  }
}
