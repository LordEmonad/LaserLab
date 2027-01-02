import type { Attachment } from '../../chat'
import type { LocalKind } from '../../localMedia'
import type { Note } from '../../work'
import type { LocalChatJob } from '../LocalComposer'
import type { ImgnChoice } from '../useImgnChat'

export const modes = [
  ['none', 'Instant', 'Skip reasoning for simple requests'],
  ['low', 'Light', 'Short questions and quick edits'],
  ['medium', 'Balanced', 'Everyday chat and project work'],
  ['high', 'Deep', 'Complex debugging and analysis'],
  ['xhigh', 'Maximum', 'Most reasoning, longer responses'],
]

export const sessionKey = 'laserlab.conversation'

export type ChatDraft = {
  resumeDraft?: boolean
  prompt: string
  files: Attachment[]
  audit?: string
  project: string
  web: boolean
  imgn?: ImgnChoice
  local?: LocalKind
  jobs?: LocalChatJob[]
}

export type ChatReturnDraft = {
  resumeDraft?: boolean
  workspaceId?: string
  id: string
  effort: string
  model: string
  imgn?: ImgnChoice
  local?: LocalKind
  jobs?: LocalChatJob[]
  otherDrafts: Map<string, ChatDraft>
  prompt: string
  files: Attachment[]
  audit?: string
  project: string
  web: boolean
  notes: Note[]
}
