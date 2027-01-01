import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import * as prettier from 'prettier'

const maxFiles = 20
const maxChars = 300_000
const binaryExtension =
  /\.(?:png|webp|jpe?g|gif|avif|ico|bmp|tiff?|psd|mp4|mov|webm|avi|mkv|m4v|mp3|wav|ogg|flac|m4a|aac|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|7z|rar|wasm|exe|dll|so|dylib|bin|class|jar|sqlite3?|db)$/i
const lockfile =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|deno\.lock|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock|flock\.lock)$/i

function safePath(file: string) {
  return (
    file.length > 0 &&
    file.length <= 512 &&
    !/[\\:\x00-\x1f]/.test(file) &&
    file.split('/').every((part) => part && part !== '.' && part !== '..')
  )
}

function inside(parent: string, child: string) {
  const rel = relative(resolve(parent), resolve(child))
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

// Formats patched files with the project's own Prettier configuration when one exists.
// Mutates `files` in place and returns the paths whose content changed.
export async function formatPatchedFiles(
  root: string,
  files: Map<string, string>,
  changed: string[],
  signal?: AbortSignal,
): Promise<string[]> {
  if (signal?.aborted) return []
  const candidates: string[] = []
  for (const file of new Set(changed)) {
    if (candidates.length === maxFiles) break
    if (!safePath(file) || binaryExtension.test(file) || lockfile.test(file)) continue
    const content = files.get(file)
    if (content === undefined || content.length > maxChars) continue
    candidates.push(file)
  }
  if (!candidates.length) return []
  const first = join(root, candidates[0])
  let config: prettier.Options | null
  let configPath: string | null
  try {
    config = await prettier.resolveConfig(first)
    configPath = config ? await prettier.resolveConfigFile(first) : null
  } catch {
    return []
  }
  // A parent folder outside the project (for example test fixtures below a repository) is not its config.
  if (!config || !configPath || !inside(root, configPath)) return []
  const ignorePath = join(root, '.prettierignore')
  const ignore = existsSync(ignorePath) ? ignorePath : undefined
  const formatted: string[] = []
  for (const file of candidates) {
    if (signal?.aborted) break
    const content = files.get(file)
    if (content === undefined) continue
    const filePath = join(root, file)
    try {
      const info = await prettier.getFileInfo(filePath, {
        resolveConfig: true,
        withNodeModules: false,
        ...(ignore ? { ignorePath: ignore } : {}),
      })
      if (info.ignored || !info.inferredParser || signal?.aborted) continue
      const output = await prettier.format(content, {
        ...config,
        parser: info.inferredParser,
        filepath: filePath,
      })
      if (signal?.aborted) break
      if (output === content || output.length > Math.max(content.length * 1.5, content.length + 2000))
        continue
      files.set(file, output)
      formatted.push(file)
    } catch {
      // A parse error or cancellation leaves this file unchanged.
    }
  }
  return formatted
}
