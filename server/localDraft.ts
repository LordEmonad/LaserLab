import { lockImageCast } from '../localImages'
import { durationInText } from '../localMedia'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ChatTurn } from '../chat'
import { formatH3, identities, localCast } from '../h3Prompt'
import { localRoute } from '../localHandoff'
import { ModelError } from './modelStream'
import { sensitiveText } from './repoSource'

export const draftInput = z.strictObject({
  id: z.uuid().optional(),
  parent: z.uuid().optional(),
  prompt: z.string().trim().min(1).max(50000),
  consistency: z.boolean(),
  montage: z.boolean(),
  imageBatch: z.literal(true).optional(),
})

export function createLocalDraft(
  data: z.infer<typeof draftInput>,
  key?: string,
  defaultSeconds: 5 | 10 = 5,
): ChatTurn {
  const { prompt, consistency, montage } = data
  if (prompt.includes('\0') || (key && prompt.includes(key)) || sensitiveText(prompt))
    throw new ModelError('Remove potential credentials from your brief.')
  const route = localRoute(prompt, [], data.imageBatch)
  if ((!route?.draft && !(data.imageBatch && route?.batch)) || !route.brief || route.kind === 'music')
    throw new ModelError('Describe a subject and action for the local prompt.')
  const { brief, kind } = route
  const seconds = durationInText(prompt) ?? defaultSeconds
  const cast = localCast(brief)
  const batch = route.batch?.map((t) => ({
    ...t,
    prompt: consistency && !prompt.includes('```') ? lockImageCast(t.prompt) : t.prompt,
  }))
  const answer = batch
    ? batch.map((x, i) => i + 1 + '. ' + x.title + '\n' + x.prompt).join('\n\n')
    : kind === 'video'
      ? formatH3(brief, { consistency, montage }, { local: true, seconds, reference: true })
      : [
          brief,
          consistency && cast.sol && identities.sol,
          consistency && cast.pip && identities.pip,
          'Single portrait composition. Keep the focal action readable on a phone, with grounded contact shadows and a clear silhouette.',
        ]
          .filter(Boolean)
          .join('\n')
  if (batch ? batch.some((item) => item.prompt.length > 4000) : answer.length > 4000)
    throw new ModelError(
      'This draft exceeds the 4,000-character local limit. Shorten the brief or paste a finished script into H3 Video.',
    )
  const now = Date.now()
  return {
    id: randomUUID(),
    prompt,
    model: 'Local prompt',
    effort: '',
    answer,
    localDraft: {
      kind,
      brief,
      ...(batch ? { batch } : {}),
      consistency,
      montage,
      ...(kind === 'video' ? { seconds } : {}),
    },
    start: now,
    end: now,
    status: 'Draft ready',
    web: false,
    attachments: [],
    actions: [],
    sources: [],
    omitted: 0,
    usage: { input: 0, cached: 0, output: 0, cost: 0, hold: 0, searches: 0, calls: 0 },
  }
}

export function labContext(prompt: string): string {
  const cast = localCast(prompt)
  return [
    'LaserLab by The Emonad Foundation is an AI workspace for code, chat and media. Help the user get work done inside this app.',
    'When asked what you can do, answer briefly as LaserLab. Include a project example and the appropriate media shortcut when relevant. Distinguish available app features from tools active this turn. Users can attach files, open folders, review diffs, play drafts, compare replays, steer work, schedule routines, use voice, and open Browser & computer for guided actions. Only claim actions confirmed by tools in this turn.',
    'Optional imgnAI supports chat and reviewed image/video jobs. Local library and the model picker offer H3 Image, H3 Video and Music 3 on configured PCs. In this chat the user can type “Make me a video prompt for a lighthouse locally” to save a local H3 draft, then “Make it” to review, then tap Generate locally. The draft shortcut runs on the PC. For a request like “Make a video locally of a lighthouse”, a chat model can prepare a brief for review. Choose the local generator directly for private work. Only lead with a media shortcut when relevant to the request. The alternate path is Choose model → On this computer → H3 Video. Never imply typing alone starts a render or claim you submitted one. No shell commands, guessed parameters or claims of unavailable hardware. Interpret locally as running on the PC unless clearly geographic.',
    'For a request to write an original song for Music 3, return a single plain text fenced block with Caption: followed by concise musical direction, then Lyrics: on its own line followed by the original words with bracketed section headings. Keep the complete block under 3,800 characters. A complete song in chat can be reviewed with Music 3 on the host PC. Do not tell the user they have to copy it or that a render has started. Never treat a request for writing advice as a request to generate audio.',
    'Local MiniMax H3 Image is also available directly in chat. For example, “Make an image of a lighthouse locally” can prepare a brief for local review. When the user asks for multiple image prompts or asks for several different local images, write one distinct, fully self-contained prompt per image. Number the headings and put each prompt alone in its own plain fenced text block. No shell, code, parameters or file paths. For local image batches the user can review the list together or say “Make them all” in this chat. The app handles the local queue after confirmation. Do not tell them to paste prompts one by one or claim there is no image shortcut. Do not claim anything rendered unless confirmed.',
    (cast.sol || cast.pip || /\bh3\b/i.test(prompt)) &&
      'For H3 video briefs use timed, physically clear shots with consistent scale, one legible action, an intentional ending and synchronized environmental Foley only by default. Local H3 video offers 5 or 10 seconds in 9:16. Select Duration during review. Cloud H3 defaults to 15 seconds in 9:16. No placeholders or invented costumes. Honor the user’s creative overrides.',
    cast.sol && identities.sol,
    cast.pip && identities.pip,
  ]
    .filter(Boolean)
    .join('\n')
}
