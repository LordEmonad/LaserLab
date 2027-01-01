// Package only reviewed runtime files from a clean public Git checkout.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
const destination = process.argv[2]
if (!destination || !isAbsolute(destination) || existsSync(destination)) throw Error('Choose a new absolute ZIP path.')
const manifest = JSON.parse(readFileSync('tools/release-files.json', 'utf8'))
if (manifest.layout !== 'public') throw Error('Use the clean public release checkout.')
const files = manifest.files.filter(name =>
  /^(server|src|public|tests\/fixtures)\//.test(name) ||
  /^[\w-]+\.(ts|mjs)$/.test(name) && name !== 'release.mjs' ||
  ['index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'tools/build-inputs.mjs', 'tools/build-ui.mjs',
   'LICENSE', 'NOTICE.md', 'docs/Dependencies.md', 'Set LaserLab Key.cmd', 'LaserLab Pair.cmd', 'LaserLab Phone.cmd'].includes(name))
for (const required of ['server/index.ts', 'package-lock.json', 'src/Chat.tsx', 'start.mjs', 'tools/build-ui.mjs'])
  if (!files.includes(required)) throw Error('Missing ' + required)
if (files.some(name => /(^|\/)(\.\.|\.git|\.data|node_modules|\.env[^/]*)($|\/)/.test(name))) throw Error('Unexpected path')
execFileSync('git', ['archive', '--format=zip', '--output='+destination, 'HEAD', '--', ...files])
console.log('Packaged', files.length, 'runtime files at', execFileSync('git', ['rev-parse','HEAD'],{encoding:'utf8'}).trim())
