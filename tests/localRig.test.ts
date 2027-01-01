import test, { after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'
const original = {
  h3: process.env.LASERLAB_H3_HOME,
  music: process.env.LASERLAB_MUSIC_HOME,
}
delete process.env.LASERLAB_H3_HOME
delete process.env.LASERLAB_MUSIC_HOME
function restoreEnv() {
  for (const key of ['LASERLAB_H3_HOME', 'LASERLAB_MUSIC_HOME'] as const) {
    const value = key === 'LASERLAB_H3_HOME' ? original.h3 : original.music
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
process.once('exit', restoreEnv)

const { createApp, pass } = await import('../server/app')
const store = await import('../server/store')
const { data } = store
testWorkspace(data)
const rigFile = join(data, 'local-rig.json')
const server = createApp().listen(0, '127.0.0.1')
after(async () => {
  restoreEnv()
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await rm(rigFile, { force: true })
})
await once(server, 'listening')
const address = server.address()
assert.ok(address && typeof address === 'object')
const origin = 'http://127.0.0.1:' + address.port
const headers = { origin, 'Content-Type': 'application/json' }
const login = await fetch(origin + '/session', {
  method: 'POST',
  headers,
  body: JSON.stringify({ key: pass() }),
})
assert.equal(login.status, 200)
const cookie = login.headers.get('set-cookie')!.split(';')[0]

type RigResponse = {
  saved: { h3Home: string | null; musicHome: string | null }
  active: { h3Home: string | null; musicHome: string | null }
  restartRequired: boolean
  note?: string
}

async function clean() {
  delete process.env.LASERLAB_H3_HOME
  delete process.env.LASERLAB_MUSIC_HOME
  await rm(rigFile, { force: true })
}

async function getRig() {
  const r = await fetch(origin + '/api/local-media/rig', { headers: { origin, cookie } })
  const json = await r.json()
  assert.equal(r.status, 200, JSON.stringify(json))
  return json as RigResponse
}

async function postRig(body: unknown) {
  const r = await fetch(origin + '/api/local-media/rig', {
    method: 'POST',
    headers: { origin, cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: r.status, json: (await r.json()) as RigResponse & { error?: string } }
}

async function tempDir(t: TestContext, prefix: string) {
  const dir = await mkdtemp(join(data, prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('local rig starts empty, saves valid folders and reports when a restart is required', async (t) => {
  await clean()
  t.after(clean)
  assert.deepEqual(await getRig(), {
    saved: { h3Home: null, musicHome: null },
    active: { h3Home: null, musicHome: null },
    restartRequired: false,
  })
  const h3 = await tempDir(t, 'rig-h3-')
  const music = await tempDir(t, 'rig-music-')
  const saved = await postRig({ h3Home: h3, musicHome: music })
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  assert.deepEqual(saved.json, {
    saved: { h3Home: h3, musicHome: music },
    active: { h3Home: null, musicHome: null },
    restartRequired: true,
    note: 'Saved. Restart LaserLab to apply the new local rig.',
  })
  // Saving never mutates the running process environment.
  assert.equal(process.env.LASERLAB_H3_HOME, undefined)
  assert.equal(process.env.LASERLAB_MUSIC_HOME, undefined)
  const raw = await readFile(rigFile, 'utf8')
  assert.deepEqual(JSON.parse(raw), { LASERLAB_H3_HOME: h3, LASERLAB_MUSIC_HOME: music })
  assert.ok(raw.endsWith('\n'))
  // Atomic write leaves no temp file behind.
  assert.deepEqual(
    (await readdir(data)).filter((name) => name.startsWith('local-rig.')),
    ['local-rig.json'],
  )
  assert.deepEqual(await getRig(), {
    saved: { h3Home: h3, musicHome: music },
    active: { h3Home: null, musicHome: null },
    restartRequired: true,
  })
  const clearedH3 = await postRig({ h3Home: null })
  assert.equal(clearedH3.status, 200)
  assert.deepEqual(clearedH3.json.saved, { h3Home: null, musicHome: music })
  assert.deepEqual(JSON.parse(await readFile(rigFile, 'utf8')), { LASERLAB_MUSIC_HOME: music })
  const clearedMusic = await postRig({ musicHome: '' })
  assert.equal(clearedMusic.status, 200)
  assert.deepEqual(clearedMusic.json.saved, { h3Home: null, musicHome: null })
  assert.equal(clearedMusic.json.restartRequired, false)
  assert.deepEqual(JSON.parse(await readFile(rigFile, 'utf8')), {})
  try {
    process.env.LASERLAB_H3_HOME = h3
    const active = await postRig({ h3Home: h3, musicHome: music })
    assert.equal(active.status, 200)
    assert.deepEqual(active.json.active, { h3Home: h3, musicHome: null })
    assert.equal(active.json.restartRequired, true)
    process.env.LASERLAB_MUSIC_HOME = music
    assert.deepEqual(await getRig(), {
      saved: { h3Home: h3, musicHome: music },
      active: { h3Home: h3, musicHome: music },
      restartRequired: false,
    })
  } finally {
    delete process.env.LASERLAB_H3_HOME
    delete process.env.LASERLAB_MUSIC_HOME
  }
})

test('local rig rejects invalid folders and unknown keys without changing the saved config', async (t) => {
  await clean()
  t.after(clean)
  const h3 = await tempDir(t, 'rig-valid-')
  const file = join(h3, 'not-a-folder.txt')
  await writeFile(file, 'x')
  const saved = await postRig({ h3Home: h3 })
  assert.equal(saved.status, 200)
  const before = await readFile(rigFile, 'utf8')
  const cases: [unknown, RegExp][] = [
    [{ h3Home: 'relative/folder' }, /existing local folder for the H3 home/],
    [{ h3Home: join(data, 'missing-folder') }, /existing local folder for the H3 home/],
    [{ h3Home: file }, /existing local folder for the H3 home/],
    [{ h3Home: '\\\\server\\share' }, /existing local folder for the H3 home/],
    [{ h3Home: '//server/share' }, /existing local folder for the H3 home/],
    [{ h3Home: 'C:relative' }, /existing local folder for the H3 home/],
    [{ h3Home: h3 + '\u0000suffix' }, /existing local folder for the H3 home/],
    [{ h3Home: h3 + '\n' }, /existing local folder for the H3 home/],
    [{ musicHome: 'relative/music' }, /existing local folder for the music home/],
    [{ FORTYTWO_API_KEY: 'x' }, /H3 home and music home/],
    [{ h3Home: h3, extra: true }, /H3 home and music home/],
    [{ h3Home: 42 }, /H3 home and music home/],
  ]
  for (const [body, pattern] of cases) {
    const result = await postRig(body)
    assert.equal(result.status, 400, JSON.stringify(body) + ' → ' + JSON.stringify(result.json))
    assert.match(result.json.error ?? '', pattern)
  }
  assert.equal(await readFile(rigFile, 'utf8'), before)
  assert.deepEqual((await getRig()).saved, { h3Home: h3, musicHome: null })
  // A valid home paired with an invalid one is rejected as a whole.
  const mixed = await postRig({ h3Home: '', musicHome: join(data, 'missing-music') })
  assert.equal(mixed.status, 400)
  assert.deepEqual(JSON.parse(await readFile(rigFile, 'utf8')), { LASERLAB_H3_HOME: h3 })
})

test('local rig tolerates a missing or malformed saved config', async (t) => {
  await clean()
  t.after(clean)
  const empty = {
    saved: { h3Home: null, musicHome: null },
    active: { h3Home: null, musicHome: null },
    restartRequired: false,
  }
  assert.deepEqual(await getRig(), empty)
  await writeFile(rigFile, '{not json')
  assert.deepEqual(await getRig(), empty)
  await writeFile(rigFile, JSON.stringify({ LASERLAB_H3_HOME: 'relative', LASERLAB_MUSIC_HOME: 42 }))
  assert.deepEqual(await getRig(), empty)
  await writeFile(rigFile, 'null')
  assert.deepEqual(await getRig(), empty)
  await writeFile(rigFile, JSON.stringify(['LASERLAB_H3_HOME']))
  assert.deepEqual(await getRig(), empty)
  const dir = await tempDir(t, 'rig-half-')
  await writeFile(rigFile, JSON.stringify({ LASERLAB_H3_HOME: dir, LASERLAB_MUSIC_HOME: { nope: true } }))
  assert.deepEqual((await getRig()).saved, { h3Home: dir, musicHome: null })
  // A corrupt file can be repaired by saving a valid folder.
  await writeFile(rigFile, '{broken')
  const fixed = await postRig({ musicHome: dir })
  assert.equal(fixed.status, 200)
  assert.deepEqual(fixed.json.saved, { h3Home: null, musicHome: dir })
  assert.deepEqual(JSON.parse(await readFile(rigFile, 'utf8')), { LASERLAB_MUSIC_HOME: dir })
})
