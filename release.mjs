// Export reviewed sources and the pinned Mac app. Never walk a live workspace looking for files.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildInputs } from './tools/build-inputs.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
if (!process.argv[2]) throw Error('Pass a new destination directory.')
const out = resolve(process.argv[2])
if (existsSync(out)) throw Error('Choose a new destination.')

function source(name) {
  for (let path = name; path !== '.'; path = dirname(path)) {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || (path === name ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()))
      throw Error('Linked or invalid source in ' + name)
  }
  return readFileSync(name)
}

const manifest = 'tools/release-files.json'
const { layout, files, assets } = JSON.parse(source(manifest))
const worktree = layout === 'worktree'
const overlays = 'tools/public-files/'
const guide = 'docs/GitHub.md'
const macExecutable = 'LaserLab.app/Contents/MacOS/LaserLab'
const macBundle = [
  macExecutable,
  'LaserLab.app/Contents/Resources/LaserLab.icns',
  'LaserLab.app/Contents/Resources/setup.sh',
  'LaserLab.app/Contents/Info.plist',
  'LaserLab.app/Contents/_CodeSignature/CodeResources',
]
if (!worktree && (layout !== 'public' || existsSync(overlays) || existsSync(guide)))
  throw Error('Inconsistent distribution layout')
const names = new Set()
for (const name of macBundle) {
  if (!Object.hasOwn(assets, name)) throw Error('Missing Mac launcher hash for ' + name)
}
for (const name of files) {
  if (
    !/^[\w. -]+(?:\/[\w. -]+)*$/.test(name) ||
    name
      .split('/')
      .some((part) =>
        /[. ]$|^ |^(?:\.git|\.data|\.env.*|node_modules|dist|trailer|voiceSamples|public-files|access\.txt)$/i.test(
          part,
        ),
      ) ||
    /\.(?:db|sqlite.*|key|pem|dpapi|mp3|log|zip|wav|pfx|p12)$/i.test(name) ||
    names.has(name.toLowerCase())
  )
    throw Error('Invalid or duplicate distribution path')
  names.add(name.toLowerCase())
}
for (const name of [
  ...buildInputs,
  manifest,
  'release.mjs',
  'README.md',
  'server/ecosystemMap.ts',
  ...Object.keys(assets),
]) {
  if (!files.includes(name)) throw Error('Incomplete distribution manifest')
}

// The app and the public site share one reviewed set of brand files.
// Their bytes must still match the pinned hashes in the release manifest.
const alternateArtwork = new Set([
  'public/imgnai-mark.png',
  'public/imgnai-wordmark.png',
  'public/optics.png',
])
function input(name) {
  if (!worktree) return name
  if (name === 'README.md') return guide
  if (
    ['NOTICE.md', 'server/ecosystemMap.ts'].includes(name) ||
    alternateArtwork.has(name) ||
    (name.startsWith('docs/') && !name.endsWith('.md'))
  )
    return overlays + name
  return name
}

const privatePatterns = [
  /[a-z]:[\\/]+(?:users|code|documents and settings)[\\/]+[\w.-]+/i,
  /(?:\/Users|\/home)\/[\w.-]+\/(?:Desktop|Documents|\.ssh|\.config|Downloads)\b/,
  /\.data[\\/]+workspace[\\/]+[\da-f-]{36}/i,
  /\b[\w.-]+\.[\w-]+\.ts\.net\b/i,
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[0-9A-Za-z]{30,}|github_pat_[a-zA-Z0-9_]{60,}|sk-[\w-]{30,}|tskey-[\w-]{20,}|AKIA[A-Z0-9]{16})/,
  /https?:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /\b(?:(?:FORTYTWO|OPENAI|ANTHROPIC|CODEX)_API_KEY|IMGN(?:AI)?_API_(?:KEY|SECRET)|[A-Z0-9_]*ACCESS_TOKEN|apiKey|apiSecret|password|_authToken)["']?\s*[:=]\s*["']?[A-Za-z0-9+_.\/=-]{20,}/i,
  /(?:Bearer\s+|[?&](?:access_token|token|key|secret)=)[a-z0-9._~+/-]{24,}/i,
]
// Match only the synthetic examples used by the redaction and integration tests.
// Continue scanning the rest of each test, including any second assignment.
function withoutExamples(name, text) {
  if (!/^tests\/[^/]+\.test\.ts$/.test(name)) return text
  return text
    .replace(/https:\/\/(?:test:password|user:password|user:private|user:pass|PRIVATE:PRIVATE)@/g, '')
    .replace(/'(?:desktop|demo)\.testing\.ts\.net'/g, '')
    .replace(/title: '-{5}BEGIN PRIVATE KEY-{5}'/g, '')
    .replace(
      /FORTYTWO_API_KEY = '(?:mock-session-for-integration-test-only|no-provider-controls-fixture|fixture-ecosystem-key|test-only-never-send|mock-browser-session-only|synthetic-key-for-local-test|mock-configuration-without-service-access|private-memory-fixture-only|test-only-revision-fixture|only-for-isolated-tests|mock-key-for-standalone-team-tests|synthetic-runner-check|synthetic-voice-session)'/g,
      '',
    )
}

let forDistribution
if (worktree) {
  source(overlays + 'distribution.mjs')
  source(overlays + 'publicCast.mjs')
  ;({ forDistribution } = await import('./tools/public-files/distribution.mjs'))
}
const release = await Promise.all(
  files.map(async (name) => {
    let bytes =
      name === manifest
        ? Buffer.from(JSON.stringify({ layout: 'public', files, assets }, null, 2) + '\n')
        : source(input(name))
    if (/\.(?:png|jpg|webp|mp4|svg)$/i.test(name) || Object.hasOwn(assets, name)) {
      if (createHash('sha256').update(bytes).digest('hex') !== assets[name])
        throw Error('Review changed asset in ' + name)
      // Only the actual binary resources skip the text and privacy checks.
      if (name === macExecutable || /\.(?:png|jpg|webp|mp4|icns)$/i.test(name)) return [name, bytes]
    }
    if (forDistribution && /\.(?:tsx?|html)$/.test(name)) {
      bytes = Buffer.from(await forDistribution(name, new TextDecoder('utf8', { fatal: true }).decode(bytes)))
    }
    const text = withoutExamples(name, new TextDecoder('utf8', { fatal: true }).decode(bytes))
    if (text.includes('\0') || privatePatterns.some((pattern) => pattern.test(text)))
      throw Error('Review potentially private content in ' + name)
    return [name, bytes]
  }),
)

// Write only the exact bytes checked above, after the entire preflight passes.
mkdirSync(dirname(out), { recursive: true })
mkdirSync(out)
for (const [name, bytes] of release) {
  const dest = resolve(out, name)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, bytes, { flag: 'wx', mode: name === macExecutable ? 0o755 : 0o644 })
}
console.log('Staged ' + release.length + ' files for review.')
