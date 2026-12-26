import { Worker } from 'node:worker_threads'
import type { RepoScan } from '../repository.ts'

const suites = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i
const filesAllowed = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const checkName = 'Unit tests · QuickJS'
const limit = 24

export async function runUnitTests(files: Map<string, string>, signal: AbortSignal): Promise<RepoScan> {
  signal.throwIfAborted()
  const entries = [...files.keys()].filter((file) => suites.test(file)).sort()
  if (!entries.length)
    return {
      checks: [
        {
          name: checkName,
          status: 'skipped',
          detail: 'No .test or .spec JavaScript or TypeScript files in the snapshot.',
        },
      ],
      findings: [],
    }

  // Accept only canonical names from the in-memory snapshot. Never pass project
  // paths as file URLs, runtime options, loaders or command-line arguments.
  const selected = new Map<string, string>()
  let bytes = 0
  for (const [file, source] of files) {
    if (
      !filesAllowed.test(file) ||
      file.length > 512 ||
      /[\\:\x00-\x1f]/.test(file) ||
      file
        .split('/')
        .some((segment) => !segment || segment === '.' || segment === '..' || segment === 'node_modules')
    )
      continue
    const size = Buffer.byteLength(source)
    if (size > 256 * 1024 || bytes + size > 12 * 1024 * 1024 || selected.size >= 4000) continue
    selected.set(file, source)
    bytes += size
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./repoUnitWorker.ts', import.meta.url), {
      workerData: {
        files: selected,
        entries: entries.slice(0, limit).map((name) => (selected.has(name) ? name : null)),
        total: entries.length,
        checkName,
      },
      execArgv: ['--experimental-strip-types', '--no-warnings'],
      env: {},
      stdin: false,
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24, stackSizeMb: 4 },
    })
    let done = false
    function finish(result?: RepoScan) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      void worker.terminate().catch(() => {})
      if (signal.aborted) reject(signal.reason)
      else
        resolve(
          result ?? {
            checks: [
              {
                name: checkName,
                status: 'skipped',
                detail:
                  'Unit runner stopped at a resource limit or could not start. No complete test result.',
              },
            ],
            findings: [],
            truncated: true,
          },
        )
    }
    const cancel = () => finish()
    const timer = setTimeout(cancel, 15000)
    worker.once('message', finish)
    worker.once('error', cancel)
    worker.once('exit', cancel)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}
