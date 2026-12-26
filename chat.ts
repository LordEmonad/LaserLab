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
  lastPacket?: number
  error?: string
  web: boolean
  audit?: string
  evidence?: string
  project?: string
  notes?: string
  actions: string[]
  steering?: { id: string; text: string; at: number; picked?: number; call?: number }[]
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
export type Conversation = { id: string; title: string; turns: ChatTurn[]; updated: number }
export type ChatList = (Pick<Conversation, 'id' | 'title' | 'updated'> & { running: boolean })[]
export const maxUpload = 12 * 1024 * 1024
export const maxText = 300000

// An approved copy becomes the continuation target. User-initiated folder
// changes still require a fresh conversation to avoid mixing unrelated roots.
export function latestCopy(c?: Conversation) {
  return c?.turns.findLast((t) => t.patch?.state === 'applied' && t.patch.copy?.project)?.patch?.copy
}
export function chatScope(c?: Conversation) {
  return latestCopy(c)?.project ?? c?.turns.find((t) => t.project)?.project
}
