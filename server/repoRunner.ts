import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { RepoCheck } from '../repository.ts'

const scripts = ['test', 'build', 'lint', 'typecheck']
const commands = new Map<string, { runtime: string; argv: string[] }>()
for (const name of scripts)
  commands.set('npm:' + name, {
    runtime: 'node',
    argv: ['npm', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', 'run', name],
  })
// Also discover tests in the common tests/ layout without an __init__.py.
// Distinguish empty discovery from a successful test run.
const unittest = [
  'import os, sys, unittest',
  'sys.path.insert(0, os.getcwd())',
  'suite = unittest.TestLoader().discover(".")',
  'if os.path.isdir("tests") and not os.path.exists("tests/__init__.py"):',
  '    suite.addTests(unittest.TestLoader().discover("tests"))',
  'if not suite.countTestCases(): sys.exit(5)',
  'sys.exit(0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1)',
].join('\n')
commands.set('python:unittest', { runtime: 'python', argv: ['python', '-I', '-B', '-c', unittest] })
commands.set('go:test', {
  runtime: 'golang',
  argv: ['go', 'test', '-mod=readonly', '-count=1', '-timeout=30s', '-json', './...'],
})
export const repoTaskIds = [...commands.keys()]

const MiB = 1024 * 1024
const win = process.platform === 'win32'
const dockerPath = win
  ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
  : process.platform === 'darwin'
    ? '/usr/local/bin/docker'
    : '/usr/bin/docker'
const dockerHost = win ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock'
// Do not inherit registry credentials, proxy environment or a remote Docker
// context. The empty CLI config path lives inside this app, never in the repo.
const config = fileURLToPath(new URL('../.data/docker-empty-' + randomUUID(), import.meta.url))
type Reply = {
  code: number | null
  stdout: string
  failure?: 'timeout' | 'output' | 'unavailable' | 'cancelled'
}
type Live = { output: (s: string) => void; exit: (n: number | null) => void }
function docker(
  args: string[],
  ms: number,
  signal?: AbortSignal,
  input?: Buffer,
  live?: Live,
): Promise<Reply> {
  const empty: Reply = { code: null, stdout: '', failure: 'unavailable' }
  if (signal?.aborted) return Promise.resolve({ ...empty, failure: 'cancelled' })
  return new Promise((resolve) => {
    let output = 0,
      failure: Reply['failure']
    const chunks: Buffer[] = []
    let child: childProcess.ChildProcessWithoutNullStreams
    try {
      child = childProcess.spawn(dockerPath, ['--host=' + dockerHost, '--config=' + config, ...args], {
        shell: false,
        windowsHide: true,
        stdio: 'pipe',
        env: win
          ? { SystemRoot: process.env.SystemRoot, windir: process.env.windir }
          : { PATH: '/usr/bin:/bin' },
      })
    } catch {
      return resolve(empty)
    }
    function stop(reason: Reply['failure']) {
      if (failure) return
      failure = reason
      child.kill('SIGKILL')
    }
    const abort = () => stop('cancelled')
    const timer = setTimeout(() => stop('timeout'), ms)
    signal?.addEventListener('abort', abort, { once: true })
    const receive = (data: Buffer, stdout: boolean) => {
      output += data.length
      if (output > 256 * 1024) stop('output')
      else {
        if (stdout) chunks.push(data)
        live?.output(data.toString('utf8'))
      }
    }
    child.stdout.on('data', (chunk) => receive(chunk, true))
    child.stderr.on('data', (chunk) => receive(chunk, false))
    child.once('error', () => {
      failure ??= 'unavailable'
    })
    child.once('close', (code) => {
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      resolve({ code, stdout: failure ? '' : Buffer.concat(chunks).toString('utf8'), failure })
    })
    // Failure before the stdin transfer completes is never a successful check.
    child.stdin.on('error', () => stop('unavailable'))
    child.stdin.end(input)
  })
}

type Image = { id: string; tag: string }
type Runtimes = { images: Map<string, Image>; detail: string }
async function runtimes(signal?: AbortSignal): Promise<Runtimes> {
  const images = new Map<string, Image>()
  const info = await docker(
    [
      'info',
      '--format',
      '{{.OSType}} {{.MemoryLimit}} {{.SwapLimit}} {{.PidsLimit}} {{.CPUCfsQuota}} {{json .SecurityOptions}}',
    ],
    3000,
    signal,
  )
  if (info.failure || info.code !== 0)
    return {
      images,
      detail: 'Local Docker Engine is unavailable. Source analysis can continue without runtime checks.',
    }
  if (
    !info.stdout.startsWith('linux true true true true ') ||
    !info.stdout.includes('name=seccomp') ||
    info.stdout.includes('profile=unconfined')
  )
    return {
      images,
      detail: 'Linux containers with seccomp and CPU, memory, swap and process limits are required.',
    }
  const list = await docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'], 3000, signal)
  if (list.failure || list.code !== 0) return { images, detail: 'Could not enumerate local Docker images.' }
  const tags = list.stdout
    .trim()
    .split(/\r?\n/)
    .map((x) => x.replace(/^docker\.io\/library\//, ''))
  await Promise.all(
    ['node', 'python', 'golang'].map(async (runtime) => {
      const candidates = tags
        .filter(
          (t) =>
            t.startsWith(runtime + ':') &&
            /^(?:node:(?:22|24)|python:3\.1[234]|golang:1\.2[456])(?:\.\d+){0,2}(?:-slim)?(?:-bookworm|-trixie)?$/.test(
              t,
            ),
        )
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
        .slice(0, 12)
      if (!candidates.length) return
      // Resolve the tag to immutable local content before starting a job. Reject
      // image-declared volumes and images without a matching repository digest.
      const metadata = await docker(
        [
          'image',
          'inspect',
          '--format',
          '{{.ID}} {{.Os}} {{json .Config.Volumes}} {{json .RepoDigests}}',
          ...candidates,
        ],
        3000,
        signal,
      )
      if (metadata.failure || metadata.code !== 0) return
      const rows = metadata.stdout.trim().split(/\r?\n/)
      if (rows.length !== candidates.length) return
      for (const [i, row] of rows.entries()) {
        const fields = /^(sha256:[0-9a-f]{64}) linux (?:null|\{\}) (\[.*\])$/.exec(row)
        if (!fields) continue
        try {
          const digests: unknown = JSON.parse(fields[2])
          const match = new RegExp('^' + runtime + '@sha256:[0-9a-f]{64}$')
          if (
            Array.isArray(digests) &&
            digests.some((d) => typeof d === 'string' && match.test(d.replace(/^docker\.io\/library\//, '')))
          ) {
            images.set(runtime, { id: fields[1], tag: candidates[i] })
            break
          }
        } catch {
          /* Reject incomplete image metadata. */
        }
      }
    }),
  )
  return {
    images,
    detail: images.size
      ? 'Offline Docker · ' +
        [...images.values()]
          .map((i) => i.tag)
          .sort()
          .join(', ') +
        ' · no dependency installation.'
      : 'No supported local image. Use a trusted Debian node:24, python:3.13 or golang:1.25 image with a repository digest.',
  }
}

let cached: { until: number; result: Promise<Runtimes> } | undefined
export async function runnerStatus(): Promise<{ available: boolean; detail: string; tasks: string[] }> {
  if (!cached || cached.until < Date.now()) cached = { until: Date.now() + 10_000, result: runtimes() }
  const { images, detail } = await cached.result
  return {
    available: images.size > 0,
    detail,
    tasks: repoTaskIds.filter((name) => images.has(commands.get(name)!.runtime)),
  }
}

// POSIX ustar in memory. Every entry is a regular file, never a link or
// device. Filenames are header data only and never reach a command line.
function archive(files: Map<string, string>): Buffer | undefined {
  if (files.size > 10_000) return
  const blocks: Buffer[] = []
  let total = 0
  for (const [path, body] of files) {
    if (
      path.length > 256 ||
      /[\\:\x00-\x1f\x7f]/.test(path) ||
      path.split('/').some((s) => !s || s.startsWith('.') || s === 'node_modules') ||
      body.includes('\0') ||
      body.length > 2 * MiB
    )
      return
    const n = Buffer.byteLength(body)
    total += n
    if (n > 2 * MiB || total > 32 * MiB) return
    let prefix = '',
      name = path
    while (Buffer.byteLength(name) > 100) {
      const split = name.indexOf('/')
      if (split < 0) return
      prefix += (prefix ? '/' : '') + name.slice(0, split)
      if (Buffer.byteLength(prefix) > 155) return
      name = name.slice(split + 1)
    }
    const h = Buffer.alloc(512)
    const field = (start: number, length: number, value: number) =>
      h.write(value.toString(8).padStart(length - 1, '0'), start)
    h.write(name, 0)
    field(100, 8, 0o600)
    field(108, 8, 65534)
    field(116, 8, 65534)
    field(124, 12, n)
    field(136, 12, 0)
    h.fill(32, 148, 156)
    h[156] = 48
    h.write('ustar', 257)
    h.write('00', 263)
    h.write(prefix, 345)
    field(
      148,
      7,
      h.reduce((sum, b) => sum + b, 0),
    )
    h[154] = 0
    blocks.push(h, Buffer.from(body), Buffer.alloc((512 - (n % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

function prerequisite(files: Map<string, string>, name: string) {
  if (name.startsWith('npm:')) {
    let script: unknown
    try {
      const manifest = JSON.parse((files.get('package.json') ?? '').replace(/^\uFEFF/, ''))
      script = manifest?.scripts?.[name.slice(4)]
    } catch {
      /* No eligible manifest. */
    }
    if (typeof script !== 'string' || !script.trim()) return 'No matching script in the root package.json.'
  }
  if (name === 'python:unittest' && ![...files.keys()].some((f) => /(^|\/)test[^/]*\.py$/.test(f)))
    return 'No Python test*.py files in the filtered snapshot.'
  if (name === 'go:test' && (!files.has('go.mod') || ![...files.keys()].some((f) => f.endsWith('_test.go'))))
    return 'Go checks need a root go.mod and at least one _test.go file.'
}

export function availableCommands(files: Map<string, string>) {
  return repoTaskIds
    .filter((task) => !prerequisite(files, task))
    .map((task) => ({
      task,
      argv: commands.get(task)!.argv,
      script: task.startsWith('npm:')
        ? String(JSON.parse(files.get('package.json')!.replace(/^\uFEFF/, '')).scripts[task.slice(4)])
        : undefined,
    }))
}
async function runOne(
  name: string,
  image: Image,
  input: Buffer,
  signal: AbortSignal,
  live?: Live,
): Promise<RepoCheck> {
  const container = 'laserlab-check-' + randomUUID()
  const start = performance.now()
  // Two deadlines cover a disconnected CLI and a stalled engine independently.
  // All arguments following the image are fixed by the task registry. No host
  // directories, daemon socket, Docker config or user environment enter the job.
  const args = [
    'run',
    '--name=' + container,
    '--pull=never',
    '--rm',
    '--interactive',
    '--network=none',
    '--read-only',
    '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777',
    '--user=65534:65534',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges=true',
    '--cpus=1',
    '--memory=512m',
    '--memory-swap=512m',
    '--pids-limit=64',
    '--ulimit=nofile=512:512',
    '--ulimit=core=0:0',
    '--ulimit=fsize=67108864:67108864',
    '--log-driver=none',
    '--no-healthcheck',
    '--ipc=none',
    '--workdir=/tmp',
    '--entrypoint=/usr/bin/env',
    image.id,
    '-i',
    'PATH=/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin',
    'HOME=/tmp',
    'CI=true',
    'LANG=C.UTF-8',
    'npm_config_offline=true',
    'npm_config_update_notifier=false',
    'GOCACHE=/tmp/gocache',
    'GOPATH=/tmp/gopath',
    'GOPROXY=off',
    'GOSUMDB=off',
    'GOENV=off',
    'GOWORK=off',
    'GOTOOLCHAIN=local',
    'CGO_ENABLED=0',
    'timeout',
    '-s',
    'KILL',
    '40',
    '/bin/sh',
    '-ec',
    'umask 077; mkdir work; cd work; tar --no-same-owner --no-same-permissions -xf -; exec "$@"',
    'check',
    ...commands.get(name)!.argv,
  ]
  let r: Reply
  try {
    r = await docker(args, 45_000, signal, input, live)
    live?.exit(r.code)
  } finally {
    // Even after an abort, attempt explicit cleanup if Docker is still running.
    // The target is the randomly generated job name, never a user input.
    await docker(['rm', '--force', '--volumes', container], 4000)
  }
  signal.throwIfAborted()
  const elapsedMs = Math.round(performance.now() - start)
  const result = (status: RepoCheck['status'], detail: string) => ({
    name,
    status,
    elapsedMs,
    detail: image.tag + ' · ' + detail,
  })
  if (r.failure === 'timeout') return result('failed', 'Exceeded the 45 second wall time.')
  if (r.failure === 'output') return result('failed', 'Exceeded the 256 KiB output limit.')
  if (r.failure || r.code === null)
    return result('failed', 'Container interrupted or local engine unavailable.')
  if (r.code === 137)
    return result('failed', 'Container killed. Check memory and the 40 second execution limit.')
  if (name === 'python:unittest' && r.code === 5) return result('skipped', 'No unittest cases discovered.')
  if (r.code !== 0)
    return result(
      'failed',
      'Exit ' + r.code + '. Only filtered source and the runtime are available offline.',
    )
  if (
    name === 'go:test' &&
    !r.stdout.split('\n').some((line) => {
      try {
        const row = JSON.parse(line)
        return row.Action === 'pass' && typeof row.Test === 'string'
      } catch {
        return false
      }
    })
  )
    return result('skipped', 'No successful Go test case recorded.')
  // Never persist untrusted stdout/stderr or exception text in the activity stream.
  return result('passed', 'Exited successfully in an offline container.')
}

export async function runRepoChecks(
  files: Map<string, string>,
  tasks: string[],
  signal: AbortSignal,
  onEvent: (s: string) => void,
  live?: Live,
): Promise<RepoCheck[]> {
  signal.throwIfAborted()
  if (!tasks.length) return []
  if (tasks.some((t) => !commands.has(t))) throw Error('Unsupported repository task.')
  const selected = [...new Set(tasks)]
  const pending = selected.map((name) => ({ name, reason: prerequisite(files, name) }))
  const input = pending.some((p) => !p.reason) ? archive(files) : undefined
  const runtime = input ? await runtimes(signal) : undefined
  const checks: RepoCheck[] = []
  for (const { name, reason } of pending) {
    signal.throwIfAborted()
    const image = runtime?.images.get(commands.get(name)!.runtime)
    let check: RepoCheck
    if (reason || !input || !image) {
      const detail =
        reason ??
        (!input
          ? 'Source exceeds safe archive limits or contains unsupported paths.'
          : runtime?.images.size
            ? 'No supported local image for this task.'
            : runtime!.detail)
      check = { name, status: 'skipped', detail }
    } else {
      onEvent(name + ' · starting offline check with ' + image.tag)
      check = await runOne(name, image, input, signal, live)
    }
    checks.push(check)
    onEvent(name + ' · ' + check.status)
  }
  return checks
}
