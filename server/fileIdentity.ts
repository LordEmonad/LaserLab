import { constants } from 'node:fs'
import { open, lstat, realpath, type FileHandle } from 'node:fs/promises'
import { relative } from 'node:path'

// Windows path-based stats may report volume zero on NTFS. Keep full-width
// file IDs and compare a second handle when the path omits the volume ID.
export async function sameFile(file: string, fd: FileHandle) {
  const [pathInfo, opened] = await Promise.all([lstat(file, { bigint: true }), fd.stat({ bigint: true })])
  if (
    !pathInfo.isFile() ||
    !opened.isFile() ||
    pathInfo.nlink > 1n ||
    opened.nlink > 1n ||
    pathInfo.ino !== opened.ino ||
    pathInfo.size !== opened.size ||
    relative(file, await realpath(file))
  )
    return false
  if (pathInfo.dev === opened.dev) return true
  if (process.platform !== 'win32' || pathInfo.dev !== 0n) return false
  const probe = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const other = await probe.stat({ bigint: true })
    return other.dev === opened.dev && other.ino === opened.ino && other.nlink === 1n && other.isFile()
  } finally {
    await probe.close()
  }
}
