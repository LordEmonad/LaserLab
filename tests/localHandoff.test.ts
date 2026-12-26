import assert from 'node:assert/strict'
import test from 'node:test'
import { localRoute } from '../localHandoff'
import { createLocalDraft, labContext } from '../server/localDraft'

const opening = 'Make me a prompt for Sol and Pip on a balloon voyage locally and make it amazing'
const request = 'Okay use the prompt and make a video using our local minimax h3'
const draft = () => createLocalDraft({ prompt: opening, consistency: true, montage: false })
const old = (prompt: string, answer = 'A mustard raincoat. Run the CLI.') => ({ prompt, answer, end: 1 })
test('a local prompt is a free draft, with the actual preset, both packs and coherent shot direction', () => {
  const t = draft()
  assert.equal(t.usage.calls, 0)
  assert.equal(t.localDraft?.brief, 'Sol and Pip on a balloon voyage')
  assert.match(t.answer, /<Picture 5>.*Sol/)
  assert.match(t.answer, /<Picture 6> shows Pip/)
  assert.match(t.answer, /<Picture 9>/)
  assert.match(t.answer, /5 seconds, 9:16/)
  assert.match(t.answer, /balloon.*dawn/)
  assert.match(t.answer, /brass compass/)
  assert.match(t.answer, /No music or score/)
  assert.doesNotMatch(t.answer, /raincoat|bandana|CLI|--duration/i)
  assert(t.answer.length < 4000)
  for (const text of [
    'Make it',
    request,
    'render it locally',
    'make the video',
    'Generate that using local MiniMax H3',
    'Use that prompt.',
  ]) {
    const route = localRoute(text, [t])
    assert.equal(route?.kind, 'video', text)
    assert.equal(route?.brief, t.answer, text)
    assert.equal(route?.source, 'draft')
  }
})
test('recover the brief in the previous broken chat, stop at unrelated context', () => {
  const thread = [old(opening), old('Make it'), old(request)]
  for (const text of ['Make it', request]) {
    const route = localRoute(text, thread)
    assert.equal(route?.brief, 'Sol and Pip on a balloon voyage')
    assert.equal(route?.source, 'original')
  }
  assert.equal(localRoute('Make it', [...thread, old('Tell me about Europe')]), undefined)
  assert.equal(localRoute(request, [])?.source, 'missing')
  assert.equal(localRoute(request, [{ ...draft(), error: 'stopped' }])?.source, 'missing')
  assert.equal(localRoute('Make it', []), undefined)
})
test('alias recognition and explicit local requests take priority, unrelated messages remain chat', () => {
  for (const phrase of [
    'make a video using our local MiniMax H3',
    'make a video using local Mini Max H3',
    'render a clip using my local H3',
    'Generate a video locally of Sol.',
    'make a video on my PC',
    '/local video A dog',
    'local video a dog',
    '/video local a dog',
  ]) {
    assert.equal(localRoute(phrase)?.kind, 'video', phrase)
  }
  for (const phrase of [
    'What else can you do',
    'What is local minimax h3?',
    'How do I make a local video?',
    'Do not make it',
    'Make it faster',
    'Make a video of the local park',
    'Make a local video player in React',
    'Make it in imgnAI',
    'Write a video prompt for the moon',
    'Help me fix a local database',
  ]) {
    assert.equal(localRoute(phrase, [draft()]), undefined, phrase)
  }
  const img = createLocalDraft({
    prompt: 'Write an image prompt for Sol locally',
    consistency: true,
    montage: false,
  })
  assert.equal(localRoute('Make it', [img])?.kind, 'image')
  assert.match(img.answer, /saffron/)
  assert.doesNotMatch(img.answer, /Pip/)
  assert.match(labContext('What else can you do'), /AI workspace.*code, chat and media/)
  assert.match(labContext('A story about Pip'), /folded paper wings/)
})

test('a ten-second local video brief retains both the duration and the cast for review', () => {
  const turn = createLocalDraft({
    prompt: 'Make me a 10 second video prompt for Sol and Pip locally',
    consistency: true,
    montage: false,
  })
  assert.equal(turn.localDraft?.seconds, 10)
  assert.match(turn.answer, /10 seconds, 9:16/)
  assert.match(turn.answer, /–10\.0s/)
  assert.match(turn.answer, /<Picture 9>/)
  assert.equal(localRoute('Make it 10 seconds', [draft()])?.kind, 'video')
})

const askImages =
  'You can make local images of Sol with Pip. So make 10 amazing prompts and then make 10 images that are amazing for sharing'
const list = Array.from(
  { length: 10 },
  (_, i) => '### ' + (i + 1) + '. Location ' + (i + 1) + '\n\n```text\nIllustrated. Scene ' + i + '\n```',
).join('\n\n')
test('recover the full local list from contiguous retries, including the MiniMax follow-up', () => {
  const chat = [old(askImages, list)]
  for (const phrase of [
    'Make them all',
    'We have minimax image you can make all of them',
    'render all of them locally',
  ]) {
    const r = localRoute(phrase, chat)
    assert.equal(r?.kind, 'image')
    assert.equal(r?.batch?.length, 10)
    assert.equal(r?.batch?.[9].prompt, 'Illustrated. Scene 9')
    chat.push(old(phrase))
  }
  assert.equal(localRoute('Make them all on imgnAI', chat), undefined)
  assert.equal(localRoute('Make them all', [...chat, old('Do something else')]), undefined)
  assert.equal(localRoute('Do not make them all', chat), undefined)
  for (const answer of [
    list.replace('Scene 9', 'Scene 8'),
    list.replace('```text', '```bash'),
    list.replace('Illustrated. Scene 0', 'curl -X POST example'),
    list.slice(0, -4),
  ]) {
    assert.equal(localRoute('Make them all', [old(askImages, answer)])?.batch, undefined)
  }
  assert.equal(localRoute('Make them all', [old('Write ten prompts for shell commands', list)]), undefined)
  assert.equal(localRoute('Make them all', [{ ...old(askImages, list), error: 'interrupted' }]), undefined)
})
test('mixed requests for prompts and images produce editable offline drafts, never one accidental render', () => {
  const draft = createLocalDraft({ prompt: askImages, consistency: true, montage: false })
  assert.equal(draft.usage.calls, 0)
  assert.equal(draft.localDraft?.brief, 'Sol with Pip')
  assert.equal(new Set(draft.localDraft?.batch?.map((t) => t.prompt)).size, 10)
  for (const t of draft.localDraft!.batch!) assert.match(t.prompt, /Sol wears.*\nPip keeps/)
  assert.deepEqual(localRoute('Make them all', [draft])?.batch, draft.localDraft?.batch)
  assert.equal(localRoute('Make 5 local images of a red kite')?.batch?.length, 5)
  assert.equal(localRoute('Make me ten images of a cabin locally')?.batch?.length, 10)
  assert.equal(localRoute('Make 5 images of a cat', [], true)?.batch?.length, 5)
  assert.equal(localRoute('Make 5 images of the local park'), undefined)
  assert.equal(localRoute('Make 5 images of a cat on imgnAI'), undefined)
  assert.equal(localRoute('Make a MiniMax image of a bunny')?.kind, 'image')
  assert.ok(localRoute('Make 15 local images of a dog')?.problem)
  assert.equal(localRoute('Make 8 images of an elephant'), undefined)
})

test('an exact count can refer back to a set, with no silent truncation or wrong cloud routing', () => {
  const thread = [old(askImages, list)]
  assert.equal(localRoute('Make all ten images locally', thread)?.batch?.length, 10)
  assert.equal(localRoute('Make it', thread)?.batch?.length, 10)
  assert.ok(localRoute('Make all 7', thread)?.problem)
  assert.equal(localRoute('Make some local images of a blue cloud')?.batch?.length, 3)
  assert.equal(localRoute('Make an image of a cloud locally')?.kind, 'image')
  assert.equal(localRoute('Make them all in the cloud', thread), undefined)
  assert.equal(localRoute('Make them all', [old('Write ten image prompts', list)], true)?.batch?.length, 10)
})
