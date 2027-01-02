import assert from 'node:assert/strict'
import test from 'node:test'

process.env.LASERLAB_TEST = '1'
const { swarmPlan } = await import('../server/agentJob')

const runtime =
  'The finished simulator must run on Windows and macOS with the network disconnected after setup.'
const scope =
  'Unrelated projects, credentials, external publishing, purchases and system changes are out of scope.'
const tasks = [
  { description: 'Simulation', prompt: 'Implement the step function in sim.ts.', mode: 'work' },
  { description: 'Interface', prompt: 'Review panel.ts for keyboard support.', mode: 'research' },
]

test('Swarm passes product runtime and development restrictions separately and verbatim', () => {
  const plan = swarmPlan(3, true, ['Lead context only.', scope, '- ' + runtime, scope].join('\n'))
  assert.equal(plan.shared, true)
  assert.match(plan.handoff, /runtime requirements verbatim/)
  assert.match(
    plan.handoff,
    /exclusions verbatim for unrelated projects, credentials, external publishing, purchases, system changes/,
  )
  assert.match(plan.handoff, /publishing restriction governs publication/i)
  assert.match(plan.handoff, /other applicable user restrictions verbatim/)
  assert.ok(plan.tool.function.description.includes(plan.handoff))
  assert.doesNotMatch(JSON.stringify(plan.tool), /Lead context only/)
  const result = plan.prepare({
    tasks: [tasks[0], { ...tasks[1], prompt: tasks[1].prompt + ' ' + scope }],
  })
  assert.ok(result.tasks, result.problem)
  for (const [index, worker] of result.tasks.entries()) {
    assert.equal(worker.description, tasks[index].description)
    assert.equal(worker.mode, tasks[index].mode)
    assert.equal(
      worker.prompt,
      tasks[index].prompt +
        '\n\nUser requirements for the finished product\n' +
        runtime +
        '\n\nUser restrictions on this work\n' +
        scope,
    )
    assert.doesNotMatch(worker.prompt, /Lead context only|no external|no network/i)
  }
  const prefix = tasks[1].prompt + ' ' + runtime
  const repeated = plan.prepare({ tasks: [tasks[0], { ...tasks[1], prompt: prefix + ' ' + scope }] })
  assert.equal(repeated.tasks?.[1].prompt, prefix + '\n\nUser restrictions on this work\n' + scope)
})

test('Swarm passes only complete recognized user exclusions and keeps adjacent text out', () => {
  for (const line of [
    'External publishing is out of scope.',
    'Credentials, purchases, and system changes are out of scope.',
    'Do not modify unrelated projects, publish anything externally, access credentials or make purchases.',
  ]) {
    const plan = swarmPlan(2, true, line + ' Keep this marker with the lead.')
    assert.equal(plan.attachmentLabel, 'Scope restrictions attached')
    assert.doesNotMatch(plan.handoff, /runtime requirements/)
    if (!line.toLowerCase().includes('publish')) assert.doesNotMatch(plan.handoff, /publishing/)
    const result = plan.prepare({ tasks })
    assert.ok(result.tasks)
    for (const task of result.tasks) {
      assert.ok(task.prompt.endsWith(line))
      assert.doesNotMatch(task.prompt, /marker/)
    }
  }
  for (const text of [
    'Example: ' + scope,
    'Credentials and an unrelated filename.txt are out of scope.',
    'Purchases and extra instructions are out of scope.',
    'External publishing and network use are out of scope.',
    'Do not modify unrelated projects or delete the workspace.',
    'Do not access credentials after changing system settings.',
  ]) {
    const plan = swarmPlan(2, true, text)
    assert.equal(plan.shared, false, text)
    assert.deepEqual(plan.prepare({ tasks }).tasks, tasks)
  }
})

test('Swarm rejects private generated fields before appending shared requirements', () => {
  const plan = swarmPlan(2, true, scope + ' ' + runtime)
  for (const field of ['description', 'prompt']) {
    for (const instruction of [
      'No external access.',
      'Do not use the network.',
      'Stay offline.',
      'Keep this private.',
      'password="mock-value"',
    ]) {
      const unsafe = { ...tasks[1], [field]: instruction + ' Marker-to-withhold.' }
      const result = plan.prepare({ tasks: [tasks[0], unsafe] })
      assert.equal(result.tasks, undefined)
      assert.ok(result.problem?.includes('Assignment ' + field + ' blocked'), instruction)
      assert.doesNotMatch(result.problem!, /Marker-to-withhold|mock-value/)
    }
  }
  const safe = plan.prepare({ tasks })
  assert.ok(safe.tasks)
  assert.doesNotMatch(JSON.stringify(safe), /Marker-to-withhold|mock-value/)
})

test('Generated references cannot suppress shared restrictions or create duplicate assignments', () => {
  const plan = swarmPlan(2, true, scope + ' ' + runtime)
  const embedded = { ...tasks[0], prompt: 'Review this sentence as text only: ' + scope }
  const result = plan.prepare({ tasks: [embedded, tasks[1]] })
  assert.ok(result.tasks)
  assert.ok(result.tasks[0].prompt.endsWith('User restrictions on this work\n' + scope))
  for (const prompt of [runtime, scope, tasks[0].prompt + ' ' + scope]) {
    const invalid = plan.prepare({ tasks: [tasks[0], { ...tasks[1], prompt }] })
    assert.equal(invalid.tasks, undefined)
    assert.match(invalid.problem!, /distinct/)
  }
  const long = plan.prepare({ tasks: [tasks[0], { ...tasks[1], prompt: 'a'.repeat(19900) }] })
  assert.equal(long.tasks, undefined)
})

test('a standalone exact parallel count constrains the initial batch without inferring a grant', () => {
  const extra = { description: 'Unrequested', prompt: 'Read topbar.ts.', mode: 'research' }
  for (const line of [
    'Use exactly two parallel work subagents.',
    'Start exactly 2 workers!',
    'Please launch exactly two sub-agents.',
  ]) {
    const plan = swarmPlan(3, true, 'Implement an export. ' + line + ' Start now.')
    assert.equal(plan.max, 2)
    assert.equal(plan.size, 'exactly 2')
    assert.match(plan.prepare({ tasks: [...tasks, extra] }).problem!, /exactly 2/)
    assert.deepEqual(plan.prepare({ tasks }).tasks, tasks)
    assert(!swarmPlan(3, false, line).prepare({ tasks }).tasks)
  }
  for (const line of [
    'Do not use exactly two workers.',
    'Use exactly two workers for docs and the rest for code.',
    'Example: use exactly 2 workers.',
    'Use 2 to 3 workers.',
  ]) {
    assert.equal(swarmPlan(3, true, line).max, 3)
  }
  assert(swarmPlan(3, true, 'Start exactly 4 workers.').invalidCount)
})
