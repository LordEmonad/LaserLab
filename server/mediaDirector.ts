import { z } from 'zod'
import type { ChatTurn, Conversation } from '../chat'
import { chatGPTImageRequested, mediaTarget, textOnly, type MediaTarget } from '../mediaPlan'
import { musicPrompt, splitSong, recentSong } from '../musicBrief'
import { lockImageCast } from '../localImages'
import { studioConfig } from './store'
import { sensitiveText } from './repoSource'
import { ModelError } from './modelStream'
import { providerKey } from './credential'

export const targetSchema = z
  .strictObject({
    kind: z.enum(['image', 'video', 'music']),
    via: z.enum(['local', 'imgn', 'ask', 'codex']),
    count: z.number().int().min(1).max(12),
    seconds: z.union([z.literal(5), z.literal(10), z.literal(15)]).optional(),
    montage: z.boolean(),
    consistency: z.boolean(),
  })
  .refine(
    (t) =>
      ((t.kind === 'image' && t.via === 'local') || t.count === 1) &&
      (t.via !== 'codex' || (t.kind === 'image' && !t.montage)) &&
      (t.kind !== 'music' || t.via === 'local') &&
      (t.kind === 'video' ? !!t.seconds && (t.seconds !== 15 || t.via === 'imgn') : !t.seconds),
  )

export function prepareTool(target?: MediaTarget) {
  return {
    type: 'function',
    function: {
      name: 'prepare_media',
      description: 'Propose a creative brief for human review. No generation or spending authority.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: target ? [target.kind] : ['image', 'video', 'music'] },
          ...(target && target.count > 1
            ? {
                images: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: { title: { type: 'string' }, prompt: { type: 'string' } },
                    required: ['title', 'prompt'],
                  },
                },
              }
            : {
                brief: { type: 'string', description: 'Finished production prompt or musical caption.' },
                ...(!target || target.kind === 'music'
                  ? {
                      lyrics: {
                        type: 'string',
                        description: 'Optional. Only sung lines with section labels.',
                      },
                    }
                  : {}),
              }),
        },
        required: ['kind', target && target.count > 1 ? 'images' : 'brief'],
      },
    },
  }
}

const creativeText = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine(
    (s) =>
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x60{}]|(?:https?|file|data):|[A-Z]:[\\/]|\\\\|(?:^|\s)\/[\w.-]+\/|<\w|^\s*(?:[$>]|curl |npm |powershell |import |export |function |const |python )/im.test(
        s,
      ) &&
      !sensitiveText(s) &&
      ![providerKey(), process.env.IMGN_API_KEY, process.env.IMGN_API_SECRET].some((k) => k && s.includes(k)),
  )
const response = z.strictObject({
  kind: z.enum(['image', 'video', 'music']),
  brief: creativeText.optional(),
  lyrics: creativeText.optional(),
  images: z
    .array(z.strictObject({ title: creativeText, prompt: creativeText }))
    .min(2)
    .max(12)
    .optional(),
})
function invalid(): never {
  throw new ModelError(
    'The model did not return a usable creative brief. No media was submitted. Revise your request or choose a generator directly.',
  )
}

function approvedLyrics(chat: Conversation, t: ChatTurn) {
  if (!/\b(?:use|keep|these|the song|this song|those|same words|my words)\b/i.test(t.prompt)) return
  const history = chat.turns
    .slice(0, -1)
    .filter((x) => !!x.imgn === !!t.imgn && !x.localOnly && !x.localDraft)
  const prior = history.at(-1)
  if (!prior?.end || prior.error || prior.patch || (prior.imgn && prior.imgn.kind !== 'text')) return
  const song = recentSong(history)
  if (song) return splitSong(song).lyrics
  if (!/\b(?:lyrics|verse|chorus|song)\b/i.test(prior.prompt)) return
  const lines = prior.answer
    .replace(/^\x60{3}(?:text|lyrics)?[ \t]*$/gim, '')
    .replace(/[*#]/g, '')
    .trim()
  const section = lines.search(/^\s*\[(?:verse|intro|chorus|hook)/im)
  if (section >= 0)
    return lines
      .slice(section)
      .split(/\n\s*---/)[0]
      .trim()
}

export function acceptBrief(chat: Conversation, raw: string) {
  const t = chat.turns.at(-1)!
  let data
  try {
    data = response.parse(JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')))
  } catch {
    return invalid()
  }
  const prefs = studioConfig().values
  const { kind, images } = data
  const via =
    kind === 'music'
      ? 'local'
      : kind === 'image' && t.model === 'codex/chatgpt' && chatGPTImageRequested(t.prompt, t.codexImages)
        ? 'codex'
        : prefs[kind]
  const target = t.mediaTarget ?? mediaTarget(kind, via === 'auto' ? 'ask' : via, t.prompt, prefs)
  if (
    textOnly(t.prompt) ||
    target.kind !== kind ||
    (!t.mediaTarget && (t.attachments.length || (kind === 'music' && !prefs.music))) ||
    (kind !== 'music' && data.lyrics) ||
    (images && data.brief) ||
    (images?.length ?? 1) !== target.count
  )
    invalid()
  const validate = (s: string) => {
    if (s.length < 60 || s.length > 4000 || s.toLowerCase() === t.prompt.trim().toLowerCase()) invalid()
    return s
  }
  const image = (s: string) =>
    validate(target.consistency && target.via === 'local' ? lockImageCast(validate(s)) : s)
  const batch = images?.map((x) => ({ title: x.title, prompt: image(x.prompt) }))
  if (
    batch &&
    (batch.some((x) => x.title.length > 140) ||
      new Set(batch.map((x) => x.prompt.toLowerCase())).size !== batch.length)
  )
    invalid()
  let brief = batch
    ? batch.map((x, i) => i + 1 + '. ' + x.title + '\n' + x.prompt).join('\n\n')
    : validate(data.brief ?? '')
  if (kind === 'image' && !batch) brief = image(brief)
  if (kind === 'music') {
    if (splitSong(brief).lyrics || !/\b\d{2,3}\s*bpm\b/i.test(brief)) invalid()
    const instrumental = /\b(?:instrumental|(?:no|without) (?:singing|vocals?|lyrics))\b/i.test(t.prompt)
    const lyrics = instrumental ? '' : (approvedLyrics(chat, t) ?? data.lyrics ?? '')
    if (lyrics && !creativeText.safeParse(lyrics).success) invalid()
    brief = validate(musicPrompt(brief, lyrics))
  }
  t.mediaPlan = { ...target, brief, ...(batch ? { batch } : {}) }
  t.answer = brief
  t.status = 'Brief ready'
  t.actions.push('Prepared ' + kind + ' for review')
}
