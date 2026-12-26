import type { ChatTurn, Conversation } from '../chat'
import type { AutoTask } from '../pilot'
import { animateReference, imageApprovalId, suggestPriorStill, textOnly } from '../mediaPlan'
import { localJobsForChat, submitPreparedMedia } from './localMedia'
import { checks, commitPatch } from './chatCode'
import { validateRepository } from './repoSource'
import { contextFiles } from './testCopy'
import * as store from './store'

// Edits and GPU jobs are authorized only by the incoming request. A model
// cannot set these fields. A finished turn is never resumed by opening it.
function transition(turn: ChatTurn, stage: AutoTask['stage'], detail: string) {
  if (!turn.auto) return
  Object.assign(turn.auto, { stage, detail })
  ;(turn.activity ??= []).push({
    at: Date.now(),
    label: 'Hands-free · ' + stage,
    detail,
    problem: stage === 'rolled-back' || stage === 'interrupted',
  })
}

export function needsRepair(turn: ChatTurn) {
  return (
    turn.auto?.kind === 'edit' &&
    turn.patch &&
    !turn.patch.copy &&
    turn.patch.checks.some((c) => c.after === 'failed')
  )
}

export function startRender(
  chat: Conversation,
  submit = submitPreparedMedia,
  history: (chat: Conversation) => import('../localMedia').LocalJob[] = localJobsForChat,
) {
  const t = chat.turns.at(-1)!
  const p = t.mediaPlan
  if (
    !p ||
    p.via !== 'local' ||
    t.auto?.kind !== 'render' ||
    t.auto.stage !== 'planning' ||
    t.mediaTarget?.via !== 'local' ||
    t.mediaTarget.kind !== p.kind ||
    t.mediaTarget.count !== p.count ||
    t.steering?.length ||
    t.error ||
    t.end ||
    textOnly(t.prompt) ||
    t.attachments.length ||
    p.seconds === 15 ||
    (p.kind === 'video' && animateReference(t.prompt))
  )
    return transition(t, 'review', 'Review the destination and brief before rendering.')
  const still =
    p.kind === 'image' && !p.batch && suggestPriorStill(t.prompt)
      ? history(chat).findLast(
          (j) =>
            !j.provider && j.kind === 'image' && j.status === 'complete' && !!j.result && j.created < t.start,
        )
      : undefined
  if (
    !still &&
    p.kind === 'image' &&
    /\b(?:reference|previous|last|this|same) (?:image|photo|picture|still|render)\b/i.test(t.prompt)
  )
    return transition(t, 'review', 'Choose the intended reference before rendering.')
  const jobs = p.batch
    ? submit(
        {
          chatId: chat.id,
          items: p.batch.map((item, i) => ({ ...item, id: imageApprovalId(t.id, i) })),
        },
        true,
      )
    : submit({
        chatId: chat.id,
        id: t.id,
        kind: p.kind,
        prompt: p.brief,
        seconds: p.seconds,
        referenceId: still?.id,
      })
  t.auto.jobs = jobs.map((j) => j.id)
  t.status = 'Local queue'
  t.actions.push('Submitted to local queue')
  transition(
    t,
    'queued',
    'Local ' + p.kind + ' · ' + jobs.length + ' queued' + (still ? ' · Previous still attached' : ''),
  )
}

export async function executeTask(
  chat: Conversation,
  signal: AbortSignal,
  root?: string,
  snapshot?: Map<string, string>,
) {
  const t = chat.turns.at(-1)!
  const task = t.auto
  if (!task || task.stage !== 'planning') return
  const review = (why: string) => transition(t, 'review', why)
  if (t.error || signal.aborted || t.end) return transition(t, 'interrupted', 'No automatic action taken.')
  if (t.steering?.length) return review('Instructions changed during this run. Review the result.')
  if (task.kind === 'render') {
    try {
      startRender(chat)
    } catch {
      review('Could not start the local render. Check the queue and review this brief.')
    }
    return
  }
  const patch = t.patch
  if (t.playMode && patch?.previewable) {
    const last = t.playtests?.at(-1)
    if (
      !last?.draft ||
      last.superseded ||
      last.problem ||
      last.views.length !== 2 ||
      last.views.some((v) => v.findings.length)
    )
      return review(
        'Browser verification needs attention. Check the screenshots and findings before applying.',
      )
  }
  if (!patch || !root || !snapshot || !t.project) return review('No patch to apply.')
  if (
    patch.copy ||
    patch.blocked ||
    needsRepair(t) ||
    !patch.paths.length ||
    !patch.checks.some((c) => c.after === 'passed')
  )
    return review(
      patch.copy
        ? 'Confirm the destination for this copy.'
        : 'Checks were insufficient or failed. Files were left unchanged.',
    )
  const current = () =>
    store.projects().some((p) => p.id === t.project && p.kind === 'repository' && p.target === root)
  const bound = () => !signal.aborted && !t.steering?.length && current()
  transition(t, 'checking', 'Checking the saved project against the original snapshot.')
  const ctrl = AbortSignal.any([signal, AbortSignal.timeout(60000)])
  try {
    const valid = await validateRepository(root, true)
    const fresh = (await contextFiles(valid, ctrl)).files
    if (
      valid !== root ||
      !bound() ||
      fresh.size !== snapshot.size ||
      [...snapshot].some(([k, v]) => fresh.get(k) !== v)
    )
      return review('The folder or instructions changed. Review the diff before applying.')
    ctrl.throwIfAborted()
    commitPatch(root, patch, 'apply')
  } catch {
    return review('Could not safely apply the draft. Check the folder and review the diff.')
  }
  // Persist the byte-checked Undo payload before asynchronous verification.
  t.status = 'Verifying saved changes'
  transition(t, 'checking', 'Applied to disk. Rechecking the saved files.')
  store.writeChat(chat)
  try {
    const actual = (await contextFiles(root, ctrl)).files
    const expected = new Map(snapshot)
    for (const file of patch.files ?? []) expected.set(file.file, file.after)
    if (actual.size !== expected.size || [...expected].some(([k, v]) => actual.get(k) !== v)) throw Error()
    const result = await checks(actual, ctrl)
    ctrl.throwIfAborted()
    if (
      !bound() ||
      result.checks.some((c) => c.status === 'failed') ||
      patch.checks.some(
        (c) => c.after === 'passed' && !result.checks.some((r) => r.name === c.name && r.status === 'passed'),
      )
    )
      throw Error()
    const passed = result.checks.filter((c) => c.status === 'passed').length
    const skipped = result.checks.length - passed
    t.status = 'Applied and rechecked'
    transition(
      t,
      'applied',
      patch.paths.length +
        (patch.paths.length === 1 ? ' file saved · ' : ' files saved · ') +
        passed +
        ' checks passed' +
        (skipped ? ' · ' + skipped + ' skipped' : '') +
        (result.partial ? ' · Partial coverage' : ''),
    )
  } catch {
    try {
      commitPatch(root, patch, 'undo')
      t.status = 'Changes restored'
      transition(t, 'rolled-back', 'Verification failed or stopped. The original files were restored.')
    } catch {
      t.status = 'Check saved files'
      transition(t, 'interrupted', 'Automatic undo was unsafe. Check the saved files against the diff.')
    }
  }
}
