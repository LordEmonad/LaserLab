// Compare declared production ranges on supported public libraries. Do not
// forward arbitrary package names, registry URLs, user scripts or lockfiles.
const names = [
  'three',
  'postprocessing',
  'fflate',
  'react',
  'react-dom',
  'next',
  'viem',
  'wagmi',
  'zod',
  'zustand',
  'lucide-react',
  'pixi.js',
  'phaser',
  'howler',
  'ethers',
  'socket.io',
  'ws',
  'vite',
  'hono',
  'gsap',
]
export type SharedLibrary = { name: string; targets: { name: string; range: string }[] }
export function packageRanges(files: Map<string, string>) {
  const raw = files.get('package.json')
  const out: Record<string, string> = {}
  if (!raw) return out
  try {
    const deps = JSON.parse(raw)?.dependencies
    for (const name of names) {
      const range = deps?.[name]
      if (typeof range === 'string' && /^[~^]?\d{1,4}(?:\.\d{1,4}){0,2}$/.test(range)) out[name] = range
    }
  } catch {
    /* The source diagnostics separately report malformed manifests. */
  }
  return out
}
export function sharedPackages(rows: { name: string; packages?: Record<string, string> }[]): SharedLibrary[] {
  return names
    .map((name) => ({
      name,
      targets: rows.flatMap((row) =>
        row.packages?.[name] ? [{ name: row.name, range: row.packages[name] }] : [],
      ),
    }))
    .filter((g) => g.targets.length > 1)
    .sort((a, b) => b.targets.length - a.targets.length)
}
