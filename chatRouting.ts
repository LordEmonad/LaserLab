// Routing decisions use stable public IDs, never labels or model names entered
// in a provider's settings. Subscription usage is still hosted.
export function isLocalChat(id?: string | null) {
  return id === 'ollama/local' || id === 'lmstudio/local'
}
export function exemptChat(id?: string | null) {
  return isLocalChat(id) || id === 'codex/chatgpt'
}
export function chatProvider(id?: string | null) {
  if (id === 'ollama/local') return 'Ollama'
  if (id === 'lmstudio/local') return 'LM Studio'
  if (id === 'codex/chatgpt') return 'Codex'
  if (id?.startsWith('openai/')) return 'OpenAI'
  if (id?.startsWith('anthropic/')) return 'Anthropic'
  return 'Fortytwo'
}
