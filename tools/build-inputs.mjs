import { existsSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

// Shared by the launcher and the source exporter. Keep the root allowlist
// explicit so an unrelated file in the working folder never enters a release.
export const buildInputs = [
  'index.html',
  'tools/build-ui.mjs',
  'tools/build-inputs.mjs',
  'tsconfig.json',
  'agentIntent.ts',
  'chat.ts',
  'chatRouting.ts',
  'pilot.ts',
  'playtest.ts',
  'imgn.ts',
  'imgnQuote.ts',
  'imgnGallery.ts',
  'localMedia.ts',
  'localHandoff.ts',
  'musicBrief.ts',
  'localImages.ts',
  'mediaPlan.ts',
  'workspaceTools.ts',
  'h3Prompt.ts',
  'h3Scenes.ts',
  'h3Story.ts',
  'control.ts',
  'work.ts',
  'portfolio.ts',
  'shared.ts',
  'repository.ts',
]

export function dependenciesPresent(dependencies, modules = 'node_modules') {
  return (
    existsSync(join(modules, 'tsx/dist/cli.mjs')) &&
    Object.keys(dependencies).every((name) => existsSync(join(modules, name, 'package.json')))
  )
}

// A cache marker survives a partial copy. Check the assets from this build,
// allowing previous lazy chunks to remain available to older tabs.
export function bundlePresent(manifest, dist = 'dist') {
  try {
    const files = JSON.parse(manifest)
    return (
      Object.hasOwn(files, 'index.html') &&
      Object.entries(files).every(([name, bytes]) => {
        if (isAbsolute(name) || name.split(/[\\/]/).includes('..')) return false
        const info = statSync(join(dist, name))
        return info.isFile() && info.size === bytes
      })
    )
  } catch {
    return false
  }
}
