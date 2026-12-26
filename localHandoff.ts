import {
  cloudImages,
  imageCount,
  isImageFollow,
  recentImages,
  localImagePlan,
  type ImageTake,
} from './localImages'
import { musicRoute } from './musicBrief'
import type { ChatTurn } from './chat'
import type { LocalKind } from './localMedia'
import { isH3Script } from './h3Prompt'

export type LocalDraft = {
  kind: 'image' | 'video'
  brief: string
  seconds?: 5 | 10
  consistency: boolean
  montage: boolean
  batch?: ImageTake[]
}
export type LocalRoute = {
  kind: LocalKind
  draft?: boolean
  brief?: string
  source?: 'draft' | 'original' | 'script' | 'missing'
  saved?: LocalDraft
  batch?: ImageTake[]
  problem?: string
}

const trimRequest = (s: string) =>
  s
    .trim()
    .replace(
      /^(?:(?:hey|ok(?:ay)?|please|yeah|now|then|just|can you|could you|will you|go ahead and)[,!. ]+)+/i,
      '',
    )
const localModel =
  /\b(?:local(?:ly)?[ -](?:mini[ -]?max[ -]?)?h[ -]?3|(?:mini[ -]?max[ -]?)?h[ -]?3[ -]local(?:ly)?)\b/i
const machine =
  /\b(?:locally|local[- ]only|offline|on[- ]device|(?:using|on|with) (?:my|this|the|our) (?:machine|computer|pc|laptop|device|gpu)|local (?:music|model|gpu|mode))\b/i
const command = /^(?:\/?local[ -](image|video|music)|\/(image|video|music) local(?:ly)?)(?:\s|:|$)/i
const blocked =
  /\b(?:don['’]?t|do not|never|without|no need to)\s+(?:actually\s+)?(?:generate|render|create|make|use|run|start|send)\b|\b(?:instead of|without|no|not) (?:using )?(?:the |my |our )?local\b|\b(?:how (?:do|can|to)|what (?:is|are|does)|explain|debug|fix (?:the|my)|unit test|api route|video player|video (?:component|gallery)|source code|typescript|javascript)\b/i
const drafting =
  /^(?:(?:make|give|write|prepare|generate|craft|build|draft|create|design|suggest|show|send)(?: (?:me|us))?|i (?:need|want)(?: you to write)?|i['’]d like) (?:an? |the |some )?(?:(?:(?:5|10|five|ten)[ -]?(?:s|secs?|seconds?)|great|amazing|detailed|new|better|good|local|cinematic|short|sick|dope|best|mini[ -]?max|h[ -]?3|video|image|photo|picture|animation|clip|render|text.to.video) )*(?:prompt|shot list|storyboard)(?=\s|:|$)/i
const follow =
  /^(?:(?:use|take|run) (?:that|it|this|(?:(?:the|my|your|that|this) )?(?:(?:previous|last|above|same) )?(?:prompt|script|brief|draft))|(?:make|generate|render|animate|create|do|produce|run) (?:it|that|this|the (?:video|image|clip))\b|turn (?:it|that|this|the prompt) into\b)/i
const refer =
  /\b(?:use|using|with|from|based on|take|render|run|animate|generate|make) (?:(?:my|your|that|this|the) )?(?:(?:above|previous|last|same) )?(?:prompt|script|brief|draft)\b/i
const shortFollow =
  /^(?:(?:make|create|render|generate|produce|do|animate|run) (?:it|that|this|the (?:video|image|clip))|use (?:that|the|this) (?:prompt|script|brief))(?: (?:now|please|for me|locally|on my pc|(?:5|10|five|ten)[ -]?(?:s|secs?|seconds?)))?[.! ]*$/i
const visual =
  /\b(video|animation|clip|movie|image|still|photo|picture|pic|illustration|portrait|poster|artwork|wallpaper)\b/i
const video = /^(?:video|animation|clip|movie)$/i
const textKind = (text: string) => {
  const subject = text.match(visual)?.[1]
  if (subject) return video.test(subject) ? 'video' : 'image'
  return undefined
}

function promptRequest(s: string): LocalRoute | undefined {
  const text = trimRequest(s)
  const match = drafting.exec(text)
  if (
    !match ||
    (!machine.test(text) && !localModel.test(text) && !/\blocal (?:image|video|prompt|clip)\b/i.test(text))
  )
    return
  if (
    /\b(?:llm|chatbot|system prompt|language model)\b/i.test(text) ||
    /^(?:music|song|track|code)\b/i.test(match[0]) ||
    /prompt (?:for|about) (?:a |an )?(?:song|track|code|music)\b/i.test(text)
  )
    return
  const kind = textKind(match[0]) ?? textKind(text.slice(match[0].length).slice(0, 60)) ?? 'video'
  const brief = text
    .slice(match[0].length)
    .replace(
      /^[\s,:-]*(?:(?:for|about|of|featuring|showing|with|to create|to make|to generate) )?(?:an? (?:video|image|clip|still) (?:of|about|featuring) )?/i,
      '',
    )
    .replace(
      /\s+(?:using|with|via|on|for) (?:(?:my|our|the) )?(?:local(?:ly)? )?(?:mini[ -]?max[ -]?)?h[ -]?3(?: locally)?(?=[\s,.!]|$)/gi,
      '',
    )
    .replace(/\s+locally\b/gi, '')
    .replace(/\s+(?:and )?make it (?:amazing|great|awesome|sick|dope|epic)[.! ]*$/i, '')
    .trim()
  return { kind, draft: true, brief }
}

type Prior = Pick<ChatTurn, 'prompt' | 'answer' | 'end' | 'error' | 'imgn' | 'localDraft' | 'patch'>
// Only walk back through contiguous requests to use the same brief. Never scrape
// a chat transcript, code block or model-suggested command into the GPU queue.
function recent(turns: readonly Prior[]): LocalRoute | undefined {
  for (const t of turns.slice(-5).reverse()) {
    if (!t.end || t.error || t.imgn || t.patch) break
    if (t.localDraft?.batch) return
    if (t.localDraft)
      return { kind: t.localDraft.kind, brief: t.answer, saved: t.localDraft, source: 'draft' }
    const original = promptRequest(t.prompt)
    if (original?.brief) return { kind: original.kind, brief: original.brief, source: 'original' }
    if (isH3Script(t.prompt)) return { kind: 'video', brief: t.prompt, source: 'script' }
    const clean = trimRequest(t.prompt)
    if (shortFollow.test(clean) || (refer.test(clean) && (machine.test(clean) || localModel.test(clean))))
      continue
    if (
      drafting.test(clean) &&
      !/\b(?:bash|shell|command|CLI|script\.js|python|code|programming|system prompt)\b/i.test(clean)
    ) {
      const blocks = [...t.answer.matchAll(/```(?:text|plaintext)?[ \t]*\r?\n([^`]+?)\r?\n```/gi)]
      const script = blocks[0]?.[1]?.trim() ?? ''
      if (
        script &&
        !/^(?:[$#]|[a-z]+(?:[.-]\w+)*\s+--)/im.test(script) &&
        (textKind(clean) || isH3Script(script))
      )
        return { kind: textKind(clean) ?? 'video', brief: script, source: 'script' }
    }
    break
  }
}

export function localRoute(
  prompt: string,
  turns: readonly Prior[] = [],
  selectedImage = false,
): LocalRoute | undefined {
  const raw = prompt.trim()
  const text = trimRequest(raw).toLowerCase().replace(/\s+/g, ' ')
  const song = musicRoute(raw, turns)
  if (song) return song
  const slash = command.exec(raw)
  if (slash) return { kind: (slash[1] || slash[2]).toLowerCase() as LocalKind }
  if (!text || blocked.test(text)) return
  if (cloudImages.test(text)) return
  const repeat =
    /^(?:make|generate|render|run|create|queue) (?:all )?(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?: (?:images|pictures|prompts))?(?: locally| on my pc)?[.! ]*$/i.exec(
      text,
    )
  if (
    shortFollow.test(text) &&
    /^(?:make|create|generate|render|run|do) (?:it|that|this)(?: locally)?[!. ]*$/.test(text)
  ) {
    const batch = recentImages(turns, machine.test(text) ? 'Make them all locally' : 'Make them all')
    if (batch) return { kind: 'image', batch, source: 'draft' }
  }
  if (isImageFollow(raw) || repeat) {
    const batch = recentImages(
      turns,
      repeat
        ? 'Make them all' + (machine.test(text) || selectedImage ? ' locally' : '')
        : selectedImage
          ? 'Make them all locally'
          : raw,
    )
    if (batch && repeat) {
      const n = imageCount(repeat[1])
      if (n !== batch.length)
        return {
          kind: 'image',
          problem:
            'This set has ' + batch.length + ' prompts. Say “Make them all” and select the ones you want.',
        }
    }
    if (batch) return { kind: 'image', batch, source: 'draft' }
    if (selectedImage || machine.test(text) || /\b(?:local|mini[ -]?max image)\b/.test(text))
      return {
        kind: 'image',
        problem:
          'No complete set of image prompts found here. Paste a numbered list with each prompt in its own text block, or describe the images you want.',
      }
    return
  }
  const batchPlan = localImagePlan(raw, selectedImage)
  if (batchPlan) {
    if (batchPlan.problem) return { kind: 'image', problem: batchPlan.problem }
    return {
      kind: 'image',
      batch: batchPlan.batch,
      brief: batchPlan.brief,
      draft: !raw.includes('```') && /\bprompts\b/i.test(text),
    }
  }
  const plan = promptRequest(raw)
  if (plan) return plan
  const specific =
    localModel.test(text) || machine.test(text) || /\bmini[ -]?max (?:h[ -]?3 )?image\b/.test(text)
  const reference =
    refer.test(text) ||
    shortFollow.test(text) ||
    (follow.test(text) && /\b(?:using|with|into|locally|on my|local|as a|as an)\b/.test(text))
  if (reference && !/\b(?:imgnai|cloud|online|remote)\b/i.test(text)) {
    const prior = recent(turns)
    if (prior && (specific || prior.source !== 'script' || shortFollow.test(text))) {
      const kind = textKind(text) ?? (/\banimate\b/.test(text) ? 'video' : prior.kind)
      return {
        ...prior,
        kind,
        brief: prior.kind === kind ? prior.brief : (prior.saved?.brief ?? prior.brief),
      }
    }
    if (specific && !/\b(?:of|featuring|showing|depicting|about)\s+\w/.test(text))
      return { kind: textKind(text) ?? 'video', source: 'missing', brief: '' }
  }
  if (!specific && !/\blocal\b/.test(text)) return
  if (
    !/\b(?:make|generate|create|render|produce|draw|paint|animate|compose|use|give me|i want|i need)\b/.test(
      text,
    ) &&
    !/^\/(?:image|video|music)\b/.test(text)
  )
    return
  const subject =
    /\b(images?|photos?|pictures?|pics?|illustrations?|artworks?|portraits?|wallpapers?|posters?|stills?|video|clip|animation|movie|music|song|track|instrumental|beat|soundtrack)\b/.exec(
      text,
    )
  if (!specific && !/\blocal(?:[.!?]|$)/.test(text) && (!subject || text.indexOf('local') > subject.index))
    return
  if (/\banimate\b/.test(text) || (subject && video.test(subject[1]))) return { kind: 'video' }
  if (subject && /^(music|song|track|instrumental|beat|soundtrack)$/.test(subject[1]))
    return { kind: 'music' }
  if (subject || /\b(?:draw|paint)\b/.test(text)) return { kind: 'image' }
  if (
    localModel.test(text) &&
    !/\b(?:code|settings|interface|installation|install|docs|api|endpoint|config|browser|workflow|routine|guide|tutorial|command|flag|server)\b/.test(
      text,
    )
  )
    return { kind: 'video' }
}
