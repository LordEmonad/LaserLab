import test from 'node:test'
import assert from 'node:assert/strict'
import { controlIntent, controlPreset } from '../src/controlIntent'

test('direct tasks choose a reviewed browser or computer session', () => {
  for (const prompt of [
    'Could you please use the built-in browser to inspect the current project?',
    'Use browser practice to click Europa.',
    'Open the browser.',
    'Hey Laser Blue, please open the practice browser.',
    'In your browser, check the landing page.',
    'Try the browser and go to https://example.org/',
    'Go to https://example.org/, then click Readings.',
    'Open my project in the browser and check the button',
    'Type Nova into Pilot name, select Europa, click Launch mission and report the mission status.',
    'Visit https://example.org',
    'Open example.org in the browser and check the heading',
    '/browser check the menu',
    'Browser: click the red button',
  ])
    assert.equal(controlIntent(prompt), 'browser', prompt)
  for (const prompt of [
    'Open the Windows practice window.',
    'Use computer control to click Show message',
    'Can you use my computer to check Calculator?',
    'Use the computer practice window to type Hello into Message.',
    'Connect to Notepad',
    'Type "Hello world" in Notepad.',
    '/computer',
    'Computer: enter seven',
  ])
    assert.equal(controlIntent(prompt), 'computer', prompt)
})

test('discussion, negation, attachments, quotations and coding stay out of control sessions', () => {
  for (const prompt of [
    'Open the browser and fix the menu in the code.',
    'Open browser.ts and check its types.',
    'Use the practice browser to click Europa.\n\nBrowser & computer · Session summary\nFlight Deck',
    'Use the browser API to track the pointer.',
    'Use browser local storage to save the theme.',
    'Use my computer to generate a video',
    'Use the computer vision library',
    'How do I open the browser?',
    'Do not open the computer.',
    'Use the browser? Not yet.',
    'Can you explain how to use the browser?',
    'Give me a prompt that says “Open the practice browser”.',
    '“Use the browser to click this button”',
    'Here is my task list:\nOpen the browser',
    'Open preview',
    'Start the local preview and verify the button.',
    'Check if JavaScript works in this browser.',
    'Open the attached browser screenshot',
    'Click through these ideas in the browser game',
    'Open browser\n~~~ts\nconst query = false\n~~~',
    'Use the browser to check ' + 'x'.repeat(1000),
  ])
    assert.equal(controlIntent(prompt), undefined, prompt)
})

test('the editable goal keeps literal entries while separating target and public address', () => {
  assert.deepEqual(controlPreset('Open example.org in the browser and check the heading', 'browser', true), {
    kind: 'web',
    site: 'https://example.org',
    goal: 'check the heading',
  })
  assert.deepEqual(
    controlPreset('Use the practice browser to type "Blue Moon" into Pilot name.', 'browser', true),
    {
      kind: 'demo',
      site: '',
      goal: 'type "Blue Moon" into Pilot name.',
    },
  )
  assert.deepEqual(controlPreset('Open the browser on my project and click Play.', 'browser', false), {
    kind: 'project',
    site: '',
    goal: 'click Play.',
  })
  assert.deepEqual(
    controlPreset(
      'Open the browser and go to https://example.org/path, then check the heading.',
      'browser',
      true,
    ),
    {
      kind: 'web',
      site: 'https://example.org/path',
      goal: 'check the heading.',
    },
  )
  assert.deepEqual(
    controlPreset('Visit https://example.org/?source=demo and inspect the footer', 'browser', false),
    {
      kind: 'web',
      site: 'https://example.org/?source=demo',
      goal: 'inspect the footer',
    },
  )
  assert.deepEqual(
    controlPreset('Use the computer practice window to type Hello into Message.', 'computer', true),
    {
      kind: 'desk',
      site: '',
      goal: 'type Hello into Message.',
    },
  )
  assert.equal(controlPreset('Click Nine in Calculator.', 'computer', true).kind, 'windows')
  assert.equal(controlPreset('Use the browser to click Play', 'browser', true).kind, 'project')
  assert.equal(
    controlPreset('Use the browser to compare https://one.org and https://two.org', 'browser', false).site,
    '',
  )
})
