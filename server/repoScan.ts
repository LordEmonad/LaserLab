import { Worker } from 'node:worker_threads'
import { posix } from 'node:path'
import type { RepoEdit, RepoFinding, RepoScan } from '../repository.ts'

const MiB = 1024 * 1024
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const dataExtension = /\.jsonc?$/i

export function pathIndex(files: Map<string, string>) {
  const names = new Map<string, string | null>()
  for (const name of files.keys()) {
    const key = name.toLowerCase()
    names.set(key, names.has(key) ? null : name)
  }
  return names
}

// Resolve only literal relative references inside the captured source tree.
// In particular, never let the compiler probe node_modules on the host.
export function resolveLocal(
  files: Map<string, string>,
  index: ReturnType<typeof pathIndex>,
  from: string,
  spec: string,
) {
  if (!/^\.{1,2}\//.test(spec) || /[\\?#\x00]/.test(spec) || spec.length > 512) return
  const base = posix.join(posix.dirname(from), spec)
  const ext = posix.extname(base)
  const substitutions: Record<string, string[]> = {
    '.js': ['.ts', '.tsx', '.d.ts', '.js', '.jsx'],
    '.jsx': ['.tsx', '.d.ts', '.jsx'],
    '.mjs': ['.mts', '.d.mts', '.mjs'],
    '.cjs': ['.cts', '.d.cts', '.cjs'],
  }
  if (ext && !sourceExtension.test(base) && !dataExtension.test(base)) return
  const attempts: string[] = []
  if (ext) {
    for (const suffix of substitutions[ext] ?? [ext]) attempts.push(base.slice(0, -ext.length) + suffix)
  } else {
    for (const name of [base, posix.join(base, 'index')]) {
      for (const suffix of ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.json'])
        attempts.push(name + suffix)
    }
  }
  for (const file of attempts) if (files.has(file)) return { file }
  for (const attempt of attempts) {
    const file = index.get(attempt.toLowerCase())
    if (!file) continue
    let corrected = file
    if (!ext) corrected = file.slice(0, base.length)
    else if (attempt !== base) corrected = file.slice(0, base.length - ext.length) + ext
    const relative = posix.relative(posix.dirname(from), corrected)
    const correctedSpec = relative.startsWith('../') ? relative : './' + relative
    return { file, correctedSpec }
  }
  return { file: '' }
}

export async function scanRepository(
  files: Map<string, string>,
  signal: AbortSignal,
  compare = false,
): Promise<RepoScan> {
  signal.throwIfAborted()
  const selected = new Map<string, string>()
  let bytes = 0,
    truncated = false
  for (const [name, content] of files) {
    if (!sourceExtension.test(name) && !dataExtension.test(name)) continue
    if (
      !name ||
      name.length > 512 ||
      /[\\:\x00-\x1f]/.test(name) ||
      name.split('/').some((p) => !p || p === '.' || p === '..' || p === 'node_modules')
    ) {
      truncated = true
      continue
    }
    const size = Buffer.byteLength(content)
    if (size > 2 * MiB || selected.size >= 4000 || bytes + size > 32 * MiB) {
      truncated = true
      continue
    }
    selected.set(name, content)
    bytes += size
  }
  return new Promise((resolve, reject) => {
    // Node 22.14+ type stripping loads this one trusted .ts module. Do not
    // inherit tsx hooks, server credentials, NODE_OPTIONS or inspector flags.
    const worker = new Worker(new URL('./repoCompiler.ts', import.meta.url), {
      workerData: { files: selected, truncated, excluded: files.size - selected.size, compare },
      execArgv: ['--experimental-strip-types', '--no-warnings'],
      env: {},
      stdin: false,
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 48, stackSizeMb: 8 },
    })
    let finished = false
    function finish(result?: RepoScan, error?: unknown) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      void worker.terminate().catch(() => {})
      if (result) resolve(result)
      else reject(error)
    }
    function cancel() {
      finish(undefined, signal.reason)
    }
    const timer = setTimeout(
      () =>
        finish(
          undefined,
          new Error('Source checks exceeded the 60 second limit. Select a smaller source directory.'),
        ),
      60000,
    )
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    worker.once('message', (result: RepoScan) => finish(result))
    worker.once('error', () =>
      finish(
        undefined,
        new Error(
          'Source compiler stopped. Try a smaller source directory or check Node.js and TypeScript installation.',
        ),
      ),
    )
    worker.once('exit', () =>
      finish(undefined, new Error('Source compiler exited before completing its checks.')),
    )
  })
}

export function suggestRepoEdit(files: Map<string, string>, findings: RepoFinding[]): RepoEdit | undefined {
  const index = pathIndex(files)
  for (const issue of findings) {
    if (issue.code !== 'import-case' || !issue.column) continue
    const source = files.get(issue.file)
    if (!source) continue
    const line = source.split(/\r\n?|\n/)[issue.line - 1]
    if (!line) continue
    const literal = line.slice(issue.column - 1).match(/^(['"])(\.{1,2}\/[a-zA-Z0-9_./ -]{1,180})\1/)
    if (!literal) continue
    const [before, quote, spec] = literal
    const next = resolveLocal(files, index, issue.file, spec)?.correctedSpec
    if (
      !next ||
      next.toLowerCase() !== spec.toLowerCase() ||
      next === spec ||
      source.indexOf(before) !== source.lastIndexOf(before)
    )
      continue
    return {
      file: issue.file,
      before,
      after: quote + next + quote,
      title: 'Match the import to the file’s exact casing',
      benefit: 'Resolve the same local module on case-sensitive filesystems and in Linux CI.',
      risk: 'Confirm this is the intended module and review any generated files or aliases.',
    }
  }
}
