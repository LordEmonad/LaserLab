import { nativeMic, recordingActivity } from './nativeMic'
import { api } from './context'

export function pcm16(samples: Float32Array, rate: number) {
  const ratio = rate / 16000
  const size = Math.min(640000, Math.floor(samples.length / ratio))
  const result = new DataView(new ArrayBuffer(size * 2))
  for (let i = 0; i < size; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.max(start + 1, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += samples[j]
    result.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, sum / (end - start))) * 32767), true)
  }
  let binary = ''
  const bytes = new Uint8Array(result.buffer)
  for (let k = 0; k < bytes.length; k += 16384) binary += String.fromCharCode(...bytes.subarray(k, k + 16384))
  return btoa(binary)
}

export function micError(code: string) {
  if (code === 'NotAllowedError' || code === 'SecurityError')
    return 'Microphone access is blocked. Allow the microphone for this site in your browser’s website settings, then retry.'
  if (code === 'NotFoundError') return 'No microphone detected. Check your input device and try again.'
  if (code === 'NotReadableError' || code === 'AbortError')
    return 'This device couldn’t open its microphone. End any other call or recording, then retry.'
  return 'Couldn’t start the microphone here. Open LaserLab in Edge, Safari or Chrome and allow microphone access.'
}

type Callbacks = {
  listening: () => void
  manual?: () => void
  level: (active: boolean) => void
  meter?: (rms: number) => void
  finishing: () => void
  result: (text: string) => void
  fail: (reason: string) => void
}

export function captureSpeech(context: AudioContext, cb: Callbacks) {
  const abort = new AbortController()
  const samples: Float32Array[] = []
  let source: MediaStreamAudioSourceNode | undefined
  let pipe: ScriptProcessorNode | undefined
  let stream: MediaStream | undefined
  let backup: ReturnType<typeof nativeMic>
  let timer = 0,
    monitor = 0,
    count = 0,
    silentFrames = 0,
    voiced = 0,
    quiet = 0,
    level = false,
    finished = false,
    lastFrame = 0,
    fallback = false,
    probing = false,
    retried = false
  function unplug() {
    clearTimeout(timer)
    clearInterval(monitor)
    if (pipe) pipe.onaudioprocess = null
    pipe?.disconnect()
    source?.disconnect()
    pipe = source = undefined
    stream?.getTracks().forEach((t) => {
      t.onended = null
      t.stop()
    })
    stream = undefined
  }
  function release() {
    finished = true
    abort.abort()
    backup?.discard()
    unplug()
    samples.length = 0
  }
  function fail(message: string) {
    if (abort.signal.aborted) return
    release()
    cb.fail(message)
  }
  // Switching out of playback can briefly leave the phone's audio route
  // unavailable. Retry once, only before capture and only in the foreground.
  // Never retry a permission refusal or restart after receiving speech.
  function interrupted(reason: string) {
    if (finished) return
    if (retried || count || fallback || document.hidden) return fail(reason)
    retried = true
    backup?.discard()
    backup = undefined
    unplug()
    timer = window.setTimeout(() => {
      if (finished) return
      if (document.hidden) return release()
      void listen()
    }, 380)
  }
  function meter(rms: number) {
    cb.meter?.(rms)
    const speaking = rms > 0.009
    if (speaking !== level) {
      level = speaking
      cb.level(level)
    }
    return speaking
  }
  const stalled = () => !lastFrame || performance.now() - lastFrame > 1000
  async function finish(preferRecorder = false) {
    if (finished) return
    finished = true
    const recording =
      backup?.available() && (preferRecorder || stalled() || voiced < 0.14) ? backup.finish() : undefined
    if (!recording) backup?.discard()
    unplug()
    cb.finishing()
    let audio: Float32Array | undefined
    if (recording) {
      timer = window.setTimeout(() => fail('Recording could not be read. Reopen voice and try again.'), 7500)
      audio = await recording
      clearTimeout(timer)
      if (abort.signal.aborted) return
      if (audio && !recordingActivity(audio).speech) audio = undefined
    }
    let rate = 16000
    if (!audio) {
      if (voiced < 0.14)
        return fail('No clear speech recorded. Check the mic or try the private link in Safari.')
      audio = new Float32Array(count)
      rate = context.sampleRate
      let offset = 0
      for (const frame of samples) {
        audio.set(frame, offset)
        offset += frame.length
      }
    }
    samples.length = 0
    const pcm = pcm16(audio, rate)
    timer = window.setTimeout(() => fail('Your PC took too long to transcribe. Try again.'), 35000)
    try {
      const result = await api<{ text: string }>('voice/transcribe', { pcm }, abort.signal)
      clearTimeout(timer)
      if (abort.signal.aborted) return
      if (!result.text.trim()) return fail('No clear speech detected. Try speaking closer to the microphone.')
      cb.result(result.text.trim())
    } catch (e) {
      fail((e as Error).message || 'Couldn’t reach your PC for transcription.')
    }
  }

  function connect(active: MediaStream) {
    source = context.createMediaStreamSource(active)
    pipe = context.createScriptProcessor(2048, 1, 1)
    pipe.onaudioprocess = (e) => {
      if (finished) return
      lastFrame = performance.now()
      const frame = e.inputBuffer.getChannelData(0).slice()
      samples.push(frame)
      count += frame.length
      let energy = 0
      for (const x of frame) energy += x * x
      silentFrames = energy === 0 ? silentFrames + frame.length : 0
      const seconds = frame.length / context.sampleRate
      if (meter(Math.sqrt(energy / frame.length))) {
        voiced += seconds
        quiet = 0
      } else quiet += seconds
      if ((voiced >= 0.18 && quiet >= 1.15) || count / context.sampleRate >= 40) void finish(fallback)
      else if (!fallback && voiced < 0.18 && count / context.sampleRate >= 12) {
        // Some recorders only produce a decodable file once stopped.
        if (silentFrames && backup?.available()) void finish(true)
        else fail('No speech detected. Check the microphone and try again.')
      }
    }
    source.connect(pipe)
    pipe.connect(context.destination)
  }

  async function check() {
    if (finished) return
    if (context.state !== 'running') void context.resume().catch(() => {})
    // A phone can grant the mic yet never deliver a Web Audio frame. Keep
    // collecting the track and look for a pause directly in recorder data.
    // A running clock with zero-filled input is not proof that the mic is
    // silent. Check the original track before giving up on a recorded turn.
    const missing = stalled()
    if (!missing && !fallback && !(silentFrames >= context.sampleRate && voiced < 0.18)) return
    if (!backup?.available()) {
      if (!missing) return
      return fail('The microphone stopped. Check for another active call or open the private link in Safari.')
    }
    if (!fallback && missing) {
      fallback = true
      cb.manual?.()
    }
    if (probing) return
    probing = true
    try {
      const clip = await backup.decode()
      if (finished || !clip) return
      const activity = recordingActivity(clip)
      if (!fallback && activity.speech) {
        fallback = true
        cb.manual?.()
      }
      meter(activity.peak)
      if (activity.complete) void finish(true)
      else if (!activity.speech && clip.length >= 12 * 16000)
        fail('No speech detected. Check the microphone and try again.')
    } finally {
      probing = false
    }
  }

  async function listen() {
    timer = window.setTimeout(
      () => fail('Microphone timed out. Allow access in the browser and tap Start again.'),
      20000,
    )
    try {
      // Request the microphone on the original tap. Never play a silent
      // media element while the OS is switching into capture mode.
      const permission = navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      })
      void context.resume().catch(() => {})
      const active = await permission
      if (finished) {
        active.getTracks().forEach((t) => t.stop())
        return
      }
      stream = active
      const tracks = active.getAudioTracks()
      const ended = () => {
        if (active === stream) interrupted('Microphone disconnected. Tap Start to reconnect.')
      }
      if (!tracks.length || tracks.some((track) => track.readyState === 'ended')) return ended()
      tracks.forEach((track) => (track.onended = ended))
      backup = nativeMic(active)
      try {
        connect(active)
      } catch (e) {
        if (!backup) throw e
      }
      clearTimeout(timer)
      cb.listening()
      timer = window.setTimeout(() => void finish(fallback), 40000)
      monitor = window.setInterval(() => void check(), 1350)
      if (context.state !== 'running') void context.resume().catch(() => {})
    } catch (e) {
      if (finished) return
      const name = (e as DOMException).name
      if (name === 'NotReadableError' || name === 'AbortError') interrupted(micError(name))
      else fail(micError(name))
    }
  }
  void listen()
  return { stop: () => void finish(fallback), release }
}
