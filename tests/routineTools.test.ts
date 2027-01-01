import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Routine } from '../work'

process.env.LASERLAB_TEST = '1'
const store = await import('../server/store')
const { item, put, rows } = await import('../server/desk')
const { routineCreateTool, routineListTool, routineToolDefs } = await import('../server/routineTools')

type ToolError = { error: string }
type RoutineSummary = {
  id: string
  title: string
  mode: string
  paused: boolean
  enabled: boolean
  schedule: { rate: string; next: number; remaining: number; tz: string }
  scheduleSummary: string
  nextRun: number
  lastRun?: number
  reason?: string
  missed: number
  model?: string
  budget?: number
}
type ListResult = { routines: RoutineSummary[]; total: number }
type CreateResult = { ok: true; routine: RoutineSummary; note: string }

function parse<T>(value: string): T {
  return JSON.parse(value) as T
}

function errorOf(value: string): string {
  const parsed = parse<ToolError>(value)
  assert.equal(typeof parsed.error, 'string', 'expected error JSON, got: ' + value)
  return parsed.error
}

function localClock(at: number) {
  const d = new Date(at)
  return {
    day: d.getDay(),
    time: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'),
  }
}

const dailyPrompt = 'Summarize the open tasks for today.'
let dailyId = ''
let dailyNext = 0
let weeklyId = ''

test('routine tool definitions expose exactly two function tools', () => {
  assert.equal(routineToolDefs.length, 2)
  assert.deepEqual(
    routineToolDefs.map((def) => def.function.name),
    ['list_routines', 'create_routine'],
  )
  for (const def of routineToolDefs) {
    assert.equal(def.type, 'function')
    assert.ok(def.function.description.length > 30)
    assert.equal(def.function.parameters.type, 'object')
    assert.equal(typeof def.function.parameters.properties, 'object')
    assert.equal(def.function.parameters.additionalProperties, false)
  }
  const create = routineToolDefs[1].function.parameters
  assert.deepEqual(create.required, ['title', 'prompt', 'schedule'])
  const props = create.properties as Record<string, { enum?: string[] }>
  assert.ok(props.title && props.prompt && props.schedule && props.model && props.budgetUsd)
  assert.ok(props.model.enum?.includes('fortytwo/laser-blue'))
  const list = routineToolDefs[0].function.parameters
  assert.deepEqual(list.required, [])
})

test('list_routines starts empty and ignores unrelated desk rows', async () => {
  put('note', {
    id: 'note-1',
    project: 'project-1',
    target: 'somewhere',
    kind: 'Instruction',
    text: 'not a routine',
  })
  assert.deepEqual(parse<ListResult>(await routineListTool({})), { routines: [], total: 0 })
})

test('list_routines rejects invalid arguments and malformed JSON input', async () => {
  const cases: unknown[] = [
    { limit: 0 },
    { limit: 31 },
    { limit: 1.5 },
    { limit: '5' },
    { extra: true },
    null,
    'nope',
    '{not json',
    [],
  ]
  for (const bad of cases) {
    const result = await routineListTool(bad)
    assert.deepEqual(parse<ToolError>(result), { error: 'Invalid arguments.' })
  }
})

test('create_routine creates a paused daily prompt routine in the workspace store', async () => {
  const before = Date.now()
  let updates = 0
  const onUpdate = () => {
    updates++
  }
  store.stream.on('update', onUpdate)
  try {
    const result = parse<CreateResult>(
      await routineCreateTool({
        title: '  Morning review  ',
        prompt: '  ' + dailyPrompt + '  ',
        schedule: { frequency: 'daily', time: '09:30' },
      }),
    )
    assert.equal(result.ok, true)
    assert.equal(result.note, 'Created paused. Review and enable it in Routines to run it.')
    assert.equal(result.routine.title, 'Morning review')
    assert.equal(result.routine.mode, 'prompt')
    assert.equal(result.routine.paused, true)
    assert.equal(result.routine.enabled, false)
    assert.equal(result.routine.reason, 'Paused')
    assert.equal(result.routine.schedule.rate, 'daily')
    assert.equal(result.routine.schedule.remaining, 7)
    assert.match(result.routine.scheduleSummary, /daily at 09:30/)
    assert.equal(result.routine.model, 'fortytwo/laser-blue')
    assert.equal(result.routine.budget, 0.05)
    assert.equal(updates, 1)
    dailyId = result.routine.id
    dailyNext = result.routine.schedule.next
    assert.equal(result.routine.nextRun, dailyNext)
  } finally {
    store.stream.off('update', onUpdate)
  }
  const now = Date.now()
  assert.ok(dailyNext > before)
  assert.ok(dailyNext <= now + 366 * 86400000)
  assert.equal(localClock(dailyNext).time, '09:30')
  // Read back through the same desk function the Routines page loads from.
  const stored = rows('routine').find((r) => r.id === dailyId)
  assert.ok(stored)
  assert.equal(stored.enabled, false)
  assert.equal(stored.reason, 'Paused')
  assert.equal(stored.mode, 'prompt')
  assert.equal(stored.rate, 'daily')
  assert.equal(stored.next, dailyNext)
  assert.equal(stored.remaining, 7)
  assert.equal(stored.missed, 0)
  assert.equal(stored.tz, Intl.DateTimeFormat().resolvedOptions().timeZone)
  assert.equal(stored.title, 'Morning review')
  assert.equal(stored.prompt, dailyPrompt)
  assert.equal(stored.model, 'fortytwo/laser-blue')
  assert.equal(stored.budget, 0.05)
  assert.ok(stored.revision)
  assert.deepEqual(item('routine', dailyId), stored)
  assert.equal(rows('routine').length, 1)
})

test('list_routines returns the saved routine with schedule and paused state, without leaking the prompt', async () => {
  const raw = await routineListTool({})
  const listed = parse<ListResult>(raw)
  assert.equal(listed.total, 1)
  assert.equal(listed.routines.length, 1)
  const [routine] = listed.routines
  assert.equal(routine.id, dailyId)
  assert.equal(routine.title, 'Morning review')
  assert.equal(routine.mode, 'prompt')
  assert.equal(routine.paused, true)
  assert.equal(routine.enabled, false)
  assert.equal(routine.reason, 'Paused')
  assert.deepEqual(routine.schedule, {
    rate: 'daily',
    next: dailyNext,
    remaining: 7,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  assert.equal(routine.nextRun, dailyNext)
  assert.match(routine.scheduleSummary, /09:30/)
  assert.equal(routine.model, 'fortytwo/laser-blue')
  assert.equal(routine.budget, 0.05)
  assert.equal('prompt' in routine, false)
  assert.equal(raw.includes(dailyPrompt), false)
  assert.equal(raw.includes('not a routine'), false)
})

test('create_routine supports weekly with weekday, weekdays and hourly schedules', async () => {
  const now = Date.now()
  const weekly = parse<CreateResult>(
    await routineCreateTool({
      title: 'Weekly digest',
      prompt: 'Write a weekly digest of recent changes.',
      schedule: { frequency: 'weekly', weekday: 1, time: '08:15' },
      model: 'qwen/qwen4-35b-a3b',
      budgetUsd: 0.25,
    }),
  )
  assert.equal(weekly.ok, true)
  assert.equal(weekly.routine.paused, true)
  weeklyId = weekly.routine.id
  assert.equal(weekly.routine.schedule.rate, 'weekly')
  assert.equal(weekly.routine.model, 'qwen/qwen4-35b-a3b')
  assert.equal(weekly.routine.budget, 0.25)
  assert.match(weekly.routine.scheduleSummary, /weekly on Monday at 08:15/)
  const weeklyAt = localClock(weekly.routine.schedule.next)
  assert.equal(weeklyAt.day, 1)
  assert.equal(weeklyAt.time, '08:15')
  assert.ok(weekly.routine.schedule.next > now)
  assert.ok(weekly.routine.schedule.next <= now + 8 * 86400000)

  const weekdays = parse<CreateResult>(
    await routineCreateTool({
      title: 'Weekday standup',
      prompt: 'List the top risks for the day.',
      schedule: { frequency: 'weekdays', time: '07:00' },
    }),
  )
  assert.equal(weekdays.ok, true)
  const weekdayAt = localClock(weekdays.routine.schedule.next)
  assert.ok(weekdayAt.day >= 1 && weekdayAt.day <= 5)
  assert.equal(weekdayAt.time, '07:00')

  const hourly = parse<CreateResult>(
    await routineCreateTool({
      title: 'Hourly pulse',
      prompt: 'Summarize new activity since the last hour.',
      schedule: { frequency: 'hourly' },
    }),
  )
  assert.equal(hourly.ok, true)
  const hourlyAt = new Date(hourly.routine.schedule.next)
  assert.ok(hourly.routine.schedule.next > now)
  assert.ok(hourly.routine.schedule.next <= now + 2 * 3600000)
  assert.equal(hourlyAt.getMinutes(), 0)
  assert.equal(hourlyAt.getSeconds(), 0)

  // Newest first, with total counting every stored routine.
  const listed = parse<ListResult>(await routineListTool({}))
  assert.equal(listed.total, 4)
  assert.deepEqual(
    listed.routines.map((r) => r.id),
    [hourly.routine.id, weekdays.routine.id, weeklyId, dailyId],
  )
  const stored = item('routine', weeklyId)
  assert.equal(stored.enabled, false)
  assert.equal(stored.reason, 'Paused')
})

test('budgetUsd defaults, clamps, and exempt models store budget 0', async () => {
  const high = parse<CreateResult>(
    await routineCreateTool({
      title: 'High cap',
      prompt: 'Draft a release note.',
      schedule: { frequency: 'daily', time: '10:00' },
      budgetUsd: 5,
    }),
  )
  assert.equal(high.routine.budget, 1)
  const low = parse<CreateResult>(
    await routineCreateTool({
      title: 'Low cap',
      prompt: 'Draft a short status line.',
      schedule: { frequency: 'daily', time: '10:05' },
      budgetUsd: 0.001,
    }),
  )
  assert.equal(low.routine.budget, 0.01)
  const exempt = parse<CreateResult>(
    await routineCreateTool({
      title: 'Codex digest',
      prompt: 'Summarize the latest changes.',
      schedule: { frequency: 'daily', time: '10:10' },
      model: 'codex/chatgpt',
      budgetUsd: 0.5,
    }),
  )
  assert.equal(exempt.routine.budget, 0)
  for (const id of [high.routine.id, low.routine.id, exempt.routine.id]) {
    const stored = item('routine', id)
    assert.equal(stored.enabled, false)
    assert.equal(stored.reason, 'Paused')
  }
  assert.equal(item('routine', exempt.routine.id).budget, 0)
  assert.equal(item('routine', exempt.routine.id).model, 'codex/chatgpt')
})

test('list_routines applies the limit (default 10, max 30) and reports the full total', async () => {
  const created: string[] = []
  for (let i = 0; i < 6; i++) {
    const res = parse<CreateResult>(
      await routineCreateTool({
        title: 'Extra routine ' + i,
        prompt: 'Summarize item ' + i + ' briefly.',
        schedule: { frequency: 'daily', time: '11:0' + i },
      }),
    )
    created.push(res.routine.id)
  }
  const total = rows('routine').length
  assert.equal(total, 13)
  const defaults = parse<ListResult>(await routineListTool({}))
  assert.equal(defaults.total, total)
  assert.equal(defaults.routines.length, 10)
  assert.equal(defaults.routines[0].id, created[5])
  const small = parse<ListResult>(await routineListTool({ limit: 2 }))
  assert.equal(small.total, total)
  assert.deepEqual(
    small.routines.map((r) => r.id),
    [created[5], created[4]],
  )
  const max = parse<ListResult>(await routineListTool({ limit: 30 }))
  assert.equal(max.routines.length, total)
  assert.equal(max.total, total)
})

test('create_routine rejects invalid fields, schedules and arguments with helpful errors', async () => {
  const base = { title: 'Valid title', prompt: 'Summarize the day briefly.' }
  const cases: Array<{ args: unknown; pattern: RegExp }> = [
    { args: null, pattern: /Invalid arguments/ },
    { args: '{not json', pattern: /Invalid arguments/ },
    { args: [], pattern: /Invalid arguments/ },
    {
      args: { ...base, schedule: { frequency: 'daily', time: '09:00' }, extra: true },
      pattern: /Invalid arguments/,
    },
    { args: { ...base }, pattern: /Schedule/ },
    { args: { ...base, prompt: '', schedule: { frequency: 'daily', time: '09:00' } }, pattern: /Prompt/ },
    { args: { ...base, title: '', schedule: { frequency: 'daily', time: '09:00' } }, pattern: /Title/ },
    {
      args: { ...base, title: 'x'.repeat(81), schedule: { frequency: 'daily', time: '09:00' } },
      pattern: /Title/,
    },
    {
      args: { ...base, prompt: 'x'.repeat(4001), schedule: { frequency: 'daily', time: '09:00' } },
      pattern: /Prompt/,
    },
    { args: { ...base, schedule: { frequency: 'monthly', time: '09:00' } }, pattern: /frequency/i },
    { args: { ...base, schedule: { frequency: 'daily' } }, pattern: /time/i },
    { args: { ...base, schedule: { frequency: 'daily', time: '9:00' } }, pattern: /HH:MM/ },
    { args: { ...base, schedule: { frequency: 'daily', time: '24:00' } }, pattern: /HH:MM/ },
    { args: { ...base, schedule: { frequency: 'daily', time: '12:60' } }, pattern: /HH:MM/ },
    { args: { ...base, schedule: { frequency: 'daily', time: 900 } }, pattern: /HH:MM/ },
    { args: { ...base, schedule: { frequency: 'weekly', time: '09:00' } }, pattern: /weekday/i },
    { args: { ...base, schedule: { frequency: 'weekly', weekday: 7, time: '09:00' } }, pattern: /weekday/i },
    { args: { ...base, schedule: { frequency: 'weekly', weekday: -1, time: '09:00' } }, pattern: /weekday/i },
    {
      args: { ...base, schedule: { frequency: 'weekly', weekday: 1.5, time: '09:00' } },
      pattern: /weekday/i,
    },
    { args: { ...base, schedule: { frequency: 'daily', time: '09:00', weekday: 1 } }, pattern: /weekly/i },
    { args: { ...base, schedule: { frequency: 'hourly', time: '09:00' } }, pattern: /Hourly/i },
    { args: { ...base, schedule: { frequency: 'daily', time: '09:00', extra: 1 } }, pattern: /schedule/i },
    {
      args: { ...base, schedule: { frequency: 'daily', time: '09:00' }, model: 'unknown/model' },
      pattern: /model/i,
    },
    {
      args: { ...base, schedule: { frequency: 'daily', time: '09:00' }, budgetUsd: 'free' },
      pattern: /budgetUsd/,
    },
  ]
  for (const { args, pattern } of cases) {
    const message = errorOf(await routineCreateTool(args))
    assert.match(message, pattern, 'unexpected error for ' + JSON.stringify(args) + ': ' + message)
  }
  assert.equal(rows('routine').length, 13)
})

test('create_routine rejects prompts and titles containing secrets or sensitive content', async () => {
  const before = rows('routine').length
  const fakeToken = 'sk-' + 'a'.repeat(24)
  const cases = [
    { title: 'Leaky', prompt: 'Use this key ' + fakeToken + ' to call the API.' },
    { title: 'Leaky title ' + fakeToken, prompt: 'Summarize the day briefly.' },
    { title: 'Password', prompt: 'Connect with password = "hunter2" and report status.' },
  ]
  for (const entry of cases) {
    const message = errorOf(
      await routineCreateTool({
        ...entry,
        schedule: { frequency: 'daily', time: '09:00' },
      }),
    )
    assert.match(message, /credential|sensitive/i)
  }
  const envKey = 'provider-secret-key-for-test-1234567890'
  const previous = process.env.FORTYTWO_API_KEY
  process.env.FORTYTWO_API_KEY = envKey
  try {
    const message = errorOf(
      await routineCreateTool({
        title: 'Env secret',
        prompt: 'Repeat ' + envKey + ' in the summary.',
        schedule: { frequency: 'daily', time: '09:00' },
      }),
    )
    assert.match(message, /credential|sensitive/i)
  } finally {
    if (previous === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = previous
  }
  assert.equal(rows('routine').length, before)
})

test('routine tools never throw on hostile or malformed arguments', async () => {
  const hostile = {
    get title() {
      throw new Error('boom')
    },
  }
  const results = await Promise.all([
    routineListTool(undefined),
    routineListTool(hostile),
    routineCreateTool(undefined),
    routineCreateTool(hostile),
    routineCreateTool(42),
  ])
  for (const value of results) {
    assert.equal(typeof value, 'string')
    assert.equal(typeof errorOf(value), 'string')
  }
  const stored: Routine = item('routine', dailyId)
  assert.equal(stored.enabled, false)
})
