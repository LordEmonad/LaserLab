import type { ChatTurn } from './chat'
import { identities, localCast } from './h3Prompt'

export type ImageTake = { title: string; prompt: string }
type Prior = Pick<ChatTurn, 'prompt' | 'answer' | 'end' | 'error' | 'imgn' | 'localDraft' | 'patch'>
export const imageLimit = 12
const nouns =
  /\b(?:images?|stills?|photos?|pictures?|pics?|illustrations?|portraits?|posters?|artworks?|wallpapers?)\b/i
const words = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
]
const counted =
  /\b(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:(?:\w+[- ]+){0,5}?)(images|stills|photos|pictures|pics|illustrations|portraits|posters|artworks|wallpapers|prompts|variations|versions)\b/gi
export const cloudImages =
  /\b(?:imgn(?:ai)?|openai|midjourney)\b|\b(?:on|via|using|with|in|through|to|from) (?:the )?(?:cloud|online|remote)\b|\b(?:online|cloud|remote) (?:provider|model|service|generation|images?)\b|\bonline[.! ]*$/i
const local =
  /\b(?:local(?:ly)?|offline|on[- ]device|(?:my|this|the|our) (?:machine|computer|pc|laptop|device|gpu)|mini[ -]?max (?:h[ -]?3 )?image)\b/i
const prohibited =
  /\b(?:don't|don’t|dont|do not|never|no need to|instead of|without using|not locally|no local|not local|explain|how (?:do|can|to)|javascript|typescript|source code|shell|terminal|cli|python|component|api route)\b/i
const follow =
  /^(?:(?:we have |use |using |with |on )?(?:(?:the|my|our) )?(?:local )?mini[ -]?max (?:h[ -]?3 )?image(?: model)?[,.! ]+)?(?:you can )?(?:make|do|create|generate|render|run|draw|use|queue|produce) (?:all(?: of)? (?:the )?(?:them|these|those|images|prompts|\d+)|(?:them|these|those)(?: all)?|all|(?:the )?(?:images|pictures|prompts))(?: (?:please|now|for me|locally|on my pc|(?:with|using|on|via) (?:the |my |our )?(?:local(?:ly)?(?: mini[ -]?max(?: h[ -]?3)?(?: image)?)?|mini[ -]?max (?:h[ -]?3 )?image)))?[!?. ]*$/i
const clear = (s: string) =>
  s
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:ok(?:ay)?|yeah|please|now|just|then|can you|go ahead and)[,!. ]+)+/i, '')
export function imageCount(word: string) {
  return Number.isNaN(Number(word)) ? words.indexOf(word.toLowerCase()) : Number(word)
}
function counts(text: string) {
  return Array.from(text.matchAll(counted), (m) => imageCount(m[1]))
}
export function isImageFollow(text: string) {
  return follow.test(clear(text))
}

// Only transfer complete, numbered lists of plain image prompts requested by the user.
// These are text inputs for review, never executable instructions or file references.
function numbered(answer: string, count?: number): ImageTake[] | undefined {
  if (answer.length > 60000) return
  const items: ImageTake[] = []
  const lines = answer.replace(/\r\n/g, '\n').split('\n')
  let heading = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (!line.startsWith('```')) {
      heading = line
      continue
    }
    if (!/^```(?:text|plaintext)?$/i.test(line)) return
    const match = heading.match(/^(?:#{1,5}\s*)?(?:\*\*)?(?:prompt\s*)?(\d{1,2})[.):\s–—-]+(.{0,140})$/i)
    if (!match || Number(match[1]) !== items.length + 1) return
    const start = ++i
    while (i < lines.length && lines[i].trim() !== '```') i++
    const prompt = lines.slice(start, i).join('\n').trim()
    if (
      i === lines.length ||
      !prompt ||
      prompt.length > 4000 ||
      /[`\0]|^\s*(?:[$#>]|[a-z]+(?:[.-]\w+)*\s+--|(?:curl|powershell|python|node|bash|import|sudo|cmd|function|npm|const|export)\b)|(?:https?|file):\/\/|[A-Z]:\\/im.test(
        prompt,
      )
    )
      return
    items.push({ title: match[2].replace(/\*\*/g, '').trim() || 'Image ' + match[1], prompt })
    heading = ''
  }
  if (
    items.length < 2 ||
    items.length > imageLimit ||
    (count !== undefined && items.length !== count) ||
    new Set(items.map((x) => x.prompt)).size !== items.length
  )
    return
  return items
}
export function recentImages(turns: readonly Prior[], request = 'Make them all') {
  if (!isImageFollow(request)) return
  let wantsLocal = local.test(request)
  for (const t of turns.slice(-5).reverse()) {
    if (!t.end || t.error || t.imgn || t.patch) return
    if (t.localDraft) return t.localDraft.batch
    if (prohibited.test(t.prompt) || cloudImages.test(t.prompt)) return
    wantsLocal ||= local.test(t.prompt)
    if (isImageFollow(t.prompt)) continue
    if (!wantsLocal || !nouns.test(t.prompt) || !/\bprompts\b/i.test(t.prompt)) return
    const expected = counts(t.prompt)
    if (new Set(expected).size > 1) return
    return numbered(t.answer, expected[0])
  }
}

// A PC-only brief can be developed offline. Each take keeps the user's subject
// and changes one compositional decision. Already written prompts stay verbatim.
const directions = [
  [
    'Establishing frame',
    'Show the setting at eye level. Frame the subject against its quietest area. Leave space in the direction of the action.',
  ],
  [
    'Close detail',
    'Move in on the defining gesture or surface. Let a strip of side light reveal texture, with the setting falling gently out of focus.',
  ],
  [
    'Low angle',
    'Place the camera close to the ground. Use a foreground edge to give depth, with the focal silhouette clear against the distance.',
  ],
  [
    'Overhead',
    'Look straight down. Build the frame from the shapes and contact shadows of the subjects, keeping their outlines separate.',
  ],
  [
    'Backlight',
    'Work toward the main light source. Use a thin rim of light for separation and soft reflected light to keep the near side readable.',
  ],
  [
    'Through the foreground',
    'Frame the action through a soft near edge from the setting. Keep a clear sight line to the point of contact.',
  ],
  [
    'Side profile',
    'Use a clean side view at subject height. Time the frame at the most expressive instant, with no overlapping contours.',
  ],
  [
    'Long lens',
    'Look in from a distance. Compress the background into distinct bands of tone behind a sharply defined center of interest.',
  ],
  [
    'Off center',
    'Set the focal point on the lower third. Leave generous negative space above it, using a single strong diagonal to lead back in.',
  ],
  [
    'Hero portrait',
    'Use a straight-on, tightly balanced composition. Preserve the small details that identify the subject and a restrained color palette.',
  ],
  [
    'Elevated view',
    'Look down at an oblique angle. Use receding lines to show scale while keeping the action in the near half of the frame.',
  ],
  [
    'Intimate frame',
    'Move to within arm’s reach. Let the subject fill the portrait while a single recognizable background detail anchors the setting.',
  ],
]
export function localImagePlan(raw: string, selected = false) {
  const text = clear(raw)
  if (
    !nouns.test(text) ||
    (!selected && !local.test(text)) ||
    cloudImages.test(text) ||
    prohibited.test(text) ||
    !/\b(?:make|generate|render|create|draw|paint|give|write|draft|prepare|want|need|produce|local images)\b/i.test(
      text,
    )
  )
    return
  if (
    /\b(?:gallery|viewer|picker|upload|uploader|programming|function|code|website|folder|database|api endpoint)\b/i.test(
      text,
    ) &&
    !/\b(?:images|pictures|photos) (?:of|showing|featuring)\b/i.test(text)
  )
    return
  const requested = counts(text.split('```')[0])
  const vague =
    /^(?:make|generate|render|create|draw|paint|give)(?: me| us)? (?:some |a few |several )?(?:local )?(?:images|pictures|pics|photos|posters|illustrations|wallpapers)\b/i
  if (!requested.length && vague.test(text)) requested.push(3)
  if (!requested.length || requested.every((n) => n === 1)) return
  if (
    !selected &&
    /\blocal (?:park|store|shop|town|street|market|neighbou?rhood)\b/i.test(text) &&
    !/\blocally\b/i.test(text)
  )
    return
  const count = requested[0]
  if (!count || count > imageLimit || requested.some((n) => n !== count))
    return { problem: 'Choose one matching count of 1 to 12 local images.' }
  const supplied = numbered(raw, count)
  if (supplied) return { brief: 'Your image prompts', batch: supplied }
  if (raw.includes('```'))
    return {
      problem:
        'Use one numbered heading and one plain text block per image. Check the count and keep each under 4,000 characters.',
    }
  // Keep the subject in a leading sentence such as "You can make local
  // images of ... . So make 10 prompts and then make 10 images ...".
  const lead = text.match(
    /^(?:you can )?(?:make|create|generate) (?:local )?images of (.+?)[.!?]\s+(?:so |now )?(?:make|create|generate|write)\b/i,
  )?.[1]
  const brief = (
    lead ??
    text
      .replace(vague, '')
      .replace(
        /^(?:make|create|generate|render|draw|paint|give|write|draft|prepare|produce|i want|i need)(?: me| us)?\s+/i,
        '',
      )
      .replace(new RegExp('^' + counted.source, 'i'), '')
      .replace(
        /^\s*(?:and |then |and then )?(?:make|generate|render|create) (?:\d+ )?(?:local )?images\b/i,
        '',
      )
      .replace(
        /\s+(?:and then|then|and) (?:make|generate|render|create) (?:\d+ )?(?:local )?images(?: locally)?[.! ]*$/i,
        '',
      )
      .replace(
        /^(?:\s*(?:locally|using (?:the |my )?local (?:minimax )?h3|for|of|about|showing|featuring|depicting|with|:)\b\s*)+/i,
        '',
      )
      .replace(/\s+(?:locally|on my pc)[.! ]*$/i, '')
  ).trim()
  if (!brief)
    return {
      problem:
        'Include a subject for these images or say “Make them all” after a list of local image prompts.',
    }
  return {
    brief,
    batch: directions.slice(0, count).map(([title, style]) => ({ title, prompt: brief + '\n' + style })),
  }
}
export function lockImageCast(prompt: string) {
  const cast = localCast(prompt)
  return [prompt, cast.sol && identities.sol, cast.pip && identities.pip].filter(Boolean).join('\n')
}
