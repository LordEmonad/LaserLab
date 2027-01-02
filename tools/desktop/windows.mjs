// The launcher owns the input pipe. Close this worker if the GUI goes away.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
// A source checkout may already own this port and a different workspace.
const { createServer } = await import('node:net')
const probe = createServer()
await new Promise((resolve, reject) => {
  probe.once('error', reject)
  probe.listen(Number(process.env.LASERLAB_PORT || 4288), '127.0.0.1', () => probe.close(resolve))
})
const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].some(
  k => process.env[k] && existsSync(join(process.env[k], 'Microsoft/Edge/Application/msedge.exe')),
)
if (!edge) {
  console.log('LL_STEP Preparing Chromium…')
  const { chromium } = await import('playwright')
  if (!existsSync(chromium.executablePath())) {
    const proc = spawn(process.execPath, ['node_modules/playwright/cli.js', 'install', 'chromium'], {
      stdio: ['ignore','inherit','inherit'], windowsHide: true,
    })
    await new Promise((resolve, reject) => {
      proc.once('error', reject)
      proc.once('exit', code => code ? reject(Error('Could not download Chromium')) : resolve())
    })
  }
}
// Prefer the pinned executable in our private runtime over any system installation.
process.env.LASERLAB_BUNDLED_OPENCODE = join(process.execPath, '..', 'opencode.exe')
await import('tsx/esm')
await import('./server/index.ts')
