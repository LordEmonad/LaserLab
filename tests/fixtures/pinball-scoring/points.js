// The multiplier applies to the target value. Jackpot awards have fixed values.
export function earnedPoints(targetValue, multiplier, jackpot) {
  return (targetValue + jackpot) * multiplier
}
