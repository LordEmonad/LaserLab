// Shared, credential-free shapes. POST bodies are validated by server/imgn.ts.
export type Kind = 'image' | 'video' | 'text'
export type Model = {
  id: string
  name: string
  kind: Kind
  description?: string
  premium?: boolean
  disabledReason?: string
  videoReference?: boolean
  price?: string
  maxTextCharge?: { context: number; reply: number; inputRate: number; outputRate: number }
  estimates?: { tier: string; seconds?: number; credits: number; input?: number; extension?: number }[]
  reference?: boolean
  requiresReference?: boolean
  options?: { key: string; label: string; choices: string[]; default?: string }[]
}
export type Defaults = Record<Kind, string>
export type ImgnSettings = {
  revision: number
  creditLimit?: number | null
  spent?: number
  reserved?: number
  enabled: boolean
  configured: boolean
  storage: 'environment' | 'session' | 'windows' | 'none'
  canRemember: boolean
  defaults: Defaults
}
export type Configure = {
  revision: number
  creditLimit?: number | null
  enabled: boolean
  key?: string
  secret?: string
  remember?: boolean
  forget?: boolean
  defaults?: Defaults
}
export type H3Reference = { source: string; name: string; role: string }
export type H3Recipe = {
  options: Record<string, string>
  references: { slot: string; name: string; role: string; hash: string }[]
  firstFrame?: string
  continuation?: string
}
export type Generate = {
  // Required at the HTTP approval boundary. Never sent to Katana.
  revision?: number
  autoCredits?: number
  chat?: { id?: string; parent?: string }
  kind: Kind
  model: string
  prompt: string
  reference?: string
  h3References?: H3Reference[]
  h3Continuation?: string
  history?: { role: 'user' | 'assistant'; content: string }[]
  options?: Record<string, string>
  paid: true
  id: string
}
export type Output = {
  status: 'pending' | 'complete' | 'failed'
  requestId?: string
  text?: string
  urls?: string[]
  error?: string
  credits?: number
  pollAfterSeconds?: number
}
export type ImgnJob = Output & { h3?: H3Recipe; chatId?: string; id: string; kind: Kind; model: string }
export type KatanaAuth = { key: string; secret: string }
export const initialModels: Defaults = {
  image: 'gpt-image-2-6-sunburst',
  video: 'imgn-h3',
  text: 'minimax-m4',
}
// GET /api/imgn/settings -> ImgnSettings; POST /api/imgn/settings Configure -> ImgnSettings
// GET /api/imgn/models -> Model[]; POST /api/imgn/generate Generate -> ImgnJob
// GET /api/imgn/jobs/:id -> ImgnJob; urls are upstream https signed links, external open/download, no auto-fetch of arbitrary URLs.
// server/katana.ts exports async catalog():Promise<Model[]>; generate(auth:KatanaAuth,task:Generate):Promise<Output>; poll(auth:KatanaAuth,requestId:string):Promise<Output>.
// server/imgn.ts exports mountImgn(app:Express), config and routes. Prefix /api/imgn/, use express.json({limit:'13mb'}) here, parent skips JSON parsing. No keys in responses.

export function h3ReferenceIssue(name: string, role: string): string | undefined {
  if (!name?.trim() || name.length > 100 || !role?.trim() || role.length > 160)
    return 'Give each image a name up to 100 characters and a role up to 160 characters.'
  if (
    /[\\/]/.test(name) ||
    /[\p{Cc}\p{Cf}]|@(?:image|audio|video)|[a-z]+:\/\/|data:|[a-z]:\\|(?:password|secret|api[_-]?key|token|authorization|cookie)\s*[:=]|(?:bearer|basic)\s+[\w+/=-]{8,}|\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]+|AKIA[A-Z0-9]{16})/iu.test(
      name + ' ' + role,
    )
  )
    return 'Use plain names and roles without links, paths, reference tags or private credentials.'
}

export function h3PromptIssue(prompt: string, count: number): string | undefined {
  if (!Number.isInteger(count) || count < 0 || count > 8) return 'Choose at most eight reference images.'
  if (!prompt.trim() || prompt.length > 32000) return 'Enter a complete H3 prompt up to 32,000 characters.'
  const seen = new Set<number>()
  for (const match of prompt.matchAll(/@image[\w]*/gi)) {
    const tag = match[0]
    if (!/^@Image[1-8]$/.test(tag) || Number(tag.at(-1)) > count)
      return count
        ? 'Match each @Image number to the ordered reference list.'
        : 'Use @Image tags only with ordered reference images.'
    seen.add(Number(tag.at(-1)))
  }
  for (let i = 1; i <= count; i++)
    if (!seen.has(i)) return 'Mention @Image' + i + ' in the reviewed H3 prompt.'
}
