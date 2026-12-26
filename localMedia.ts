export type LocalSeconds = 5 | 10
export function durationInText(text: string): LocalSeconds | undefined {
  const value = /\b(5|10|five|ten)[ -]?(?:s|secs?|seconds?)\b/i.exec(text)?.[1]
  return !value ? undefined : /^(?:10|ten)$/i.test(value) ? 10 : 5
}
export type LocalKind = 'image' | 'video' | 'music'
export type LocalStatus = {
  image: boolean
  video: boolean
  music: boolean
  h3Reason?: string
  musicReason?: string
}
export type LocalResult = {
  id: string
  kind: LocalKind
  url: string
  download: string
  mime: string
  bytes: number
}
export type LocalJob = {
  // Omitted for the original H3 and Music 3 engines. Hosted results are
  // stored in the same library, but must retain their origin on reopen.
  provider?: 'codex'
  codexModel?: string
  chatId?: string | null
  referenceId?: string
  imageTitle?: string
  favorite?: boolean
  id: string
  kind: LocalKind
  prompt: string
  seconds?: LocalSeconds
  status: 'queued' | 'running' | 'complete' | 'failed' | 'cancelled'
  progress: string
  created: number
  updated: number
  error?: string
  result?: LocalResult
}
// Authenticated API, mounted on the app at /api/local-media.
// GET /status → LocalStatus   GET /history → LocalJob[] (newest first)   GET /jobs/:id → LocalJob
// POST /start {kind,prompt,seconds?:5|10,id?:UUID,chatId?:UUID,newChat?:true,referenceId?:UUID,provider?:'codex',codexModel?:string,shareReference?:true} → LocalJob
// Only video accepts seconds. Only an image in an existing chat accepts a referenceId from that chat.
// Only single image jobs accept provider:'codex'. Each hosted edit requires fresh shareReference:true approval.
// POST /cancel {id} → LocalJob   POST /delete {id} → {ok:true}
// POST /images {chatId?,newChat?:true,items:[{id,prompt,title?}]} → atomically queue up to 12 stills. POST /progress {ids} → LocalJob[]
// POST /favorite {id,favorite} → LocalJob. GET /download/:id?view=thumb → local JPEG (204 if unavailable)
// GET /download/:id → inline media   GET /download/:id?download=1 → attachment (links on LocalResult)
