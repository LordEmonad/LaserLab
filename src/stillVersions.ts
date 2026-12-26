import type { LocalJob, LocalResult } from '../localMedia'
import { file } from './localFiles'

export type Still = LocalJob & { kind: 'image'; result: LocalResult }
export function isStill(job: LocalJob): job is Still {
  return job.kind === 'image' && file(job)?.mime === 'image/png'
}

// Keep left/right independent of gallery sorting and the order of selection.
// For a linked edit with identical timestamps prefer its source first.
export function versions(jobs: LocalJob[]): [Still, Still] | undefined {
  const [a, b] = jobs
  if (jobs.length !== 2 || !isStill(a) || !isStill(b) || a.id === b.id) return
  return a.referenceId === b.id || (b.referenceId !== a.id && a.created > b.created) ? [b, a] : [a, b]
}

// The server checks the source dimensions, integrity and ownership again at
// submission and dispatch. Standalone library files may supply a prompt only.
export function canReference(job: LocalJob): job is Still & { chatId: string } {
  return isStill(job) && !!job.chatId && job.result.bytes > 0 && job.result.bytes <= 16 * 1024 * 1024
}

export const stamp = (t: number) =>
  new Date(t).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
export const filesize = (n: number) =>
  n < 1048576 ? Math.ceil(n / 1024) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
