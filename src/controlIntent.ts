import type { ControlTarget } from '../control'

type Mode = 'browser' | 'computer'
export type ControlLaunch = {
  project?: string
  reveal?: () => void
  request?: string
  targetKind?: Mode
  handsFree?: boolean
}

const lead =
  /^(?:(?:hey(?: laser(?: ?lab| blue)?)?|please|pls|plz|yo|now|just|actually|yeah|alright|bro|ok(?:ay)?|(?:can|could|would|will) (?:you|u|ya)|i (?:want|need) (?:you )?to|go ahead and)[\s,!.]+)+/i
const browser =
  /^(?:(?:use|open|launch|start|control|drive|run|try|test|show|in|with|using)\s+(?:me\s+)?(?:(?:the|a|your|our|my|this|an)\s+)?(?:(?:laser\s?lab|built[- ]in|isolated|practice|project|test|web|demo)\s+)*(?:browser(?:\s+(?:control|practice|demo|tool|panel|window|use))?|mission control|flight deck)|\/browser)\b/i
const computer =
  /^(?:(?:use|open|launch|start|control|connect to|show|in|with|using)\s+(?:me\s+)?(?:(?:the|a|your|our|my|this|an)\s+)?(?:(?:laser\s?lab|built[- ]in|windows|practice|test)\s+)*(?:computer(?:\s+(?:use|control|practice(?: window| desk)?|tool|panel))?|practice (?:desk|window)|calculator|notepad|windows control)|\/computer)\b/i
const action =
  /^(?:check|test|inspect|verify|visit|open|navigate|go|click|select|choose|tap|press|type|enter|put|fill|scroll|read|find|show|tell|look|try|run|report|playtest|explore|capture|take|launch|list|connect|play|describe|compare|wait|search|see|make sure)\b/i
const browserContext =
  /\s+(?:in|using|with|on) (?:the |a |your |our |my )?(?:(?:built[- ]in|practice|project|laser\s?lab|web|isolated) )*browser(?=$|[.,!?]| (?:and|then)\b)/i
const computerContext =
  /\s+(?:in|using|with|on) (?:the |a |your |our |my )?(?:windows )?(?:computer|calculator|notepad|practice (?:desk|window))(?=$|[.,!?]| (?:and|then)\b)/i
const site = /https?:\/\/[^\s"'<>\x60]+/gi
const bareWeb =
  /^(?:(?:open|visit|browse|navigate to|go to|at)\s+)?((?:[a-z0-9-]+\.)+(?:com|org|net|edu|io|dev|app|ai|lol|co|gov|uk|xyz)\b(?:[/?#:][^\s"'<>\x60]*)?)(?=[\s,.;!]|$)/i
const clean = (s: string) => s.trim().replace(lead, '').replace(/\s+/g, ' ')
const tail = (s: string) =>
  s
    .trim()
    .replace(/^[,.;:!?–—-]+\s*/, '')
    .replace(/^(?:(?:and|then|to|please)\b[\s,]*)+/i, '')
    .trim()

// Detect only direct actions in the current message. Never inspect attachment
// bodies, previous answers, or incidental mentions when choosing a tool.
export function controlIntent(raw: string): Mode | undefined {
  if (
    raw.length > 1000 ||
    /[\x60{}<>]|~~~|Browser & computer · Session summary|(?:^|\n)\s*(?:#|[-*]\s|\/\/)/i.test(raw)
  )
    return
  const s = clean(raw)
  if (
    !s ||
    /\b(?:don['’]?t|do not|never|avoid|instead of|without|not yet|no need to|no longer|pretend|simulate|hypothetically|explain|tutorial|what if|how (?:can|do|to)|write (?:a |the )?(?:test|function|script|guide|prompt)|apis?|javascript|typescript|playwright|puppeteer|selenium|code|source files?|implement|fix|debug|refactor|patch|rewrite|commit|deploy|compile|install|unit tests?|extension|programmatically)\b/i.test(
      s,
    )
  )
    return
  const direct = browser.exec(s) ?? computer.exec(s)
  if (direct) {
    const rest = s.slice(direct[0].length)
    if (/^\.\w/.test(rest)) return
    const task = tail(rest)
    if (
      task &&
      !action.test(task) &&
      !bareWeb.test(task) &&
      !/^(?:https?:\/\/|for |in |on |at |with |practice\b|my project\b|this project\b|calculator\b|notepad\b)/i.test(
        task,
      ) &&
      !direct[0].startsWith('/')
    )
      return
    return browser.test(direct[0]) ? 'browser' : 'computer'
  }
  if (
    /^(?:open|visit|browse|navigate to|go to|inspect|test|check)\s+https?:\/\//i.test(s) ||
    (/^(?:open|visit|browse|navigate to|go to)\s+/i.test(s) && bareWeb.test(s))
  )
    return 'browser'
  if (/^(?:browser|computer)\s*:\s*\S/i.test(s)) return /^browser/i.test(s) ? 'browser' : 'computer'
  if (!action.test(s)) return
  if (
    browserContext.test(s) ||
    (/\b(?:pilot name|launch mission)\b/i.test(s) && /\b(?:europa|luna|titan)\b/i.test(s))
  )
    return 'browser'
  if (
    computerContext.test(s) &&
    /^(?:type|enter|click|press|select|choose|open|connect|list|fill)\b/i.test(s)
  )
    return 'computer'
}

type Preset = { kind: ControlTarget['kind']; site: string; goal: string }

// Parsing a handoff creates a local draft. Permission to act is separate.
export function controlPreset(raw: string, mode: Mode, hasProject: boolean): Preset {
  const s = clean(raw)
  const prefix = mode === 'browser' ? browser : computer
  let goal = tail(s.replace(prefix, '').replace(/^(?:browser|computer)\s*:/i, ''))
  const bare = mode === 'browser' && bareWeb.exec(goal)
  if (bare) goal = goal.replace(bare[1], () => 'https://' + bare[1])
  const websites = goal.match(site) ?? []
  const address = websites.length === 1 ? websites[0].replace(/[.,;!]+$/, '') : ''
  const practice =
    /\b(?:practice|mission control|flight deck|browser demo|demo browser|show message)\b/i.test(s)
  const project = /\b(?:project|repository|folder|preview|this (?:app|game|site))\b/i.test(s)
  let kind: Preset['kind']
  if (mode === 'computer') {
    kind = !practice && /\b(?:calculator|notepad|open windows?|running apps?)\b/i.test(s) ? 'windows' : 'desk'
  } else if (websites.length || /\b(?:public (?:site|page|website)|web address)\b/i.test(s)) kind = 'web'
  else if (practice) kind = 'demo'
  else if (project) kind = 'project'
  else if (/\b(?:pilot name|launch mission)\b/i.test(s)) kind = 'demo'
  else if (hasProject) kind = 'project'
  else kind = /\b(?:website|site|web page|webpage)\b/i.test(s) ? 'web' : 'demo'
  // URLs belong to the local target field only. The paid planner gets a
  // separate instruction and the existing filtered observation.
  if (websites.length)
    goal = tail(
      goal
        .replace(/^(?:(?:open|visit|browse|navigate|go|to|at)\s+)+(?=https?:\/\/)/i, '')
        .replace(site, '')
        .trim(),
    )
  goal = tail((' ' + goal).replace(mode === 'browser' ? browserContext : computerContext, ''))
  const context =
    /^(?:(?:open|use|start|launch|go to|in|on|for|with)\s+)?(?:(?:the|a|my|this|current|selected|connected|windows)\s+)*(?:practice(?: (?:mode|page|window|desk))?|mission control|project(?: preview)?|preview|calculator|notepad)(?=$|[\s,.:;])/i.exec(
      goal,
    )
  if (context) {
    const task = tail(goal.slice(context[0].length))
    if (!task || action.test(task)) goal = task
  }
  return { kind, site: kind === 'web' ? address : '', goal: tail(goal).slice(0, 1000) }
}

// Hands-free permission covers one explicit mission on one isolated target.
// Never infer authorization from a fallback preset, an attachment or the last
// connected project. A rejected handoff still opens as an editable draft.
export function browserMission(raw: string, project?: string) {
  if (controlIntent(raw) !== 'browser') return
  if (
    /(?:\/\/|@|\b[\w-]+\.[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:localhost|https?|windows|notepad|calculator|computer|website|web page|public|credentials?|passwords?|secrets?|tokens?|private|offline|local[- ]only|manual(?:ly)?|review|approval|ask (?:me|first)|stop before|read[- ]only|dry[- ]run|no (?:spend|charge|cost|payment|paid|money|cloud)|free only)\b)/i.test(
      raw,
    )
  )
    return
  const { kind, site, goal } = controlPreset(raw, 'browser', !!project)
  if (site || !action.test(goal)) return
  const practice =
    /\b(?:practice|browser demo|demo browser|mission control|flight deck|pilot name|launch mission)\b/i.test(
      raw,
    )
  const local = /\b(?:project|repository|folder|preview|this (?:app|game|site))\b/i.test(raw)
  if (practice === local) return
  if (practice && kind === 'demo') return { target: { kind, value: '' }, goal }
  if (
    local &&
    kind === 'project' &&
    project &&
    /\b(?:(?:my|the|this|current|selected|active|connected|local)\s+(?:project|repository|folder|preview)|project browser|this (?:app|game|site))\b/i.test(
      raw,
    ) &&
    !/\b(?:another|other|different|named|called)\b/i.test(raw)
  )
    return { target: { kind, value: project }, goal }
}

export const browserStepCap = 0.01
export function browserSteps(available: number) {
  return available + 1e-9 >= browserStepCap ? Math.min(6, Math.floor((available + 1e-9) / browserStepCap)) : 0
}
