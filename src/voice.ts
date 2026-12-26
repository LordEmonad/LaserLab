export function insertTranscript(prompt: string, [from, to]: number[], text: string) {
  const left = prompt.slice(0, from),
    right = prompt.slice(to),
    words = text.trim()
  // Speech engines often add a full stop even when the selected word
  // ends just before the existing punctuation. Keep the original mark.
  const spoken = /^[.,;:!?。！？]/.test(right) && words.endsWith(right[0]) ? words.slice(0, -1) : words
  if (!spoken) return { value: left + right, cursor: left.length }
  const start = left && !/[\s([{]$/.test(left) && !/^[.,;:!?。！？)]/.test(spoken) ? ' ' : ''
  const end = right && !/^[\s.,;:!?。！？)\]}]/.test(right) ? ' ' : ''
  const head = left + start + spoken
  return { value: head + end + right, cursor: head.length }
}

// Recognition results include earlier final alternatives on every event.
type Results = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
export function transcript(results: Results) {
  const words = Array.from(results, (r) => r[0].transcript.trim()).filter(Boolean)
  return words
    .join(' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim()
}
interface Listener {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: () => void
  onresult: (event: { results: Results }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
  start(): void
  stop(): void
  abort(): void
}
export function recognition() {
  const env = window as Window & {
    SpeechRecognition?: new () => Listener
    webkitSpeechRecognition?: new () => Listener
  }
  return env.SpeechRecognition ?? env.webkitSpeechRecognition
}
export function failure(code: string) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Allow microphone and speech access in your browser settings, or use the keyboard mic.'
    case 'audio-capture':
      return 'Browser speech couldn’t capture sound. Check site microphone access or choose Whisper on PC if available.'
    case 'no-speech':
      return 'No speech detected. Try again when you’re ready.'
    case 'language-not-supported':
      return 'Choose another speech language or try the keyboard mic.'
    case 'network':
      return 'The browser’s speech service couldn’t connect. Try your keyboard mic.'
    default:
      return 'Speech recognition stopped. Try again or use the microphone on your keyboard.'
  }
}

// Speak only prose. Avoid handing an unfinished code block to a voice service.
export function spokenText(text: string) {
  return text
    .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+|<[^>]+\>/gi, ' ')
    .replace(/^\s*(?:[-+*]|#{1,6}|>)\s+/gm, '')
    .replace(/[`*_#~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
export function speechChunk(raw: string, done: boolean) {
  // Track position in the unmodified answer, including skipped Markdown.
  const fence = raw.search(/```|~~~/)
  if (fence === 0) {
    const end = raw.indexOf(raw.slice(0, 3), 3)
    return end < 0 ? (done ? raw.length : 0) : end + 3
  }
  const safe = fence < 0 ? raw : raw.slice(0, fence)
  const sentence = /[.?!。！？](?:["'”])?(?=\s|$)/.exec(safe)
  if (sentence && (sentence.index < 182 || safe.length <= 182)) return sentence.index + sentence[0].length
  if (safe.length >= 182) {
    const split = safe.lastIndexOf(' ', 180)
    return split > 0 ? split : 180
  }
  return done || fence > 0 ? safe.length : 0
}

// Peek without moving the playback cursor. This keeps streaming lookahead
// and the spoken transcript aligned even when Markdown fences are skipped.
export function nextPhrase(raw: string, offset: number, done: boolean) {
  while (offset < raw.length) {
    const remaining = raw.slice(offset)
    const count = speechChunk(remaining, done)
    if (!count) return
    offset += count
    const text = spokenText(remaining.slice(0, count))
    if (text) return { text, offset }
  }
}
