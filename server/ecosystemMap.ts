import type { Project } from '../shared.ts'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A fresh checkout only looks at the static demos shipped with the app.
export const workspace = fileURLToPath(new URL('../tests/fixtures/', import.meta.url))
export const defaultAdapter: Project['adapter'] = 'web'
export const hubPages: string[] = []
export const sources: Record<'foundation' | 'hub' | 'arcade', string[]> = {
  foundation: [],
  hub: [],
  arcade: [],
}
export const gameBuilds: Record<string, string> = {}
export type Spec = [
  key: string,
  name: string,
  source: string | null,
  build: string | null,
  scope: string,
  adapter?: Project['adapter'],
]

export const inventory: Record<string, Spec[]> = {
  'Bundled examples': [
    [
      'signal',
      'Signal',
      'signal',
      'signal',
      'Sample page for keyboard, navigation and accessibility checks.',
    ],
    ['orbit', 'Orbit', 'orbit-after', 'orbit-after', 'Interactive example for browser and layout checks.'],
    [
      'controls',
      'Pinball controls',
      'pinball-controls',
      'pinball-controls',
      'Offline controls and interaction demo.',
      'game',
    ],
    [
      'scores',
      'Score calculations',
      'pinball-scoring',
      null,
      'Sample project for source and unit-test checks.',
    ],
  ],
}
export const ecosystem = inventory['Bundled examples'].flatMap(([, name, source, build, note]) =>
  build
    ? [
        {
          name,
          path: path.resolve(workspace, build),
          repository: path.resolve(workspace, source ?? build),
          note,
        },
      ]
    : [],
)
export function buildSource(source: string) {
  const root = path.resolve(source)
  return { root, base: root, file: path.join(root, 'index.html') }
}
export async function collectBuild(
  root: string,
  walk: (folder: string, relative?: string, depth?: number, include?: RegExp) => Promise<void>,
  _add: (absolute: string, name: string) => Promise<void>,
) {
  await walk(root)
}

// Optional ComfyUI packs are provisioned separately. These are fixed relative
// filenames under input/ and user/default/workflows/, never chat parameters.
export const daily = 'REF2VA daily (FastH3 8-step).json'
export const sol = ['front.png', 'bust.png', 'stand.jpg', 'back.jpg', 'walk.jpg'].map(
  (name) => 'characters/mascot/refs/' + name,
)
export const pip = ['front', '34', 'side', 'back'].map((name) => 'characters/cat/refs/' + name + '.png')
