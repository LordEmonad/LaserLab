import type { Device, Adapter, Finding, Sample } from './server/engine'
import type { ModelResult } from './server/model'
import type { RepoResult, RepoScan } from './repository'
export type { Device, Adapter, Finding, Sample, ModelResult }
export type Project = {
  id: string
  kind?: 'repository' | 'browser'
  browserBuild?: string
  name: string
  target: string
  goals: string
  adapter: Adapter
  environment: string
}
export type Settings = {
  budget: number | null
  perRun: number | null
  timeout: number
  maxRequests: number
  maxMB: number
}
// Each null explicitly removes that limit. Zero disables paid calls. Keep the lower in-flight limits.
export function availableBudget(
  current: Settings,
  spent: number,
  reserved: number,
  start = current,
  auditCost = 0,
  auditHold = 0,
) {
  const workspace =
    Math.min(
      start.budget === null ? Infinity : start.budget,
      current.budget === null ? Infinity : current.budget,
    ) -
    spent -
    reserved
  const audit = Math.min(start.perRun ?? Infinity, current.perRun ?? Infinity) - auditCost - auditHold
  return Math.max(0, Math.min(workspace, audit))
}
export type Plan = {
  // Server-assigned only. Individual audit requests cannot set batch identity.
  portfolioId?: string
  rollup?: boolean
  prove?: boolean
  comprehensive?: boolean
  verifyFrom?: { run: string; model: string }
  focus?: { run: string; type: 'source' | 'browser'; index: number }
  goal?: string
  repoHash?: string
  repoTasks?: string[]
  runUnits?: boolean
  browserChecks?: boolean
  scope?: string[]
  devices: Device[]
  repeats: number
  models: string[]
  effort: string
  source: boolean
  vision: boolean
  optimize: boolean
}
export type Proposal = {
  timingNotes?: string[]
  attempt?: number
  repoDiffs?: { file: string; diff: string }[]
  repoTrial?: RepoScan
  author: string
  title: string
  reason: string
  risk: string
  file: string
  before: string
  after: string
  samples: Sample[]
  decision: 'pending' | 'accepted' | 'rejected'
  diff?: string
  verdict?: Verdict
  error?: string
}
export type Verdict = {
  verified: boolean
  improvements: string[]
  regressions: string[]
  pixels: Partial<Record<Device, number>>
}
export type Run = {
  proof?: Proof
  cancelRequestedAt?: number
  repository?: RepoResult
  id: string
  project: Project
  plan: Plan
  settings: Settings
  status: 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted'
  start: number
  end?: number
  hash?: string
  events: { time: number; message: string }[]
  preview?: Pick<Sample, 'screenshot' | 'device' | 'width' | 'height'>
  baseline: Sample[]
  proposals: Proposal[]
  results: ModelResult[]
  error?: string
}
export type Proof = {
  type: 'browser' | 'source'
  title: string
  code: string
  targets: string[]
}
export const labelRule = 'axe-label-content-name-mismatch'
export function targetCounts(samples: Sample[]) {
  const list = samples.flatMap((s) => s.targets ?? [])
  return { total: list.length, passed: list.filter((t) => t.passed).length }
}
export function canReplay(p: Project, f: Finding) {
  return (
    p.kind === 'repository' &&
    !!p.browserBuild &&
    p.target === p.browserBuild &&
    (([labelRule, 'axe-button-name'].includes(f.code) && /^#[a-zA-Z][\w-]*$/.test(f.selector ?? '')) ||
      (f.code.startsWith('flow-') && p.adapter !== 'web'))
  )
}
export function proofFocus(r: Run): Plan['focus'] {
  if (r.project.kind !== 'repository' || r.status !== 'completed' || !r.hash) return
  const candidates = issues(r.baseline)
  const index = candidates.findIndex((f) => canReplay(r.project, f))
  if (index >= 0) return { run: r.id, type: 'browser', index }
  if (r.repository?.findings.length) return { run: r.id, type: 'source', index: 0 }
}
export type ModelPhase =
  'selection' | 'engineering' | 'design' | 'roadmap' | 'analysis' | 'revision' | 'correction'
export type StreamStats = {
  reasoningUpdates: number
  answerChars: number
  toolUpdates: number
  /** Streamed argument characters only, excluding names, IDs and generated defaults. */
  toolChars?: number
  firstPacket?: number
  firstOutput?: number
  lastPacket?: number
  lastOutput?: number
}
export type ModelRequest = StreamStats & {
  validation?: string
  plan?: Partial<Record<'engineering' | 'design' | 'analysis', string>>
  phase: ModelPhase
  effort: string
  start: number
  end?: number
  status:
    | 'connecting'
    | 'waiting'
    | 'thinking'
    | 'tool'
    | 'writing'
    | 'validating'
    | 'complete'
    | 'short'
    | 'failed'
    | 'cancelled'
  tokens?: { input: number; cached: number; output: number; cost: number }
  files?: { file: string; line?: number; lastLine?: number; partial?: boolean }[]
}
export type ModelPulse = { id: string; model: string; index: number; stats: StreamStats }
export type Summary = Pick<Run, 'id' | 'project' | 'plan' | 'status' | 'start' | 'end' | 'hash'> & {
  issues: number
  verified: number
  cost: number
  reserved: number
}
export type MediaProvider = 'auto' | 'local' | 'imgn' | 'ask'
export const maxWebSearches = 56
export const searchMicros = 8000
export const searchCost = (count: number) => '$' + ((count * searchMicros) / 1e6).toFixed(3)
export type StudioPreferences = {
  webDefault: boolean
  webLimit: number
  image: MediaProvider
  video: MediaProvider
  chat: string
  effort: 'none' | 'low' | 'medium' | 'high' | 'xhigh'
  seconds: 5 | 10
  music: boolean
  consistency: boolean
  montage: boolean
}
export const studioDefaults: StudioPreferences = {
  webDefault: true,
  webLimit: maxWebSearches,
  image: 'auto',
  video: 'auto',
  chat: 'last',
  effort: 'medium',
  seconds: 5,
  music: false,
  consistency: true,
  montage: false,
}
export type StudioConfig = { values: StudioPreferences; revision: number; customized?: boolean }
export type State = {
  workspaceId?: string
  studio?: StudioConfig
  webSearch?: 'tavily' | 'exa' | 'brave' | null
  batch?: string
  projects: Project[]
  history: Summary[]
  settings: Settings & { revision?: number }
  ready: boolean
  localOnly?: boolean
  chatCatalog?: State['catalog']
  voicePrompts?: boolean
  codexModels?: boolean
  codexImages?: boolean
  withdrawSteering?: boolean
  liveSteering?: boolean
  playtesting?: boolean
  spent: number
  reserved: number
  efforts: string[]
  catalog: {
    id: string
    name: string
    input: number
    output: number
    cached: number
    context: number
    vision?: boolean
    tools?: boolean
    structured?: boolean
    streaming?: boolean
    maxOutput?: number
  }[]
  ecosystem: { name: string; path: string; note: string; repository?: string }[]
}
export const devices: Device[] = ['desktop', 'tablet', 'mobile']
export function completedStatus(run: Pick<Run, 'plan' | 'results'>) {
  return run.plan.models.every((id) => run.results.some((m) => m.model === id && m.analysis && !m.error))
    ? 'completed'
    : 'partial'
}
export function active(run?: Pick<Run, 'status'>) {
  return run?.status === 'running' || run?.status === 'queued'
}
export function issues(samples: Sample[]) {
  const group = new Map<string, Finding & { devices: Device[] }>()
  for (const sample of samples)
    for (const f of sample.findings) {
      const id = [f.code, f.title, f.selector ?? ''].join('|')
      if (!group.has(id)) group.set(id, { ...f, devices: [] })
      const list = group.get(id)!.devices
      if (!list.includes(sample.device)) list.push(sample.device)
    }
  const rank = { high: 0, medium: 1, low: 2 }
  return [...group.values()].sort((a, b) => rank[a.severity] - rank[b.severity])
}
// The group check can still fail when an edit has fixed one individual control.
export function accessibilityNotes(samples: Sample[]) {
  return issues(samples)
    .filter((f) => f.code.startsWith('axe-'))
    .map((f) => {
      const label =
        f.code === 'axe-button-name'
          ? 'This button has no accessible name. A screen reader may announce only “button”.'
          : f.code === 'axe-label-content-name-mismatch'
            ? 'The accessible name leaves out part of the visible label or changes the word order.'
            : f.title
      const where = samples.length > 1 ? ' · ' + f.devices.join(', ') : ''
      return (f.selector ? f.selector + ' · ' : '') + label + where
    })
}
export function stats(samples: Sample[], key: keyof Sample['metrics']) {
  const values = samples
    .map((s) => s.metrics[key])
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
    .sort((a, b) => a - b)
  const n = values.length
  return {
    n,
    min: values[0],
    max: values[n - 1],
    median: n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null,
  }
}
export function charges(results: ModelResult[]) {
  return results.reduce(
    (o, r) => ({ cost: o.cost + r.usage.costUsd, reserved: o.reserved + r.usage.reservedUsd }),
    { cost: 0, reserved: 0 },
  )
}

// Timing signals may warrant investigation even when the matched ranges overlap.
export function timingNotes(a: Sample[], b: Sample[]) {
  const notes: string[] = []
  for (const device of devices) {
    for (const [key, name, margin] of [
      ['inpMs', 'INP', 100],
      ['lcpMs', 'LCP', 300],
      ['loadMs', 'load time', 250],
    ] as const) {
      const before = stats(
        a.filter((s) => s.device === device),
        key,
      )
      const after = stats(
        b.filter((s) => s.device === device),
        key,
      )
      if (
        before.median !== null &&
        after.median !== null &&
        after.median - before.median > Math.max(margin, before.median * 0.3) &&
        after.min <= before.max &&
        before.min <= after.max
      ) {
        notes.push(
          device +
            ' · median ' +
            name +
            ' rose from ' +
            Math.round(before.median) +
            ' to ' +
            Math.round(after.median) +
            ' ms. Sample ranges overlap. Repeat under controlled load before attributing the change to this patch.',
        )
      }
    }
  }
  return notes
}
