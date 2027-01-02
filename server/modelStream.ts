import { z } from 'zod'
import type { StreamStats } from '../shared'

/** Only locally authored messages may reach a report or the activity stream. */
export class ModelError extends Error {}

const counts = z.object({
  server_tool_use: z.object({ web_search_requests: z.number().int().min(0).max(56).optional() }).nullish(),
  prompt_tokens: z.number().int().min(0).max(1_048_576),
  completion_tokens: z.number().int().min(0).max(393_216),
  prompt_tokens_details: z.object({ cached_tokens: z.number().int().min(0).optional() }).nullish(),
})
export type Counts = z.infer<typeof counts>
export type StreamProgress = (stats: Readonly<StreamStats>) => void

// Count a reasoning delta once, even if the provider mirrors it in several fields.
// Only a boolean leaves the decoder. Never buffer text or stringify provider details.
const present = z.unknown().transform((v) => (typeof v === 'string' || Array.isArray(v)) && v.length > 0)
const chunkSchema = z.object({
  model: z.string().optional(),
  error: z.unknown().optional(),
  usage: counts.nullish(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        delta: z
          .object({
            reasoning: present.optional(),
            reasoning_content: present.optional(),
            reasoning_details: present.optional(),
            content: z.string().nullish(),
            annotations: z.array(z.unknown()).nullish(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number().int().min(0).max(63).nullish(),
                  id: z.string().nullish(),
                  type: z.literal('function').nullish(),
                  function: z
                    .object({
                      name: z.string().nullish(),
                      arguments: z.string().nullish(),
                    })
                    .optional(),
                }),
              )
              .max(64)
              .nullish(),
          })
          .optional(),
      }),
    )
    .max(1)
    .optional(),
})

export type ToolCall = { index: number; id: string; name: string; args: string }
/** id, name and args mirror calls[0] for single-call consumers such as audits. */
export type Completion = {
  content: string
  id: string
  name: string
  args: string
  finish: string
  calls: ToolCall[]
}

/** Fortytwo streams a single choice. Several tool calls per step are preserved in index order. */
export async function readStream(
  response: Response,
  model: string,
  settle: (counts: Counts) => void,
  signal: AbortSignal,
  progress: StreamProgress,
  chat?: { text: (part: string) => void; cite: (url: string, title: string) => void },
): Promise<Completion> {
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    void response.body?.cancel().catch(() => {})
    throw new ModelError('Expected a Fortytwo event stream.')
  }
  const answer: Completion = { content: '', id: '', name: '', args: '', finish: '', calls: [] }
  const slots = new Map<number, { id: string; name: string; args: string }>()
  const finishAnswer = () => {
    const calls = [...slots.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({
        index,
        id: call.id,
        name: call.name,
        args: call.args.trim() ? call.args : '{}',
      }))
    answer.calls = calls
    const first = calls[0]
    if (first) {
      answer.id = first.id
      answer.name = first.name
      answer.args = first.args
      // Some providers report stop alongside tool calls. Treat that as a tool step.
      if (answer.finish === 'stop') answer.finish = 'tool_calls'
    }
    return answer
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const reader = response.body.getReader()
  let pending = ''
  let billed = false
  const stats: StreamStats & { toolChars: number } = {
    reasoningUpdates: 0,
    answerChars: 0,
    toolUpdates: 0,
    toolChars: 0,
  }
  // Publish a stable snapshot at the existing packet/settlement boundaries.
  // No provider delta, argument string or private reasoning enters a snapshot.
  const report = () => progress({ ...stats })
  // Abort the locked reader directly. Some transports stop forwarding fetch's
  // abort after headers. A pending read must never wait for another packet.
  const stop = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })

  try {
    signal.throwIfAborted()
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (value?.length) {
        stats.lastPacket = Date.now()
        stats.firstPacket ??= stats.lastPacket
      }
      pending += decoder.decode(value, { stream: !done })
      if (done) pending += '\n\n'
      const frames = pending.split(/\r?\n\r?\n/)
      pending = frames.pop() ?? ''
      // Bound a malformed, unterminated frame, not the aggregate stream. Reasoning
      // may span hundreds of thousands of frames and is discarded as it arrives.
      if (pending.length > 8 * 1024 * 1024) throw new ModelError('Malformed Fortytwo stream frame.')
      for (const frame of frames) {
        signal.throwIfAborted()
        const data = frame
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        if (data.trim() === '[DONE]') {
          if (!billed)
            throw new ModelError('No final token usage received. Check the provider log before retrying.')
          return finishAnswer()
        }
        const chunk = chunkSchema.parse(JSON.parse(data))
        if (chunk.error) throw new ModelError('Fortytwo stopped mid-stream. Check usage before retrying.')
        if (chunk.model && chunk.model !== model) {
          throw new ModelError('Fortytwo returned another model. Check the current catalogue and charges.')
        }
        const choice = chunk.choices?.[0]
        const delta = choice?.delta
        const thinking = delta?.reasoning || delta?.reasoning_content || delta?.reasoning_details
        if (thinking) stats.reasoningUpdates++
        if (delta?.content) {
          answer.content += delta.content
          chat?.text(delta.content)
          stats.answerChars = answer.content.length
        }
        if (chat)
          for (const entry of delta?.annotations ?? []) {
            const citation = z
              .object({
                url_citation: z.object({ url: z.string().max(2048), title: z.string().max(500).nullish() }),
              })
              .safeParse(entry)
            if (citation.success) {
              const { url, title } = citation.data.url_citation
              if (/^https?:\/\//i.test(url)) chat.cite(url, title || url)
            }
          }
        for (const tool of delta?.tool_calls ?? []) {
          stats.toolUpdates++
          const slot = tool.index ?? 0
          const call = slots.get(slot) ?? { id: '', name: '', args: '' }
          call.id += tool.id ?? ''
          call.name += tool.function?.name ?? ''
          const part = tool.function?.arguments ?? ''
          stats.toolChars += part.length
          call.args += part
          slots.set(slot, call)
        }
        if (thinking || delta?.content || delta?.tool_calls?.length) {
          stats.lastOutput = stats.lastPacket
          stats.firstOutput ??= stats.lastOutput
        }
        if (choice?.finish_reason) answer.finish = choice.finish_reason
        if (chunk.usage) {
          if (billed) throw new ModelError('Duplicate usage event in Fortytwo stream.')
          report()
          settle(chunk.usage)
          billed = true
        }
      }
      if (!billed) report()
      if (done)
        throw new ModelError('Fortytwo stream disconnected before completion. Review usage before retrying.')
    }
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    reader.releaseLock()
  }
}
