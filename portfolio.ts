import type { Run, ModelResult, ModelRequest } from './shared'

export type RouteReview = {
  libraries?: import('./server/sharedPackages').SharedLibrary[]
  sources: number
  destinations: number
  hosts: number
  observations: { title: string; detail: string; state: 'pass' | 'review' | 'unavailable' }[]
}
export type EcosystemTarget = {
  key: string
  name: string
  group: string
  coverage: string
  browser: boolean
  source: boolean
  unavailable?: string
}
export type Capacity = {
  limit: number
  maximum: number
  active: number
  peak: number
  throttles: number
  resumeAt?: number
}
export type BatchOptions = {
  parallel?: 'auto' | 'serial'
  model: boolean
  optimize: boolean
  effort: 'high' | 'xhigh' | 'max'
  comprehensive: boolean
  keys: string[]
}
export type BatchStatus =
  'running' | 'cancelling' | 'cancelled' | 'interrupted' | 'partial' | 'completed' | 'failed'
export type TargetResult = EcosystemTarget & {
  projectId: string
  runId?: string
  status: Run['status'] | 'pending' | 'unavailable' | 'preparing'
  note?: string
  files: number
  lines: number
  checks: number
  passed: number
  skipped: number
  samples: number
  findings: number
  high: number
  verified: number
  proposals: number
  tokens: number
  cost: number
  reserved: number
  lcpMs: number | null
  fps: number | null
  highlights: { title: string; severity: 'high' | 'medium' | 'low'; detail: string }[]
  summary?: string
  partialCoverage?: boolean
}
export type BatchView = {
  id: string
  start: number
  end?: number
  status: BatchStatus
  options: BatchOptions
  projects: TargetResult[]
  routes: RouteReview
  synthesis?: ModelResult['analysis']
  synthesisError?: string
  synthesisRun?: string
  capacity?: Capacity
  workers?: {
    name: string
    runId: string
    message: string
    request?: ModelRequest
    preview?: string
    events: Run['events']
  }[]
  current?: { name: string; runId?: string; events: Run['events']; request?: ModelRequest; preview?: string }
  cost: number
  tokens: number
  reserved: number
  error?: string
}
export type BatchIndex = {
  targets: EcosystemTarget[]
  history: Pick<BatchView, 'id' | 'start' | 'status'>[]
  current?: string
}
export const inProgress = (s?: BatchStatus) => s === 'running' || s === 'cancelling'
export const ecoGoal =
  'Investigate broken user journeys, correctness, accessibility, mobile usability, loading or rendering bottlenecks and recurring engineering issues. Separate measured failures from hypotheses. Cite the relevant evidence, prioritize by user impact and propose small, testable improvements. Treat absent services and blocked requests in an isolated copy as coverage gaps, not proof of production failures.'
