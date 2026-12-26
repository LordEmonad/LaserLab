import type { LocalKind } from '../localMedia'
import type { Routine } from '../work'

type Draft = {
  mode: 'prompt' | 'local-media'
  prompt: string
  model?: string
  mediaKind?: LocalKind
  seconds?: 5 | 10
}

// One handoff inside this tab. Keep the prompt out of URLs and browser storage.
// Copy only editable inputs. Attachments, permissions and scheduling stay behind.
export type RoutineRequest =
  | { action: 'list' | 'pause' | 'resume' | 'run' | 'remove' | 'edit'; target: string }
  | {
      action: 'create'
      fields: Partial<
        Pick<
          Routine,
          | 'title'
          | 'mode'
          | 'failureReview'
          | 'rate'
          | 'remaining'
          | 'next'
          | 'project'
          | 'prompt'
          | 'model'
          | 'budget'
          | 'mediaKind'
          | 'seconds'
        >
      >
      notes: string[]
      reuseScript?: boolean
      latestReplay?: boolean
    }

let draft: Draft | RoutineRequest | undefined

export function primeRoutineRequest(input: RoutineRequest): void {
  draft = input
}

export function primeRoutine({ mode, prompt, model, mediaKind, seconds }: Draft): void {
  draft =
    mode === 'local-media'
      ? { mode, prompt, mediaKind, ...(seconds ? { seconds } : {}) }
      : { mode, prompt, model }
}

export function takeRoutineDraft(): Draft | RoutineRequest | undefined {
  const input = draft
  draft = undefined
  return input
}
