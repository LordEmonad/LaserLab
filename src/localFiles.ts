import type { LocalJob } from '../localMedia'
import { Zip, ZipPassThrough } from 'fflate'

// Trust only the authenticated download path for the job being viewed.
export function file(job: LocalJob) {
  const r = job.result
  const path = '/api/local-media/download/' + job.id
  if (
    job.status === 'complete' &&
    r &&
    r.id === job.id &&
    r.kind === job.kind &&
    /^[\w-]+$/.test(job.id) &&
    r.url === path &&
    r.download === path + '?download=1'
  )
    return r
}

export const archiveLimit = 96 * 1024 * 1024
export async function saveArchive(jobs: LocalJob[], signal: AbortSignal, progress: (done: number) => void) {
  const entries = jobs.map(file)
  if (!entries.length || entries.some((x) => !x)) throw Error('Choose finished items to download.')
  if (entries.reduce((n, x) => n + (x?.bytes || 0), 0) > archiveLimit)
    throw Error('Select up to 96 MB at a time.')
  // Files are already compressed. Stream each original through a store-only ZIP
  // so a phone never has to inflate an entire selection or join large arrays.
  const chunks: Blob[] = []
  let finished = false
  const zip = new Zip((error, data, last) => {
    if (error) throw error
    chunks.push(new Blob([new Uint8Array(data)]))
    finished = last
  })
  const ordered = [...jobs].sort((a, b) => a.created - b.created)
  for (const [i, job] of ordered.entries()) {
    const f = file(job)!
    signal.throwIfAborted()
    const response = await fetch(f.url, { signal, mode: 'same-origin', redirect: 'error' })
    if (!response.ok || !response.body || response.headers.get('content-type')?.split(';')[0] !== f.mime)
      throw Error('Couldn’t load one of the originals. Refresh the library and try again.')
    const ext = { image: 'png', video: 'mp4', music: 'flac' }[f.kind]
    const part = new ZipPassThrough(
      String(i + 1).padStart(2, '0') + '-' + job.kind + '-' + job.id.slice(0, 8) + '.' + ext,
    )
    zip.add(part)
    const reader = response.body.getReader()
    let bytes = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.length
      if (bytes > f.bytes) {
        await reader.cancel()
        throw Error('File size changed. Try again.')
      }
      part.push(value)
    }
    if (bytes !== f.bytes) throw Error('Incomplete download. Check your connection and try again.')
    part.push(new Uint8Array(), true)
    progress(i + 1)
  }
  zip.end()
  signal.throwIfAborted()
  if (!finished) throw Error('Couldn’t finish preparing the ZIP.')
  const href = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }))
  const link = document.createElement('a')
  link.href = href
  link.download = 'LaserLab-' + jobs.length + '-originals.zip'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 60000)
}
