// Handle explicit local preview commands before a paid text turn. Code,
// questions about previews and mixed edit requests stay in ordinary chat.
export function previewIntent(text: string) {
  const query = text.trim().replace(/[.!?\s]+$/, '')
  if (!query || query.length > 1000 || /https?:\/\/|`|[{}<>]/i.test(query)) return
  const match =
    /^(?:(?:can|could|would) you |(?:i (?:need|want) (?:you )?to ))?(?:please )?(?:\/preview|(?:start|open|launch|show|run)(?: me)? (?:(?:the|my|this|a) )?(?:(?:built[- ]in|project|local|game|app|browser|site) )*preview|preview (?:this|my|the) (?:game|app|project|site|website)(?: in (?:the )?(?:laser ?lab|built[- ]in) browser)?)\b/i.exec(
      query,
    )
  if (!match) return
  const next = query
    .slice(match[0].length)
    .trim()
    .replace(/^[,.:;–—-]\s*/, '')
    .replace(/^and\s+/i, '')
  if (!next || /^please$/i.test(next)) return 'preview'
  if (
    /^(?:inspect|playtest|test|check|take (?:a )?screenshot|look for|verify|try|click|report|find)\b/i.test(
      next,
    ) &&
    !/\b(?:edit|fix|implement|change|apply|patch|rewrite|refactor|commit)\b/i.test(next)
  )
    return 'inspect'
}
