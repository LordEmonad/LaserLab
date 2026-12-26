import type { ChatTurn } from '../chat'
import { previewIntent } from './previewIntent'

export const projectLabels = {
  preview: 'Open project preview',
  pinpoint: 'Point out an issue',
  checks: 'Review local checks',
  audit: 'Set up an audit',
  files: 'Open project map',
  branches: 'Open branch tasks',
  replay: 'Open replay',
  history: 'Open task history',
  apply: 'Review changes to apply',
  undo: 'Review changes to undo',
  diff: 'Show the diff',
} as const
export type ProjectIntent = keyof typeof projectLabels

// Match complete, standalone commands only. A mixed request such as
// "fix the timer and run tests" needs the coding model and its draft checks.
export function projectIntent(raw: string): ProjectIntent | undefined {
  if (raw.length > 220 || /[\r\n]/.test(raw.trim())) return
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/[.?!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please,? )?(?:(?:can|could|would|will) you |i (?:need|want) (?:you )?to )?(?:please,? )?/,
      '',
    )
    .replace(/(?:,? please| for me)$/, '')
  if (!text) return
  const shortcut =
    /^\/(preview|pinpoint|checks|test|audit|files|branches|replay|history|apply|undo|diff)$/.exec(text)
  if (shortcut) return shortcut[1] === 'test' ? 'checks' : (shortcut[1] as ProjectIntent)
  if (
    previewIntent(text) === 'preview' ||
    /^(?:preview|play) (?:the |this |my )?(?:latest |current )?draft$/.test(text) ||
    /^(?:open|show|launch|play)(?: me)? (?:the |this |my |a )?(?:latest |current )?(?:project preview|live preview|draft preview)$/.test(
      text,
    ) ||
    /^(?:open|show|play) (?:this|the draft|this project) in (?:the )?(?:live )?preview$/.test(text)
  )
    return 'preview'
  const pinpoint = text.replace(
    /^(?:open|start|show|launch) (?:the )?(?:(?:live|project|draft) )?preview (?:and |to )?/,
    '',
  )
  if (
    /^(?:let me |help me )?(?:point out|pinpoint|mark|highlight) (?:a |an |the |this )?(?:bug|issue|problem|spot)(?: (?:in|on) (?:the |this )?(?:preview|draft|page|game))?$/.test(
      pinpoint,
    ) ||
    (text.includes('preview') &&
      /^(?:let me |help me )?point something out(?: in the preview)?$/.test(pinpoint)) ||
    /^(?:open |start |enable )?(?:the )?pinpoint(?: mode)?$/.test(text)
  )
    return 'pinpoint'
  if (
    /^(?:(?:run|rerun|re-run|start|perform|do)(?: (?:the|my|all(?: the| my)?|some|a))? (?:(?:local|project|unit|quickjs|offline|qa|quick) )*(?:checks?|tests?|test suite|qa|diagnostics)(?: (?:on|for|in) (?:this|the|my|our) (?:project|folder|repo|repository|code|app|game))?|(?:check|test|verify) (?:the|my|this|our) (?:folder|project|repo|repository|code))(?: again| now| locally)?$/.test(
      text,
    )
  )
    return 'checks'
  if (
    /^(?:(?:run|start|open|set up|prepare|create) (?:an? |the |new )?(?:new |project |repository |quick )?audit(?: (?:of|for|on) (?:the|this|my) (?:project|repo|repository|folder))?|audit (?:the|this|my) (?:project|repository|repo|folder))$/.test(
      text,
    )
  )
    return 'audit'
  if (
    /^(?:apply|accept) (?:the |these |this |your )?(?:latest |proposed |pending |last )?(?:changes?|edits?|patch|diff|draft|fix)$/.test(
      text,
    )
  )
    return 'apply'
  if (
    /^(?:undo|revert) (?:the |these |this |your )?(?:latest |last |applied )?(?:changes?|edits?|patch|diff|fix)$/.test(
      text,
    )
  )
    return 'undo'
  const menu =
    /^(?:open|show|see|view|review|display|go to|take me to)(?: me)? (?:(?:the|my|this|our) )?(.+)$/.exec(
      text,
    )?.[1]
  if (!menu) return
  if (/^(?:project (?:map|files|notes)|files|(?:project )?(?:files|map) (?:and|&) notes)$/.test(menu))
    return 'files'
  if (/^(?:git )?(?:branches|branch tasks|branch manager|worktrees)$/.test(menu)) return 'branches'
  if (/^(?:task |flight )?replay(?: tool| demo)?$/.test(menu)) return 'replay'
  if (/^(?:(?:task|run|checks?|job|test) history|recent runs|previous runs)$/.test(menu)) return 'history'
  if (/^(?:a diff|(?:(?:last|latest|proposed|pending|code) )?(?:diff|patch|changes|edits))$/.test(menu))
    return 'diff'
}

// Never skip a later blocked, applied or undone draft to select an earlier edit.
export function projectTurn(turns: readonly ChatTurn[] | undefined, projectId: string) {
  return turns?.findLast((turn) => turn.project === projectId && !!turn.patch)
}
export function projectDraft(turns: readonly ChatTurn[] | undefined, projectId: string) {
  const turn = projectTurn(turns, projectId)
  const patch = turn?.patch
  if (!turn?.end || !patch || patch.state !== 'pending' || patch.blocked) return
  if (
    patch.copy ||
    (patch.previewable !== false &&
      patch.paths.every((path) => /\.(?:html?|css|[mc]?js|svg|json|webmanifest)$/i.test(path)))
  )
    return turn
}
