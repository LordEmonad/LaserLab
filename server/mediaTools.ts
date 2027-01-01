import { z } from 'zod'
import * as store from './store'

const SOURCE_LIMIT = 300
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30
const MAX_PROMPT_LENGTH = 160
const MAX_MODEL_LENGTH = 120
const MAX_URLS = 4
const MAX_URL_LENGTH = 300
const MAX_KIND_LENGTH = 20
const MAX_STATUS_LENGTH = 20

export const mediaToolDef: {
  type: 'function'
  function: { name: 'list_media'; description: string; parameters: Record<string, unknown> }
} = {
  type: 'function',
  function: {
    name: 'list_media',
    description:
      'List recent generated media from the local library (local image/video/music renders and the imgnAI gallery) with kind, status, prompt excerpt and URLs. Read-only: it only reads the library and never generates, edits or deletes anything.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: {
          type: 'string',
          enum: ['any', 'image', 'video', 'music', 'text'],
          description: 'Filter by media kind (default any)',
        },
        query: {
          type: 'string',
          maxLength: 200,
          description: 'Optional case-insensitive text to match in prompts or model names',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 30,
          description: 'Maximum items to return (default 10)',
        },
      },
    },
  },
}

const listArgs = z.strictObject({
  kind: z.enum(['any', 'image', 'video', 'music', 'text']).default('any'),
  query: z.string().max(200).optional(),
  limit: z.number().int().optional(),
})

type MediaItem = {
  source: 'local' | 'imgn'
  id: string
  kind: string
  status?: string
  prompt: string
  created: number
  model?: string
  favorite?: true
  urls?: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeKind(value: unknown, fallback: string): string {
  const kind = text(value).toLowerCase()
  return kind ? kind.slice(0, MAX_KIND_LENGTH) : fallback
}

function timestamp(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'bigint'
        ? Number(value)
        : typeof value === 'string' && value.trim()
          ? Number(value)
          : Number.NaN
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

function excerpt(value: unknown): string {
  if (typeof value !== 'string') return ''
  const collapsed = value.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= MAX_PROMPT_LENGTH) return collapsed
  return collapsed.slice(0, MAX_PROMPT_LENGTH - 1).trimEnd() + '…'
}

function safeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const url = value.trim()
  if (!url || url.length > MAX_URL_LENGTH) return undefined
  if (/[\s\\\x00-\x1f\x7f]/.test(url)) return undefined
  if (url.startsWith('/')) return url.startsWith('//') ? undefined : url
  if (url.startsWith('https://') || url.startsWith('http://')) return url
  return undefined
}

function collectUrls(groups: unknown[][]): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const entry of group) {
      if (urls.length >= MAX_URLS) return urls
      const url = safeUrl(entry)
      if (!url || seen.has(url)) continue
      seen.add(url)
      urls.push(url)
    }
  }
  return urls
}

function parseUrls(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw !== 'string') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function flag(value: unknown): boolean {
  if (typeof value === 'bigint') return value !== 0n
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0
  if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true'
  return false
}

function tableExists(name: string): boolean {
  return !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
}

function localItems(): MediaItem[] {
  if (!tableExists('local_media_jobs')) return []
  const rows = store.db
    .prepare(
      'SELECT id, status, body FROM local_media_jobs WHERE body IS NOT NULL ORDER BY rowid DESC LIMIT ?',
    )
    .all(SOURCE_LIMIT)
  const items: MediaItem[] = []
  for (const row of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(String(row.body))
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const id = text(row.id) || text(parsed.id)
    if (!id) continue
    const status = (text(row.status) || text(parsed.status)).slice(0, MAX_STATUS_LENGTH)
    const model = text(parsed.codexModel).slice(0, MAX_MODEL_LENGTH)
    const result = isRecord(parsed.result) ? parsed.result : undefined
    const rawUrls: unknown[] = Array.isArray(parsed.urls) ? parsed.urls : []
    const urls = collectUrls([rawUrls, [result?.url, result?.download]])
    items.push({
      source: 'local',
      id,
      kind: normalizeKind(parsed.kind, 'unknown'),
      ...(status ? { status } : {}),
      prompt: excerpt(parsed.prompt),
      created: timestamp(parsed.created),
      ...(model ? { model } : {}),
      ...(parsed.favorite === true ? { favorite: true as const } : {}),
      ...(urls.length ? { urls } : {}),
    })
  }
  return items
}

function imgnItems(): MediaItem[] {
  if (!tableExists('imgn_gallery')) return []
  const rows = store.db
    .prepare(
      'SELECT id, kind, prompt, model, created, urls, favorite FROM imgn_gallery ORDER BY created DESC, rowid DESC LIMIT ?',
    )
    .all(SOURCE_LIMIT)
  const items: MediaItem[] = []
  for (const row of rows) {
    const id = text(row.id)
    if (!id) continue
    const model = text(row.model).slice(0, MAX_MODEL_LENGTH)
    const urls = collectUrls([parseUrls(row.urls)])
    items.push({
      source: 'imgn',
      id,
      kind: normalizeKind(row.kind, 'unknown'),
      prompt: excerpt(row.prompt),
      created: timestamp(row.created),
      ...(model ? { model } : {}),
      ...(flag(row.favorite) ? { favorite: true as const } : {}),
      ...(urls.length ? { urls } : {}),
    })
  }
  return items
}

function clampLimit(value: number | undefined): number {
  const requested = value ?? DEFAULT_LIMIT
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(requested)))
}

export async function listMediaTool(args: unknown): Promise<string> {
  try {
    const parsed = listArgs.safeParse(args)
    if (!parsed.success) return JSON.stringify({ error: 'Invalid arguments.' })
    const kind = parsed.data.kind
    const limit = clampLimit(parsed.data.limit)
    const query = (parsed.data.query ?? '').trim().toLowerCase()
    const matching = [...localItems(), ...imgnItems()].filter((item) => {
      if (kind !== 'any' && item.kind !== kind) return false
      if (!query) return true
      return item.prompt.toLowerCase().includes(query) || (item.model?.toLowerCase().includes(query) ?? false)
    })
    matching.sort((a, b) => b.created - a.created)
    const total = matching.length
    const items = matching.slice(0, limit)
    return JSON.stringify({ items, total, truncated: total > items.length })
  } catch {
    return JSON.stringify({ error: 'The media library could not be read.' })
  }
}
