import { animateReference, mediaRequest, textOnly } from '../mediaPlan'

// A routing hint for the composer. No provider call or permission to spend credits.
type Media = 'image' | 'video'

const negative =
  /\b(?:don't|dont|do not|not yet|never|without (?:making|creating|generating|spending)|no (?:images?|videos?|generation|credits?))\b/
const code =
  /[<`{}]|\b(?:css|html|jsx|tsx|javascript|typescript|tailwind|react|canvas|svg|mermaid|ffmpeg|code|codebase|source files?|dom|api)\b|\.(?:js|ts|py|vue|svelte)\b/
const ui =
  /\b(?:component|carousel|slideshow|gallery|video player|uploader|on hover|on (?:the|my|our) (?:site|page|website))\b/
const planning =
  /\b(?:prompts?|storyboards?|scripts?|ideas?|outlines?|instructions?|tutorials?|shot lists?|briefs?|how to|how much|what would|what does|steps to)\b/
const style =
  /^(?:ai|new|another|cool|sick|nice|amazing|awesome|beautiful|epic|cinematic|animated|short|quick|looping|vertical|horizontal|square|realistic|photorealistic|stylized|anime|pixel art|high[- ]quality|fucking) /
const format = /^(?:[234]d|\d+k|\d+p|\d+:\d+|(?:\d+(?:\.\d+)?|five|ten)[ -]?(?:s|secs?|seconds?)) /
const noun =
  /^(image|picture|pic|photo|illustration|portrait|poster|wallpaper|video|vid|clip|animation)(?:$|[,:!—] *| (?:-|of|featuring|showing|depicting|about|for|from|with|where|like|in|using|based on|inspired by) )/
const animate =
  /^(?:animate (?:this|that|it|(?:this|that|the) (?:last |previous )?(?:image|picture|photo))|bring (?:this|that|it) to life|make (?:this|that|it) move)(?:$|[,!:]| (?:with|so|for|by|and|please|now|in|like|using)\b)/
const convert =
  /^(?:turn|make|convert) (?:it|this|that|(?:this|that|the) (?:last |previous )?(?:image|picture|photo)) into /
const request =
  /^(?:make|create|generate|gen|render|draw|paint|sketch|i (?:want|need)(?: you to (?:make|create|generate))?|i'd like) (?:me |us )?(?:an? |some )?/
const notArtwork =
  /^(?:conclusions?|comparisons?|parallels?|attention|inspiration|the line|from|cards?|diagrams?|flowcharts?|out|up|over|on|between)\b/

export function mediaIntent(prompt: string, priorImage: boolean): Media | undefined {
  let text = prompt.trim().toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ')
  const slash = /^\/(image|video)(?: |$)/.exec(text)
  if (slash) return slash[1] as Media
  if (textOnly(text) || negative.test(text) || code.test(text) || ui.test(text) || planning.test(text)) return

  const question = /\b(?:can|could|would|will) (?:you|u|ya) /.test(text) || prompt.trimEnd().endsWith('?')
  text = mediaRequest(text).replace(/(?<![.!?])[.!?]+$/, '')

  if (
    priorImage &&
    (animate.test(text) ||
      (/^(?:make|bring|put|set|use|take|turn|convert|animate) /.test(text) && animateReference(text)))
  )
    return 'video'
  const continuation = priorImage && convert.test(text)
  if (continuation) text = text.replace(convert, 'make ')

  // Match only the requested object. "Make an image carousel" and "create a
  // guide to generating a video" must stay in ordinary chat.
  const action = request.exec(text)
  if (!action) return
  let object = text.slice(action[0].length)
  if (/^(draw|paint|sketch) /.test(text)) {
    if (!object || notArtwork.test(object)) return
    if (question && /^(?:images?|pictures?|portraits?|anything)$/.test(object)) return
    return 'image'
  }
  while (style.test(object) || format.test(object)) object = object.replace(style, '').replace(format, '')
  const match = noun.exec(object)
  if (!match || (question && !continuation && !object.slice(match[0].length).trim())) return
  return /^(video|vid|clip|animation)$/.test(match[1]) ? 'video' : 'image'
}
