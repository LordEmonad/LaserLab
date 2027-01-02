import type { ChatTurn, TurnEvent } from '../chat'
import { hasProviderSecret } from './providerPrivacy'

// Progress is intentionally a small, non-executable projection. Never persist
// raw events, provider reasoning, partial tool arguments or a second draft here.
export function visibleProgress(t: ChatTurn) {
  return {
    answer: hasProviderSecret(t.answer) ? undefined : t.answer,
    lastPacket: t.lastPacket,
    lastOutput: t.lastOutput,
    responseBytes: t.responseBytes,
    reportedModel: t.reportedModel,
  }
}

function completeDraft(t: ChatTurn) {
  const p = t.patch
  if (
    !t.project ||
    !p?.root ||
    !p.diff ||
    !Array.isArray(p.files) ||
    !Array.isArray(p.paths) ||
    !Array.isArray(p.checks) ||
    p.paths.length !== p.files.length
  )
    return false
  if (!p.paths.length && !p.copy) return false
  return p.files.every(
    (f, i) =>
      f?.file === p.paths[i] &&
      (f.before === null || typeof f.before === 'string') &&
      typeof f.after === 'string' &&
      f.after.trim().length > 0 &&
      f.before !== f.after,
  )
}

// A queued update hides the old draft during a live run. Once interrupted,
// it must never become applicable merely because the in-flight flags cleared.
export function retainCheckedDraft(t: ChatTurn) {
  const p = t.patch
  if (!p || p.state !== 'pending') return
  if (t.steering?.some((s) => !s.picked || s.uncertain || s.sending) || !completeDraft(t)) {
    if (p.diff && Array.isArray(p.paths) && p.paths.length)
      (t.priorDrafts ??= []).push({ diff: p.diff, paths: p.paths })
    delete t.patch
    return
  }
  if (!p.blocked && t.status !== 'Stopped') t.status = 'Draft saved for review'
}

// Only tool spans have durations. Ordinary timeline entries are point events.
function interruptTools(events: TurnEvent[] | undefined, at: number) {
  for (const event of events ?? []) {
    if (!event.tool || event.end !== undefined) continue
    event.end = Math.max(event.at, at)
    event.problem = true
    event.detail = [event.detail, 'Interrupted by server restart'].filter(Boolean).join(' · ')
  }
}

export function interruptChat(
  t: ChatTurn,
  updated: number,
  progress?: { at: number; value: ReturnType<typeof visibleProgress> },
) {
  if (t.end || t.imgn) return
  if (progress) {
    const v = progress.value
    if (v.answer !== undefined && !hasProviderSecret(v.answer)) t.answer = v.answer
    if (v.responseBytes !== undefined) t.responseBytes = v.responseBytes
    if (v.lastOutput !== undefined) t.lastOutput = v.lastOutput
    if (v.lastPacket !== undefined) t.lastPacket = v.lastPacket
    if (v.reportedModel && !hasProviderSecret(v.reportedModel)) t.reportedModel = v.reportedModel
  }
  t.end = Math.max(t.start, updated, progress?.at ?? 0)
  t.status = 'Interrupted'
  if (t.job) {
    t.job.state = 'stopped'
    delete t.job.wakeAt
  }
  interruptTools(t.activity, t.end)
  for (const agent of t.agents ?? []) {
    if (agent.status !== 'done' && agent.status !== 'failed' && agent.status !== 'stopped') {
      agent.status = 'stopped'
      agent.end ??= Math.max(agent.start, t.end)
      agent.error ??= 'The server stopped before this subagent finished.'
    }
    interruptTools(agent.activity, agent.end ?? t.end)
  }
  delete t.previewDuringReply
  delete t.recoverableDraft
  for (const s of t.steering ?? []) {
    if (s.sending) s.uncertain = true
    delete s.sending
  }
  retainCheckedDraft(t)
  const detail =
    t.patch?.state === 'applied'
      ? 'Changes were saved before interruption. Verify the diff or undo.'
      : t.patch?.state === 'undone'
        ? 'The original files were restored before interruption.'
        : t.status === 'Draft saved for review'
          ? 'The checked draft is available for manual review. No automatic retry.'
          : 'Check prior results before retrying. No automatic retry.'
  if (t.auto) {
    t.auto.stage = 'interrupted'
    t.auto.detail = detail
  }
  t.error ??=
    'The server stopped before the reply finished.' +
    (t.usage.hold ? ' Check provider usage before retrying.' : '')
  ;(t.activity ??= []).push({ at: t.end, label: 'Interrupted', detail, problem: true })
}
