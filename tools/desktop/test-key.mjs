// Disposable desktop test, no provider calls. Never use with an existing workspace.
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdtempSync, readdirSync, rmdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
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

// Exercise the real installed server and CLI without a network provider.
// The standalone source launcher smoke test does not include an engine.
if (round === '1' && (expected === 'windows' || existsSync(join(root, '../../Engines')))) {
  const project = mkdtempSync(join(homedir(), 'LaserLabTest-'))
  try {
    const r = await fetch(origin + '/api/project', {
      method: 'POST',
      headers,
      redirect: 'error',
      body: JSON.stringify({
        kind: 'repository',
        name: 'Offline engine test',
        target: project,
        adapter: 'web',
        goals: '',
        environment: 'test',
        authorized: true,
        allowEmpty: true,
      }),
    })
    assert.equal(r.status, 200)
    const { id } = await r.json()
    const available = await fetch(origin + '/api/chat/opencode?project=' + encodeURIComponent(id), {
      headers,
      redirect: 'error',
    })
    assert.equal((await available.json()).available, true, 'Desktop did not find OpenCode')
    const engines = join(root, '../../Engines')
    const binary =
      expected === 'windows'
        ? join(root, '../runtime/opencode.exe')
        : join(engines, readdirSync(engines)[0], 'opencode')
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `
      import assert from 'node:assert/strict'
      import { createOpenCodeSnapshot } from './server/openCodeSnapshot.ts'
      import { startOpenCode } from './server/openCodeProcess.ts'
      import { openCodeConfig } from './server/openCodeConfig.ts'
      const signal = AbortSignal.timeout(30000)
      const copy = await createOpenCodeSnapshot(new Map(),signal)
      try {
        const config = openCodeConfig('http://127.0.0.1:1/v1','test-only-never-send',2,false)
        const service = await startOpenCode({dir:copy.dir,home:copy.home,config,signal})
        try {
          const response = await fetch(service.url+'/api/info',{headers:service.headers,signal})
          assert.equal(response.status,200)
          await response.body.cancel()
        } finally { await service.close() }
      } finally { await copy.close() }
    `,
      ],
      {
        cwd: root,
        env: { ...process.env, LASERLAB_DESKTOP_WINDOW: '1', LASERLAB_BUNDLED_OPENCODE: binary },
        timeout: 45000,
        windowsHide: true,
        stdio: 'inherit',
      },
    )
    console.log('Bundled OpenCode 2.4.3 found by the app. Isolated authenticated session passed.')
  } finally {
    rmdirSync(project)
  }
}
