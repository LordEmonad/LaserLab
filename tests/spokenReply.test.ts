import test from 'node:test'
import assert from 'node:assert/strict'
import { outputInput, phraseInput, speakOnPC } from '../server/spokenReply'

test('spoken replies take a single bounded plain phrase and stop before starting a cancelled request', () => {
  for (const data of [
    { text: '' },
    { text: ' '.repeat(16) },
    { text: 'x'.repeat(241) },
    { text: 'hello', path: 'out.wav' },
    { text: 'ok', voice: 'other' },
    { text: 'a\0b' },
  ]) {
    assert.equal(phraseInput.safeParse(data).success, false)
  }
  assert.deepEqual(phraseInput.parse({ text: '  Good evening.  ' }), { text: 'Good evening.' })
  for (const voice of ['af_heart', 'am_michael', 'bf_emma'])
    assert.equal(outputInput.safeParse({ text: 'Hello', voice }).success, true)
  for (const voice of ['other', '../af_heart', '', null])
    assert.equal(outputInput.safeParse({ text: 'Hello', voice }).success, false)
  assert.equal(outputInput.safeParse({ text: 'Hello', voice: 'af_heart', path: 'file' }).success, false)
  const stop = new AbortController()
  stop.abort()
  assert.throws(() => speakOnPC({ text: 'cancelled' }, stop.signal), { name: 'AbortError' })
})
