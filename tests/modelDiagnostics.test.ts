import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatTurn, Conversation } from '../chat'
import {
  amount,
  chatAllowance,
  chatIssues,
  inspectableModels,
  modelFeatures,
  providerIssue,
} from '../src/modelHealth'

const laser = {
  id: 'fortytwo/laser-blue',
  name: 'Laser Blue',
  context: 1048576,
  input: 0.225,
  output: 0.9,
  cached: 0.004,
  tools: true,
  vision: true,
}
const codex = { ...laser, id: 'codex/chatgpt', name: 'Codex', input: 0, output: 0 }
const local = { ...codex, id: 'ollama/local', name: 'Local', vision: false }
const claude = {
  ...laser,
  id: 'anthropic/claude-sonnet-4-6',
  name: 'Claude',
  input: 3,
  context: 1_000_000,
  output: 15,
}
const state = {
  catalog: [laser],
  chatCatalog: [laser, codex, local, claude],
  ready: true,
  settings: { budget: 3, perRun: 1, timeout: 30, maxRequests: 5, maxMB: 8 },
  reserved: 0.25,
  spent: 0.5,
  liveSteering: true,
  playtesting: true,
  codexImages: true,
}
const statuses = (model: Parameters<typeof modelFeatures>[1], flags: Partial<typeof state> = {}) =>
  Object.fromEntries(modelFeatures({ ...state, ...flags }, model, {}).map(([name, detail]) => [name, detail]))

test('diagnostics use host features and specific model metadata, including Codex live steering', () => {
  const capabilities = statuses(codex)
  assert.equal(capabilities['Image input'], 'View attachments')
  assert.equal(capabilities['Image generation'], 'ChatGPT Images')
  assert.equal(capabilities.Steering, 'During a reply')
  assert.equal(capabilities['Web search'], 'Fortytwo only')
  const legacy = statuses(codex, { liveSteering: false, codexImages: false, playtesting: false })
  assert.equal(legacy.Steering, 'Next model request')
  assert.equal(legacy['Image generation'], 'Separate generator')
  assert.equal(legacy['Draft playtest'], 'Unavailable')
  assert.equal(statuses(local)['Image input'], 'Text only')
  assert.equal(statuses(claude)['Project edits'], 'Choose a folder')
  assert.equal(statuses({ ...claude, tools: false })['Draft playtest'], 'Unavailable')
  assert.equal(statuses({ ...laser, vision: undefined })['Image input'], 'Unreported')
  const project = modelFeatures(state, laser, { project: true })
  assert.ok(project.some(([name, status]) => name === 'Draft playtest' && status === 'On request'))
  assert.ok(project.some(([name, , enabled]) => name === 'Web search' && enabled === false))
  assert.equal(statuses(laser)['Web search'], 'Text chats')
})

test('connection diagnostics respect privacy, unavailable catalog entries and cached provider checks', () => {
  const locked = { ...state, localOnly: true }
  assert.deepEqual(inspectableModels(locked), [local])
  assert.equal(providerIssue(locked, codex.id)?.title, 'Local-only mode')
  assert.equal(providerIssue(locked, '')?.action, 'providers')
  assert.equal(providerIssue(locked, local.id), undefined)
  assert.equal(providerIssue({ ...state, ready: false }, laser.id)?.action, 'setup')
  assert.equal(providerIssue({ ...state, chatCatalog: [] }, claude.id)?.title, 'Anthropic model unavailable')
  const row = { kind: 'codex', enabled: true, configured: false, ready: false }
  const failed = { localOnly: false, providers: [row] }
  assert.equal(providerIssue(state, codex.id, failed)?.title, 'Check Codex')
  assert.equal(providerIssue(state, codex.id, { ...failed, localOnly: true })?.title, 'Local-only mode')
  assert.equal(
    providerIssue(state, codex.id, { ...failed, providers: [{ ...row, enabled: false }] })?.title,
    'Codex disabled',
  )
})

test('chat minimum matches full context plus 256 tokens, Web and both dollar caps', () => {
  assert.equal(chatAllowance(state, laser)?.minimum, 0.23616)
  assert.equal(chatAllowance(state, laser, true)?.minimum, 0.26816)
  assert.equal(chatAllowance(state, claude, true)?.minimum, 3.00384)
  assert.equal(chatAllowance(state, claude)?.blocked, true)
  assert.equal(chatAllowance(state, laser)?.available, 1)
  assert.equal(chatAllowance({ ...state, reserved: 2.4 }, laser)?.blocked, true)
  assert.equal(chatAllowance(state, codex), undefined)
  assert.equal(chatAllowance(state, local), undefined)
  const limits = (budget: number | null, perRun: number | null) => ({
    ...state,
    settings: { ...state.settings, budget, perRun },
  })
  assert.equal(chatAllowance(limits(null, 0), laser)?.available, 0)
  assert.equal(chatAllowance(limits(null, null), laser)?.available, Infinity)
  assert.equal(amount(3.00384), '$3.00384')
})

function turn(partial: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 'turn',
    model: codex.id,
    start: 1,
    status: 'Waiting for output',
    prompt: '',
    answer: '',
    attachments: [],
    effort: 'low',
    actions: [],
    web: false,
    sources: [],
    omitted: 0,
    usage: { hold: 0, cost: 0, calls: 1, searches: 0, input: 0, output: 0, cached: 0 },
    ...partial,
  }
}
function issues(...turns: ChatTurn[]) {
  const chat: Conversation = { turns, id: 'fixture', title: 'private', updated: 100000 }
  return chatIssues(chat, 100000)
}

test('a quiet chat can still have keepalives, recent output and tool activity clear the alert', () => {
  assert.match(issues(turn())[0].title, /No reply progress/)
  assert.match(issues(turn({ lastPacket: 99990 }))[0].detail, /connection signals/)
  assert.deepEqual(issues(turn({ lastOutput: 55001 })), [])
  assert.deepEqual(issues(turn({ activity: [{ label: 'tool', at: 80000 }] })), [])
  assert.deepEqual(issues(turn({ end: 30000 })), [])
})

test('unconfirmed charges persist across turns without echoing provider or chat text', () => {
  const past = turn({ end: 200, usage: { ...turn().usage, hold: 0.1045 } })
  const failed = turn({ end: 99990, status: 'Failed', error: 'Provider returned 429. PRIVATE_MODEL_BODY' })
  const result = issues(past, failed)
  assert.equal(result.length, 2)
  assert.match(result[0].detail, /\$0\.1045 held/)
  assert.match(result[1].detail, /reported a limit/)
  assert.doesNotMatch(JSON.stringify(result), /private/i)
  assert.equal(issues(turn({ end: 99990, error: 'Provider timed out.' }))[0].action, 'providers')
  assert.deepEqual(issues(turn({ end: 99990, error: 'Generation stopped.', status: 'Stopped' })), [])
})
