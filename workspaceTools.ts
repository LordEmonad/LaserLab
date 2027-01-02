// Only destinations and review surfaces. A model cannot supply an argument to
// a command, bind a project, approve a charge, or start a scheduled run.
export const tools = {
  routines: 'Routines',
  browser: 'Browser task',
  computer: 'Computer task',
  preview: 'Preview',
  pinpoint: 'Point out an issue',
  checks: 'Local checks',
  files: 'Project files and notes',
  folder: 'Choose a project',
  branches: 'Branches',
  replay: 'Replay',
  history: 'Task history',
  apply: 'Review changes',
  undo: 'Review undo',
  diff: 'Review diff',
  audit: 'Audit setup',
  evidence: 'Audit evidence',
  overview: 'Overview',
  live: 'Live lab',
  findings: 'Findings',
  performance: 'Performance',
  visual: 'Visual tests',
  experiments: 'Experiments',
  benchmarks: 'Benchmarks',
  reports: 'Reports',
  projects: 'Projects',
  ecosystem: 'Ecosystem',
  settings: 'Settings',
  usage: 'Usage and limits',
  models: 'Choose model',
  compare: 'Compare models',
  permissions: 'Permissions',
  team: 'Agent team',
  web: 'Web search',
  search: 'Search chats',
  export: 'Export conversation',
  options: 'Conversation options',
  voice: 'Voice',
  attach: 'Attach files',
  library: 'Local library',
  recent: 'Latest local output',
  gallery: 'imgnAI gallery',
  studio: 'imgnAI studio',
  review: 'Review prepared media',
  tools: 'Available tools',
} as const
export type WorkspaceTool = keyof typeof tools
export const workspaceChoices = Object.keys(tools) as WorkspaceTool[]

// Prefer local handling of clear workspace commands, including when offline.
// Ambiguous creative and code turns stay with the selected language model.
export function commandWords(raw: string) {
  const words = raw
    .trim()
    .replaceAll('’', "'")
    .replace(/\s+/g, ' ')
    .replace(/[.!?\s]+$/, '')
  if (
    !words ||
    words.length > 2000 ||
    /^(?:["'“‘>]|(?:explain|describe|quote|translate|why|how(?! (?:many|much)\b)|what if|pretend|imagine|write|debug)\b)|[\x60{}<>]|\b(?:don'?t|do not|never|not yet|avoid|instead of|without opening|no need to)\b/i.test(
      words,
    )
  )
    return ''
  return words
    .replace(
      /^(?:(?:yo|hey|hey laser(?: ?lab| blue)?|ok(?:ay)?|please|pls|plz|now|just|actually|yeah|alright|bro|(?:can|could|would|will) (?:you|u|ya)|i (?:need|want) (?:you )?to)[,!. ]+)+/i,
      '',
    )
    .replace(/[, ]+(?:please|pls|plz|for me|thanks)$/i, '')
}

export function comparisonQuestion(raw: string) {
  const prefix =
    /^(?:compare (?:the |all |these )?(?:models|answers|responses)|ask (?:all |every )(?:the |three )?models?)\b/i.exec(
      commandWords(raw),
    )?.[0]
  if (!prefix) return ''
  // Keep the question's punctuation, spacing and capitalization intact.
  const head = new RegExp('\\b' + prefix.split(' ').join('\\s+') + '\\b', 'i').exec(raw)
  return head
    ? raw
        .slice(head.index + head[0].length)
        .replace(/^\s*(?:(?:about|on|this)\s*:\s*|(?:about|on)\s+|[:,–-]\s*)?/i, '')
        .trim()
    : ''
}

// Named Team commands still open the separate, fixed-size review workflow.
// Ordinary requests to delegate are sent to the selected chat model.
const teamPrefix =
  /^(?:(?:(?:open|start|use|ask|run|launch|have) (?:an? |the |your )?)?(?:agent team|team of agents)|\/team)(?=$|\s|:)/i
// Reused Team prompts can contain code, negations or more than 2,000 characters.
// Parse an explicit command before applying the conversational heuristics.
const explicitTeam = /^\s*\/team(?=$|\s|:)(?:\s+([23])(?=$|\s|:))?:?\s*/i

export function delegationIntent(raw: string) {
  const s = commandWords(raw)
  if (!s || teamPrefix.test(s)) return false
  return /^(?:(?:spin up|start|spawn|launch|use|run|ask|have|create|dispatch|call|send|deploy|assign|delegate to) (?:an? |your |the |some |several |a few |a couple of |multiple |one |two |three |four |five |six |seven |eight |nine |ten |eleven |twelve |\d+(?:\/\d+)? )?(?:(?:independent|parallel|nested|separate|research) ){0,3}(?:sub[ -]?agents?|agents?)(?!\.\w| (?:mode|settings|permissions|config|tools?)\b)|swarm (?:this|it))\b/i.test(
    s,
  )
}

export function teamRequest(raw: string) {
  const typed = explicitTeam.exec(raw)
  if (typed)
    return {
      size: typed[1] === '3' ? (3 as const) : (2 as const),
      goal: raw.slice(typed[0].length).trim(),
    }
  const s = commandWords(raw)
  const prefix = teamPrefix.exec(s)?.[0]
  if (!prefix) return { size: 2 as const, goal: raw }
  const head = new RegExp(prefix.split(' ').join('\\s+') + '(?=$|\\s|:)', 'i').exec(raw)
  const rest = head ? raw.slice(head.index + head[0].length).trimStart() : ''
  const count = prefix.toLowerCase() === '/team' ? /^([23])(?=\s|:|$)/.exec(rest)?.[1] : undefined
  return {
    size: count === '3' ? (3 as const) : (2 as const),
    goal: rest
      .slice(count ? 1 : 0)
      .replace(/^\s*(?:to\b)?[ ,:–-]*/i, '')
      .trim(),
  }
}

const pages: [WorkspaceTool, RegExp][] = [
  ['tools', /^(?:(?:available|all) )?(?:workspace )?(?:tools|capabilities|shortcuts)$/i],
  [
    'library',
    /^(?:(?:local|media|image|music|video) )*(?:library|renders|generations|downloads|local gallery|generated (?:images|videos|media|music))$/i,
  ],
  ['gallery', /^(?:imgn(?:ai)? |cloud )?gallery$/i],
  ['studio', /^imgn(?:ai)?(?: studio)?$/i],
  [
    'usage',
    /^(?:(?:api|model|credit|token|workspace|imgn(?:ai)?) )?(?:costs?|credits?|usage|spend(?:ing)?|balance|budget|limits?)(?: and (?:limits|balance|usage))?$/i,
  ],
  ['models', /^(?:model|models|model picker|model list|chat models)$/i],
  [
    'settings',
    /^(?:(?:model|account|workspace|spending|video|chat|image|voice|provider) )?(?:settings|defaults|preferences|configuration|api keys?)$/i,
  ],
  ['options', /^(?:chat|conversation) (?:settings|options|menu)$/i],
  ['search', /^(?:conversation|chat)s?(?: history| search)?$/i],
  ['folder', /^(?:(?:code|project|local) )?(?:folder|repo(?:sitory)?|codebase|workspace folder)$/i],
  ['projects', /^(?:all )?projects$/i],
  ['evidence', /^(?:previous |recent |past )?(?:audit evidence|audits|audit history)$/i],
  ['branches', /^(?:task studio|worktrees?|branches|git branches)$/i],
  ['history', /^(?:task|job|run) history$/i],
  ['overview', /^(?:audit )?overview$/i],
  ['live', /^(?:live lab|active audit|running audit)$/i],
  ['findings', /^(?:audit )?findings$/i],
  ['performance', /^(?:audit )?(?:performance|metrics)$/i],
  ['visual', /^visual (?:tests?|diffs?|comparison)$/i],
  ['experiments', /^experiments?$/i],
  ['benchmarks', /^(?:model )?benchmarks?$/i],
  ['reports', /^(?:(?:audit|last|latest|recent|test) )*reports?$/i],
  ['ecosystem', /^ecosystem$/i],
  ['voice', /^(?:dictation|voice(?: (?:chat|input|mode|conversation))?|live voice|mic(?:rophone)?)$/i],
  ['compare', /^(?:compare models|model comparison)$/i],
]
export function navigationIntent(raw: string): WorkspaceTool | undefined {
  if (explicitTeam.test(raw)) return 'team'
  const s = commandWords(raw)
  if (!s) return
  if (
    /^(?:open |show |change |set )?(?:(?:tool|agent) )?(?:permissions|hands[- ]free(?: mode)?|approval settings)$/i.test(
      s,
    )
  )
    return 'permissions'
  if (teamPrefix.test(s)) return 'team'
  if (/^(?:what tools (?:can you use|are available|do you have)|help me (?:use|navigate) laserlab)$/i.test(s))
    return 'tools'
  if (
    /^(?:how much (?:have i spent|did (?:i|we) spend)|(?:how many|what) credits (?:do i have|are left)|what(?:'s| is) my (?:balance|budget|usage))(?: left| remaining| so far)?$/i.test(
      s,
    )
  )
    return 'usage'
  if (
    /^(?:export|save|download) (?:this |the |our |my )?(?:chat|conversation|thread|transcript)(?: as (?:markdown|md))?$/i.test(
      s,
    )
  )
    return 'export'
  if (
    /^(?:attach|upload|add|pick|select) (?:a |some |an? )?(?:files?|an? upload|pdf|attachment|screenshot)$/i.test(
      s,
    )
  )
    return 'attach'
  if (
    /^(?:find|search|look (?:up|for)) (?:my |the |our |a |all )?(?:chats?|conversations?|threads?)(?:\b.*)$/i.test(
      s,
    )
  )
    return 'search'
  if (
    /^(?:compare (?:the |all |these )?(?:models|answers|responses)|ask (?:all |every )(?:the |three )?models?)\b(?! (?:in|for|of|from) (?:python|javascript|my|the code))/i.test(
      s,
    )
  )
    return 'compare'
  if (
    /^(?:(?:search|check|browse|use|look (?:it )?up (?:on )?|research (?:on )?) *(?:the )?(?:web|internet|online)\b|web search\b|google\s+(?!(?:maps|chrome|calendar|drive|sheets|docs|cloud|play|fonts)\b)|look (?:this |that |it )?up (?:on (?:the )?web|online)\b|(?:research|find) .+ (?:on the web|online|with sources)$)/i.test(
      s,
    )
  )
    return 'web'
  if (
    /^(?:go ahead and |now )?(?:review|generate|render|run|make|queue|do) (?:it|that|this|the (?:image|video|song|track|brief|render))(?: now| as is| locally)?$/i.test(
      s,
    )
  )
    return 'review'
  if (
    /^(?:start|enable|turn on|use|switch to) (?:live voice|voice(?: (?:mode|chat))?|dictation|(?:the )?microphone)$/i.test(
      s,
    )
  )
    return 'voice'
  if (
    /^(?:connect|choose|attach|select|switch|change|pick) (?:a |the |my |an? )?(?:project |local )?(?:folder|repo(?:sitory)?|project)$/i.test(
      s,
    )
  )
    return 'folder'
  if (/^(?:change|switch|choose|pick) (?:the |my |a )?(?:chat )?models?$/i.test(s)) return 'models'
  if (
    /^(?:play|watch|show|see|open|download|pull up|listen to)(?: me)? (?:my |the |our )?(?:most recent|last|latest|previous) (?:song|clip|video|track|image|photo|render|audio|result|poster|output)$/i.test(
      s,
    )
  )
    return 'recent'
  const dest = s.replace(
    /^(?:take me to|bring (?:me )?(?:to|up)|open(?: up)?|launch|see|view|check|go to|pull up|show(?: me)?|display|let me see|switch to|where(?:'s| is| are)) (?:the |my |a |our |this |all my )?/i,
    '',
  )
  if (s === dest && !/^\/(?:settings|library|models|tools|voice|projects|gallery|reports|routines)$/i.test(s))
    return
  if (s === '/routines') return 'routines'
  return pages.find(([, p]) => p.test(dest.replace(/^\//, '')))?.[0]
}

// UI approvals and sensitive account operations always stay under user control.
export const modelActions = workspaceChoices.filter(
  (x) =>
    ![
      'team',
      'permissions',
      'attach',
      'export',
      'options',
      'apply',
      'undo',
      'review',
      'usage',
      'web',
      'compare',
      'search',
    ].includes(x),
)
export function suggestedTool(raw: string): WorkspaceTool | undefined {
  try {
    const data = JSON.parse(raw)
    if (data && Object.keys(data).length === 1 && modelActions.includes(data.action)) return data.action
  } catch {}
}
