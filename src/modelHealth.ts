import { availableBudget, searchMicros, type State } from '../shared'
import { chatProvider, exemptChat, isLocalChat } from '../chatRouting'
import type { Conversation } from '../chat'

type Model = State['catalog'][number]
type Snapshot = Pick<
  State,
  | 'catalog'
  | 'chatCatalog'
  | 'ready'
  | 'localOnly'
  | 'settings'
  | 'spent'
  | 'reserved'
  | 'playtesting'
  | 'liveSteering'
  | 'codexImages'
>
export type ModelContext = { project?: boolean; web?: boolean; webBlocked?: boolean }
export type Connections = {
  localOnly: boolean
  providers: { kind: string; enabled: boolean; ready: boolean; configured: boolean }[]
}
export type Diagnostic = { title: string; detail: string; action?: 'providers' | 'settings' | 'setup' }

export function inspectableModels(state: Snapshot) {
  return (state.chatCatalog ?? state.catalog).filter((item) => !state.localOnly || isLocalChat(item.id))
}

export function amount(n: number) {
  return '$' + n.toFixed(6).replace(/0{1,4}$/, '')
}

// Mirror the minimum reservation in server/chat.ts reserve(), including Web's four
// optional searches. This is a preflight estimate. The server checks again on send.
export function chatAllowance(state: Snapshot, model: Model, web = false) {
  if (exemptChat(model.id)) return
  const search = web && state.catalog.some((m) => m.id === model.id) ? searchMicros : 0
  const base = model.context * Math.round(model.input * 1000)
  const minimum = Math.ceil((base + 256 * Math.round(model.output * 1000)) / 1000) + search
  const available = Math.floor(availableBudget(state.settings, state.spent, state.reserved) * 1e6)
  return { minimum: minimum / 1e6, available: available / 1e6, blocked: minimum > available, web: !!search }
}

export function providerIssue(state: Snapshot, id: string, check?: Connections): Diagnostic | undefined {
  const provider = chatProvider(id)
  const local = isLocalChat(id)
  const locked = state.localOnly || check?.localOnly
  if (!id || (!local && locked))
    return {
      title: locked ? 'Local-only mode' : 'Choose a model',
      detail: locked
        ? 'Hosted models are paused. Start Ollama or LM Studio, then select a local model.'
        : 'Connect a model in Manage providers.',
      action: 'providers',
    }
  if (provider === 'Fortytwo' && !state.ready)
    return {
      title: 'Fortytwo key missing',
      detail: 'Add your Fortytwo API key in Settings or choose another provider.',
      action: 'setup',
    }
  const row = check?.providers.find((p) => p.kind === id.split('/')[0])
  if (row && !row.enabled)
    return {
      title: provider + ' disabled',
      detail: 'Enable the connection in Manage providers or choose a different model.',
      action: 'providers',
    }
  if (row && (!row.ready || !row.configured))
    return {
      title: 'Check ' + provider,
      detail: local
        ? 'Start the local server, load a model and use Test connection to refresh the list.'
        : id === 'codex/chatgpt'
          ? 'Use Test connection to check the Codex CLI. Sign in with ChatGPT if prompted.'
          : 'Check the API key and use Test connection before trying again.',
      action: 'providers',
    }
  if (!inspectableModels(state).some((m) => m.id === id))
    return {
      title: provider + ' model unavailable',
      detail:
        'Refresh the workspace. If this model is still missing, check the provider or choose another model.',
      action: 'providers',
    }
}

export function chatIssues(chat: Conversation | undefined, now: number): Diagnostic[] {
  const turns = chat?.turns ?? []
  const last = turns.at(-1)
  if (!last) return []
  const notices: Diagnostic[] = []
  // Holds survive a lost connection and can outlive the most recent reply.
  const unknown = turns.reduce((sum, t) => (t.end && !t.imgn ? sum + t.usage.hold : sum), 0)
  if (unknown > 0)
    notices.push({
      title: 'Usage unconfirmed',
      detail:
        amount(unknown) + ' held for finished requests in this chat. Check provider usage before retrying.',
    })
  if (last.imgn || last.localDraft || last.team) return notices
  if (!last.end) {
    const active = last.agents?.filter((a) => !a.end) ?? []
    if (active.length && active.every((a) => ['paused', 'pausing', 'waiting'].includes(a.status)))
      return notices
    const since = Math.max(
      last.start,
      last.lastOutput ?? 0,
      last.activity?.at(-1)?.at ?? 0,
      ...active.map((a) => a.activity.at(-1)?.at ?? a.start),
    )
    const seconds = Math.floor((now - since) / 1000)
    const packet = last.lastPacket && now - last.lastPacket < 30_000
    if (seconds >= 45)
      notices.push({
        title: 'No reply progress for ' + (seconds >= 60 ? Math.floor(seconds / 60) + 'm' : seconds + 's'),
        detail:
          (packet ? 'Still receiving connection signals.' : 'Check the host and model connection.') +
          ' You can wait or stop the reply before trying again.',
      })
  } else if (last.error && last.status !== 'Stopped') {
    // Never display an error body, credentials, project names or model text here.
    const provider = chatProvider(last.model)
    const limit = /returned 429|usage limit (?:has been )?reached|rate limit/i.test(last.error)
    const budget = /insufficient available budget/i.test(last.error)
    const offline =
      /timed out|connection|unavailable|sign.in|returned (401|403|50\d)|interrupted|server stopped/i.test(
        last.error,
      )
    if (limit || budget || offline)
      notices.push({
        title: 'Last reply · ' + provider,
        detail: limit
          ? 'The provider reported a limit. Check your allowance and wait before retrying.'
          : budget
            ? 'The request hold exceeded the available budget. Check workspace and per-turn limits.'
            : 'The request failed. Check your connection and review the failed turn before retrying.',
        action: budget ? 'settings' : !limit && provider !== 'Fortytwo' ? 'providers' : undefined,
      })
  }
  return notices
}

type Feature = [name: string, status: string, available: boolean | undefined]
export function modelFeatures(state: Snapshot, model: Model, context: ModelContext) {
  const codex = model.id === 'codex/chatgpt'
  const fortytwo = state.catalog.some((m) => m.id === model.id)
  const { tools, vision } = model
  const live = codex && state.liveSteering
  const play = tools === false ? false : state.playtesting && tools
  const web = fortytwo && !context.project && !context.webBlocked
  const feature = (label: string, flag: boolean | undefined, note: string, off = 'Unavailable'): Feature => [
    label,
    flag === undefined ? 'Unreported' : flag ? note : off,
    flag,
  ]
  return [
    feature('Image input', vision, 'View attachments', 'Text only'),
    feature(
      'Image generation',
      (codex && !!state.codexImages) || tools,
      codex && state.codexImages ? 'ChatGPT Images' : 'Separate generator',
    ),
    feature('Media briefs', tools, 'Image, video, music'),
    feature('Project edits', tools, context.project ? 'Review a draft' : 'Choose a folder'),
    feature('Draft playtest', play, context.project ? 'On request' : 'Choose a folder', 'Unavailable'),
    feature('Steering', true, live ? 'During a reply' : 'Next model request'),
    feature(
      'Web search',
      web,
      context.web ? 'On' : 'Text chats',
      fortytwo ? 'New text chat only' : 'Fortytwo only',
    ),
    feature('Model comparison', fortytwo, 'New text chat', 'Fortytwo only'),
    feature('Browser planning', !state.localOnly && state.ready, 'Via Laser Blue', 'Needs Fortytwo'),
  ] satisfies Feature[]
}
