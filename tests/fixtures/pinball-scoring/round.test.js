import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startGame, nextBall, hit } from './round.js'

const first = () => hit(startGame(), 0, 100)

test('opening hit', () => assert.equal(first().total, 100))
test('rapid hit', () => assert.equal(hit(first(), 20, 50).total, 200))
test('last live tick', () => assert.equal(hit(first(), 999, 25).total, 150))
test('timer at zero', () => assert.equal(hit(first(), 1000, 25).total, 125))
test('late hit', () => assert.equal(hit(first(), 1001, 25).total, 125))
test('the window moves with the newest hit', () => {
  const second = hit(first(), 950, 10)
  assert.equal(hit(second, 1950, 30).multiplier, 1)
})
test('multiplier ceiling', () => {
  let state = startGame()
  for (let i = 0; i < 8; i++) state = hit(state, i * 100, 10)
  assert.equal(state.total, 300)
})
test('fixed prize on first shot', () => assert.equal(hit(startGame(), 2, 20, 300).total, 320))
test('fixed prize on second shot', () => assert.equal(hit(first(), 50, 20, 300).total, 440))
test('mixed scoring sequence', () => {
  const second = hit(first(), 800, 50)
  assert.equal(hit(second, 1200, 10, 75).total, 305)
})
test('ball drain clears streak only', () => assert.equal(hit(nextBall(first()), 4, 50).total, 150))
test('replay preserves previous state', () => {
  const state = first()
  hit(state, 12, 50)
  assert.deepEqual(state, { total: 100, lastHit: 0, multiplier: 1 })
})
