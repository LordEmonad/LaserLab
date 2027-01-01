export type Attachment = { name: string; text?: string; image?: string }
export type CodeCheck = { name: string; before: string; after: string; detail: string }
export type CodePatch = {
  diff: string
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
export type ChatTurn = {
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
  activity?: { at: number; label: string; detail?: string; problem?: boolean }[]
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
  const detail = t.patch
    ? t.patch.blocked
      ? 'Draft blocked by checks'
      : t.patch.state === 'applied'
        ? 'Changes applied'
        : t.patch.paths.length +
          (t.patch.paths.length === 1 ? ' file in draft' : ' files in draft') +
          ' · Awaiting review'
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
