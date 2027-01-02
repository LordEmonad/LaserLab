// Disposable desktop test, no provider calls. Never use with an existing workspace.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const [root, origin, round] = process.argv.slice(2)
assert(process.env.GITHUB_ACTIONS === 'true' || process.env.LASERLAB_DESKTOP_SMOKE === '1')
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
const fixture = 'desktop-fixture-' + 'x'.repeat(25)
const headers = { origin, 'Content-Type': 'application/json' }
const session = await fetch(origin + '/session', {
  method: 'POST',
  headers,
  redirect: 'error',
  body: JSON.stringify({ key: readFileSync(join(root, '.data/workspace/access.txt'), 'utf8').trim() }),
})
assert.equal(session.status, 200)
headers.cookie = session.headers.get('set-cookie').split(';')[0]
async function check(data) {
  const r = await fetch(origin + '/api/fortytwo', {
    headers,
    method: data ? 'POST' : 'GET',
    body: data ? JSON.stringify(data) : undefined,
    redirect: 'error',
  })
  const text = await r.text()
  assert(!text.includes(fixture))
  assert.equal(r.status, 200)
  return JSON.parse(text)
}
const expected = process.platform === 'darwin' ? 'mac' : 'windows'
async function verifyState(ready) {
  const r = await fetch(origin + '/api/state', { headers, redirect: 'error' })
  const text = await r.text()
  assert(!text.includes(fixture))
  assert.equal(JSON.parse(text).ready, ready)
}
const before = await check()
assert.equal(before.platform, expected)
assert(!before.unavailable)
if (round === '1') {
  assert.equal(before.storage, 'none')
  assert.equal((await check({ action: 'save', remember: true, key: fixture })).storage, expected)
  assert.equal((await check({ action: 'save', remember: true, key: fixture + '2' })).storage, expected)
  await verifyState(true)
  if (expected === 'windows')
    assert(!readFileSync(join(root, '.data/fortytwo.dpapi'), 'utf8').includes(fixture))
  console.log('Fortytwo saved and replaced using OS storage.')
} else {
  assert.equal(round, '2')
  assert.equal(before.storage, expected)
  await verifyState(true)
  assert.equal((await check({ action: 'remove' })).storage, 'none')
  assert.equal((await check({ action: 'save', remember: false, key: fixture })).storage, 'session')
  assert.equal((await check({ action: 'remove' })).storage, 'none')
  await verifyState(false)
  console.log('Fortytwo restored after restart, removed and tested for session use.')
}
