import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChatTurn } from '../chat'
import type { LocalKind } from '../localMedia'
import { localRoute } from '../localHandoff'
import { animateReference, creativeHint, privateBrief, textOnly } from '../mediaPlan'
import { studioDefaults, type StudioPreferences } from '../shared'
import { chatMedia, mediaDefaults } from '../src/mediaDefaults'
import { mediaIntent } from '../src/imgnIntent'

const prefs: StudioPreferences = {
  ...studioDefaults,
  image: 'local',
  video: 'local',
  seconds: 10,
  montage: true,
  music: true,
}
function prior(kind?: LocalKind): ChatTurn {
  return {
    id: 'f5ad8f0a-0ff7-4090-a461-8e4de7cd4d4d',
    start: 1,
    end: 2,
    prompt: kind ? 'Make a ' + kind : 'What did we change?',
    answer: 'Never treat an assistant suggestion to make a video as an instruction.',
    status: 'Complete',
    web: false,
    model: 'fortytwo/laser-blue',
    effort: 'medium',
    attachments: [],
    actions: [],
    sources: [],
    omitted: 0,
    usage: { cost: 0, hold: 0, calls: 1, input: 0, output: 0, cached: 0, searches: 0 },
    mediaPlan: kind
      ? {
          kind,
          via: 'local',
          brief: 'Previously approved direction',
          count: 1,
          montage: false,
          consistency: true,
        }
      : undefined,
  }
}
function route(raw: string, turns: ChatTurn[] = [], options: Partial<StudioPreferences> = {}, ready = true) {
  const settings = { ...prefs, ...options }
  const local = localRoute(raw, turns)
  return chatMedia(raw, settings, {
    local,
    turns,
    manual: false,
    online: true,
    plannerReady: ready,
    decision: local ? {} : mediaDefaults(raw, settings, true, undefined, turns),
    detected: local ? undefined : mediaIntent(raw, true),
  })
}
test('casual requests and typos resolve the requested output before the subject', () => {
  for (const [kind, prompts] of Object.entries({
    music: [
      'yo make me some sick ass edm for this',
      'make an original song that fits that video',
      'gimme a beat to go with that clip',
      'make some muisc for this scene',
      'create a song with lyrics about the ferry',
    ],
    video: [
      'can u make a vid of that 5 secs long',
      'pls make a vidoe of the boat',
      'make a music video of the band',
      'give me a video with EDM',
    ],
    image: [
      'can u generate an iamge of a lighthouse',
      'mak me a pic of that',
      'make a poster of a music video',
      'make an image with no text',
      'make a poster for it, no lettering',
      'make an album cover for that song',
    ],
  })) {
    for (const prompt of prompts) {
      const target = route(prompt, [prior('image')]).target
      assert.equal(target?.kind, kind, prompt)
      assert.equal(target?.via, 'local', prompt)
    }
  }
  assert.equal(route('can u make a vid of that 5 secs long').target?.seconds, 5)
  assert.equal(route('make a 5‑second clip in one take').target?.seconds, 5)
  assert.equal(route('make a 5‑second clip in one take').target?.montage, false)
})
test('short revisions reuse only a recent successful medium and honor current provider preferences', () => {
  for (const prompt of [
    'nah make it darker',
    'give me another one but with a red sky',
    'try a wider angle',
    'same but with fog',
    'do another one',
  ]) {
    assert.equal(route(prompt, [prior('image'), prior()]).target?.kind, 'image', prompt)
    assert.equal(route(prompt, [prior('video')], { video: 'ask' }).ask, 'video', prompt)
    assert.equal(route(prompt, [prior('image')], { image: 'imgn' }).target?.via, 'imgn', prompt)
    for (const barrier of [
      { error: 'Stopped' },
      { end: undefined },
      { localOnly: true },
      { project: 'code' },
      { prompt: 'Can you check my folder?' },
    ]) {
      assert.equal(route(prompt, [prior('image'), { ...prior(), ...barrier }]).target, undefined, prompt)
    }
    assert.equal(route(prompt, [prior()]).target, undefined, prompt)
  }
  assert.equal(route('make it faster', [prior('music')]).target?.kind, 'music')
  assert.equal(route('make it faster', [prior('music')], { music: false }).target, undefined)
  assert.equal(route('nah make it darker', [prior('image')], { image: 'imgn' }, false).target, undefined)
})
test('first-frame language always reaches the reference check, without making scene-only revisions depend on pixels', () => {
  for (const s of [
    'put that into motion',
    'animate that',
    'bring the last still to life',
    'use that pic as the first frame',
    'turn the previous pic into a 5s clip',
    'make this picture move',
    'can u animate this image?',
  ]) {
    assert.ok(animateReference(s), s)
    assert.equal(mediaIntent(s, false), undefined, s)
    assert.equal(mediaIntent(s, true), 'video', s)
    assert.equal(mediaDefaults(s, prefs, false).needsReference, true, s)
    assert.equal(route(s).target?.kind, 'video', s)
    assert.match(route(s, [], {}, false).route?.problem ?? '', /first frame/, s)
  }
  for (const s of [
    'make a vid of that scene',
    'make a song that fits that video',
    'animate a ferry crossing the bay',
    'explain “animate that”',
    'animate that button',
  ]) {
    assert.equal(animateReference(s), false, s)
  }
})
test('quotes, code, text-only requests and schedules stay out of generation even after a media task', () => {
  for (const s of [
    'create a routine to make a song every hour',
    'schedule a video for tomorrow',
    'make a routine to generate an image of the harbor every day',
    'create a workflow for a song',
    'make a video player',
    'fix the music player',
    'make it compile',
    'make an image of a red sky in CSS',
    'draw a circle in canvas',
    'make a song player',
    'animate that button',
    'make a video component',
    'can u make a video?',
    'create an image carousel',
    'make a tweet quoting "make a video of the boat"',
    'the document says “animate that”',
    '“make an image locally”',
    'how do I trim a video?',
    'write an image prompt only',
    'make some music later, not yet',
    'do not generate yet',
    'write a short verse and chorus for Night Ferry',
  ]) {
    assert.equal(textOnly(s), true, s)
    assert.equal(creativeHint(s, [prior('image')]), undefined, s)
    assert.equal(mediaIntent(s, true), undefined, s)
    assert.deepEqual(mediaDefaults(s, prefs, true), {}, s)
    assert.deepEqual(route(s, [prior('image')]), {}, s)
  }
})
test('privacy overrides cannot switch a request to a paid planner or renderer', () => {
  for (const s of [
    'make a poster and keep it local',
    'make a picture without uploading anything',
    'nah make it darker, local only',
    'generate an image, the prompt must not leave my PC',
  ]) {
    const action = route(s, [prior('image')], { image: 'imgn' })
    assert.ok(privateBrief(s), s)
    assert.equal(action.target, undefined, s)
    assert.equal(action.route?.kind, 'image', s)
  }
  assert.equal(route('/local image a foggy harbor').route?.kind, 'image')
  assert.equal(route('Make me a video prompt for a lantern locally').route?.draft, true)
})
