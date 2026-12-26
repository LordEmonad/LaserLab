import test from 'node:test'
import assert from 'node:assert/strict'
import { speakNeural, warmNeuralVoice, neuralVoiceAvailable, type NeuralVoice } from '../server/neuralVoice'

test('neural voice accepts only the installed voices and bounded plain text', async () => {
  const abort = new AbortController()
  for (const value of ['', '  ', 'hello\0world', 'x'.repeat(241)]) {
    await assert.rejects(speakNeural(value, 'af_heart', abort.signal), /Invalid neural voice request/)
  }
  await assert.rejects(
    speakNeural('Hello', 'other' as NeuralVoice, abort.signal),
    /Invalid neural voice request/,
  )
  abort.abort()
  await assert.rejects(speakNeural('Hello', 'am_michael', abort.signal), { name: 'AbortError' })
  if (!neuralVoiceAvailable)
    await assert.rejects(speakNeural('Hello', 'bf_emma', new AbortController().signal), /unavailable/)
})

// Explicitly bounded to installations that have already opted into the local
// engine. An ordinary test workspace cannot boot a host's neural runtime.
test('neural voice worker serializes, interrupts and resumes without reusing a clip', async (t) => {
  if (!neuralVoiceAvailable) {
    t.skip('Optional local engine unavailable. Checked disabled behavior in the preceding test.')
    return
  }
  const first = new AbortController(),
    queued = new AbortController()
  warmNeuralVoice()
  warmNeuralVoice()
  const one = speakNeural('This phrase is being discarded.', 'af_heart', first.signal)
  const two = speakNeural('This queued phrase is discarded too.', 'bf_emma', queued.signal)
  await assert.rejects(speakNeural('Queue full.', 'am_michael', queued.signal), /busy/)
  queued.abort()
  await assert.rejects(two, { name: 'AbortError' })
  const next = new AbortController()
  const recovery = speakNeural('Welcome to Laser Lab.', 'af_heart', next.signal)
  first.abort()
  await assert.rejects(one, { name: 'AbortError' })
  warmNeuralVoice()
  const clips = [await recovery]
  for (const voice of ['am_michael', 'bf_emma'] as const)
    clips.push(await speakNeural('Welcome to Laser Lab.', voice, next.signal))
  for (const clip of clips) {
    assert.equal(clip.toString('ascii', 0, 4), 'RIFF')
    assert.equal(clip.toString('ascii', 8, 12), 'WAVE')
    assert.equal(clip.readUInt32LE(4) + 8, clip.length)
    assert.equal(clip.readUInt32LE(24), 24000)
    assert.equal(clip.readUInt16LE(22), 1)
    assert.equal(clip.readUInt16LE(34), 16)
    assert(clip.length > 12000 && clip.subarray(44).some((byte) => byte !== 0))
  }
  assert(!clips[0].equals(clips[1]) && !clips[0].equals(clips[2]) && !clips[1].equals(clips[2]))

  // Once READY has fired, interrupt a running synthesis, not just startup.
  const interrupt = new AbortController()
  const stale = speakNeural('This must never be the next reply.', 'bf_emma', interrupt.signal)
  const fresh = speakNeural('Welcome to Laser Lab.', 'af_heart', next.signal)
  interrupt.abort()
  await assert.rejects(stale, { name: 'AbortError' })
  assert.equal((await fresh).length, clips[0].length)
})
