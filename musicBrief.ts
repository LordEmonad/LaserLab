import type { ChatTurn } from './chat'
import type { LocalRoute } from './localHandoff'

export type SongParts = { caption: string; lyrics: string; marked: boolean }
const section =
  /^[ \t]*(?:[#*]{1,4}\s*)?\[(?:intro|verse|pre[- ]?chorus|chorus|hook|refrain|bridge|outro|breakdown|interlude|solo|drop|final chorus|post[- ]?chorus)(?:[^\]\n]{0,48})\]/im
const style = /^(?:[*# ]*)?(?:caption|genre|style|music style|sound)[ *]*:[ *]*/i
const words = /^[ \t]*(?:\*{1,2})?(?:lyrics|song lyrics|vocals)[ *]*:[ *]*/im
const plainBlock = /^```(?:text|plain(?:text)?|lyrics|music|markdown)?[ \t]*\n([\s\S]*?)^```[ \t]*$/gim
const skip =
  /\b(?:don't|don’t|dont|do not|never|not yet|instead of|without (?:making|generating)|no (?:music|song|audio|render)|avoid (?:generating|rendering))\b/i
const other =
  /\b(?:music video|video clip|code|javascript|typescript|api|tutorial|how to|music player|music app|playlist|song titles?|track list|beat detection|album art|album cover|cover art|chord chart|sheet music|audio player|music library|song ideas?|prompts? for|song prompts?)\b/i
const target =
  /\b(?:songs?|music|tracks?|beats?|instrumentals?|soundtracks?|jingles?|anthems?|bangers?|tunes?|raps?|remixes?|theme song)\b/i
const local =
  /\b(?:locally|local(?:[ -]only)?|offline|on[- ]device|(?:my|this|the|our) (?:computer|pc|gpu|machine|laptop)|(?:mini[ -]?max[ -]?)?music[ -]?3)\b/i
const shortcut = /^\/(?:music|song|local[ -]music)(?:[ :]+(?:local(?:ly)?\b[ :]*)?|$)/i
const follow =
  /^(?:(?:this is )?(?:perfect|great|awesome|yes|yeah|nice|ok(?:ay)?|cool|love it|please|now|go ahead and|can you|could you|let['’]?s)[,!. ]+)*(?:(?:use|take) (?:this|that|it|(?:these|those|the|my|your) (?:lyrics|words|song|prompt|draft))(?: (?:and|to))?[,! ]*)?(?:make|render|generate|produce|create|record|sing|run|do|queue|start|turn) (?:it|this|that|them|(?:the|that|this|my|our|your) (?:song|music|track|beat|audio|anthem|soundtrack)|(?:this|that|these|those|the) lyrics)(?: into (?:a |the )?(?:song|track|music|audio))?(?: (?:locally|on (?:this|my|the|our) (?:pc|computer|machine|gpu)|please|now|for me|with (?:minimax )?music ?3|using (?:minimax )?music ?3|again|already|here))*[.! ?]*$/i

export function splitSong(raw: string): SongParts {
  const text = raw.replace(/\r\n?/g, '\n').trim()
  const marker = words.exec(text)
  const first = marker ?? section.exec(text)
  const heading = first ? text.slice(0, first.index) : text
  const caption = heading.trim().replace(style, '').trim()
  const lyrics = first ? text.slice(first.index + (marker?.[0].length ?? 0)).trim() : ''
  return { caption, lyrics, marked: !!marker }
}

export function musicPrompt(caption: string, lyrics: string) {
  const text = caption.trim()
  return lyrics.trim() ? 'Caption: ' + text + '\nLyrics:\n' + lyrics.trim() : text
}

// Read only a complete song, never surrounding assistant instructions or executable blocks.
export function songFromText(answer: string) {
  if (answer.length > 50000) return
  const raw = answer.replace(/\r\n?/g, '\n').trim()
  const blocks = Array.from(raw.matchAll(plainBlock))
  if (raw.includes('```') && blocks.length !== 1) return
  const text = (blocks[0]?.[1] ?? raw).trim()
  if (
    /```|<\w|https?:\/\/|^[ \t]*(?:[$>]|npm |curl |python |powershell |import |export |const |function )/im.test(
      text,
    )
  )
    return
  const { caption, lyrics, marked } = splitSong(text)
  const lines = caption.split('\n').map((l) => l.trim())
  const genre = lines.findIndex((l) => style.test(l))
  if (!lyrics || (!marked && !section.test(lyrics)) || (!marked && genre < 0 && !style.test(text))) return
  const cleaned = lines
    .slice(Math.max(0, genre))
    .filter((l) => !/^(?:---+|(?:title|artist|author|written by):)/i.test(l))
    .join('\n')
    .replace(style, '')
    .replaceAll('**', '')
    .trim()
  const body = lyrics
    .split(/\n\s*---+\s*\n|\n[*# ]*(?:production notes|directions|instructions|notes for generation):/i)[0]
    .replace(/^\*\*(\[[^\n\]]+\])\*\*/gm, '$1')
    .replace(/^\*\(([^)\n]+)\)\*$/gm, '($1)')
    .trim()
  if (!cleaned || !body || body.length < 8 || cleaned.length > 1200) return
  return musicPrompt(cleaned, body)
}
type Prior = Pick<ChatTurn, 'prompt' | 'answer' | 'end' | 'error' | 'imgn' | 'localDraft' | 'patch'>
export function recentSong(turns: readonly Prior[]) {
  for (const t of turns.slice(-5).reverse()) {
    if (!t.end || t.error || t.patch || t.localDraft || (t.imgn && t.imgn.kind !== 'text')) break
    const ask = t.prompt.trim()
    const continuing = follow.test(ask)
    if (
      skip.test(ask.split('\n')[0]) ||
      other.test(ask.split('\n')[0]) ||
      (!continuing && !target.test(ask) && !/\blyrics\b/i.test(ask))
    )
      break
    const draft = songFromText(t.answer) ?? songFromText(t.prompt)
    if (draft) return draft
    if (!continuing) break
  }
}

export function musicRoute(
  raw: string,
  turns: readonly Prior[] = [],
  enabled = false,
): LocalRoute | undefined {
  const text = raw.trim().replace(/[ \t]+/g, ' ')
  if (!text) return
  if (shortcut.test(text)) return { kind: 'music', brief: raw.trim().replace(shortcut, '') }
  const request = text.split(/\n|(?:\s+lyrics:)/i)[0]
  if (!enabled && !local.test(request)) return
  if (
    skip.test(request) ||
    other.test(request) ||
    /\b(?:imgnai|imgn|suno|udio|using the cloud|not locally)\b/i.test(request)
  )
    return
  if (follow.test(text)) {
    const brief = recentSong(turns)
    if (brief) return { kind: 'music', brief, source: 'script' }
    if (target.test(request)) return { kind: 'music', source: 'missing', brief: '' }
    return
  }
  if (/^(?:caption|style|genre)\s*:/i.test(request) && splitSong(raw).lyrics)
    return { kind: 'music', brief: raw.trim() }
  const action =
    /^(?:(?:hey|yo|ok(?:ay)?|now|please|pls|just|can you|could you|would you|will you|i want you to|let['’]?s|help me|using (?:minimax )?music ?3|use (?:minimax )?music ?3 to)[,!. ]+)*(?:make|generate|create|compose|render|produce|record|sing|give me|i (?:want|need))\s+/i.exec(
      request,
    )
  if (!action) return
  const object = request.slice(action[0].length)
  const match = target.exec(object)
  if (!match || match.index > 96) return
  const before = object.slice(0, match.index)
  if (
    /\b(?:video|image|picture|animation|app|website|page|list|lyrics|words|prompt|ideas?|script|player|poster|logo|gallery|file|game|code|button|plan|film|clip|visualizer|art|guide|edit|sound effects?|download|analysis)\b/i.test(
      before,
    )
  )
    return
  if (
    /^(?:song|music|track|beat)\s+(?:video|lyrics|cover|player|app|game|generator|editor|prompts?|recommendations?|ideas?|visualizer|titles?|list|library|button|art|file|analysis)\b/i.test(
      object.slice(match.index),
    )
  )
    return
  if (/\b(?:lyrics only|just lyrics|only the lyrics)\b/i.test(object)) return
  return { kind: 'music' }
}
