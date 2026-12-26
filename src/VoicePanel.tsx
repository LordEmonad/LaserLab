import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AudioLines, Mic, MicOff, PhoneOff, Square, Check, CornerDownLeft, ChevronDown } from 'lucide-react'
import type { ChatTurn } from '../chat'
import { recognition, transcript, failure, spokenText, nextPhrase } from './voice'
import { api } from './context'
import { captureSpeech, micError } from './pcMicrophone'
import { ReplyAudio } from './replyAudio'
import './voice.css'

// A clean checkout has no bundled audio. Only these optional introductions
// may be included. Other files in the folder are never imported.
const samples = import.meta.glob<string>('./voiceSamples/{af_heart,am_michael,bf_emma}.mp3', {
  eager: true,
  query: '?url',
  import: 'default',
})

type Phase =
  'ready' | 'starting' | 'listening' | 'finishing' | 'review' | 'sending' | 'waiting' | 'speaking' | 'paused'
type VoiceProps = {
  model: string
  project?: string
  last?: ChatTurn
  blocked: string
  onInsert: (text: string) => boolean
  // A chat turn can be spoken. An empty id means Chat opened a tool instead.
  send: (text: string) => Promise<string>
  stop: (turn: string) => Promise<void>
  close: () => void
}
const languages = [
  'en-US',
  'en-GB',
  'es-ES',
  'es-MX',
  'fr-FR',
  'de-DE',
  'it-IT',
  'pt-BR',
  'nl-NL',
  'hi-IN',
  'ja-JP',
  'ko-KR',
  'zh-CN',
  'ar-SA',
]
const neuralVoices = {
  af_heart: 'Heart · American English',
  am_michael: 'Michael · American English',
  bf_emma: 'Emma · British English',
}
const voiceChoice = 'laserlab.replyVoice'
const playerChoice = 'laserlab.replyPlayer'
function storedPlayer() {
  try {
    return localStorage.getItem(playerChoice) === 'web-audio'
  } catch {
    return false
  }
}
function storedVoice() {
  try {
    const saved = localStorage.getItem(voiceChoice)
    if (saved === 'pc' || (saved && Object.hasOwn(neuralVoices, saved))) return saved
  } catch {}
  return 'auto'
}
const langName = new Intl.DisplayNames([navigator.language], { type: 'language' })
const phases: Record<Phase, string> = {
  ready: 'Ready when you are',
  starting: 'Opening microphone…',
  listening: 'Listening',
  finishing: 'Finishing…',
  review: 'Review your words',
  sending: 'Sending…',
  waiting: 'Waiting for a reply',
  speaking: 'Speaking',
  paused: 'Microphone off',
}
export function VoicePanel(props: VoiceProps) {
  const [mode, setMode] = useState<'dictate' | 'live'>('dictate')
  const [phase, transition] = useState<Phase>('ready')
  const [words, show] = useState('')
  const [error, warn] = useState('')
  const [lang, choose] = useState(navigator.language || 'en-US')
  const [selected, pick] = useState<string>(storedVoice)
  const [neural, setNeural] = useState(false)
  function chooseOutput(id: string) {
    pick(id)
    setTested(false)
    warn('')
    try {
      if (id === 'pc' || Object.hasOwn(neuralVoices, id)) localStorage.setItem(voiceChoice, id)
      else localStorage.removeItem(voiceChoice)
    } catch {}
  }
  const [hostVoice, setHostVoice] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  const [alternate, setAlternate] = useState(storedPlayer)
  const [preview, setPreview] = useState<{ id: string; clip?: Blob }>()
  const [preparing, setPreparing] = useState(false)
  const [loadingVoice, setLoadingVoice] = useState(false)
  useEffect(() => {
    if (!preparing) {
      setLoadingVoice(false)
      return
    }
    const timer = window.setTimeout(() => setLoadingVoice(true), 3500)
    return () => clearTimeout(timer)
  }, [preparing])
  const [manual, manualInput] = useState(false)
  const player = useRef<ReplyAudio | null>(null)
  const speaker = () => player.current ?? (player.current = new ReplyAudio(alternate))
  const [voices, options] = useState<SpeechSynthesisVoice[]>([])
  const [turn, watch] = useState('')
  const [listening, sound] = useState(false)
  const synth = window.speechSynthesis
  const deviceSpeech = !!synth && !!window.SpeechSynthesisUtterance
  const pcSpeech = hostVoice && /^en([_-]|$)/i.test(lang)
  const canSpeak = deviceSpeech || pcSpeech
  const preferred = Object.hasOwn(neuralVoices, selected)
  const automatic = selected === 'auto' || preferred
  const usePC =
    pcSpeech &&
    (selected === 'pc' || !deviceSpeech || (automatic && (neural || navigator.maxTouchPoints > 0)))
  const neuralID = usePC && neural && selected !== 'pc' ? (preferred ? selected : 'af_heart') : undefined
  const output = usePC ? (neuralID ?? 'pc') : automatic || selected === 'pc' ? '' : selected
  const live = mode === 'live'
  const sampleName = neuralID ? neuralVoices[neuralID as keyof typeof neuralVoices].split(' ·')[0] : ''
  const sampleURL = neuralID ? samples['./voiceSamples/' + neuralID + '.mp3'] : undefined
  const loadingSample = live && sampleURL && preview?.id !== neuralID
  useEffect(() => {
    if (!live || !neuralID || !sampleURL) return
    const controller = new AbortController()
    let cancelled = false
    const timer = window.setTimeout(() => controller.abort(), 5000)
    void fetch(sampleURL, { signal: controller.signal })
      .then(async (r) => {
        const clip = await r.blob()
        if (!r.ok || !clip.type.startsWith('audio/') || clip.size < 1000) throw Error('Invalid sample')
        if (!cancelled) setPreview({ id: neuralID, clip })
      })
      .catch(() => {
        if (!cancelled) setPreview({ id: neuralID })
      })
      .finally(() => clearTimeout(timer))
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [live, neuralID, sampleURL])
  const [host, setHost] = useState<boolean>()
  const [recognizer, setRecognizer] = useState<'pc' | 'browser'>(() =>
    !recognition() || navigator.maxTouchPoints > 0 ? 'pc' : 'browser',
  )
  const audio = useRef<AudioContext | null>(null)
  const canRecord = !!navigator.mediaDevices?.getUserMedia && !!window.AudioContext && window.isSecureContext
  const englishInput = canRecord && /^en([_-]|$)/i.test(lang)
  // On touch devices the preferred recognizer is local. A slow status
  // response must never start browser speech while showing Whisper later.
  const checkingPC = englishInput && recognizer === 'pc' && host === undefined
  const canUsePC = !!host && englishInput
  const local = canUsePC && (recognizer === 'pc' || !recognition())
  function warmVoice(transcription = false) {
    // No transcript is involved. A failed warm-up must never block capture.
    const neural = live && !!neuralID
    if (transcription || neural)
      void api('voice/warm', {
        transcription: transcription || undefined,
        neural: neural || undefined,
      }).catch(() => {})
  }
  const canHear = local || (!!recognition() && window.isSecureContext)
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      setHost(false)
    }, 5000)
    void api<{ english: boolean; playback?: boolean; neural?: boolean }>(
      'voice/status',
      undefined,
      controller.signal,
    )
      .then((s) => {
        if (!controller.signal.aborted) {
          setHost(s.english === true)
          setHostVoice(s.playback === true)
          setNeural(s.neural === true)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setHost(false)
      })
      .finally(() => clearTimeout(timer))
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [canRecord])
  function closeAudio() {
    const ctx = audio.current
    audio.current = null
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {})
  }
  // Arm Web Audio on the initiating tap, before waiting for the recognizer
  // or network. The local microphone path resumes this same context itself.
  function armPlayback() {
    // A device voice can fail after the tap has expired. Unlock its PC
    // fallback here too, without playing anything over the microphone.
    if (!pcSpeech || !window.AudioContext) return
    try {
      if (!audio.current || audio.current.state === 'closed') audio.current = new AudioContext()
      void audio.current.resume().catch(() => {})
    } catch {}
  }
  const open = phase === 'starting' || phase === 'listening' || phase === 'finishing'
  const inCall = live && phase !== 'ready' && phase !== 'review'
  const message = props.last?.id === turn ? props.last : undefined
  const canStart = !checkingPC && canHear && (!live || (!props.blocked && canSpeak))
  const current = useRef(props)
  const session = useRef({
    id: 0,
    stop: () => {},
    release: () => {},
    next: 0,
    playing: false,
    preparingVoice: undefined as string | undefined,
    spoken: false,
    cut: false,
    replay: false,
    reading: undefined as SpeechSynthesisUtterance | undefined,
  })
  const state = session.current
  const pulse = useRef<HTMLDivElement>(null)
  const [seconds, elapsed] = useState(0)
  useEffect(() => {
    if (phase !== 'listening' || !local) {
      elapsed(0)
      pulse.current?.style.removeProperty('--mic')
      return
    }
    const start = performance.now()
    const tick = window.setInterval(
      () => elapsed(Math.min(40, Math.floor((performance.now() - start) / 1000))),
      500,
    )
    return () => clearInterval(tick)
  }, [phase, local])
  const caption = useRef<HTMLDivElement>(null)
  const textBox = useRef<HTMLTextAreaElement>(null)
  const latest = useRef({ start, pump, phase, words })
  useLayoutEffect(() => {
    current.current = props
    latest.current = { start, pump, phase, words }
  })
  useEffect(() => {
    if (!synth) return
    const refresh = () => options(synth.getVoices())
    refresh()
    synth.addEventListener?.('voiceschanged', refresh)
    return () => synth.removeEventListener?.('voiceschanged', refresh)
  }, [synth])
  function shutdown(keepAudio = false) {
    if (!keepAudio) closeAudio()
    state.id++
    state.release()
    state.release = () => {}
    clearTimeout(state.next)
    player.current?.stop()
    state.playing = false
    state.preparingVoice = undefined
    state.replay = false
    setPreparing(false)
    setTesting(false)
    if (state.reading) {
      state.reading = undefined
      synth?.cancel()
    }
  }
  function pause(problem = '') {
    shutdown()
    transition('paused')
    warn(problem)
    sound(false)
  }
  useEffect(() => {
    const hide = (event: Event) => {
      if (
        (document.hidden || event.type === 'pagehide') &&
        (state.playing || !['ready', 'review', 'paused'].includes(latest.current.phase))
      ) {
        shutdown()
        sound(false)
        transition(
          latest.current.words && ['listening', 'finishing'].includes(latest.current.phase) && !state.spoken
            ? 'review'
            : 'paused',
        )
        warn('Voice paused while LaserLab was in the background.')
      }
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', hide)
    return () => {
      shutdown()
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', hide)
    }
  }, [])
  useEffect(() => {
    if (open && textBox.current) textBox.current.scrollTop = textBox.current.scrollHeight
    if (caption.current) caption.current.scrollTop = caption.current.scrollHeight
  }, [words, message?.answer, open])
  const offset = useRef(0)
  useEffect(() => {
    if ((phase === 'waiting' || phase === 'speaking') && message) pump()
  }, [message, phase])
  function continueCall() {
    transition('finishing')
    state.next = window.setTimeout(() => latest.current.start(true), 340)
  }
  // Hold the utterance and keep the mic closed until playback actually ends.
  // Every callback belongs to this call so an old completion cannot reopen it.
  function play(phrase: string, complete: () => void, sample?: Blob) {
    const id = state.id
    state.playing = true
    let finished = false,
      switched = false
    const valid = () => !finished && state.id === id && !document.hidden
    function finish() {
      if (!valid()) return
      finished = true
      state.playing = false
      state.preparingVoice = undefined
      state.reading = undefined
      clearTimeout(state.next)
      setPreparing(false)
      complete()
    }
    function fail(reason: string) {
      if (!valid()) return
      finished = true
      if (testing || latest.current.phase === 'ready' || latest.current.phase === 'paused') {
        shutdown()
        warn(reason)
      } else pause(reason)
    }
    function pc(voice = neuralID) {
      switched = true
      let started = false
      setTested(true)
      if (state.reading) {
        state.reading = undefined
        synth.cancel()
      }
      clearTimeout(state.next)
      setPreparing(true)
      state.next = window.setTimeout(
        () => fail('No audio started. Try Test speaker or another voice.'),
        voice ? 66000 : 21000,
      )
      void speaker()
        .play(
          phrase,
          () => {
            if (!valid()) return
            started = true
            setPreparing(false)
            clearTimeout(state.next)
            state.next = window.setTimeout(() => fail('Audio stopped. Tap Replay reply to try again.'), 65000)
            if (voice && latest.current.phase === 'speaking') {
              state.preparingVoice = voice
              latest.current.pump()
            }
          },
          voice,
          audio.current,
          sample && sampleURL ? { clip: sample, url: sampleURL } : undefined,
        )
        .then(finish, (e: unknown) =>
          fail(
            started && latest.current.phase === 'speaking'
              ? 'Audio was interrupted. Tap Replay reply to hear it again.'
              : e instanceof DOMException && e.name === 'NotAllowedError'
                ? 'Audio was blocked. Tap Test speaker, then Replay reply.'
                : deviceSpeech
                  ? 'PC audio couldn’t play. Try Test speaker or select a device voice.'
                  : 'PC audio couldn’t play. Try the private link in Safari, Edge or Chrome.',
          ),
        )
    }
    function fallback() {
      if (!valid() || switched) return
      if (pcSpeech) {
        pick(neural ? 'af_heart' : 'pc')
        pc(neural ? 'af_heart' : undefined)
      } else fail('Device speech stopped. Try Test speaker or select another voice.')
    }
    if (usePC) return pc()
    try {
      const reading = new SpeechSynthesisUtterance(phrase)
      const match = voices.filter(
        (v) => v.lang.split('-')[0].toLowerCase() === lang.split('-')[0].toLowerCase(),
      )
      const voice =
        match.find((v) => v.voiceURI === selected) ??
        match.find((v) => v.localService && v.lang === lang) ??
        match.find((v) => v.localService) ??
        match.find((v) => v.lang === lang)
      if (voice) reading.voice = voice
      reading.lang = voice?.lang || lang
      state.reading = reading
      let began = false
      reading.onstart = () => {
        if (!valid() || switched) return
        began = true
        clearTimeout(state.next)
        state.next = window.setTimeout(
          () => fail('Device speech timed out. Choose a different voice.'),
          60000,
        )
      }
      reading.onend = (event) => {
        if (switched) return
        // Some devices acknowledge speech without ever playing a frame.
        if (!began && event?.elapsedTime === 0) fallback()
        else finish()
      }
      reading.onerror = fallback
      state.next = window.setTimeout(fallback, 4500)
      if (synth.paused) synth.resume()
      synth.speak(reading)
    } catch {
      fallback()
    }
  }
  function testSpeaker(switchPlayer = false) {
    shutdown()
    warn('')
    if (testing || loadingSample) return
    setTesting(true)
    const sample = neuralID && preview?.id === neuralID ? preview.clip : undefined
    if (sample) warmVoice()
    if (switchPlayer) {
      speaker().alternate = !alternate
      setAlternate(!alternate)
      try {
        if (!alternate) localStorage.setItem(playerChoice, 'web-audio')
        else localStorage.removeItem(playerChoice)
      } catch {}
    }
    armPlayback()
    if (usePC && !sample && !speaker().alternate) speaker().prime()
    play(
      'Hey, it’s Laser Lab. What would you like to work on today?',
      () => {
        setTesting(false)
        closeAudio()
      },
      sample,
    )
  }
  const replayable =
    props.last?.voice && props.last.end && !props.last.error && spokenText(props.last.answer)
      ? props.last
      : undefined
  function replay() {
    if (!replayable) return
    shutdown()
    armPlayback()
    if (usePC && !speaker().alternate) speaker().prime()
    sound(false)
    warn('')
    show('')
    state.replay = true
    state.spoken = false
    state.cut = false
    offset.current = 0
    watch(replayable.id)
    transition('waiting')
  }
  function pump() {
    const answer = message
    if (!answer || document.hidden) return
    if (state.playing) {
      if (state.preparingVoice && !answer.error && !state.cut) {
        const next = nextPhrase(answer.answer, offset.current, !!answer.end)
        if (next) speaker().prepare(next.text, state.preparingVoice)
      }
      return
    }
    if (state.cut) {
      if (answer.end) continueCall()
      return
    }
    if (answer.error) {
      pause(answer.error)
      return
    }
    const phrase = nextPhrase(answer.answer, offset.current, !!answer.end)
    if (phrase) {
      offset.current = phrase.offset
      state.spoken = true
      transition('speaking')
      play(phrase.text, () => {
        transition('waiting')
        latest.current.pump()
      })
      return
    }
    if (answer.end) {
      if (state.replay) return pause()
      if (answer.patch) return pause('A proposed change is ready for you to review in chat.')
      if (!state.spoken) return pause('The reply is in chat. Code blocks are skipped in voice mode.')
      continueCall()
    }
  }
  async function interrupt() {
    if (state.replay) return pause()
    shutdown(true)
    const token = state.id
    state.cut = true
    if (message && !message.end) {
      transition('waiting')
      try {
        await props.stop(turn)
      } catch {
        if (token === state.id) pause('Couldn’t interrupt this turn. Check the chat before resuming.')
      }
    } else start(true)
  }
  async function submit(text: string, token: number) {
    transition('sending')
    try {
      const next = await current.current.send(text)
      if (token !== state.id) return
      // Chat owns any new tool sheet, including generation approvals. Never
      // reopen the microphone or dismiss that sheet after the handoff.
      if (!next) {
        shutdown()
        show('')
        watch('')
        transition('ready')
        return
      }
      offset.current = 0
      state.spoken = false
      state.cut = false
      watch(next)
      transition('waiting')
    } catch (e) {
      if (token !== state.id) return
      shutdown()
      transition('review')
      warn((e as Error).message || 'Could not send. Review the transcript before retrying.')
    }
  }
  function start(resume = false) {
    if (document.hidden) return
    const Constructor = recognition()
    if (!canHear || checkingPC) return
    if (live && current.current.blocked) {
      pause(current.current.blocked)
      return
    }
    shutdown(local || (live && pcSpeech))
    if (!resume) warmVoice(local)
    if (live && !local) armPlayback()
    manualInput(false)
    const token = state.id
    state.spoken = false
    watch('')
    warn('')
    sound(false)
    show('')
    transition('starting')
    if (local) {
      const currentSession = () => state.id === token && !document.hidden
      function failed(message: string) {
        if (!currentSession()) return
        sound(false)
        closeAudio()
        transition(resume ? 'paused' : 'ready')
        warn(message)
      }
      try {
        if (!audio.current || audio.current.state === 'closed') audio.current = new AudioContext()
        const ctx = audio.current
        const recording = captureSpeech(ctx, {
          listening() {
            if (currentSession()) transition('listening')
          },
          manual() {
            if (currentSession()) manualInput(true)
          },
          meter(rms) {
            if (currentSession())
              pulse.current?.style.setProperty('--mic', Math.min(1, Math.sqrt(rms * 6)).toFixed(2))
          },
          level(active) {
            if (currentSession()) sound(active)
          },
          finishing() {
            if (currentSession()) {
              sound(false)
              transition('finishing')
            }
          },
          result(text) {
            if (!currentSession()) return
            show(text)
            if (live) void submit(text, token)
            else {
              closeAudio()
              transition('review')
            }
          },
          fail: failed,
        })
        state.release = recording.release
        state.stop = recording.stop
      } catch (e) {
        failed(micError((e as DOMException).name))
      }
      return
    }
    if (!Constructor) {
      pause('Choose PC transcription or open a browser with speech recognition.')
      return
    }
    let mic: InstanceType<typeof Constructor>
    try {
      mic = new Constructor()
    } catch {
      pause(failure('service-not-allowed'))
      return
    }
    mic.lang = lang
    mic.continuous = false
    mic.interimResults = true
    let heard = '',
      final = false,
      ended = false
    let timer: number
    const valid = () => !ended && token === state.id && !document.hidden
    state.release = () => {
      clearTimeout(timer)
      if (ended) return
      ended = true
      try {
        mic.abort()
      } catch {
        /* The engine may have already disconnected. */
      }
    }
    function finish(issue = '') {
      if (!valid()) return
      if (issue) {
        state.release()
      } else {
        ended = true
        clearTimeout(timer)
      }
      sound(false)
      if (heard && live && final && !issue) {
        void submit(heard, token)
        return
      }
      transition(heard ? 'review' : resume ? 'paused' : 'ready')
      warn(
        issue ||
          (heard
            ? live
              ? 'Only a partial transcript came through. Review it before sending.'
              : ''
            : failure('no-speech')),
      )
    }
    state.stop = () => {
      if (!valid()) return
      transition('finishing')
      clearTimeout(timer)
      timer = window.setTimeout(() => finish('The mic stopped before confirming your words.'), 2800)
      try {
        mic.stop()
      } catch {
        finish(failure('aborted'))
      }
    }
    mic.onstart = () => {
      if (!valid()) return
      transition('listening')
      clearTimeout(timer)
      timer = window.setTimeout(() => state.stop(), 60000)
    }
    mic.onresult = (event) => {
      if (!valid()) return
      heard = transcript(event.results)
      show(heard)
      sound(!!heard)
      final = event.results.length > 0 && Array.from(event.results).every((result) => result.isFinal)
      if (final) {
        clearTimeout(timer)
        timer = window.setTimeout(() => state.stop(), 600)
      }
    }
    mic.onerror = (event) => {
      if (!valid()) return
      if (!heard && canUsePC && ['audio-capture', 'network', 'service-not-allowed'].includes(event.error)) {
        setRecognizer('pc')
        finish('Browser speech failed. Tap Start to use the microphone with PC transcription.')
      } else finish(failure(event.error))
    }
    mic.onend = () => finish()
    timer = window.setTimeout(() => finish('Microphone access timed out. Check browser permissions.'), 18000)
    try {
      mic.start()
    } catch {
      finish(failure('service-not-allowed'))
    }
  }
  function insert() {
    if (!props.onInsert(words)) warn('The combined message is too long. Shorten it to 50,000 characters.')
  }
  const choosing = phase === 'ready' || phase === 'paused' || phase === 'review'
  const status =
    phase === 'finishing' && local && !state.spoken && !message
      ? 'Transcribing on PC…'
      : phase === 'waiting' && message?.status
        ? message.status
        : phases[phase]
  return (
    <div
      className={'voicePanel ' + phase}
      data-live={live}
      data-active={listening || phase === 'speaking' || (testing && !preparing)}
    >
      {choosing && phase !== 'review' && (
        <div className="voiceTabs">
          <button
            disabled={testing}
            aria-pressed={!live}
            onClick={() => {
              setMode('dictate')
              warn('')
              transition('ready')
              show('')
            }}
          >
            <Mic />
            Dictate
          </button>
          <button
            disabled={testing}
            aria-pressed={live}
            onClick={() => {
              setMode('live')
              warn('')
              transition('ready')
              show('')
            }}
          >
            <AudioLines />
            Live
          </button>
        </div>
      )}
      <div className="voiceStage" ref={pulse}>
        <div className="voiceCore" aria-hidden="true">
          <div className="voicePulse">
            {Array.from({ length: 16 }, (_, i) => (
              <i
                key={i}
                style={{
                  transform:
                    'rotate(' + i * 11.25 + 'deg) scaleY(' + (0.8 + 0.155 * Math.cos(i * 0.79)) + ')',
                }}
              />
            ))}
          </div>
        </div>
        <div className="voiceState" role="status">
          {checkingPC
            ? 'Checking PC transcription…'
            : preparing && loadingVoice
              ? 'Waiting for ' + (sampleName || 'PC voice') + '…'
              : testing
                ? preparing
                  ? sampleName
                    ? 'Starting ' + sampleName + '…'
                    : 'Preparing audio…'
                  : sampleName
                    ? 'Playing ' + sampleName
                    : 'Testing speaker…'
                : preparing
                  ? 'Preparing audio…'
                  : status}
        </div>
        <div className="voiceModel">
          {props.model} {props.project ? ' · ' + props.project : ''}
          {live && usePC && alternate && !!window.AudioContext && ' · Alternate player'}
        </div>
        {local && phase === 'listening' && (
          <div className="voiceInputStatus">
            <span className="voiceLevel" aria-hidden="true">
              <i />
            </span>
            <span>{seconds} / 40 s</span>
          </div>
        )}
      </div>
      <div className="voiceDetails">
        {manual && phase === 'listening' && (
          <small role="status">
            Recording on this device. Tap {live ? 'Finish turn' : 'Finish dictation'} when you’re done.
          </small>
        )}
        {message && phase !== 'listening' && phase !== 'review' && (
          <div className="voiceCaption" ref={caption}>
            <small>{message.prompt}</small>
            {spokenText(message.answer)}
          </div>
        )}
        {(phase === 'review' || (open && words && !message)) && (
          <textarea
            ref={textBox}
            aria-label="Voice transcript"
            rows={3}
            value={words}
            readOnly={phase !== 'review'}
            onChange={(e) => show(e.target.value)}
          />
        )}
        {!checkingPC && !canHear && (
          <p>
            Speech recognition is unavailable here. Tap the message box and use your keyboard’s microphone, or
            open LaserLab in a browser with speech recognition.
          </p>
        )}
        {live && !canSpeak && <p>Spoken replies aren’t available in this browser.</p>}
        {choosing && phase !== 'review' && !checkingPC && (canHear || (live && canSpeak)) && (
          <>
            <div className="voiceInputs">
              <div className="voiceSelect">
                <select
                  aria-label="Speech language"
                  disabled={testing}
                  value={lang}
                  onChange={(e) => {
                    choose(e.target.value)
                    setTested(false)
                    pick('auto')
                  }}
                >
                  {[...new Set([navigator.language, ...languages])].map((l) => (
                    <option value={l} key={l}>
                      {langName.of(l)}
                    </option>
                  ))}
                </select>
                <ChevronDown />
              </div>
              {live && canSpeak && (
                <div className="voiceSelect">
                  <select
                    aria-label="Device voice"
                    disabled={testing}
                    value={output}
                    onChange={(e) => chooseOutput(e.target.value)}
                  >
                    {pcSpeech && neural && (
                      <optgroup label="Neural voices · on your PC">
                        {Object.entries(neuralVoices).map(([id, name]) => (
                          <option value={id} key={id}>
                            {name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {pcSpeech && <option value="pc">Windows voice · plays here</option>}
                    {deviceSpeech && <option value="">Default device voice</option>}
                    {voices
                      .filter((v) => v.lang.split('-')[0].toLowerCase() === lang.split('-')[0].toLowerCase())
                      .map((v) => (
                        <option key={v.voiceURI} value={v.voiceURI}>
                          {v.localService ? 'Local' : 'Online'} · {v.name}
                        </option>
                      ))}
                  </select>
                  <ChevronDown />
                </div>
              )}
              {canUsePC && !!recognition() && (
                <div className="voiceSelect">
                  <select
                    aria-label="Speech input"
                    disabled={testing}
                    value={recognizer}
                    onChange={(e) => {
                      setRecognizer(e.target.value as 'browser' | 'pc')
                      warn('')
                    }}
                  >
                    <option value="pc">Microphone · Whisper on PC</option>
                    <option value="browser">Browser speech</option>
                  </select>
                  <ChevronDown />
                </div>
              )}
            </div>
            {!canHear ? null : local ? (
              <small>
                Whisper on your PC · 40 seconds per turn. Audio isn’t saved.{' '}
                {live
                  ? 'Pause to send. Your selected model uses chat context and may incur charges. Tool requests open in chat. Replies play before the mic reopens.'
                  : 'Review the transcript before adding it to chat.'}
                {live && props.project && ' Eligible project source is included.'}
              </small>
            ) : !live ? (
              <small>
                Review your words before adding them to the message. Your browser may process speech online.
              </small>
            ) : (
              <small>
                Pause to send. Your selected model uses chat context
                {props.project ? ', including eligible project source' : ''} and may incur charges. Tool
                requests open in chat. Your browser may process speech online. Replies play before the mic
                reopens.
              </small>
            )}
            {live && props.blocked && <small className="amber">{props.blocked}</small>}
          </>
        )}
        {live &&
          canSpeak &&
          !checkingPC &&
          (phase === 'ready' || phase === 'paused' || (phase === 'listening' && replayable)) && (
            <div className="voicePlayback">
              {choosing && (
                <button
                  type="button"
                  onClick={() => testSpeaker()}
                  disabled={!!loadingSample}
                  aria-pressed={testing}
                >
                  {testing ? 'Stop test' : loadingSample ? 'Loading ' + sampleName + '…' : 'Test speaker'}
                </button>
              )}
              {replayable && (
                <button type="button" disabled={testing} onClick={replay}>
                  Replay reply
                </button>
              )}
            </div>
          )}
        {live &&
          usePC &&
          (tested || alternate) &&
          !testing &&
          !loadingSample &&
          (phase === 'ready' || phase === 'paused') &&
          !!window.AudioContext && (
            <button type="button" className="voiceRetry" onClick={() => testSpeaker(true)}>
              {alternate ? 'Try standard player' : 'No sound? Try alternate player'}
            </button>
          )}
        {error && (
          <small role="alert" className="amber">
            {error}
          </small>
        )}
      </div>
      <div className="voiceActions">
        {phase === 'review' ? (
          <>
            <button
              className="quiet"
              onClick={() => {
                show('')
                warn('')
                transition('ready')
              }}
            >
              Discard
            </button>
            <button disabled={!words.trim()} onClick={insert}>
              <Check />
              Use text
            </button>
          </>
        ) : choosing ? (
          canStart ? (
            <button key="start" disabled={testing} onClick={() => start()}>
              {live ? <AudioLines /> : <Mic />}
              {live
                ? phase === 'paused'
                  ? 'Resume live voice'
                  : usePC
                    ? 'Start live voice'
                    : 'Start with device voice'
                : 'Start dictation'}
            </button>
          ) : (
            <button className="quiet" onClick={props.close}>
              Back to chat
            </button>
          )
        ) : open ? (
          <button key="finish" onClick={() => state.stop()} disabled={phase !== 'listening'}>
            {live ? <CornerDownLeft /> : <Square />}
            {live ? 'Finish turn' : 'Finish dictation'}
          </button>
        ) : (
          <button key="interrupt" onClick={interrupt} disabled={phase === 'sending' || state.cut}>
            <Mic />
            {state.replay ? 'Stop replay' : 'Interrupt'}
          </button>
        )}
        {inCall && phase !== 'paused' && (
          <button aria-label="Pause live voice" className="quiet" onClick={() => pause()}>
            <MicOff />
          </button>
        )}
        {inCall && (
          <button className="voiceEnd" aria-label="End live voice" onClick={props.close}>
            <PhoneOff />
          </button>
        )}
      </div>
      {inCall && !choosing && (
        <small className="voiceTip">
          Live · {phase === 'speaking' ? 'Tap Interrupt to speak.' : 'Pause or end to mute the mic.'} Your
          chat is saved.
        </small>
      )}
    </div>
  )
}
