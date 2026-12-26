import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { runnerStatus, runRepoChecks, repoTaskIds } from '../server/repoRunner.ts'

// All process starts are intercepted. No daemon, user repositories or installations.
const valid = 'linux true true true true ["name=seccomp,profile=builtin"]'
const images = 'node:22-bookworm\npython:3.13-slim\ndocker.io/library/golang:1.25\nuntrusted/node:24\n'
const id = 'sha256:' + 'a'.repeat(64)
type Response = { stdout?: string; stderr?: string; code?: number; hang?: boolean }
type Call = { args: string[]; input: Buffer; env: NodeJS.ProcessEnv; kill?: string }
function mockDocker(
  t: TestContext,
  run: (call: Call) => Response = () => ({}),
  options: { info?: string; tags?: string; metadata?: string; offline?: boolean } = {},
) {
  const calls: Call[] = []
  t.mock.method(childProcess, 'spawn', (file: string, argv: string[], opts: childProcess.SpawnOptions) => {
    assert.match(file, /[/\\]docker(?:\.exe)?$/)
    assert.match(
      argv[0],
      /^--host=(?:npipe:\/\/\/\/\.\/pipe\/docker_engine|unix:\/\/\/var\/run\/docker\.sock)$/,
    )
    assert.match(argv[1], /^--config=.*docker-empty-/)
    assert.equal(opts.shell, false)
    assert.equal(opts.windowsHide, true)
    const args = argv.slice(2)
    const call: Call = { args, input: Buffer.alloc(0), env: opts.env! }
    calls.push(call)
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: (s: string) => {
        call.kill = s
        queueMicrotask(() => proc.emit('close', null))
        return true
      },
    })
    proc.stdin.on('data', (chunk: Buffer) => {
      call.input = chunk
    })
    queueMicrotask(() => {
      let reply: Response
      if (args[0] === 'info') {
        if (options.offline) {
          proc.emit('error', new Error('private daemon diagnostic'))
          proc.emit('close', -2)
          return
        }
        reply = { stdout: options.info ?? valid }
      } else if (args[1] === 'ls') reply = { stdout: options.tags ?? images }
      else if (args[1] === 'inspect') {
        const repo = args.at(-1)!.split(':')[0]
        reply = {
          stdout: options.metadata ?? id + ' linux null ["docker.io/library/' + repo + '@' + id + '"]',
        }
      } else if (args[0] === 'run') reply = run(call)
      else if (args[0] === 'rm') reply = { code: 1, stderr: 'Already removed' }
      else throw Error('Unexpected CLI operation')
      if (reply.stdout) proc.stdout.write(reply.stdout)
      if (reply.stderr) proc.stderr.write(reply.stderr)
      if (!reply.hang && !call.kill) proc.emit('close', reply.code ?? 0)
    })
    return proc
  })
  return calls
}

const sources = new Map([
  [
    'package.json',
    JSON.stringify({ scripts: { test: 'custom-script-never-run-on-host', build: 'example' } }),
  ],
  ['src/deep/' + 'a'.repeat(80) + '/module with spaces.ts', 'const message = "β"'],
  ['tests/test_sample.py', ''],
  ['go.mod', 'module example.test/sample'],
  ['hello_test.go', 'package sample'],
])
const signal = new AbortController().signal
const noop = () => {}

// Inspect the exact bytes sent over stdin. Only normal files with valid
// checksums and unchanged contents are permitted.
function unpack(tar: Buffer) {
  let offset = 0
  const files = new Map<string, string>()
  while (offset < tar.length - 1024) {
    const h = Buffer.from(tar.subarray(offset, offset + 512))
    const get = (pos: number, n: number) =>
      h
        .subarray(pos, pos + n)
        .toString()
        .split('\0')[0]
    assert.equal(get(257, 6), 'ustar')
    assert.equal(h[156], 48)
    const checksum = parseInt(get(148, 6), 8)
    h.fill(32, 148, 156)
    assert.equal(
      checksum,
      h.reduce((sum, b) => sum + b, 0),
    )
    const size = parseInt(get(124, 12), 8)
    const path = [get(345, 155), get(0, 100)].filter(Boolean).join('/')
    offset += 512
    files.set(path, tar.subarray(offset, offset + size).toString())
    offset += Math.ceil(size / 512) * 512
  }
  assert.deepEqual(tar.subarray(offset), Buffer.alloc(1024))
  return files
}

test('runtime discovery and approved tasks use pinned local images with source on stdin', async (t) => {
  const calls = mockDocker(t, (call) =>
    call.args.includes('go')
      ? { stdout: '{"Action":"pass","Test":"TestGreeting"}\n' }
      : { stdout: 'untrusted evidence', stderr: 'private stderr' },
  )
  const status = await runnerStatus()
  assert.equal(status.available, true)
  assert.deepEqual(status.tasks, repoTaskIds)
  assert.ok(!calls.some((c) => c.args[0] === 'run'))
  const events: string[] = []
  const checks = await runRepoChecks(
    sources,
    ['npm:test', 'npm:test', 'python:unittest', 'go:test'],
    signal,
    (s) => events.push(s),
  )
  assert.deepEqual(
    checks.map((c) => c.status),
    ['passed', 'passed', 'passed'],
  )
  assert.doesNotMatch(JSON.stringify([events, checks]), /untrusted evidence|private stderr/)
  const runs = calls.filter((c) => c.args[0] === 'run')
  assert.equal(runs.length, 3)
  const names = new Set<string>()
  for (const c of calls) {
    assert.ok(Object.keys(c.env).every((key) => ['PATH', 'SystemRoot', 'windir'].includes(key)))
    assert.doesNotMatch(
      c.args.join(' '),
      /custom-script-never-run-on-host|--mount|--volume=|--privileged|--env-file/,
    )
  }
  for (const { args, input } of runs) {
    for (const flag of [
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--user=65534:65534',
      '--security-opt=no-new-privileges=true',
      '--memory=512m',
      '--pids-limit=64',
      '--cpus=1',
      '--rm',
      '--log-driver=none',
      id,
    ]) {
      assert.ok(args.includes(flag), flag)
    }
    const name = args.find((a) => a.startsWith('--name='))!.slice(7)
    assert.match(name, /^laserlab-check-[a-f0-9-]+$/)
    names.add(name)
    assert.ok(calls.some((c) => c.args[0] === 'rm' && c.args.at(-1) === name))
    assert.deepEqual(unpack(input), sources)
  }
  assert.equal(names.size, 3)
  assert.deepEqual(runs[0].args.slice(-2), ['run', 'test'])
  assert.ok(runs[0].args.includes('--ignore-scripts'))
  assert.ok(runs[1].args.includes('python'))
  assert.ok(runs[2].args.includes('GOPROXY=off'))
})

test('an unsuitable newer tag does not hide an available trusted runtime', async (t) => {
  const calls = mockDocker(t, undefined, {
    tags: 'node:24\nnode:22',
    metadata: id + ' linux null []\n' + id + ' linux null ["node@' + id + '"]',
  })
  const [check] = await runRepoChecks(sources, ['npm:test'], signal, noop)
  assert.equal(check.status, 'passed')
  assert.match(check.detail, /node:22/)
  assert.equal(calls.filter((c) => c.args[0] === 'run').length, 1)
})

test('unsupported tasks and invalid file paths cannot start processes', async (t) => {
  const calls = mockDocker(t)
  await assert.rejects(runRepoChecks(sources, ['npm:test', 'custom command'], signal, noop), /Unsupported/)
  await assert.rejects(runRepoChecks(sources, ['npm:test'], AbortSignal.abort(), noop), /abort/i)
  const checks = await runRepoChecks(new Map(), repoTaskIds, signal, noop)
  assert.ok(checks.every((c) => c.status === 'skipped'))
  for (const name of [
    '../outside',
    '/absolute',
    'a\\b',
    'a/../x',
    '.env',
    'a/.git/config',
    'C:x',
    'a\0b',
    'node_modules/b',
    'x'.repeat(300),
  ]) {
    const files = new Map(sources)
    files.set(name, 'bad file')
    assert.equal((await runRepoChecks(files, ['npm:test'], signal, noop))[0].status, 'skipped')
  }
  assert.equal(calls.length, 0)
})

for (const [name, options] of [
  ['unavailable daemon', { offline: true }],
  ['non-Linux engine', { info: 'windows true true true true ["name=seccomp"]' }],
  ['unconfined seccomp', { info: 'linux true true true true ["name=seccomp,profile=unconfined"]' }],
  ['missing CPU controls', { info: 'linux true true true false ["name=seccomp"]' }],
  ['no suitable image', { tags: 'untrusted/node:24\nnode:alpine' }],
  ['volume declared', { metadata: id + ' linux {"/work":{}} ["node@' + id + '"]' }],
  ['unknown origin', { metadata: id + ' linux null ["other@' + id + '"]' }],
] as const) {
  test('clean skip for ' + name, async (t) => {
    const calls = mockDocker(t, undefined, options)
    const [check] = await runRepoChecks(sources, ['npm:test'], signal, noop)
    assert.equal(check.status, 'skipped')
    assert.doesNotMatch(check.detail, /private daemon diagnostic/)
    assert.ok(!calls.some((c) => c.args[0] === 'run'))
  })
}

test('tests that find no cases do not pass, and failure diagnostics stay private', async (t) => {
  mockDocker(t, (c) =>
    c.args.includes('go')
      ? { stdout: '{"Action":"pass","Package":"empty"}' }
      : c.args.includes('python')
        ? { code: 5 }
        : { code: 1, stderr: 'private exception' },
  )
  const checks = await runRepoChecks(
    sources,
    ['npm:build', 'npm:lint', 'python:unittest', 'go:test'],
    signal,
    noop,
  )
  assert.deepEqual(
    checks.map((c) => c.status),
    ['failed', 'skipped', 'skipped', 'skipped'],
  )
  assert.doesNotMatch(JSON.stringify(checks), /private exception/)
})

test('combined output limit kills and cleans the named container', async (t) => {
  const calls = mockDocker(t, () => ({ stdout: 'x'.repeat(200_000), stderr: 'x'.repeat(70_000), hang: true }))
  const [result] = await runRepoChecks(sources, ['npm:test'], signal, noop)
  assert.equal(result.status, 'failed')
  assert.match(result.detail, /output limit/)
  assert.equal(calls.find((c) => c.args[0] === 'run')?.kill, 'SIGKILL')
  assert.equal(calls.at(-1)?.args[0], 'rm')
})

test('cancellation cleans up before propagating abort and skips later tasks', async (t) => {
  const controller = new AbortController()
  const calls = mockDocker(t, () => {
    controller.abort()
    return { hang: true }
  })
  await assert.rejects(runRepoChecks(sources, ['npm:test', 'npm:build'], controller.signal, noop), /abort/i)
  assert.equal(calls.filter((c) => c.args[0] === 'run').length, 1)
  assert.equal(calls.find((c) => c.args[0] === 'run')?.kill, 'SIGKILL')
  assert.equal(calls.at(-1)?.args[0], 'rm')
})

test('wall time limit forces cleanup when the CLI stalls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = mockDocker(t, () => {
    t.mock.timers.tick(45_001)
    return { hang: true }
  })
  const [result] = await runRepoChecks(sources, ['npm:test'], signal, noop)
  assert.equal(result.status, 'failed')
  assert.match(result.detail, /wall time/)
  assert.equal(calls.at(-1)?.args[0], 'rm')
})
