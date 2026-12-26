const WINDOW_MS = 1000
const MAX_MULTIPLIER = 5

// The window opens on a hit and closes when the timer reaches zero.
export function multiplierFor(previous, now) {
  if (previous.lastHit === null) return 1
  const elapsed = now - previous.lastHit
  return elapsed <= WINDOW_MS ? Math.min(MAX_MULTIPLIER, previous.multiplier + 1) : 1
}
