import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import test from 'node:test'
import { PNG } from 'pngjs'
import type { LocalJob } from '../localMedia'
import { inspectionQueue, reviewMeasurements } from '../server/mediaInspection'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'

const visual = { width: 576, height: 1024, frames: 10, brightness: 85, contrast: 35, blank: 0 }
const sound = { rate: 44100, channels: 2, rms: -18, peak: -2, quietSeconds: 0 }
const music = {
  kind: 'music',
  prompt: 'Caption: 30 seconds of airy piano.\nLyrics:\n10 seconds only',
} as const
const video = { kind: 'video', prompt: 'A 9:16 shot with foley', seconds: 5 } as const

test('measurement review checks explicit details and tolerates normal rounding and fades', () => {
  const report = reviewMeasurements(video, {
    format: 'MP4',
    seconds: 4.97,
    visual: { ...visual, blank: 1 },
    sound,
  })
  assert.deepEqual(report.issues, [])
  assert.deepEqual(report.matches, ['9:16 framing', '5 s duration', 'Audible soundtrack'])
  const wrong = reviewMeasurements(video, { format: 'MP4', seconds: 3, visual: { ...visual, width: 1024 } })
  assert.equal(wrong.issues.length, 3)
  assert(wrong.issues.some((i) => i.revision.includes('9:16')))
  assert(wrong.issues.some((i) => i.revision.includes('5 seconds')))
  assert(wrong.issues.some((i) => i.note.includes('no audio')))
  assert.equal(
    reviewMeasurements({ ...video, prompt: 'Silent video' }, { format: 'MP4', seconds: 5, visual }).issues
      .length,
    0,
  )
  assert.equal(
    reviewMeasurements({ ...video, prompt: 'Silent video' }, { format: 'MP4', seconds: 5, visual, sound })
      .issues.length,
    1,
  )
})
test('contrast, exposure, uniform frames and explicit pixel dimensions are distinguished', () => {
  const check = (changes: Partial<typeof visual>) =>
    reviewMeasurements(
      { kind: 'image', prompt: 'Poster at 576 × 1024' },
      { format: 'PNG', visual: { ...visual, ...changes } },
    )
  assert.deepEqual(check({}).matches, ['Requested dimensions'])
  assert.match(check({ brightness: 8 }).issues[0].note, /dark/)
  assert.match(check({ brightness: 251 }).issues[0].note, /bright/)
  assert.match(check({ contrast: 5 }).issues[0].revision, /contrast/)
  assert.match(check({ blank: 10 }).issues[0].note, /blank/)
  assert.match(check({ width: 600 }).issues[0].note, /576 × 1024/)
})
test('the audio review ignores lyric timings and distinguishes silence, quiet mixes and headroom', () => {
  const check = (changes: Partial<typeof sound>, seconds = 30) =>
    reviewMeasurements(music, { format: 'FLAC', seconds, sound: { ...sound, ...changes } })
  assert.deepEqual(check({}).issues, [])
  assert.match(check({}, 10).issues[0].note, /30 s/)
  assert.match(check({ peak: -80, rms: -90 }).issues[0].note, /silent/)
  assert.match(check({ rms: -40 }).issues[0].note, /quiet/)
  assert.match(check({ rms: -5, peak: 0 }).issues[0].note, /headroom/)
  assert.match(check({ quietSeconds: 16 }).issues[0].note, /silence/)
})

test('local decoding reads completed jobs only and drops cached reports after deletion', async (t) => {
  const store = await import('../server/store')
  const folder = testWorkspace(store.data)
  t.after(async () => {
    store.close()
    await rm(testWorkspace(folder), { recursive: true, force: true })
  })
  const { createLocalMediaService } = await import('../server/localMedia')
  const unused = async () => {
    throw Error('Unexpected generation')
  }
  const queue = createLocalMediaService(store.db, {
    runMusic: unused,
    runH3: unused,
    h3Status: () => ({ image: false, video: false }),
    musicStatus: () => ({ music: false }),
  })
  const put = (kind: LocalJob['kind'], bytes: Buffer, status: LocalJob['status'] = 'complete') => {
    const id = randomUUID(),
      url = '/api/local-media/download/' + id
    const job: LocalJob = {
      id,
      kind,
      prompt: 'private fixture body',
      created: 1,
      updated: 1,
      status,
      progress: 'Ready',
      result: {
        id,
        url,
        kind,
        download: url + '?download=1',
        mime: kind === 'image' ? 'image/png' : 'video/mp4',
        bytes: bytes.length,
      },
    }
    store.db.prepare('INSERT INTO local_media_jobs VALUES(?,?,?)').run(id, status, JSON.stringify(job))
    store.db.prepare('INSERT INTO local_media_chunks VALUES(?,?,?)').run(id, 0, bytes)
    return job
  }
  await assert.rejects(queue.inspect(randomUUID()), /no longer/)
  await assert.rejects(queue.inspect(put('image', Buffer.alloc(0), 'running').id), /not ready/)
  const source = PNG.sync.write(new PNG({ width: 80, height: 100 }))
  const image = put('image', source)
  const checks = inspectionQueue(folder)
  if (!checks.supported) {
    assert.match(JSON.stringify(await queue.inspect(image.id)), /FFmpeg/)
    t.diagnostic('Decoder not installed. Verified optional setup guidance.')
    return
  }
  let reads = 0
  const read = () => {
    reads++
    return source
  }
  const a = checks.get(image, read)
  assert.equal(checks.get(image, read), a)
  await a
  assert.equal(reads, 1)
  const first = await queue.inspect(image.id)
  assert('visual' in first)
  assert.equal(first.visual?.width, 80)
  assert.equal(first.visual?.blank, 1)
  assert.match(first.issues[0].note, /blank/)
  assert(!JSON.stringify(first).includes('private fixture body'))
  queue.remove(image.id)
  await assert.rejects(queue.inspect(image.id), /no longer/)
  const clip = put('video', await readFile('tests/fixtures/inline-player.mp4'))
  const report = await queue.inspect(clip.id)
  assert('visual' in report)
  assert.equal(report.format, 'MP4')
  assert.equal(report.seconds, 1.5)
  assert.equal(report.visual?.height, 80)
  assert.equal(report.sound, undefined)
  const bad = put('image', Buffer.from('invalid'))
  assert.match(JSON.stringify(await queue.inspect(bad.id)), /Could not decode/)
  assert(!(await readdir(folder)).some((item) => item.startsWith('media-check-')))
  assert.deepEqual(store.spending(), { spent: 0, reserved: 0 })
})
