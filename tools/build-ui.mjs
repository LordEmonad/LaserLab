// Build outside the served directory. A failed build leaves the last working UI online.
// Open tabs can still request their previous lazy chunks while a draft is in progress.
import { build } from 'vite'
import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const data = resolve('.data')
await mkdir(data, { recursive: true, mode: 0o700 })
const stage = await mkdtemp(join(data, 'ui-build-'))
try {
  await build({ build: { outDir: stage, cssCodeSplit: false } })
  const files = { 'index.html': (await stat(join(stage, 'index.html'))).size }
  const publish = async (dir) => {
    for (const item of await readdir(join(stage, dir), { withFileTypes: true })) {
      const path = join(dir, item.name)
      if (path === 'index.html') continue
      if (item.isDirectory()) await publish(path)
      else {
        const dest = join('dist', path)
        await mkdir(dirname(dest), { recursive: true })
        files[path] = (await stat(join(stage, path))).size
        await rename(join(stage, path), dest)
      }
    }
  }
  await publish('')
  const manifest = join(stage, 'ui-files.json')
  await writeFile(manifest, JSON.stringify(files))
  await rename(manifest, join(data, 'ui-files.json'))
  // Both the app and existing tabs discover the new build through this file.
  await rename(join(stage, 'index.html'), resolve('dist/index.html'))
} finally {
  if (dirname(stage) === data) await rm(stage, { recursive: true, force: true })
}
