import type { LocalKind, LocalResult } from './localMedia'

export const noteKinds = [
  'Instruction',
  'Decision',
  'Test command',
  'Question',
  'Handoff',
  'Preference',
  'Bug',
  'Follow-up',
] as const
export type Note = {
  id: string
  project: string
  kind: (typeof noteKinds)[number]
  text: string
  protected?: true
}
export type Task = {
  id: string
  project: string
  root: string
  folder: string
  source: string
  branch: string
  original: string
  base: string
  head: string
  title: string
  brief: string
  created: number
  merged?: number
  marks: { name: string; hash: string; files: string[]; at: number }[]
}
export type Hunk = { id: string; file: string; diff: string }
export type Review = { stamp: string; hunks: Hunk[]; skipped: number; summary: string; block?: string }
export type Command = {
  task: string
  argv: string[]
  hash: string
  script?: string
  count: number
  excluded: number
  trusted?: {
    folder: string
    seconds: number
    source: string
    manifest: string
  }
}
export type TrustedReview = { ticket: string; commands: Command[]; files: string[]; expires: number }
export type Scenario = {
  before: string
  after: string
  width: number
  height: number
  seed: number
  steps: string
  selector: string
  expected: string
}
export type Frame = {
  image: string
  value: string | null
  pass: boolean
  hash: string
  at: number
  action: string
}
export type Replay = {
  hashes: string[]
  runs: Frame[][]
  first?: number
  unstable?: number
  verdict?: string
}
export type Job = {
  routine?: string
  mediaKind?: LocalKind
  media?: LocalResult
  conversation?: string
  manual?: boolean
  id: string
  project?: string
  title: string
  status: 'queued' | 'running' | 'interrupted' | 'stopped' | 'failed' | 'skipped' | 'passed' | 'inconclusive'
  created: number
  end?: number
  attempt: number
  parent?: string
  log: string
  command?: Command
  checkSummary?: { scope: string; findings: number; failed: number; incomplete: boolean }
  scenario?: Scenario
  result?: Replay
  exit?: number | null
}
export type Desk = { notes: Note[]; tasks: Task[]; jobs: Job[] }
export type Routine = {
  id: string
  revision?: string
  title: string
  mode: 'verify' | 'prompt' | 'replay' | 'local-media'
  failureReview?: true
  mediaKind?: LocalKind
  seconds?: 5 | 10
  allowGpu?: true
  project?: string
  target?: string
  scenario?: Scenario
  model?: string
  prompt?: string
  budget?: number
  rate: 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly'
  next: number
  enabled: boolean
  remaining: number
  last?: number
  missed: number
  missedAt?: number
  reason?: string
  tz: string
}
