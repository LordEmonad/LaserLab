import test from 'node:test'
import assert from 'node:assert/strict'
import {
  commandWords,
  comparisonQuestion,
  delegationIntent,
  navigationIntent,
  suggestedTool,
  teamRequest,
  workspaceChoices,
  modelActions,
} from '../workspaceTools'
import { suggestPriorStill } from '../mediaPlan'

test('conversation navigation accepts casual commands while excluding advice, code and negations', () => {
  const cases = {
    'hey, can u pull up my local library?': 'library',
    'Open my imgnAI gallery': 'gallery',
    'how many credits do i have left?': 'usage',
    'hey open tools': 'tools',
    'what tools do you have?': 'tools',
    'search chats for desert radio': 'search',
    'go to model defaults': 'settings',
    'open my latest song': 'recent',
    'turn on dictation': 'voice',
    'open a folder': 'folder',
    'search the web for sailboat records': 'web',
    'compare models: recheck the math': 'compare',
    'show my reports': 'reports',
    '/routines': 'routines',
  }
  for (const [request, result] of Object.entries(cases))
    assert.equal(navigationIntent(request), result, request)
  for (const s of [
    'How do I open tools?',
    'open an image editor',
    'please do not open settings',
    'fix my local library',
    '"open the gallery"',
    'write code to open a folder',
    '/settings x',
    'how to use voice mode',
    'open a file called usage',
    'google maps UI implementation',
    'open gallery then delete every photo',
    'compare models in my codebase',
    'can you explain routines?',
  ])
    assert.equal(navigationIntent(s), undefined, s)
  assert.equal(commandWords('hey, can u open settings please?'), 'open settings')
  assert.equal(commandWords('do NOT open that folder'), '')
})
test('ordinary requests for subagents stay in chat, while deliberate Team commands open review', () => {
  for (const request of [
    'spin up subagents',
    'use three agents to check this project',
    'use 2 agents to review this',
    'use 2/3 agents to inspect the project',
    'run 3 agents',
    'launch parallel agents',
    'please ask a sub-agent to check the new file',
    'hey, can you spawn two nested subagents?',
    'swarm it',
  ]) {
    assert.equal(delegationIntent(request), true, request)
    assert.equal(navigationIntent(request), undefined, request)
  }
  for (const [request, size, goal] of [
    ['/team', 2, ''],
    ['/team 3 Review UI.tsx', 3, 'Review UI.tsx'],
    ['/team 2: compare A to B', 2, 'compare A to B'],
    ['/team 2 Do not edit {a}.', 2, 'Do not edit {a}.'],
    ['/team 3 To check:\n- ' + 'a'.repeat(2200), 3, 'To check:\n- ' + 'a'.repeat(2200)],
    ['please open an agent team to Study A?\nThen B.', 2, 'Study A?\nThen B.'],
    ['use a team of agents to review', 2, 'review'],
    ['agent team: Plan', 2, 'Plan'],
    ['team of agents', 2, ''],
  ] as const) {
    assert.equal(delegationIntent(request), false, request)
    assert.equal(navigationIntent(request), 'team', request)
    assert.deepEqual(teamRequest(request), { size, goal }, request)
  }
  for (const request of [
    'Do not launch agents',
    'Explain how to spawn subagents',
    'How do I use three agents?',
    'I asked you to spin up subagents before',
    '"use three agents"',
    'use agentic coding',
    'use AGENTS.md as a guide',
    'use agent mode',
    'parallelize this function',
  ])
    assert.equal(delegationIntent(request), false, request)
  assert.deepEqual(teamRequest('Review the login'), { size: 2, goal: 'Review the login' })
})
test('comparison keeps original formatting and user punctuation', () => {
  assert.equal(comparisonQuestion('Ask all three models: What is 2   plus 2?'), 'What is 2   plus 2?')
  assert.equal(comparisonQuestion('please compare models: A vs. B!\nExplain.'), 'A vs. B!\nExplain.')
  assert.equal(comparisonQuestion('can you ask all three models this: On Wednesday?'), 'On Wednesday?')
})
test('model proposals are allowlisted, single-action and carry no arguments', () => {
  for (const action of workspaceChoices)
    assert.equal(
      suggestedTool(JSON.stringify({ action })),
      modelActions.includes(action) ? action : undefined,
    )
  for (const action of [
    'export',
    'apply',
    'undo',
    'review',
    'web',
    'usage',
    'attach',
    'start',
    'run',
    '__proto__',
    'constructor',
    'toString',
  ])
    assert.equal(suggestedTool(JSON.stringify({ action })), undefined)
  for (const raw of [
    'null',
    '[]',
    '{"action":["library"]}',
    '{"action":"library","url":"https://invalid.test"}',
    '{"action":"routines","confirm":true}',
    '{"action":"computer","cmd":"x"}',
    'not json',
  ])
    assert.equal(suggestedTool(raw), undefined)
})
test('short visual edits suggest the previous still and fresh concepts stay text-only', () => {
  for (const s of [
    'nah make it darker',
    'a closer crop',
    'try another',
    'keep the same radio',
    'redraw the previous image',
  ])
    assert.equal(suggestPriorStill(s), true, s)
  for (const s of [
    'create a poster, use ink on paper',
    'make a different scene, same palette',
    'same radio from scratch',
    'make it warmer without the prior image',
    'make it darker but do not reuse the image',
    'text only, same lettering',
  ])
    assert.equal(suggestPriorStill(s), false, s)
})
