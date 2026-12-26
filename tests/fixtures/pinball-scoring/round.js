import { multiplierFor } from './combo.js'
import { earnedPoints } from './points.js'

export function startGame() {
  return { total: 0, lastHit: null, multiplier: 1 }
}

export function nextBall(state) {
  return { ...startGame(), total: state.total }
}

export function hit(state, now, targetValue, jackpot = 0) {
  const multiplier = multiplierFor(state, now)
  return {
    lastHit: now,
    multiplier,
    total: state.total + earnedPoints(targetValue, multiplier, jackpot),
  }
}
