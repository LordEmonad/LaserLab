import { chatProvider } from '../chatRouting'
import { ModelError, readStream, type StreamProgress } from './modelStream'
import { activeSecrets } from './providerPrivacy'

function fail(reason: string): never {
  throw new ModelError(reason)
}

// Keep a possible credential prefix out of live polling and storage, even
// when split across packets. Still settle reported usage on a blocked reply.
export async function readChatReply(
  response: Response,
  model: string,
  settle: Parameters<typeof readStream>[2],
  signal: AbortSignal,
  progress: StreamProgress,
  chat: NonNullable<Parameters<typeof readStream>[5]>,
) {
  const secrets = activeSecrets()
  const unsafe = (s: string) => secrets.some((key) => s.includes(key))
  const unsafeArguments = (s: string) => {
    if (unsafe(s)) return true
    try {
      return unsafe(JSON.stringify(JSON.parse(s)))
    } catch {
      return false
    }
  }
  let pending = ''
  let blocked = false
  // Keep the decoder's receipt times and numeric counters even when the
  // credential filter must hold back a fragment of display text.
  const reply = await readStream(response, model, settle, signal, progress, {
    text(part) {
      if (blocked) return
      const text = pending + part
      if (unsafe(text)) {
        blocked = true
        return
      }
      let end = text.length
      for (const key of secrets) {
        const from = Math.max(0, text.length - key.length + 1)
        for (let i = text.indexOf(key[0], from); i >= 0 && i < end; i = text.indexOf(key[0], i + 1))
          if (key.startsWith(text.slice(i))) end = i
      }
      if (end) chat.text(text.slice(0, end))
      pending = text.slice(end)
    },
    cite(url, title) {
      if (unsafe(url) || unsafe(title)) blocked = true
      else if (!blocked) chat.cite(url, title)
    },
  }).catch((error) => {
    if (error instanceof ModelError) fail(error.message.replaceAll('Fortytwo', chatProvider(model)))
    throw error
  })
  if (
    blocked ||
    unsafeArguments(reply.args) ||
    unsafe(reply.id) ||
    unsafe(reply.name) ||
    reply.calls.some((call) => unsafe(call.id) || unsafe(call.name) || unsafeArguments(call.args))
  )
    fail('Reply blocked because it contained a configured credential.')
  if (pending) chat.text(pending)
  return reply
}
