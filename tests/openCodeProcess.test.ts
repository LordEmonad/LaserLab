import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative, sep } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openCodeAvailable, startOpenCode } from '../server/openCodeProcess'

const binary = process.platform === 'win32' ? 'opencode.exe' : 'opencode'

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'laserlab-open-code-'))
  const dir = join(base, 'untrusted project')
  const home = join(base, 'private profiles')
  await mkdir(dir)
  await mkdir(home)
  const controller = new AbortController()
  const started: { close: () => Promise<void> }[] = []
  t.after(async () => {
    controller.abort()
    await Promise.all(started.map((server) => server.close()))
    await rm(base, { recursive: true, force: true, maxRetries: 4 })
  })
  const config = {
    enabled_providers: [],
    snapshot: false,
    permission: { '*': 'deny' },
    plugins: ['-opencode.tool.*', 'opencode.tool.read'],
    share: 'disabled',
  }
  const project = join(base, 'original project')
  await mkdir(project)
  const options = { dir, project, home, config, signal: controller.signal }
  const start = async () => {
    const server = await startOpenCode(options)
    started.push(server)
    return server
  }
  return { options, controller, start }
}

test('OpenCode refuses project and current-directory executables, relative lookup and incompatible versions', async (t) => {
  const { options, controller } = await fixture(t)
  const { dir, home } = options
  const local = join(dir, binary)
  await writeFile(local, 'never run this')
  for (const executable of [binary, './' + binary, local, join(process.cwd(), binary), process.execPath]) {
    await assert.rejects(startOpenCode({ ...options, executable }), /OpenCode v2\.4\.3 is required/)
  }
  await assert.rejects(
    startOpenCode({ ...options, home: dir, executable: process.execPath }),
    /private profile outside the project/,
  )
  controller.abort()
  await assert.rejects(startOpenCode(options), { name: 'AbortError' })
  assert.deepEqual(await readdir(home), [])
})

test('OpenCode excludes the original project and symlinked paths, and rejects external plugins', async (t) => {
  const { options } = await fixture(t)
  const { project, dir } = options
  const home = join(options.home, 'should not be created')
  const link = join(options.home, 'alias')
  await symlink(project, link, process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(project, binary), 'do not execute', { mode: 0o700 })
  for (const dir of [project, link, dirname(project)]) {
    await assert.rejects(startOpenCode({ ...options, dir, home }), /separate workspace outside the project/)
  }
  for (const executable of [join(project, binary), join(link, binary)]) {
    await assert.rejects(startOpenCode({ ...options, home, executable }), /OpenCode v2\.4\.3 is required/)
  }
  for (const config of [
    { plugin: ['external'] },
    { plugins: [{ package: 'external' }] },
    { plugins: [dir] },
  ]) {
    await assert.rejects(startOpenCode({ ...options, home, config }), /built-in plugin selectors/)
  }
  assert.equal(existsSync(home), false)
})

test('availability isolates --version, shares probes and rechecks the executable and project', async (t) => {
  const {
    options: { home, project },
  } = await fixture(t)
  const bin = join(home, 'bin')
  const trusted = join(bin, binary)
  const local = join(project, binary)
  const alias = join(home, 'alias')
  await mkdir(bin)
  await writeFile(trusted, 'fixture', { mode: 0o700 })
  await writeFile(local, 'untrusted', { mode: 0o700 })
  await symlink(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const original = process.env
  process.env = {
    ...original,
    PATH: [project, alias, '.', '', bin].join(delimiter),
    OPENCODE_PASSWORD: 'synthetic',
    OPENCODE_CONFIG_CONTENT: 'untrusted',
    FORTYTWO_API_KEY: 'test-only',
  }
  let version = 'opencode v2.4.3\n'
  const calls: { exe: string; args: string[]; opts: ExecFileOptions }[] = []
  const mock = t.mock.method(
    childProcess,
    'execFile',
    (exe: string, args: string[], opts: ExecFileOptions, done: (error: null, stdout: string) => void) => {
      calls.push({ exe, args, opts })
      done(null, version)
    },
  )
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
    process.env = original
  })
  assert.deepEqual(await Promise.all([openCodeAvailable(project), openCodeAvailable(alias)]), [true, true])
  assert.equal(calls.length, 1)
  const { exe, args, opts } = calls[0]
  assert.equal(exe, trusted)
  assert.deepEqual(args, ['--version'])
  const profile = String(opts.cwd)
  const env = opts.env!
  assert.equal(dirname(profile), await realpath(tmpdir()))
  assert.equal(env.HOME, profile)
  assert.equal(env.USERPROFILE, profile)
  assert.equal(env.OPENCODE_CONFIG_DIR, join(profile, 'OPENCODE_CONFIG_DIR'))
  assert.equal(env.OPENCODE_CONFIG_PROJECT_DISABLE, '1')
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, '1')
  assert.equal(env.OPENCODE_CONFIG_CONTENT, undefined)
  assert.equal(env.OPENCODE_PASSWORD, undefined)
  assert.equal(env.FORTYTWO_API_KEY, undefined)
  assert.ok(!env.PATH!.split(delimiter).includes(project))
  assert.ok(!env.PATH!.split(delimiter).includes(alias))
  assert.equal(existsSync(profile), false)
  assert.equal(await openCodeAvailable('.'), false)
  assert.equal(await openCodeAvailable(tmpdir()), false)
  assert.equal(await openCodeAvailable(join(project, 'missing')), false)
  assert.equal(await openCodeAvailable(local), false)
  assert.equal(calls.length, 1)
  version = 'opencode v2.4.4\n'
  await writeFile(trusted, 'upgraded fixture')
  assert.equal(await openCodeAvailable(project), false)
  assert.equal(calls.length, 2)
  assert.equal(existsSync(String(calls[1].opts.cwd)), false)
})

const real = {
  skip:
    process.env.LASERLAB_TEST_OPENCODE === '1' ? false : 'Set LASERLAB_TEST_OPENCODE=1 for OpenCode v2.4.3',
  timeout: 60000,
}

test(
  'installed OpenCode serves only a private authenticated loopback API, isolates profiles and reaps both servers',
  real,
  async (t) => {
    const {
      start,
      controller,
      options: { dir, home, project },
    } = await fixture(t)
    const { FORTYTWO_API_KEY } = process.env
    const previous = {
      PATH: process.env.PATH,
      OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
      OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
      OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT,
      FORTYTWO_API_KEY,
    }
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })
    const fake = 'synthetic-never-send'
    const marker = join(home, 'keep.txt')
    await writeFile(marker, 'untouched')
    await writeFile(join(dir, binary), 'do not execute', { mode: 0o700 })
    await writeFile(join(project, binary), 'do not execute', { mode: 0o700 })
    await writeFile(join(dir, '.env'), 'OPENCODE_PASSWORD=' + fake)
    await writeFile(join(dir, 'opencode.json'), 'invalid-project-config')
    process.env.PATH = [project, '.', '', previous.PATH].join(delimiter)
    process.env.OPENCODE_PASSWORD = fake
    process.env.OPENCODE_CONFIG_DIR = dir
    process.env.OPENCODE_CONFIG_CONTENT = 'invalid-inherited-config'
    process.env.FORTYTWO_API_KEY = fake

    assert.equal(await openCodeAvailable(project), true)
    process.env.PATH = [project, dir, '.', '', previous.PATH].join(delimiter)
    const first = await start()
    const second = await start()
    assert.notEqual(first.url, second.url)
    assert.ok(first.headers.Authorization !== second.headers.Authorization)
    async function inspect(server: typeof first, other: typeof second) {
      assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/)
      const endpoint = server.url + '/api/info'
      const request = (headers: Record<string, string>) =>
        fetch(endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(3000) })
      for (const headers of [
        {},
        other.headers,
        { Authorization: 'Basic ' + Buffer.from('opencode:' + fake).toString('base64') },
      ]) {
        const response = await request(headers)
        assert.equal(response.status, 401)
        await response.body?.cancel()
      }
      const response = await request(server.headers)
      assert.equal(response.status, 200)
      const info = await response.json()
      assert.equal(info.version, '2.4.3')
      assert.ok(Number.isInteger(info.pid) && info.pid > 0)
      assert.ok(relative(home, info.paths.tmp).startsWith('opencode-'))
      assert.ok(relative(home, info.paths.tmp).includes(sep))
      return { pid: info.pid as number, tmp: info.paths.tmp as string, request }
    }
    const a = await inspect(first, second)
    const b = await inspect(second, first)
    assert.notEqual(a.pid, b.pid)
    assert.notEqual(a.tmp, b.tmp)
    await Promise.all([first.close(), first.close()])
    await assert.rejects(a.request(first.headers))
    assert.throws(() => process.kill(a.pid, 0), { code: 'ESRCH' })
    const alive = await b.request(second.headers)
    assert.equal(alive.status, 200)
    await alive.body?.cancel()
    controller.abort()
    for (let n = 0; n < 150 && (await readdir(home)).length > 1; n++) await delay(40)
    assert.throws(() => process.kill(b.pid, 0), { code: 'ESRCH' })
    await second.close()
    await assert.rejects(b.request(second.headers))
    assert.deepEqual(await readdir(home), ['keep.txt'])
    assert.equal(await readFile(marker, 'utf8'), 'untouched')
  },
)

test('aborting installed OpenCode during startup removes just the disposable profile', real, async (t) => {
  const { start, options, controller } = await fixture(t)
  const result = start()
  const rejected = assert.rejects(result, { name: 'AbortError' })
  for (let n = 0; n < 100 && !(await readdir(options.home)).length; n++) await delay(5)
  controller.abort()
  await rejected
  assert.deepEqual(await readdir(options.home), [])
})
