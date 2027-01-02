// An explicit grant accompanies one user action. Never infer permission
// from the model's tool call, document contents, a replay or a saved prompt.
export type AutoTask = {
  kind: 'edit' | 'render'
  stage: 'planning' | 'checking' | 'applied' | 'queued' | 'review' | 'rolled-back' | 'interrupted'
  detail?: string
  jobs?: string[]
}

export function reviewOnly(text: string) {
  // Creative constraints can describe the result, not permission to spend.
  const request = text.replace(
    /\bwithout (?:any )?(?:captions?|lettering|text|vocals?|lyrics?|watermarks?|logos?)\b/gi,
    '',
  )
  if (
    /\b(?:(?:show|send|give) me (?:a |the )?(?:changes|diff|draft|plan|brief|preview) first|(?:after|once|until|unless) (?:you (?:ask|get)|i (?:agree|accept|approve|confirm|say|review))|(?:ask|confirm|check with me) first|no (?:auto[- ]?)?(?:apply|rendering|writing|applying|spending)|no need to|(?:just|only) (?:a |the )?(?:brief|plan|diff|draft|preview|prompt))\b/i.test(
      request,
    )
  )
    return true
  return /\b(?:don['’]?t|do not|never|without|avoid|won['’]?t|hold off|(?:not|no) (?:yet|edits?|changes?|renders?|writes?|generation)|before (?:you |i )?(?:apply|render|generat(?:e|ing)|writ(?:e|ing)|applying|rendering)|ask me|wait for|approval|for review|(?:plan|draft|explain|review|advice|brief|prompt|preview|proposal|diff|suggestions?) only|only (?:draft|suggest|plan|review|explain)|dry[- ]run|just (?:show|describe|explain|review|draft|plan|suggest)|read[- ]only)\b/i.test(
    request,
  )
}
// Only for explicit per-message grants. An implementation request can also
// delegate a review or limit its scope. Other restrictions still take priority.
export function agentReviewOnly(text: string) {
  let request = text
    .replace(/\bwithout (?:delegation|delegating|subagents?)\b(?=\s*(?:[.,!?;]|$))/gi, '')
    .replace(/\buntil I say ["'“]?stop["'”]?(?=\s*(?:[.,!?;]|$))/gi, '')
  if (/^\s*(?:please\s+)?(?:implement|fix|update|edit|refactor|add|build)\b/i.test(request)) {
    request = request
      .replace(
        /\b(?:do not|don['’]?t|never) (?:edit|modify|touch|change) (?:any )?other files\b(?=\s*(?:[.,!?;]|$))/gi,
        '',
      )
      .replace(
        /\b(?:delegate|assign|request) (?:a )?(?:nested )?read[- ]only (?:review|audit|research task)\b/gi,
        '',
      )
  }
  return reviewOnly(request)
}
export function wantsEdit(text: string) {
  if (
    reviewOnly(text) ||
    /\b(?:explain|discuss|suggest|tell me|advi[cs]e|outline|recommend|walk me through|how (?:to|would|can|could|should)|what (?:if|would|should)|possible to|options for)\b/i.test(
      text,
    ) ||
    /^(?:[>"'“]|(?:what|why|how|is|should|does|explain|review|suggest|analyze|plan|show|find|tell)\b)/i.test(
      text.trim(),
    )
  )
    return false
  return /\b(?:build|implement|fix|repair|resolve|rewrite|change|create|add|update|rename|replace|improve|refactor|redesign|polish|adjust|correct|modify|style|make|upgrade|optimize|remove)\b/i.test(
    text,
  )
}
export function requestedPreview(text: string) {
  return /\b(?:open|show|launch|check|see|test|start|give|bring up|display)\b.{0,36}\bpreview\b|\bpreview (?:the|it|this|my)\b|\b(?:and|then) preview\b/i.test(
    text,
  )
}
