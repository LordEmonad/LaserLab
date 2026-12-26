import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { inventory, workspace, type Spec } from './ecosystemMap.ts'
import type { Project } from '../shared.ts'
import { validateSource } from './isolation.ts'
import { validateRepository } from './repoSource.ts'

export type EcosystemEntry = {
  key: string
  group: string
  project: Project
  coverage: string
  unavailable?: string
}

// UUIDv5 with the URL namespace. No machine path or mutable display label enters the ID.
function stableId(key: string) {
  const bytes = createHash('sha1')
    .update(Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex'))
    .update('urn:emonad:laserlab:catalog:' + key)
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

async function check(
  group: string,
  [key, name, source, build, scope, adapter = 'web']: Spec,
): Promise<EcosystemEntry> {
  const sourcePath = source ? resolve(workspace, source) : undefined
  const buildPath = build ? resolve(workspace, build) : undefined
  const [repository, browser] = await Promise.all([
    sourcePath ? validateRepository(sourcePath).catch(() => undefined) : undefined,
    buildPath ? validateSource(buildPath).catch(() => undefined) : undefined,
  ])
  const mode =
    repository && browser
      ? 'Source and browser'
      : repository
        ? 'Source only'
        : browser
          ? 'Browser only'
          : 'Unavailable'
  const missing =
    source && !repository ? ' Source unavailable.' : build && !browser ? ' Browser build unavailable.' : ''
  const project: Project = {
    id: stableId(key),
    name,
    adapter,
    kind: repository ? 'repository' : 'browser',
    target: repository ?? browser ?? buildPath ?? sourcePath!,
    ...(repository && browser ? { browserBuild: browser } : {}),
    environment: 'Local · ' + mode,
    goals:
      repository && !browser
        ? 'Review eligible source for reproducible correctness and reliability defects. Keep services offline.'
        : 'Check startup, keyboard and touch interaction, responsive layout, accessibility and resource loading without external actions.',
  }
  return {
    key,
    group,
    project,
    coverage: mode + '. ' + scope + missing,
    ...(!repository && !browser
      ? { unavailable: 'The selected local source or build is unavailable. Check the release folder.' }
      : {}),
  }
}
export async function ecosystemCatalog(): Promise<EcosystemEntry[]> {
  const entries: EcosystemEntry[] = []
  for (const [group, items] of Object.entries(inventory)) {
    entries.push(...(await Promise.all(items.map((spec) => check(group, spec)))))
  }
  return entries
}
