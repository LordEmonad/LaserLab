import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Project } from '../shared'
import { readAgentDefaults, removeProjectTrust, setAgentDefault, trustProject } from '../src/agentDefaults'

const project: Project = {
  kind: 'repository',
  id: 'first',
  name: 'Demo',
  target: '/work/a',
  goals: '',
  environment: 'test',
  adapter: 'web',
}
const second = { ...project, id: 'second', target: '/work/b' }
const disabled = { persistent: false, background: false, yolo: false }

function browser(t: TestContext) {
  const data = new Map<string, string>()
  const events = new EventTarget()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  }
  for (const [name, value] of [
    ['window', events],
    ['localStorage', storage],
  ] as const) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  return { data, events, storage }
}

test('defaults start off and changes are visible immediately within one workspace', (t) => {
  const { data, events } = browser(t)
  let changes = 0
  events.addEventListener('laserlab-agent-defaults', () => changes++)
  assert.deepEqual(readAgentDefaults('desk', project), disabled)
  assert(setAgentDefault('desk', 'background', true))
  assert(setAgentDefault('desk', 'persistent', true))
  assert(trustProject('desk', project))
  assert.equal(changes, 3)
  assert.deepEqual(readAgentDefaults('desk', project), { persistent: true, background: true, yolo: true })
  assert.deepEqual(readAgentDefaults('desk'), { persistent: true, background: true, yolo: false })
  assert.deepEqual(readAgentDefaults(undefined, project), disabled)
  assert.deepEqual(readAgentDefaults('other', project), disabled)
  data.clear()
  assert.deepEqual(readAgentDefaults('desk', project), disabled)
})

test('YOLO requires both the repository ID and exact target, including after a folder change', (t) => {
  browser(t)
  assert(trustProject('desk', project))
  const moved = { ...project, target: '/work/new' }
  const web = { ...project, kind: 'browser' as const }
  assert(readAgentDefaults('desk', { ...project, name: 'Renamed' }).yolo)
  for (const untrusted of [moved, second, { ...project, id: 'fresh' }, web, null])
    assert.equal(readAgentDefaults('desk', untrusted).yolo, false)
  assert.equal(trustProject('desk', web), false)
  assert.equal(trustProject('', project), false)
  assert(trustProject('desk', moved))
  assert(removeProjectTrust('desk', project))
  assert.equal(readAgentDefaults('desk', project).yolo, false)
  assert.equal(readAgentDefaults('desk', moved).yolo, true)
})

test('revoking trust survives subsequent changes to switches and unrelated projects', (t) => {
  const { data } = browser(t)
  assert(trustProject('desk', project))
  assert(trustProject('desk', second))
  assert(removeProjectTrust('desk', project))
  assert(setAgentDefault('desk', 'persistent', true))
  assert.equal(readAgentDefaults('desk', project).yolo, false)
  assert.equal(readAgentDefaults('desk', second).yolo, true)
  assert(removeProjectTrust('desk'))
  assert.deepEqual(readAgentDefaults('desk', second), { ...disabled, persistent: true })
  assert(setAgentDefault('desk', 'persistent', false))
  assert.equal(data.size, 0)
})

test('damaged preferences or unavailable storage grant no access', (t) => {
  const { data, storage } = browser(t)
  for (const raw of [
    '{',
    'null',
    '{"yolo":true}',
    JSON.stringify({ persistent: 'false', background: false, trusted: [project] }),
    JSON.stringify({ persistent: true, background: true, trusted: [null] }),
  ]) {
    data.set('laserlab.agentDefaults.desk', raw)
    assert.deepEqual(readAgentDefaults('desk', project), disabled)
  }
  storage.getItem = () => {
    throw Error('blocked')
  }
  assert.equal(trustProject('desk', project), false)
  assert.equal(setAgentDefault('desk', 'background', true), false)
  assert.deepEqual(readAgentDefaults('desk', project), disabled)
})

test('a failed write never enables trust or reports a saved preference', (t) => {
  const { storage, events } = browser(t)
  let changes = 0
  events.addEventListener('laserlab-agent-defaults', () => changes++)
  storage.setItem = () => {
    throw Error('full')
  }
  assert.equal(trustProject('desk', project), false)
  assert.equal(setAgentDefault('desk', 'persistent', true), false)
  assert.deepEqual(readAgentDefaults('desk', project), disabled)
  assert.equal(changes, 0)
})
