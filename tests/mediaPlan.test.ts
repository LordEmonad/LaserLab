import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import type { ChatTurn, Conversation } from '../chat'
import { localRoute } from '../localHandoff'
import { chatMedia, mediaDefaults } from '../src/mediaDefaults'
import { studioDefaults } from '../shared'
import { splitSong } from '../musicBrief'
import {
  creativeHint,
  chatGPTImageRequested,
  imageDirection,
  reviewDestination,
  mediaTarget,
  privateBrief,
  privateDelegation,
  delegationIntentText,
  delegationPrivacyReason,
  assignmentPrivacyReason,
  directBrief,
  mediaReceipt,
  needsReview,
  cloudApprovalId,
  imageApprovalId,
  directorMessage,
} from '../mediaPlan'
import { testWorkspace } from './testWorkspace'

const prefs = {
  ...studioDefaults,
  image: 'local',
  video: 'local',
  seconds: 10,
  music: true,
  montage: true,
} as const
const choose = (s: string, turns: ChatTurn[] = [], model = prefs) =>
  chatMedia(s, model, {
    decision: mediaDefaults(s, model, false, undefined, turns),
    local: localRoute(s, turns),
    manual: false,
    online: true,
    plannerReady: true,
    turns,
  })
test('offline product requirements permit delegation but leave Web and media privacy checks intact', () => {
  const requirement =
    'The application must run locally, work offline after setup, and support Windows and macOS.'
  for (const prompt of [
    requirement,
    'Build an app that works offline after setup.',
    'The game should run locally and work offline after installation.',
    'Review offline sync, offline caching and offline-to-online behavior.',
    'Ask a subagent to run offline sync tests.',
    'Build the UI with no external fonts or libraries and an offline indicator.',
    'The UI must work offline. No external dependencies.',
  ]) {
    assert.equal(privateDelegation(prompt), false, prompt)
    assert.equal(delegationPrivacyReason(prompt), undefined)
    assert.equal(privateBrief(prompt), true, prompt)
    assert.equal(directBrief(prompt), true)
  }
  assert.doesNotMatch(delegationIntentText(requirement), /\bwork offline\b/i)
  for (const [feature, restriction] of [
    ['Use no external fonts.', 'No external requests.'],
    ['The UI should run offline.', 'Work offline.'],
    ['Add an offline indicator.', 'Do not share the prompt.'],
  ]) {
    const mixed = feature + ' ' + restriction
    assert.ok(delegationIntentText(mixed).includes(restriction))
    assert.equal(privateDelegation(mixed), true, mixed)
  }
  const prompt = [
    "We're building Tidepool, an artificial life simulator.",
    requirement,
    'Provide straightforward launch instructions.',
    'Every screenshot should look intentional and beautiful. Avoid generic dashboard aesthetics.',
    'Do not modify unrelated projects, publish anything externally, access credentials or make purchases.',
    'Do not stop at planning, scaffolding, a technical demonstration or the first successful build.',
  ].join('\n')
  assert.equal(privateDelegation(prompt), false)
  assert.equal(creativeHint(prompt), undefined)
  assert.equal(localRoute(prompt), undefined)
  for (const instruction of [
    'Work offline after setup.',
    'Please work offline first.',
    'You must run locally, work offline after setup, and never upload prompts.',
    'Stay offline.',
    'Keep this strictly local.',
    'Do not send my files to Fortytwo.',
    'Do not\nsend the prompt.',
    'No cloud.',
    'Keep it private.',
    'Do not upload my personal-source.txt.',
  ]) {
    for (const mixed of [instruction, prompt + ' ' + instruction, instruction + '\n' + prompt]) {
      assert.equal(privateDelegation(mixed), true, mixed)
      assert.ok(delegationIntentText(mixed).includes(instruction))
      assert.match(delegationPrivacyReason(mixed)!, /Fortytwo/)
      assert.doesNotMatch(delegationPrivacyReason(mixed)!, /personal-source|Tidepool/)
    }
  }
})

test('Swarm accepts specific product behavior while keeping ambiguous assignments private', () => {
  for (const feature of [
    'Build an offline-capable desktop app.',
    'Create an offline desktop simulator.',
    'Add an offline mode toggle to the settings pane.',
    'Use no external CDN scripts, fonts or libraries.',
    'Build the UI (no external fonts or packages).',
    'The simulator must work offline on Windows and macOS.',
    'Build an app that works fully offline.',
    'The UI should run locally and work offline after setup.',
    'The application must work offline.',
    'The UI uses no external fonts.',
  ]) {
    assert.equal(assignmentPrivacyReason(feature), undefined, feature)
    assert.equal(privateDelegation(feature), false, feature)
    assert.equal(privateBrief(feature), true, feature)
    for (const rule of [
      'No external requests.',
      'Never upload files.',
      'Keep this local.',
      'Work offline.',
    ]) {
      for (const mixed of [rule + ' ' + feature, feature + ' ' + rule]) {
        assert.equal(privateDelegation(mixed), true, mixed)
        assert.ok(delegationIntentText(mixed).includes(rule))
        assert.match(assignmentPrivacyReason(mixed)!, /Stop and report/)
      }
    }
  }
})

test('Swarm rejection advice is static and never recommends rewording a privacy directive', () => {
  for (const [restriction, category] of [
    ['No external fonts or network requests.', /External access/],
    ['No external dependencies, calls or services.', /External access/],
    ['Work offline after setup.', /Offline work/],
    ['Keep everything offline.', /Offline work/],
    ['Keep this offline first.', /Offline work/],
    ['Keep the job offline. Add an offline status indicator.', /Offline work/],
    ['Offline mode. Do not share anything.', /privacy/],
    ['Use no external assets. Keep this private.', /privacy/],
    ['Stay local-only.', /privacy/],
    ['Do not send this file.', /privacy/],
  ] as const) {
    const reason = assignmentPrivacyReason(restriction + ' Protected-marker.')
    assert.ok(reason, restriction)
    assert.match(reason, category)
    assert.match(reason, /Stop and report/)
    assert.doesNotMatch(reason, /Protected-marker|product feature|asset requirement/)
  }
  for (const [wording, sample] of [
    ['Offline mode.', /application must work offline/],
    ['No external resources.', /UI uses no external fonts/],
  ] as const) {
    const reason = assignmentPrivacyReason(wording + ' Protected-marker.')
    assert.ok(reason)
    assert.match(reason, sample)
    assert.match(reason, /Stop if .*unclear.*Preserve every restriction/)
    assert.equal(reason, assignmentPrivacyReason(wording + ' Different-marker.'))
    assert.doesNotMatch(reason, /Protected-marker/)
    assert.equal(privateDelegation(wording), true)
  }
})

test('chat models prepare briefs without owning the GPU, provider, or default choices', () => {
  assert.equal(choose('Make the poster for it. No text.').target?.kind, 'image')
  assert.equal(
    choose('Make another image, same ferry, closer to the water, keep the amber light.').target?.kind,
    'image',
  )
  const motion = choose(
    'Make a 5-second video of that scene. One continuous shot, just water and engine sounds.',
  ).target
  assert.deepEqual(motion, {
    kind: 'video',
    via: 'local',
    seconds: 5,
    count: 1,
    montage: false,
    consistency: true,
  })
  assert.equal(choose('Make a video of a ferry with a montage').target?.seconds, 10)
  assert.equal(choose('make a fucking top tier edm and use minimax music 3 locally').target?.kind, 'music')
  assert.equal(choose('Make an original instrumental for this ferry at night.').target?.kind, 'music')
  for (const raw of [
    'Make this image move',
    'Make it move',
    'Bring that photo to life',
    'Turn this picture into a video',
  ]) {
    assert.equal(mediaDefaults(raw, prefs, true).needsReference, true, raw)
    assert.equal(choose(raw).target?.kind, 'video', raw)
  }
  assert.equal(choose('Make 10 images of a ferry').target?.count, 10)
  assert.equal(choose('Use imgnAI to make a 5-second video of waves').target?.via, 'imgn')
  assert.equal(
    chatMedia('Make a track of ocean music', studioDefaults, {
      manual: false,
      online: false,
      decision: {},
      plannerReady: true,
    }).target,
    undefined,
  )
  const ask = chatMedia(
    'Make the poster for it.',
    { ...prefs, image: 'ask' },
    { manual: false, online: true, decision: {}, plannerReady: true },
  )
  assert.equal(ask.ask, 'image')
  assert.equal(ask.target?.via, 'ask')
})
test('ChatGPT image requests choose one hosted review without changing local or private routes', () => {
  const exact = 'maek me a sad cat with chat gpt . ap icture'
  assert.doesNotMatch(imageDirection(exact), /gpt/i)
  assert.equal(imageDirection('Draw a cat with ChatGPT.'), 'Draw a cat.')
  assert.equal(imageDirection('Draw a cat with a ChatGPT logo.'), 'Draw a cat with a ChatGPT logo.')
  assert.equal(imageDirection('Create a poster with GPT-6.3-astra'), 'Create a poster')
  const propose = (raw: string, preferred = false) =>
    chatMedia(raw, prefs, {
      decision: mediaDefaults(raw, prefs),
      local: localRoute(raw, []),
      manual: false,
      online: true,
      plannerReady: true,
      codexImages: chatGPTImageRequested(raw, preferred),
    })
  for (const raw of [
    exact,
    'Generate a photo of a tugboat using GPT',
    'Draw an image of a cat with ChatGPT',
  ]) {
    assert.equal(propose(raw).target?.via, 'codex', raw)
    assert.equal(propose(raw).target?.kind, 'image', raw)
    assert.equal(propose(raw).ask, undefined)
    assert.equal(propose(raw).route, undefined)
  }
  assert.equal(propose('Create a poster of a tugboat').target?.via, 'local')
  assert.equal(propose('Create a poster of a tugboat', true).target?.via, 'codex')
  for (const raw of [
    'Generate a picture with ChatGPT and keep it private',
    'Make an image locally',
    'Make a local H3 image',
    'Use imgnAI to make an image',
    'Draw a cat without GPT',
    'Make a photo but do not use ChatGPT',
    'Make a poster offline',
    'Create an image carousel with GPT',
    'Make a video with GPT',
    'Make a song using GPT',
    'Make 5 images of tugboats',
    '/local image kitten',
  ])
    assert.notEqual(propose(raw, true).target?.via, 'codex', raw)
})
test('direct and private requests stay off the planning path, and negatives stay text', () => {
  for (const s of [
    'Make an image offline',
    'Make an image locally, no cloud',
    'Make a poster and keep it on this device only',
    '/local image moon',
    '/music waves',
    'Make an image using this prompt verbatim',
  ]) {
    assert.equal(directBrief(s), true, s)
    assert.equal(choose(s).target, undefined, s)
  }
  for (const s of [
    'Fix the music player.',
    'Write an image prompt only.',
    'Do not generate yet.',
    "Don't make a poster.",
    'How do I trim a video?',
    'Make an image carousel',
    'Create a private TypeScript method called initialize',
    '"Make an image of this"',
    'Write a verse and chorus for Night Ferry.',
  ]) {
    assert.equal(creativeHint(s), undefined, s)
    assert.equal(choose(s).target, undefined, s)
  }
})
const turn = (prompt: string, answer = ''): ChatTurn => ({
  id: randomUUID(),
  prompt,
  answer,
  web: false,
  model: 'fortytwo/laser-blue',
  effort: 'medium',
  actions: [],
  attachments: [],
  sources: [],
  omitted: 0,
  start: 1,
  end: 2,
  status: 'Complete',
  usage: { cost: 0, hold: 0, calls: 1, input: 0, output: 0, cached: 0, searches: 0 },
})
const conversation = (...turns: ChatTurn[]): Conversation => ({
  id: randomUUID(),
  title: 'Test',
  updated: 1,
  turns,
})
const brief =
  'Overhead view of a small ferry, a reflected amber stripe, dark water and high fog fading into pale gray.'
test('validated output, exact lyric handoff, input and status isolation', async (t) => {
  process.env.LASERLAB_TEST = '1'
  const store = await import('../server/store')
  testWorkspace(store.data)
  t.after(() => store.close())
  const { acceptBrief, prepareTool, targetSchema } = await import('../server/mediaDirector')
  const priorCard = turn('hi make me an image of a cat with gpt')
  priorCard.model = 'codex/chatgpt'
  priorCard.mediaPlan = { ...mediaTarget('image', 'local', priorCard.prompt, prefs), brief }
  assert.equal(reviewDestination(priorCard, true), 'codex')
  assert.equal(reviewDestination(priorCard, false), 'local')
  assert.equal(priorCard.mediaPlan.via, 'local')
  assert.equal(reviewDestination({ ...priorCard, prompt: 'Make a local picture of a cat' }, true), 'local')
  const gpt = turn('Draw me a cat with chat gpt')
  gpt.model = 'codex/chatgpt'
  acceptBrief(conversation(gpt), JSON.stringify({ kind: 'image', brief }))
  assert.equal(gpt.mediaPlan?.via, 'codex')
  const imageTarget = mediaTarget('image', 'codex', gpt.prompt, prefs)
  assert.ok(targetSchema.safeParse(imageTarget).success)
  for (const bad of [{ kind: 'music' }, { kind: 'video', seconds: 5 }, { count: 2 }, { montage: true }])
    assert.ok(!targetSchema.safeParse({ ...imageTarget, ...bad }).success)
  const prior = turn(
    'Write a verse and chorus for the ferry',
    '**Night Ferry**\n\n**[Verse]**\nThis is the first line\n\n**[Chorus]**\nKeep that light',
  )
  const music = turn('Perfect, use this and make the song on this computer.')
  music.mediaTarget = mediaTarget('music', 'local', music.prompt, prefs)
  const caption =
    'Intimate ballad at 80 BPM. A felt piano opens, strings swell around the refrain and the final chord fades to silence.'
  acceptBrief(conversation(prior, music), JSON.stringify({ kind: 'music', brief: caption, lyrics: 'wrong' }))
  assert.deepEqual(splitSong(music.answer), {
    caption,
    lyrics: '[Verse]\nThis is the first line\n\n[Chorus]\nKeep that light',
    marked: true,
  })
  const inst = turn('Make an original instrumental for this ferry at night.')
  inst.mediaTarget = music.mediaTarget
  acceptBrief(
    conversation(inst),
    JSON.stringify({ kind: 'music', brief: caption, lyrics: 'Spurious vocals' }),
  )
  assert.equal(splitSong(inst.answer).lyrics, '')
  const img = turn('Make an image of a ferry.')
  img.mediaTarget = mediaTarget('image', 'local', img.prompt, prefs)
  assert.equal(prepareTool(img.mediaTarget).function.name, 'prepare_media')
  assert.ok(!targetSchema.safeParse({ ...img.mediaTarget, count: 13 }).success)
  for (const args of [
    { kind: 'image', brief: img.prompt },
    { kind: 'video', brief },
    { kind: 'image', brief, provider: 'imgn' },
    { kind: 'image', brief: brief + ' C:\\hidden\\avatar.png' },
    { kind: 'image', brief: brief + ' https://example.test/' },
    { kind: 'image', brief, workflow: {} },
    { kind: 'image', brief, lyrics: 'bad' },
  ]) {
    assert.throws(() => acceptBrief(conversation(img), JSON.stringify(args)), /No media was submitted/)
  }
  acceptBrief(conversation(img), JSON.stringify({ kind: 'image', brief }))
  assert.equal(img.answer, brief)
  const unrelated = {
    kind: 'image' as const,
    status: 'failed' as const,
    id: randomUUID(),
    prompt: 'never share this',
  }
  const linked = { ...unrelated, id: img.id, status: 'complete' as const }
  assert.equal(needsReview(img, [img], [unrelated]), true)
  assert.equal(needsReview(img, [img], [linked]), false)
  assert.match(mediaReceipt(img, [img], [unrelated, linked]), /image render status: complete/)
  assert.doesNotMatch(mediaReceipt(img, [img], [unrelated, linked]), /failed|never share|[0-9a-f]{8}-/)
  const paid = turn('separate prompt')
  paid.id = cloudApprovalId(img.id)
  paid.imgn = { kind: 'image', name: 'test', job: paid.id, urls: ['https://example.test/private'] }
  assert.equal(needsReview(img, [img, paid], []), false)
  assert.doesNotMatch(mediaReceipt(img, [img, paid], []), /private|separate prompt/)
  const batch = turn('Make five images of harbor fog.')
  batch.mediaTarget = mediaTarget('image', 'local', batch.prompt, prefs, 5)
  const images = Array.from({ length: 5 }, (_, i) => ({ title: 'Take ' + i, prompt: brief + ' View ' + i }))
  assert.throws(() =>
    acceptBrief(conversation(batch), JSON.stringify({ kind: 'image', images: images.slice(1) })),
  )
  assert.throws(() =>
    acceptBrief(conversation(batch), JSON.stringify({ kind: 'image', images: Array(5).fill(images[0]) })),
  )
  acceptBrief(conversation(batch), JSON.stringify({ kind: 'image', images }))
  assert.equal(
    needsReview(
      batch,
      [batch],
      images.map((_, i) => ({ id: imageApprovalId(batch.id, i) })),
    ),
    false,
  )
  assert.equal(creativeHint('Make it closer', [batch]), 'image')
  const { prepareChat, recordChat } = await import('../server/imgnChat')
  const direction = { request: img.prompt, target: img.mediaTarget }
  const task = {
    id: randomUUID(),
    kind: 'text' as const,
    paid: true as const,
    model: 'test',
    prompt: directorMessage(img.prompt, img.mediaTarget),
  }
  assert.throws(() => prepareChat({ ...task, prompt: 'changed' }, { direction }, 'Chat'))
  const c = prepareChat(task, { direction }, 'Chat')
  store.writeChat(c)
  recordChat({ ...task, chatId: c.id, status: 'complete', text: JSON.stringify({ kind: 'image', brief }) })
  const saved = store.readChat(c.id)!.turns[0]
  assert.equal(saved.prompt, img.prompt)
  assert.equal(saved.mediaPlan?.brief, brief)
  assert.equal(saved.model, 'imgnai/test')
})
