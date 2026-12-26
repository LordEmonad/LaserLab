import test from 'node:test'
import assert from 'node:assert/strict'
import { mediaIntent } from '../src/imgnIntent'

test('routes direct requests by the requested medium, not words in the subject', () => {
  for (const prompt of [
    'make me an image of a video game',
    'Yo, can u please make me a sick pic of Sol?',
    'draw a cat with a laser',
    'Could you draw me a tiny purple fox?',
    'generate a photorealistic portrait of a sailor',
    'Create a 16:9 image: neon skateboard at night',
    'I’d like a poster for the launch',
  ])
    assert.equal(mediaIntent(prompt, false), 'image', prompt)
  for (const prompt of [
    'make a 5s video of an arcade at dusk',
    'please create a 5-second cinematic video of an image coming to life',
    'hey, make me a short vid of Sol skating',
    'generate a 5 second clip featuring two cats',
    'Could you make a vertical video of the moon?',
  ])
    assert.equal(mediaIntent(prompt, false), 'video', prompt)
})

test('references need a prior image and an explicit request for motion', () => {
  for (const prompt of [
    'animate that',
    'now animate it!',
    'animate this image with a slow zoom',
    'can you turn that into a 5s video?',
    'turn the last image into an animation',
    'make it move',
    'bring that to life',
  ]) {
    assert.equal(mediaIntent(prompt, false), undefined, prompt)
    assert.equal(mediaIntent(prompt, true), 'video', prompt)
  }
  assert.equal(mediaIntent('make me an image of a blue bird', true), 'image')
})

test('slash commands match the leading token only', () => {
  assert.equal(mediaIntent('  /IMAGE\na fox', false), 'image')
  assert.equal(mediaIntent('/video', false), 'video')
  assert.equal(mediaIntent('/video a night drive', true), 'video')
  for (const prompt of ['/images', '/image.png', '/video/test.mp4', 'help with /image', ' /videography'])
    assert.equal(mediaIntent(prompt, true), undefined, prompt)
})

test('preserves normal chat, capability questions, planning, refusals and code work', () => {
  for (const prompt of [
    '',
    'can you generate images?',
    'can you make a video?',
    'How to generate videos',
    'what does “draw a dog” mean?',
    'write a prompt to make a video of the city',
    'make an image prompt for a glowing forest',
    'create a short video storyboard',
    'make a video of our launch, just the script please',
    'don’t make a video of the moon',
    'please do not generate an image',
    'make a video of the ocean but don’t generate it yet',
    'make an image carousel',
    'create a video player',
    'make an image of a planet in CSS',
    'draw a circle in canvas',
    'draw a conclusion from this review',
    'animate that button',
    'animate it on hover',
    'animate this in src/main.tsx',
    'turn that into a video component',
    'make the video longer',
    'how much would it cost to animate this?',
    'what do you think of the image?',
  ])
    assert.equal(mediaIntent(prompt, true), undefined, prompt)
})
