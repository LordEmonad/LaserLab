export type PlayMode = 'measure' | 'visual'
export type PlayView = {
  device: 'Desktop' | 'Phone'
  width: number
  height: number
  actions: string[]
  findings: string[]
  changed: boolean
  blocked: number
  errors: number
  overflow: number
  smallControls: number
  captured: boolean
}
export type PlayReport = {
  id: string
  version: string
  draft: boolean
  steps?: string
  elapsed: number
  views: PlayView[]
  problem?: string
  superseded?: boolean
  shared?: boolean
  compact?: boolean
}
export function playIntent(raw: string) {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(
      /```[\s\S]*?(?:```|$)|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|(?:^|\s)'[^'\n]*'(?=\s|[.!?,]|$)|^\s*>.*$/gm,
      ' ',
    )
    .trim()
  if (
    !s ||
    /\b(?:don't|do not|never|skip|without|no)\s+(?:run(?:ning)?\s+|any\s+|the\s+)?(?:play(?:ing)?|play[- ]?test\w*|test(?:s|ing)?|preview\w*|execut\w*|browser|interact\w*)\b|\b(?:explain only|plan only|no execution|just explain|only describe|without executing|do not run|don\x27t run|never run|avoid testing|no browser tests|no automated tests)\b/.test(
      s,
    )
  )
    return false
  if (/^(?:why|what (?:does|is|would)|how (?:do|can|would|should) i|explain|describe)\b/.test(s)) return false
  return (
    /\b(?:play[- ]?test|play (?:it|this|the (?:draft|game|preview))\b|(?:try|run|test|open|inspect|verify|check) (?:out )?(?:the |this |my |your )?(?:game|draft|web ?app|website|page|preview|mobile|desktop|phone|touch|gameplay|responsive|screenshots?)\b|(?:test|try) it (?:yourself|on (?:a |the )?(?:desktop|phone|mobile)|in (?:a |the )?browser)|(?:take|capture|inspect|check|review) (?:some |a |the )?screenshots?\b|(?:test|check|try) (?:both )?(?:on )?(?:390\s*[×x]\s*844|mobile|desktop))\b/.test(
      s,
    ) ||
    (/\b(?:game|arcade|browser|html|website|canvas|web ?app|landing page)\b/.test(s) &&
      /\b(?:test (?:it|everything)|play it|playtest|test and (?:fix|iterate)|test[, ]+fix)\b/.test(s))
  )
}
