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
// Only classify a negative list as a scope limitation if every item matches.
// A trailing "or edit the files" must still block the entire grant.
function implementationConstraint(verb: string, clause: string) {
  const normalized = clause.toLowerCase().replace(/\s+/g, ' ').trim()
  const list = normalized.replace(/^stop (?:at|after) /, '').split(/, *(?:(?:and|or) )?| (?:and|or) /)
  if (verb.toLowerCase() === 'avoid')
    return list.every((item) =>
      /^(?:generic|placeholder|stock|default) (?:dashboard |ui )?(?:aesthetics|styling|layouts?|gradients?|icons?|photos?|images?)$/.test(
        item,
      ),
    )
  if (/^stop (?:at|after) /.test(normalized))
    return list.every((item) =>
      /^(?:planning|scaffolding|(?:a )?(?:technical )?demo(?:nstration)?|(?:the )?first (?:successful )?build)$/.test(
        item,
      ),
    )
  // A pure function's input contract does not prohibit implementing it.
  if (/^mutate (?:the )?(?:input )?arrays?$/.test(normalized)) return true
  const [scope, ...limits] = list
  return (
    /^(?:edit|modify|touch|change) (?:any )?unrelated (?:projects?|files?)$/.test(scope) &&
    limits.every((item) =>
      /^(?:publish (?:anything )?externally|access credentials|make purchases)$/.test(item),
    )
  )
}

// Only for explicit per-message grants. Keep each scope constraint in the real
// assignment. Never use these exceptions to authorize hands-free actions.
export function agentReviewReason(text: string): string | undefined {
  let request = text
    .replace(/\s+/g, ' ')
    // A numeric invariant needs an explicit subject and a complete clause.
    // Keep imperatives like "never reset" and anything with a trailing object.
    .replace(
      /(^|[.(,;!?]\s*)(?:the )?(?:counters|timestamps|totals|indices|values|sequence numbers) never (?:reset|decrease|increase|overflow)(?=\s*(?:[.!?;)]|$))/gi,
      '$1',
    )
    .replace(/\bwithout (?:delegation|delegating|subagents?)\b(?=\s*(?:[.!?;]|$))/gi, '')
    .replace(/\buntil I say ["'“]?stop["'”]?(?=\s*(?:[.,!?;]|$))/gi, '')
    .replace(
      /\b(do not|don['’]?t|never|avoid) ([^.!?;]{1,350})(?=[.!?;]|$)/gi,
      (full, verb: string, clause: string) => (implementationConstraint(verb, clause) ? '' : full),
    )
  if (/^\s*(?:please\s+)?(?:implement|fix|update|edit|refactor|add|build)\b/i.test(request)) {
    request = request
      .replace(
        /\b(?:do not|don['’]?t|never) (?:edit|modify|touch|change) (?:any )?other files\b(?=\s*(?:[.!?;]|$))/gi,
        '',
      )
      .replace(
        /\b(?:delegate|assign|request) (?:a )?(?:nested )?read[- ]only (?:review|audit|research task)\b/gi,
        '',
      )
  }
  if (
    /\b(?:no (?:file (?:edits?|changes?|writes?)|shell(?: commands?)?|commands?)|(?:read|review|plan)[- ]only)\b/i.test(
      request,
    )
  )
    return 'This asks for read-only work. Edits and commands are off.'
  if (
    !reviewOnly(request) &&
    !/\b(?:review first|ask before (?:editing|writing|applying|making changes))\b/i.test(request)
  )
    return
  if (/\b(?:first|approval|approve|wait for|ask me|review|confirm|dry[- ]run)\b/i.test(request))
    return 'This asks for review before changes.'
  return 'This limits edits or commands. Check the request.'
}

// Only separate a standalone command ban when the request also explicitly
// asks for edits. This never grants shell, YOLO, ambient or automatic access.
export function agentEditsWithoutShell(text: string) {
  const rest = text.replace(
    /(^|[.!?;\n])\s*(?:no (?:shell(?: commands?)?|commands?)|do not run (?:any )?(?:shell )?commands)(?=\s*(?:[.!?;\n]|$))/gi,
    '$1',
  )
  return (
    rest !== text &&
    /(?:^|[.!?;\n])\s*(?:please\s+)?(?:only\s+)?(?:edit|implement|fix|modify|update|refactor|write|build|add|create)\s+\S/i.test(
      rest,
    ) &&
    !agentReviewReason(rest)
  )
}

export function agentReviewOnly(text: string) {
  return !!agentReviewReason(text)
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
