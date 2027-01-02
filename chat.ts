import { casualMessage } from './agentIntent'
import { privateDelegation } from './mediaPlan'

export type Attachment = { name: string; text?: string; image?: string }
export type CodeCheck = { name: string; before: string; after: string; detail: string }
export type CodePatch = {
  diff: string
  appliedOrder?: number
  paths: string[]
  checks: CodeCheck[]
  baseline: number
  candidate: number
  notes: string[]
  blocked?: string
  previewable?: boolean
  state: 'pending' | 'applied' | 'undone'
  files?: { file: string; before: string | null; after: string }[]
  root?: string
  directories?: string[]
  copy?: {
    name: string
    count: number
    assets: number
    bytes: number
    hash: string
    project?: string
    masked: string[]
    omitted: string[]
  }
}
export type AgentRequestStats = {
  effort: string
  reasoningUpdates: number
  toolUpdates: number
  toolChars: number
  answerChars: number
  firstPacket?: number
  firstOutput?: number
  firstTool?: number
  lastPacket?: number
  lastOutput?: number
  headersAt?: number
  queueMs?: number
  preparationMs?: number
}
export type TurnEvent = {
  requestStats?: AgentRequestStats
  interrupted?: true
  at: number
  label: string
  detail?: string
  problem?: boolean
  tool?: string
  args?: string
  result?: string
  end?: number
}
export type AgentLimits = { depth: number; total: number; parallel: number }
export type BackgroundRef = { chat: string; turn: string; description: string }
export type AgentRun = {
  mode?: 'research' | 'draft' | 'work'
  specialist?: string
  resumes?: number
  followup?: string
  continuedFrom?: string
  history?: { prompt: string; steering?: string; answer: string }[]
  changes?: CodePatch[]
  id: string
  parent?: string
  depth: number
  description: string
  prompt: string
  agent: string
  model: string
  start: number
  end?: number
  status: 'queued' | 'running' | 'waiting' | 'pausing' | 'paused' | 'done' | 'failed' | 'stopped'
  answer: string
  error?: string
  activity: TurnEvent[]
  usage: Pick<ChatTurn['usage'], 'calls' | 'cost' | 'input' | 'output' | 'cached' | 'searches'>
}
export type AgentJob = {
  yolo: boolean
  persistent: boolean
  swarm?: boolean
  forked?: true
  round: number
  wakeAt?: number
  state: 'working' | 'resting' | 'reviewing' | 'complete' | 'blocked' | 'limited' | 'stopped' | 'failed'
}
export type ChatTurn = {
  engine?: 'opencode'
  continueAgent?: string
  resumeJob?: string
  includeJobResults?: boolean
  job?: AgentJob
  agents?: AgentRun[]
  allowAgentEdits?: boolean
  allowAgentShell?: boolean
  backgrounds?: BackgroundRef[]
  backgroundReports?: string[]
  background?: { chat?: string; turn?: string; description: string; specialist?: string }
  agentLimits?: AgentLimits
  auto?: import('./pilot').AutoTask
  team?: import('./server/team').TeamRun
  workspaceTool?: import('./workspaceTools').WorkspaceTool
  localOnly?: boolean
  mediaTarget?: import('./mediaPlan').MediaTarget
  mediaPlan?: import('./mediaPlan').MediaPlan
  localDraft?: import('./localHandoff').LocalDraft
  imgn?: {
    kind: 'image' | 'video' | 'text'
    name: string
    urls?: string[]
    credits?: number
    job: string
    requestId?: string
  }
  id: string
  prompt: string
  attachments: Attachment[]
  model: string
  effort: string
  voice?: boolean
  answer: string
  start: number
  end?: number
  status: string
  codexModel?: string
  codexImages?: boolean
  reportedModel?: string
  lastPacket?: number
  lastOutput?: number
  responseBytes?: number
  playMode?: import('./playtest').PlayMode
  shell?: boolean
  planMode?: boolean
  agent?: string
  todos?: { content: string; status: 'pending' | 'in_progress' | 'completed' }[]
  playtests?: import('./playtest').PlayReport[]
  playFrames?: Record<string, string[]>
  liveSteer?: boolean
  previewDuringReply?: boolean
  recoverableDraft?: boolean
  error?: string
  web: boolean
  webLimit?: number
  audit?: string
  evidence?: string
  project?: string
  /** Active folder switch performed by the agent (open_project). */
  projectSwitch?: { project: string; name: string }
  notes?: string
  actions: string[]
  steering?: {
    id: string
    text: string
    at: number
    picked?: number
    call?: number
    sending?: boolean
    live?: boolean
    uncertain?: boolean
  }[]
  priorDrafts?: { diff: string; paths: string[] }[]
  activity?: TurnEvent[]
  patch?: CodePatch
  sources: { url: string; title: string }[]
  omitted: number
  usage: {
    input: number
    cached: number
    output: number
    cost: number
    hold: number
    searches: number
    calls: number
  }
}
// The composer selects the engine separately from access. Grant flags are
// never inferred from model text and are still checked by the server.
export function useOpenCode(input: {
  model: string
  prompt: string
  project?: string
  web: boolean
  agentLimits?: AgentLimits
  allowAgentEdits?: boolean
  allowAgentShell?: boolean
  allowShell?: boolean
  persistent?: boolean
  swarm?: boolean
  yolo?: boolean
}) {
  const text = input.prompt.trim()
  if (
    input.model !== 'fortytwo/laser-blue' ||
    !input.project ||
    !input.agentLimits?.depth ||
    input.web ||
    !text ||
    text.length > 20000 ||
    text.includes('\0') ||
    text.startsWith('/') ||
    casualMessage(text) ||
    privateDelegation(text) ||
    statusQuestion(text)
  )
    return false
  // Keep standalone general questions and creative requests in chat. Avoid
  // imposing a coding keyword on a follow-up like “try the other approach”.
  const request = text
    .replace(/[’]/g, "'")
    .replace(/^(?:(?:hi|hey|hello|please|can you|could you|would you)[\s,!]+)+/i, '')
  const general =
    /^(?:what(?:'s| is| are| was| were| time| year| day)|who (?:is|was|wrote)|where (?:is|was)|when (?:was|is|did)|how (?:many|much)|why is)\b/i.test(
      request,
    )
  const creative =
    /^(?:(?:tell|give|show|write|draft|compose|make|create|recommend|suggest|plan|generate) (?:me )?(?:(?:a|an|some|the|short|funny|quick|new|good|my) )*(?:jokes?|poems?|stories|story|haikus?|songs?|lyrics|emails?|recipes?|trips?|vacations?|itinerar(?:y|ies)|movies?|books?)|translate|let['’]?s (?:just )?chat)\b/i.test(
      request,
    )
  const arithmetic = /^(?:calculate\s+)?[\d\s().]+[+*/%×÷-][\d\s().+*/%×÷?-]+$/.test(request)
  if (arithmetic) return false
  if (!general && !creative) return true
  if (general && /^what(?:'s| is| are) (?:next|left|broken|wrong|failing|this|these)\b/i.test(request))
    return true
  return /\b(?:project|repo(?:sitory)?|code(?:base)?|app|component|modules?|functions?|class|api|bug|tests?|source|files?|folder|branch|commit|diff|build|implementation|dependencies|config|endpoint|method|route|pages?|layout|ui|css|html|typescript|javascript|python|readme)\b|\w+\.[a-z][a-z0-9]{0,7}\b/i.test(
    request,
  )
}

// Only standalone progress questions are local. Never swallow a change request.
export function statusQuestion(raw: string) {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[?!.…]+$/, '')
    .replace(/^(?:hey|please|pls|yo)[, ]+/, '')
    .replace(/[, ]+(?:please|pls)$/, '')
  return /^(?:(?:quick |current |any |what(?:'s| is) (?:the |your )?|give me (?:a |an )?|show (?:me )?(?:the )?|check (?:the )?)?(?:status|progress|update|updates|progress update|status update|eta)|how(?:'s| is) (?:it|that|this|the run|the build) (?:going|coming|coming along|doing)|how much longer|how long (?:left|remaining)|(?:are you |is it )?(?:still )?(?:working|running|stuck|done|there)|what are you doing|what(?:'s| is) happening|where are we(?: at)?)$/.test(
    text,
  )
}

export function runSummary(t: ChatTurn) {
  const queued = t.steering?.filter((s) => !s.picked && !s.sending && !s.uncertain).length ?? 0
  const codex = t.model === 'codex/chatgpt'
  const preparing = t.status === 'Preparing response'
  const stage =
    t.status === 'Model processing'
      ? 'Thinking'
      : preparing
        ? t.patch
          ? 'Writing the summary'
          : 'Writing a response'
        : t.status
  const metric = t.responseBytes
    ? (t.responseBytes < 1024
        ? t.responseBytes + ' B'
        : Number((t.responseBytes / 1024).toFixed(1)) + ' KiB') + ' received'
    : codex && (preparing || t.status === 'Model processing')
      ? t.activity?.findLast((e) => e.label === t.status)?.detail
      : undefined
  const edited = new Set(
    t.agents?.flatMap((a) => a.changes?.filter((p) => p.state === 'applied').flatMap((p) => p.paths) ?? []),
  ).size
  const commands = t.agents?.some((a) => a.activity.some((e) => e.tool === 'run_shell'))
  const agentDetail =
    t.job?.state === 'resting'
      ? 'Waiting for the next check. No model requests while resting.'
      : edited
        ? edited +
          (edited === 1 ? ' file changed' : ' files changed') +
          ' by agents. Inspect the changes in the agent tree.'
        : commands
          ? 'Commands can change files directly. Check the recorded output.'
          : t.job || t.background
            ? t.allowAgentEdits || t.allowAgentShell
              ? 'Agents can act directly. Follow their work in the agent tree.'
              : 'Read-only agent work.'
            : undefined
  const detail = t.patch
    ? t.patch.blocked
      ? 'Draft blocked by checks'
      : t.patch.state === 'applied'
        ? 'Changes applied'
        : t.patch.paths.length +
          (t.patch.paths.length === 1 ? ' file in draft' : ' files in draft') +
          ' · Awaiting review'
    : agentDetail
      ? agentDetail
      : t.status.includes('Checking')
        ? 'Running local checks on the proposed edits.'
        : preparing && t.project
          ? 'Waiting for the full response before checking proposed changes.'
          : t.project && !t.team
            ? 'No draft yet. Your project is unchanged.'
            : t.mediaTarget
              ? 'Preparing a brief for review.'
              : undefined
  return { stage, metric, detail, queued }
}

// The persisted patch is authoritative. Keep a conflicting original reply
// accessible for review without presenting it as a successful write.
export function claimsSaved(answer: string) {
  return /\b(?:i|we)(?:['’]ve| have)? (?:successfully |already |just )?(?:applied|saved|wrote|committed) (?:your |my |the |these |a |all )?(?:proposed |requested |new |updated )?(?:edits?|changes?|files?|patch|draft|fix(?:es)?|code|index\.html)\b|(?<!\bno )\b(?:edit|change|file|patch|draft|fix|code|index\.html)s? (?:(?:has|have) been |is |are |was |were )?(?:successfully |now |already )?(?:applied|saved|written|committed)\b/i.test(
    answer,
  )
}

export type Conversation = {
  id: string
  title: string
  turns: ChatTurn[]
  updated: number
  /** Summary of the oldest `summarized` turns after compaction. */
  summary?: string
  summarized?: number
}
export type ChatList = (Pick<Conversation, 'id' | 'title' | 'updated'> & { running: boolean })[]
export const maxUpload = 12 * 1024 * 1024
export const maxText = 300000

// An approved copy becomes the continuation target, and an agent-requested
// folder switch (open_project) moves the conversation to the new project.
// User-initiated folder changes still require a fresh conversation.
export function latestCopy(c?: Conversation) {
  return c?.turns.findLast((t) => t.patch?.state === 'applied' && t.patch.copy?.project)?.patch?.copy
}
export function latestProjectChange(c?: Conversation) {
  let change: { project: string; name?: string; kind: 'copy' | 'switch' } | undefined
  for (const t of c?.turns ?? []) {
    if (t.patch?.state === 'applied' && t.patch.copy?.project)
      change = { project: t.patch.copy.project, name: t.patch.copy.name, kind: 'copy' }
    if (t.projectSwitch?.project)
      change = { project: t.projectSwitch.project, name: t.projectSwitch.name, kind: 'switch' }
  }
  return change
}
export function chatScope(c?: Conversation) {
  return latestProjectChange(c)?.project ?? c?.turns.find((t) => t.project)?.project
}

export const agentFinished = (run: AgentRun) => ['done', 'failed', 'stopped'].includes(run.status)

// Recovery starts a fresh turn in the original conversation. Copied jobs and
// independently linked workers must never become a source of saved results.
export function canResumeJob(t: ChatTurn): boolean {
  return !!(
    t.end &&
    t.job &&
    t.engine !== 'opencode' &&
    ['stopped', 'failed', 'limited', 'blocked'].includes(t.job.state) &&
    !t.job.forked &&
    !t.background?.chat &&
    !t.notes &&
    !t.attachments?.length &&
    !t.localOnly &&
    !t.localDraft &&
    !t.projectSwitch
  )
}

export const skippedVerification = 'Skipped duplicate verification'

// Shell commands reported by every agent in the turn, including nested ones.
// An open command is still running unless its agent or the whole turn ended,
// in which case the result never arrived and the command was interrupted.
export function agentCommandCounts(turn: ChatTurn) {
  const counts = { total: 0, running: 0, failed: 0, interrupted: 0 }
  const turnEnded = turn.end != null
  for (const agent of turn.agents ?? []) {
    const ended = turnEnded || agent.end != null || agentFinished(agent)
    for (const event of agent.activity ?? []) {
      if (event.tool !== 'run_shell' || event.label === skippedVerification) continue
      counts.total += 1
      if (event.interrupted) {
        counts.interrupted += 1
      } else if (event.end == null) {
        if (ended) counts.interrupted += 1
        else counts.running += 1
      } else if (event.problem) counts.failed += 1
    }
  }
  return counts
}
