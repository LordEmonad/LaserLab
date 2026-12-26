export type RepoFinding = {
  file: string
  line: number
  column?: number
  code: string
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
}
export type RepoCheck = {
  name: string
  status: 'passed' | 'failed' | 'skipped'
  detail: string
  elapsedMs?: number
}
export type RepoMap = {
  files: number
  bytes: number
  lines: number
  excluded: number
  languages: { name: string; files: number; lines: number }[]
  packages: { file: string; scripts: string[]; dependencies: number }[]
  tests: number
  hash: string
}
export type RepoScan = {
  checks: RepoCheck[]
  findings: RepoFinding[]
  truncated?: boolean
}
export type RepoEdit = {
  file: string
  before: string
  after: string
  title: string
  benefit: string
  risk: string
}
export type RepoResult = RepoMap & RepoScan
export type RepoContext = { file: string; line: number; text: string; partial?: boolean }
export type RepoPreview = {
  map: RepoMap
  names: string[]
  tasks: string[]
  runner: { available: boolean; detail: string; tasks: string[] }
}
