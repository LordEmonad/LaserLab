// Start a source checkout with just Node and npm. Run from any working directory.
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { buildInputs, bundlePresent, dependenciesPresent } from './tools/build-inputs.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 14)) {
  console.error('Install Node.js 22.14 or a newer LTS release from https://nodejs.org/')
  process.exit(1)
}
function npm(args) {
  const env = { ...process.env }
  // Windows environment names are case-insensitive, copied object keys aren't.
  for (const key of Object.keys(env))
    if (/^(?:(?:FORTYTWO|OPENAI|ANTHROPIC|CODEX|IMGN)_API_KEY|IMGN_API_SECRET)$/i.test(key)) delete env[key]
  const win = process.platform === 'win32'
  const result = spawnSync(win ? 'cmd.exe' : 'npm', win ? ['/d', '/c', 'npm', ...args] : args, {
    stdio: 'inherit',
    env,
    windowsHide: true,
  })
  if (result.error || result.status !== 0) {
    console.error('Setup failed. Check Node.js, npm and your internet connection.')
    process.exit(1)
  }
}
const hash = (files) => {
  const digest = createHash('sha256')
  for (const file of files) digest.update(file).update(readFileSync(file))
  return digest.digest('hex')
}
mkdirSync('.data', { recursive: true, mode: 0o700 })
const dependencies = hash(['package.json', 'package-lock.json'])
const saved = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '')
if (
  saved('.data/installed') !== dependencies ||
  !dependenciesPresent(JSON.parse(readFileSync('package.json', 'utf8')).dependencies)
) {
  console.log('Installing locked dependencies…')
  npm(['ci', '--no-audit', '--no-fund'])
  writeFileSync('.data/installed', dependencies)
}
const files = [...buildInputs]
for (const dir of ['src', 'public', 'server'])
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) files.push(entry.parentPath + '/' + entry.name)
  }
const version = hash(files.sort()) + dependencies
if (saved('.data/built') !== version || !bundlePresent(saved('.data/ui-files.json'))) {
  console.log('Building LaserLab…')
  npm(['run', 'build'])
  writeFileSync('.data/built', version)
}
if (process.argv.includes('--setup-only')) process.exit(0)
// The server loads source once. Notice when files on disk change under a running process.
try {
  const { watch } = await import('node:fs')
  let pending
  const watcher = watch(['server', 'src', 'shared.ts', 'dist'], { recursive: true }, (_event, name) => {
    if (name && !/\.(?:ts|tsx|css|mjs|html)$/.test(String(name))) return
    clearTimeout(pending)
    pending = setTimeout(
      () => console.warn('\nLaserLab files changed on disk. Restart LaserLab to load the update.'),
      1000,
    )
  })
  watcher.unref()
} catch {
  /* A convenience notice only. */
}
process.argv.push('--launch')
if (process.argv.includes('ecosystem')) process.argv.push('--ecosystem', '--edge')
await import('tsx/esm')
await import('./server/index.ts')
