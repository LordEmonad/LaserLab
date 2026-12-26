import test from 'node:test'
import assert from 'node:assert/strict'
import { browserMission, browserStepCap, browserSteps } from '../src/controlIntent'
import { availableBudget } from '../shared'

test('hands-free browser uses only an explicit isolated mission and the selected project ID', () => {
  const goal = 'type Nova into Pilot name, select Europa, click Launch mission and report the mission status.'
  assert.deepEqual(browserMission('Use the practice browser to ' + goal, 'id'), {
    target: { kind: 'demo', value: '' },
    goal,
  })
  assert.equal(browserMission('Use the demo browser to click Europa.', 'id')?.target.kind, 'demo')
  assert.deepEqual(browserMission('Use the browser on my project and click Play.', 'selected-project'), {
    target: { kind: 'project', value: 'selected-project' },
    goal: 'click Play.',
  })
  assert.deepEqual(browserMission('Click Play in the project browser.', 'id'), {
    target: { kind: 'project', value: 'id' },
    goal: 'Click Play.',
  })
  assert.equal(browserMission('Use the browser on my project and click Play.'), undefined)
})

test('hands-free never infers permission from defaults, unsupported targets or private instructions', () => {
  for (const request of [
    'Open the practice browser.',
    'Use the browser to click Play.',
    'Use the computer practice window to type Hello into Message.',
    'Use the practice browser to check Notepad.',
    'Use the practice browser to open my project.',
    'Use the project browser to inspect a different project.',
    'Use the browser to open the project named Mars and click Play.',
    'Use the browser to inspect project Orion.',
    'Use the browser on my project and open https://example.org.',
    'Use the project browser to visit example.org.',
    'Use the project browser to visit 127.0.0.1.',
    'Use the project browser to go to localhost.',
    'Use the project browser to open the public page.',
    'Use the project browser to click Publish after my approval.',
    'Use the practice browser to type my password into Pilot name.',
    'Use the practice browser to click Europa, free only.',
    'Use the practice browser to click Europa, local-only.',
    'Use the practice browser to click Europa manually.',
    'Use the practice browser to click Europa. No paid requests.',
    'Use the practice browser to click Europa. Do not send anything.',
    '“Use the practice browser to click Europa.”',
    'Use the practice browser to click Europa.\n\nBrowser & computer · Session summary\nFlight Deck',
  ])
    assert.equal(browserMission(request, 'selected-project'), undefined, request)
})

test('hands-free quote uses the lower of six steps, per-run and unreserved workspace balance', () => {
  const settings = { budget: 1, perRun: null, maxMB: 10, maxRequests: 20, timeout: 10 }
  assert.equal(browserStepCap, 0.01)
  assert.equal(browserSteps(Infinity), 6)
  assert.equal(browserSteps(NaN), 0)
  assert.equal(browserSteps(0), 0)
  assert.equal(browserSteps(0.009999), 0)
  assert.equal(browserSteps(0.01), 1)
  assert.equal(browserSteps(availableBudget(settings, 0.96, 0.01)), 3)
  assert.equal(browserSteps(availableBudget({ ...settings, perRun: 0.025 }, 0, 0)), 2)
  assert.equal(browserSteps(availableBudget({ ...settings, perRun: 0 }, 0, 0)), 0)
})
