import test from 'node:test'
import assert from 'node:assert/strict'
import { routineIntent, primeNaturalRoutine } from '../src/routineIntent'
import { takeRoutineDraft } from '../src/routineDraft'
const source = { model: 'fortytwo/laser-blue', project: 'private-folder', prompt: 'Original text only' }
function draft(raw: string, options: Parameters<typeof primeNaturalRoutine>[1] = source) {
  assert(routineIntent(raw), raw)
  primeNaturalRoutine(raw, options)
  const item = takeRoutineDraft()
  assert(item && 'action' in item && item.action === 'create')
  assert.equal(takeRoutineDraft(), undefined)
  return item
}
test('intent requires a direct scheduling request', () => {
  for (const raw of [
    'How do I run this every morning?',
    'Explain scheduled jobs',
    'Don’t schedule anything.',
    '"Pause my morning routine"',
    'Write code to run the tests every day',
    'Write a workout routine',
    'Make a video of a train at 5 mph',
    'Write an image prompt about a city at midnight',
    'Discuss “run this in 30 minutes”',
    'What is a routine?',
    'Run the tests',
  ])
    assert(!routineIntent(raw), raw)
})
test('scheduled prompts are unapproved, folderless and separate from prior context', () => {
  const { fields } = draft(
    'Schedule a daily routine called "Morning report" to summarize the news at 9 am for 5 runs with a budget of $0.40 per run',
  )
  assert.equal(fields.mode, 'prompt')
  assert.equal(fields.title, 'Morning report')
  assert.equal(fields.prompt, 'summarize the news')
  assert.equal(fields.budget, 0.4)
  assert.equal(fields.remaining, 5)
  assert.equal(fields.rate, 'daily')
  assert.equal(new Date(fields.next!).getHours(), 9)
  assert.equal(fields.project, undefined)
  assert.equal('paid' in fields, false)
  assert.equal('allowGpu' in fields, false)
  assert.equal(draft('Do this every morning').fields.prompt, source.prompt)
  assert.equal(draft('Make this a routine').fields.prompt, source.prompt)
  assert.equal(draft('Schedule a private offline summary every day at noon').fields.prompt, '')
  assert.equal(
    draft('Schedule "Check prices at noon" every day at 9 AM').fields.prompt,
    'Check prices at noon',
  )
  assert.equal(draft('Summarize the news every day at noon with a budget of $2 total').fields.budget, 0)
})
test('relative times, weekday rolls, explicit days and missing inputs', () => {
  const before = Date.now()
  const one = draft('Run local checks in 20 minutes').fields
  assert.equal(one.mode, 'verify')
  assert.equal(one.project, source.project)
  assert.equal(one.rate, 'once')
  assert(one.next! >= before + 1200000 && one.next! <= Date.now() + 1260000)
  const weekly = draft('Every Monday at 9:30 AM run local checks for 4 weeks').fields
  assert.equal(weekly.rate, 'weekly')
  assert.equal(new Date(weekly.next!).getDay(), 1)
  assert.equal(new Date(weekly.next!).getMinutes(), 30)
  assert.equal(weekly.remaining, 4)
  const relative = draft('At 4pm tomorrow run local checks', { model: source.model }).fields
  assert.equal(relative.project, '')
  assert.equal(new Date(relative.next!).getHours(), 16)
  const ambiguous = draft('Schedule this on 2027-02-30 at 9 AM')
  assert.equal(ambiguous.fields.next, undefined)
  assert(ambiguous.notes.length > 0)
  assert(draft('Repeat my last replay every weekday at 8am').latestReplay)
})
test('job reuse is limited to reviewed local inputs', () => {
  const item = draft('Schedule this video for tomorrow at noon', {
    ...source,
    job: {
      id: 'private-id',
      status: 'complete',
      kind: 'video',
      prompt: 'Original script',
      progress: 'done',
      created: 0,
      updated: 0,
      seconds: 10,
    },
  })
  assert.equal(item.fields.mode, 'local-media')
  assert.equal(item.fields.prompt, 'Original script')
  assert.equal(item.fields.seconds, 10)
  assert(item.reuseScript)
  assert(!JSON.stringify(item).includes('private'))
  const local = draft(
    'Schedule a local five-second video of a green moon every Tuesday at 7 PM for three runs',
  )
  assert.equal(local.fields.seconds, 5)
  assert.equal(local.fields.remaining, 3)
  assert.equal(local.fields.mediaKind, 'video')
})
test('short conversational phrasing schedules local checks and reuses an explicit source', () => {
  const weekly = draft('do the local project checks every Tuesday at 4 pm for 3 runs').fields
  assert.equal(weekly.mode, 'verify')
  assert.equal(weekly.rate, 'weekly')
  assert.equal(weekly.remaining, 3)
  assert.equal(new Date(weekly.next!).getDay(), 2)
  assert.equal(new Date(weekly.next!).getHours(), 16)
  assert.equal(draft('set this up every morning').fields.prompt, source.prompt)
  assert.equal(draft('set a routine to run the tests in 20 minutes').fields.mode, 'verify')
})
test('a failure review is only suggested for explicitly requested analysis, never authorized in chat', () => {
  const review = draft(
    'Run local checks every day at 8am and summarize any failures with a budget of $0.09 per run',
  )
  assert.equal(review.fields.mode, 'verify')
  assert.equal(review.fields.failureReview, true)
  assert.equal(review.fields.model, source.model)
  assert.equal(review.fields.budget, 0.09)
  assert.equal(review.fields.prompt, undefined)
  assert.equal('paid' in review.fields, false)
  assert.equal(
    draft('Run tests every day at noon and if they fail explain what happened').fields.failureReview,
    true,
  )
  assert.equal(draft('Run tests every day and summarize failures offline').fields.failureReview, undefined)
  assert.equal(draft('Run tests every day').fields.failureReview, undefined)
  assert(!routineIntent('Explain how to run tests every day and summarize failures'))
})
test('management requests carry only the requested action and exact title', () => {
  for (const [raw, action] of [
    ['Pause my Night Ferry routine', 'pause'],
    ['Run the "Night Ferry" routine now', 'run'],
    ['Resume the routine named Night Ferry', 'resume'],
    ['Remove the Night Ferry routine', 'remove'],
    ['Show my scheduled jobs', 'list'],
    ['hey can u pull up all my routines', 'list'],
  ]) {
    assert(routineIntent(raw), raw)
    primeNaturalRoutine(raw, source)
    assert.deepEqual(takeRoutineDraft(), { action, target: action === 'list' ? '' : 'Night Ferry' })
  }
})
