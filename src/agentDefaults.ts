import { useMemo, useSyncExternalStore } from 'react'
import type { Project } from '../shared'

export type AgentDefaults = { persistent: boolean; background: boolean; yolo: boolean }
type ProjectRef = Pick<Project, 'id' | 'target'>
type Stored = Pick<AgentDefaults, 'persistent' | 'background'> & { trusted: ProjectRef[] }
const off: Stored = { persistent: false, background: false, trusted: [] }
const key = (workspace: string) => 'laserlab.agentDefaults.' + workspace
const changed = 'laserlab-agent-defaults'

function snapshot(workspace?: string) {
  try {
    return workspace ? localStorage.getItem(key(workspace)) : null
  } catch {
    return null
  }
}

function parse(raw: string | null): Stored {
  if (!raw) return off
  try {
    const { persistent, background, trusted } = JSON.parse(raw)
    if (
      typeof persistent === 'boolean' &&
      typeof background === 'boolean' &&
      Array.isArray(trusted) &&
      trusted.every((p) => p && typeof p.id === 'string' && p.id && typeof p.target === 'string' && p.target)
    )
      return { persistent, background, trusted }
  } catch {
    // Missing or damaged preferences must never grant execution.
  }
  return off
}

function subscribe(update: () => void) {
  window.addEventListener('storage', update)
  window.addEventListener(changed, update)
  return () => {
    window.removeEventListener('storage', update)
    window.removeEventListener(changed, update)
  }
}

export function useWorkspaceDefaults(workspace?: string) {
  const raw = useSyncExternalStore(
    subscribe,
    () => snapshot(workspace),
    () => null,
  )
  return useMemo(() => parse(raw), [raw])
}

function scoped({ persistent, background, trusted }: Stored, project?: Project | null): AgentDefaults {
  // A renamed display label is harmless. A new registration at an old path,
  // a changed target, or a browser project must never inherit a grant.
  const yolo =
    project?.kind === 'repository' && trusted.some((p) => p.id === project.id && p.target === project.target)
  return { persistent, background, yolo }
}

export function readAgentDefaults(workspace?: string, project?: Project | null) {
  return scoped(parse(snapshot(workspace)), project)
}

export function useAgentDefaults(workspace?: string, project?: Project | null) {
  const prefs = useWorkspaceDefaults(workspace)
  return useMemo(() => scoped(prefs, project), [prefs, project?.id, project?.kind, project?.target])
}

// Read again at click time so changing a switch cannot restore a previously
// revoked folder from a stale Settings view.
function save(workspace: string, update: (before: Stored) => Stored) {
  if (!workspace) return false
  try {
    const next = update(parse(localStorage.getItem(key(workspace))))
    if (!next.persistent && !next.background && !next.trusted.length) localStorage.removeItem(key(workspace))
    else localStorage.setItem(key(workspace), JSON.stringify(next))
    window.dispatchEvent(new Event(changed))
    return true
  } catch {
    return false
  }
}

export function setAgentDefault(workspace: string, mode: 'persistent' | 'background', enabled: boolean) {
  return save(workspace, (current) => ({ ...current, [mode]: enabled }))
}

export function trustProject(workspace: string, project: Project) {
  if (project.kind !== 'repository' || !project.id || !project.target) return false
  const { id, target } = project
  return save(workspace, (current) => ({
    ...current,
    trusted: [...current.trusted.filter((p) => p.id !== id), { id, target }],
  }))
}

export function removeProjectTrust(workspace: string, project?: ProjectRef) {
  return save(workspace, (current) => ({
    ...current,
    trusted: project ? current.trusted.filter((p) => p.id !== project.id || p.target !== project.target) : [],
  }))
}
