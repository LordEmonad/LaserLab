import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatTurn } from '../chat'
import { projectDraft, projectIntent, projectTurn } from '../src/projectIntent'

test('standalone project requests open local tools and approval surfaces', () => {
  const examples = {
    preview: [
      'Open the project preview.',
      'Open a live preview',
      'Open this in preview',
      'Play the draft',
      'Preview this site',
      '/preview',
    ],
    pinpoint: [
      'Point out an issue',
      'Open preview and let me mark a bug.',
      'Open the preview and let me point something out',
      'Pinpoint mode',
      '/pinpoint',
    ],
    checks: [
      'Could you please run the local checks?',
      'Run tests',
      'Run all the tests',
      'Run a QA check',
      'Run my test suite',
      'Test this repo',
      'Run QA on my project',
      '/checks',
    ],
    audit: ['Set up an audit', 'Audit this project', 'Run a quick audit', '/audit'],
    files: ['Show me the project map', 'Open project files & notes', '/files'],
    branches: ['Open branch tasks', 'Show my worktrees', '/branches'],
    replay: ['Go to replay', 'Open the replay tool', '/replay'],
    history: ['Show me task history', 'Open recent runs', '/history'],
    diff: ['Show me the diff', 'Show me a diff', 'Review proposed changes', '/diff'],
    apply: ['Apply the changes', 'Accept this patch', '/apply'],
    undo: ['Undo the last change', 'Revert these edits', '/undo'],
  }
  for (const [intent, phrases] of Object.entries(examples))
    for (const phrase of phrases) assert.equal(projectIntent(phrase), intent, phrase)
})
test('ordinary coding, editorial requests, negative controls and compound instructions stay in chat', () => {
  for (const raw of [
    "Don't apply this patch",
    'Do not run tests',
    "Don't open preview",
    'Write tests',
    'Run the tests and fix the failures',
    'Show me how to apply a patch',
    'Why does the preview fail?',
    'Open preview and click Launch',
    'Open preview and fix the canvas',
    'Run npm test',
    'Open https://example.test',
    'Check the music player',
    'Show me a map of Seoul',
    'Show me the map',
    'Open my notes',
    'Open the draft',
    'Let me point something out',
    'Review my code',
    'Please fix my app',
    'Undo the music edit and create a second verse',
    'Say "run the checks"',
    'Inspect this:\n/apply',
    '\x60run tests\x60',
    '/checks --force',
    'Show me the diff between TypeScript and JavaScript',
    'What is task history?',
    'Show chat history',
  ])
    assert.equal(projectIntent(raw), undefined, raw)
})
test('project navigation never skips a newer decision or crosses into another project', () => {
  const draft = {
    project: 'a',
    end: 1,
    patch: { state: 'pending', paths: ['clock.js'], previewable: true },
  } as ChatTurn
  const other = { ...draft, project: 'b' }
  const threads = [draft, other]
  assert.equal(projectDraft(threads, 'a'), draft)
  assert.equal(projectTurn(threads, 'c'), undefined)
  for (const update of [
    { blocked: 'Tests failed' },
    { state: 'applied' },
    { state: 'undone' },
    { previewable: false },
  ]) {
    const latest = { ...draft, patch: { ...draft.patch, ...update } } as ChatTurn
    assert.equal(projectDraft([...threads, latest], 'a'), undefined)
    assert.equal(projectTurn([...threads, latest], 'a'), latest)
  }
})
