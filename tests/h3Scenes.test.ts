import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signatureScene } from '../h3Scenes'
import { localCast } from '../h3Prompt'

const examples = [
  ['on a balloon voyage', 'basket'],
  ['launch a paper glider', 'window'],
  ['visit the observatory', 'comet'],
  ['plant a rooftop garden', 'soil'],
]
for (const [idea, ending] of examples)
  test('Example direction · ' + idea, () => {
    for (const seconds of [5, 10, 15]) {
      const scene = signatureScene('Sol and Pip ' + idea + '.', seconds, false, true, true)
      assert(scene)
      assert.equal(scene.beats.length, seconds === 5 ? 2 : 3)
      assert.equal(scene.beats.at(-1)?.end, 1)
      assert(scene.beats.at(-1)?.action.includes(ending))
      assert(scene.sound && scene.space && scene.look && scene.continuity)
      let t = 0
      for (const beat of scene.beats) {
        assert(beat.end > t && beat.action.length > 0)
        t = beat.end
      }
    }
  })
test('Examples require both named characters and a finite duration', () => {
  const brief = 'Sol and Pip on a balloon voyage.'
  for (const seconds of [Infinity, NaN, 0, -1])
    assert.equal(signatureScene(brief, seconds, false, true, true), undefined)
  assert.equal(signatureScene(brief, 10, false, true, false), undefined)
  assert.equal(signatureScene(brief, 10, false, false, true), undefined)
  assert.equal(signatureScene(brief, 10, true, true, true), undefined)
  assert.equal(signatureScene(brief + ' During a storm.', 10, false, true, true), undefined)
})
test('Character matching respects exclusions and whole words', () => {
  assert.deepEqual(localCast('Sol without Pip'), { sol: true, pip: false })
  assert.deepEqual(localCast('Pip without Sol'), { sol: false, pip: true })
  assert.deepEqual(localCast('A solitary piper'), { sol: false, pip: false })
})
