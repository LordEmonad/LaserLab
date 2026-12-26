import test from 'node:test'
import assert from 'node:assert/strict'
import {
  commandWords,
  comparisonQuestion,
  navigationIntent,
  suggestedTool,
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
