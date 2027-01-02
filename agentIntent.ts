// Match an entire social message, never a greeting followed by a task.
// Keep short approvals ("go ahead", "yes") available as real follow-ups.
export function casualMessage(text: string): boolean {
  if (text.length > 160) return false
  const phrase = text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[\s.,!?:…\uFE0F👋😊😀🙂😄🙏❤️👍\u{1f3fb}-\u{1f3ff}]+/gu, ' ')
    .trim()
  if (!phrase) return /[👋😊😀🙂😄🙏❤️👍]/u.test(text)
  const greeting =
    /^(?:hi+|hey+|hello+|heya|yo+|sup|howdy|hola|good (?:morning|afternoon|evening|night)|morning)(?: (?:there|dude|man|bro|buddy|guys|folks|everyone|all|laserlab|laser blue))?$/
  const smallTalk =
    /^(?:how (?:are (?:you|u)(?: doing)?|do you do)|hows it going|whats up|you there|are you there|can you hear me|can you see this|nice to meet you)$/
  const thanks =
    /^(?:thank you|thanks|thx|ty|cheers|much appreciated)(?: (?:so much|a lot|dude|man|bro|buddy))?$/
  return (
    greeting.test(phrase) ||
    smallTalk.test(phrase.replace(/^(?:hey|hi|hello|yo) (?:there )?/, '')) ||
    thanks.test(phrase)
  )
}
