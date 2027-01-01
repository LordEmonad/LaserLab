import { readFileTool } from './agentTools'

export type Mention = { path: string; text: string }

// `@src/app.ts` style mentions. Only paths inside the connected project root resolve.
const mentionPattern = /(?:^|[^\w@/\\])@([A-Za-z0-9_][A-Za-z0-9_./\\-]{0,199})/g
const maxFiles = 5
const maxChars = 60000

export async function mentionFiles(root: string, prompt: string): Promise<Mention[]> {
  const paths: string[] = []
  for (const match of prompt.matchAll(mentionPattern)) {
    const file = match[1].replace(/\\/g, '/').replace(/[.,;:!?]+$/, '')
    if (!file || file.includes('..') || file.startsWith('/') || paths.includes(file)) continue
    paths.push(file)
    if (paths.length >= maxFiles) break
  }
  const mentions: Mention[] = []
  let budget = maxChars
  for (const path of paths) {
    if (budget <= 0) break
    const raw = await readFileTool(root, { path, limit: 400 }).catch(() => '')
    let parsed: { content?: unknown } = {}
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    if (typeof parsed.content !== 'string' || !parsed.content) continue
    const text = parsed.content.slice(0, budget)
    budget -= text.length
    mentions.push({ path, text })
  }
  return mentions
}
