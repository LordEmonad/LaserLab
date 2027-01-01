import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Routine } from '../work'
import { exemptChat, isLocalChat } from '../chatRouting'
import { put, rows } from './desk'
import { CHAT_MODELS } from './model'
import { hasProviderSecret } from './providerPrivacy'
import { isLocalOnly } from './providers'
import { sensitiveText } from './repoSource'
import { stream } from './store'

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30
const MAX_ROUTINES = 40
const DEFAULT_BUDGET = 0.05
const MIN_BUDGET = 0.01
const MAX_BUDGET = 1
const DEFAULT_REMAINING = 7
const PAUSED_REASON = 'Paused'
const DEFAULT_MODEL: (typeof CHAT_MODELS)[number] = CHAT_MODELS[0]

const TIME_MESSAGE = 'Schedule time must use 24-hour HH:MM format (for example 09:30).'
const WEEKDAY_MESSAGE = 'Weekday must be an integer from 0 (Sunday) to 6 (Saturday).'
const WEEKDAY_REQUIRED = 'Weekly schedules require weekday (0-6, where 0 is Sunday and 6 is Saturday).'

const frequencies = ['hourly', 'daily', 'weekdays', 'weekly'] as const
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

const listArgs = z.strictObject({
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
})

// A small subset that maps one-to-one onto Routine.rate, next, remaining and tz.
// Daily, weekday and weekly runs use local wall-clock time in the server's zone.
const scheduleSchema = z
  .strictObject({
    frequency: z.enum(frequencies, {
      error: 'Schedule frequency must be hourly, daily, weekdays or weekly.',
    }),
    time: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, TIME_MESSAGE)
      .optional(),
    weekday: z
      .number({ error: WEEKDAY_MESSAGE })
      .int(WEEKDAY_MESSAGE)
      .min(0, WEEKDAY_MESSAGE)
      .max(6, WEEKDAY_MESSAGE)
      .optional(),
  })
  .superRefine((schedule, ctx) => {
    if (schedule.frequency === 'weekly' && schedule.weekday === undefined) {
      ctx.addIssue({ code: 'custom', path: ['weekday'], message: WEEKDAY_REQUIRED })
    }
    if (schedule.frequency !== 'hourly' && schedule.time === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['time'],
        message: 'Daily, weekday and weekly schedules require time in HH:MM (24-hour) format.',
      })
    }
    if (schedule.frequency === 'hourly' && schedule.time !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['time'], message: 'Hourly schedules do not take time.' })
    }
    if (schedule.frequency !== 'weekly' && schedule.weekday !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'Only weekly schedules use weekday.' })
    }
  })

type Schedule = z.infer<typeof scheduleSchema>

const createArgs = z.strictObject({
  title: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(4000),
  schedule: scheduleSchema,
  model: z.enum(CHAT_MODELS).optional(),
  budgetUsd: z.number().optional(),
})

function json(value: unknown): string {
  return JSON.stringify(value)
}

function fail(message: string): string {
  return json({ error: message })
}

function zone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

function privateText(value: string): boolean {
  return sensitiveText(value) || hasProviderSecret(value)
}

function clampBudget(value: number | undefined): number {
  const amount = value ?? DEFAULT_BUDGET
  return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, amount))
}

function parseClock(time: string | undefined): { hours: number; minutes: number } {
  const [hours, minutes] = (time ?? '00:00').split(':').map(Number)
  return { hours, minutes }
}

// First occurrence strictly after now, using local calendar fields like advance().
function nextRun(schedule: Schedule, now: number): number {
  const current = new Date(now)
  if (schedule.frequency === 'hourly') {
    const next = new Date(now)
    next.setMinutes(0, 0, 0)
    next.setHours(next.getHours() + 1)
    return next.getTime()
  }
  const { hours, minutes } = parseClock(schedule.time)
  const next = new Date(current.getFullYear(), current.getMonth(), current.getDate(), hours, minutes, 0, 0)
  if (schedule.frequency === 'daily') {
    if (next.getTime() <= now) next.setDate(next.getDate() + 1)
    return next.getTime()
  }
  if (schedule.frequency === 'weekdays') {
    while (next.getTime() <= now || next.getDay() === 0 || next.getDay() === 6)
      next.setDate(next.getDate() + 1)
    return next.getTime()
  }
  const weekday = schedule.weekday ?? 0
  let days = (weekday - next.getDay() + 7) % 7
  if (days === 0 && next.getTime() <= now) days = 7
  next.setDate(next.getDate() + days)
  return next.getTime()
}

function scheduleSummary(r: { rate: Routine['rate']; next: number; tz: string }): string {
  const when = new Date(r.next)
  const clock = String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0')
  const suffix = ' (' + r.tz + ')'
  switch (r.rate) {
    case 'hourly':
      return 'hourly, next run at ' + clock + suffix
    case 'daily':
      return 'daily at ' + clock + suffix
    case 'weekdays':
      return 'weekdays at ' + clock + suffix
    case 'weekly':
      return 'weekly on ' + DAY_NAMES[when.getDay()] + ' at ' + clock + suffix
    case 'once':
      return 'once at ' + when.toISOString()
  }
}

type RoutineSummary = {
  id: string
  title: string
  mode: Routine['mode']
  paused: boolean
  enabled: boolean
  schedule: { rate: Routine['rate']; next: number; remaining: number; tz: string }
  scheduleSummary: string
  nextRun: number
  lastRun?: number
  reason?: string
  missed: number
  model?: string
  budget?: number
}

function summarize(r: Routine): RoutineSummary {
  return {
    id: r.id,
    title: r.title,
    mode: r.mode,
    paused: !r.enabled,
    enabled: r.enabled,
    schedule: { rate: r.rate, next: r.next, remaining: r.remaining, tz: r.tz },
    scheduleSummary: scheduleSummary(r),
    nextRun: r.next,
    ...(r.last !== undefined ? { lastRun: r.last } : {}),
    ...(r.reason !== undefined ? { reason: r.reason } : {}),
    missed: r.missed,
    ...(r.model !== undefined ? { model: r.model } : {}),
    ...(r.budget !== undefined ? { budget: r.budget } : {}),
  }
}

function createErrorMessage(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return 'Invalid arguments.'
  const [root, field] = issue.path
  if (root === 'schedule') {
    if (field === 'time') return issue.code === 'custom' ? issue.message : TIME_MESSAGE
    if (field === 'weekday') return issue.code === 'custom' ? issue.message : WEEKDAY_MESSAGE
    if (field === 'frequency') return 'Schedule frequency must be hourly, daily, weekdays or weekly.'
    if (issue.code === 'unrecognized_keys') return 'Invalid schedule fields.'
    return 'Schedule is required. Use frequency hourly, daily, weekdays or weekly; time (HH:MM) for daily, weekdays and weekly; and weekday (0-6, 0 = Sunday) for weekly.'
  }
  if (root === 'model') return 'Unknown model. Choose one of: ' + CHAT_MODELS.join(', ') + '.'
  if (root === 'budgetUsd') return 'budgetUsd must be a number (default 0.05, clamped to 0.01-1.00).'
  if (root === 'title') return 'Title must be 1-80 characters.'
  if (root === 'prompt') return 'Prompt must be 1-4000 characters.'
  return 'Invalid arguments.'
}

export const routineToolDefs: Array<{
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}> = [
  {
    type: 'function',
    function: {
      name: 'list_routines',
      description:
        'List saved scheduled routines, newest first, with their mode, schedule, paused state, next run and optional model. Read-only: it never runs, edits, pauses or removes a routine. Returns at most limit routines (default 10, max 30) and the total routine count.',
      parameters: {
        type: 'object',
        properties: {
          limit: {
            type: 'integer',
            description: 'Maximum routines to return (default 10, 1-30).',
            minimum: 1,
            maximum: MAX_LIMIT,
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_routine',
      description:
        'Prepare a new scheduled routine that runs a model prompt in a fresh chat at the scheduled local time. The routine is saved paused and nothing runs until the user reviews and enables it in the Routines page. Use list_routines first to avoid duplicates. Credentials and sensitive content are rejected.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Routine name (1-80 characters).' },
          prompt: {
            type: 'string',
            description:
              'Prompt sent to the model on each run in a fresh chat (1-4000 characters). Do not include credentials or sensitive content.',
          },
          schedule: {
            type: 'object',
            description:
              "When to run in the server's local time zone. 'hourly' runs every hour on the hour; 'daily', 'weekdays' (Monday-Friday) and 'weekly' require time in 24-hour HH:MM; 'weekly' also requires weekday (0 = Sunday ... 6 = Saturday). Omit fields that do not apply to the chosen frequency.",
            properties: {
              frequency: {
                type: 'string',
                enum: [...frequencies],
                description: 'hourly, daily, weekdays or weekly.',
              },
              time: {
                type: 'string',
                description:
                  '24-hour HH:MM local time. Required for daily, weekdays and weekly; omit for hourly.',
              },
              weekday: {
                type: 'integer',
                minimum: 0,
                maximum: 6,
                description: 'Required for weekly only. 0 = Sunday, 1 = Monday, ... 6 = Saturday.',
              },
            },
            required: ['frequency'],
            additionalProperties: false,
          },
          model: {
            type: 'string',
            enum: [...CHAT_MODELS],
            description: 'Chat model for each run (default fortytwo/laser-blue).',
          },
          budgetUsd: {
            type: 'number',
            description:
              'Maximum USD per run (default 0.05, clamped to 0.01-1.00). Exempt local and Codex models are stored with budget 0.',
          },
        },
        required: ['title', 'prompt', 'schedule'],
        additionalProperties: false,
      },
    },
  },
]

export async function routineListTool(args: unknown): Promise<string> {
  try {
    const parsed = listArgs.safeParse(args)
    if (!parsed.success) return fail('Invalid arguments.')
    const limit = parsed.data.limit ?? DEFAULT_LIMIT
    const all = rows('routine')
    return json({ routines: all.slice(0, limit).map(summarize), total: all.length })
  } catch {
    return fail('Could not read routines.')
  }
}

export async function routineCreateTool(args: unknown): Promise<string> {
  try {
    const parsed = createArgs.safeParse(args)
    if (!parsed.success) return fail(createErrorMessage(parsed.error))
    const { title, prompt, schedule } = parsed.data
    const model = parsed.data.model ?? DEFAULT_MODEL
    if (isLocalOnly() && !isLocalChat(model))
      return fail('Local models only is on. Choose Ollama or LM Studio.')
    if (privateText(title) || privateText(prompt))
      return fail('Remove potential credentials or sensitive content from the title and prompt.')
    if (rows('routine').length >= MAX_ROUTINES)
      return fail('Routine limit reached (40). Remove an old routine first.')
    const now = Date.now()
    const routine: Routine = {
      id: randomUUID(),
      title,
      mode: 'prompt',
      prompt,
      model,
      budget: exemptChat(model) ? 0 : clampBudget(parsed.data.budgetUsd),
      rate: schedule.frequency,
      next: nextRun(schedule, now),
      enabled: false,
      remaining: DEFAULT_REMAINING,
      missed: 0,
      tz: zone(),
      reason: PAUSED_REASON,
    }
    // Same desk write the Routines routes use. put() assigns a fresh revision.
    const saved = put('routine', routine)
    stream.emit('update')
    return json({
      ok: true,
      routine: summarize(saved),
      note: 'Created paused. Review and enable it in Routines to run it.',
    })
  } catch {
    return fail('Could not create the routine.')
  }
}
