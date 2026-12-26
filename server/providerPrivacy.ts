import { providerKey } from './credential.ts'

// Source scanners and their tests must not open the workspace database or
// decrypt credentials on import. The running server supplies live readers so
// key replacement and removal take effect without restarting.
const readers = new Map<'models' | 'imgn', () => string[]>()
export function registerProviderSecrets(read: () => string[], source: 'models' | 'imgn' = 'models') {
  readers.set(source, read)
}

export function activeSecrets(): string[] {
  const values = new Set<string>()
  for (const value of [
    providerKey(),
    process.env.IMGN_API_KEY,
    process.env.IMGN_API_SECRET,
    process.env.OPENAI_API_KEY,
    process.env.ANTHROPIC_API_KEY,
    process.env.CODEX_API_KEY,
    ...Array.from(readers.values()).flatMap((read) => read()),
  ]) {
    if (!value?.trim()) continue
    const key = value.trim()
    values.add(key)
    if (/^[!-~]+$/.test(key)) values.add(encodeURIComponent(key))
    values.add(JSON.stringify(key).slice(1, -1))
  }
  return [...values].sort((a, b) => b.length - a.length)
}

export function hasProviderSecret(text: string) {
  return activeSecrets().some((key) => text.includes(key))
}

export function redactProviderSecrets(text: string) {
  for (const key of activeSecrets()) text = text.replaceAll(key, '[redacted]')
  return text
}
