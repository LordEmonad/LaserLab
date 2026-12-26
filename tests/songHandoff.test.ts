import test from 'node:test'
import assert from 'node:assert/strict'
import { musicRoute, recentSong, songFromText, splitSong, musicPrompt } from '../musicBrief'
import { localRoute } from '../localHandoff'
import { studioDefaults } from '../shared'
import { mediaDefaults } from '../src/mediaDefaults'

const example = '[Intro]\nTEST_INTRO\n\n[Verse 1]\nTEST_VERSE\n[Chorus]\nTEST_CHORUS'
const guide = 'Bright synths, 128 BPM'
const block =
  'Review this\n```text\nStyle: ' +
  guide +
  '\n\nTitle: Demo\nArtist: Fixture\n\n' +
  example +
  '\n```\nChoose the model manually.'
const original = { prompt: 'Make an amazing song abotu the app', answer: block, end: 1 }
const next = { prompt: 'make the song', answer: 'Use the picker.', end: 2 }
const follow = {
  prompt: 'this is perfect use this and make it on this computer',
  answer: 'Follow these three steps.',
  end: 3,
}
test('direct music requests, typos, genres and local commands', () => {
  const prefs = { ...studioDefaults, music: true }
  for (const prompt of [
    original.prompt,
    'make an amazing fucking song aobut his app',
    'can you make me a synthwave stadium anthem about the app?',
    'Generate a full length pop track with lyrics',
    'Make an instrumental about rain',
  ]) {
    assert.equal(mediaDefaults(prompt, prefs).local?.kind, 'music', prompt)
    assert.equal(mediaDefaults(prompt, studioDefaults).local, undefined)
  }
  assert.equal(localRoute('make a full song on this computer')?.kind, 'music')
  assert.equal(localRoute('/music punchy bass')?.brief, 'punchy bass')
  for (const prompt of [
    'Make an image of a music box',
    'make a video of a song',
    'make a music video',
    'make a song player',
    'Make a request to the music API',
    'how do I make a song?',
    'write song lyrics',
    'please do not make music',
    'make an album cover for a song',
    'make a song prompt',
    'make a list of songs',
    'create a playlist of music',
    'make a video with music',
  ])
    assert(!musicRoute(prompt, [], true), prompt)
})
test('recover only a contiguous, finished song and preserve its sections', () => {
  const draft = musicPrompt(guide, example)
  assert.equal(songFromText(block), draft)
  assert.equal(recentSong([original, next, follow]), draft)
  assert.equal(musicRoute(next.prompt, [original], true)?.brief, draft)
  assert.equal(localRoute(follow.prompt, [original, next])?.brief, draft)
  assert.equal(musicRoute('make it', [original], true)?.brief, draft)
  assert.equal(
    recentSong([
      {
        ...original,
        prompt:
          'Write an original song for local Music 3. Text draft only. Brief follows.\nA song about code',
        answer: draft,
      },
    ]),
    draft,
  )
  assert.equal(recentSong([original, { ...next, prompt: 'Describe tomorrow’s weather' }]), undefined)
  assert.equal(recentSong([{ ...original, error: 'interrupted' }]), undefined)
  assert.equal(recentSong([{ ...original, end: undefined }]), undefined)
  assert.equal(songFromText(block.replace('```text', '```js')), undefined)
  assert.equal(songFromText(block + '\n' + block), undefined)
  assert.equal(songFromText('Use the buttons below.'), undefined)
  assert.equal(musicRoute('make the song', [], true)?.source, 'missing')
  assert.equal(musicRoute('make it', [], true), undefined)
})
test('caption, markdown and raw section headings keep vocals separate from instrumental direction', () => {
  assert.deepEqual(splitSong('Style: ' + guide + '\r\n' + example), {
    caption: guide,
    lyrics: example,
    marked: false,
  })
  assert.equal(splitSong(guide).lyrics, '')
  assert.equal(splitSong('Caption: ' + guide + '\nLyrics:').marked, true)
  assert.equal(
    songFromText(
      '# Title\n**Genre:** ' + guide + '\n---\n**[Verse 1]**\nTEST_VERSE\n---\nNotes for generation: unused',
    ),
    musicPrompt(guide, '[Verse 1]\nTEST_VERSE'),
  )
})
