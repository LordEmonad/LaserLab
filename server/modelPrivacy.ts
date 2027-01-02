import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { redactProviderSecrets } from './providerPrivacy.ts'

/** Best effort for already selected fields only. Sending source and images still requires explicit consent. */
export function redact(text: string, key: string) {
  text = redactProviderSecrets(text)
  return (
    (key ? text.replaceAll(key, '[redacted]') : text)
      .replace(
        /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi,
        '[redacted]',
      )
      .replace(
        /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g,
        '[redacted]',
      )
      .replace(/\b(?:Bearer|Basic)\s+[\w.+/=-]+/gi, '[redacted]')
      .replace(
        /(?:passw(?:or)?d|pwd|api[_-]?key|secret|authorization|cookie|token|session(?:id)?|nonce)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\r\n<>]+)/gi,
        '[redacted]',
      )
      .replace(/https?:\/\/[^\s"'<>()]+/gi, (url) => {
        try {
          const u = new URL(url)
          return u.origin + u.pathname
        } catch {
          return '[redacted]'
        }
      })
      .replace(/\?[\w%.-]+=[^\s"'<>]+/g, '?[redacted]')
      // In serialized source a colon followed by a newline is spelled ":\n".
      // The last letter of "included:" is not a Windows drive.
      .replace(/\b[a-z]:\\[^\r\n"'<>]+/gi, '[local path]')
      .replace(/[\w.+-]+@[\w.-]+\.\w+/g, '[email]')
      .replace(/[\w+/=-]{36,}/g, '[redacted]')
  )
}

/** Remove nonpublic fields while preserving the exact bytes of ordinary, patchable HTML tags. */
export function excerpt(source: string, key: string) {
  // The caller provides a bounded prefix. Do not send a partial final start tag.
  if (source.lastIndexOf('<') > source.lastIndexOf('>')) source = source.slice(0, source.lastIndexOf('<'))
  const stack: DefaultTreeAdapterMap['node'][] = [parse(source, { sourceCodeLocationInfo: true })]
  const omit: [number, number][] = []
  while (stack.length) {
    const node = stack.pop()!
    const range = node.sourceCodeLocation
    if (
      range &&
      (node.nodeName === '#comment' ||
        ['input', 'textarea', 'option', 'template', 'noscript'].includes(node.nodeName))
    ) {
      // parse5 may report a zero-length node when a prefix ends mid-element.
      omit.push([range.startOffset, range.endOffset > range.startOffset ? range.endOffset : source.length])
      continue
    }
    if ('tagName' in node && range) {
      const loc = node.sourceCodeLocation!
      if (['script', 'style'].includes(node.tagName) && loc.startTag) {
        omit.push([loc.startTag.endOffset, loc.endTag?.startOffset ?? source.length])
      }
      for (const [name, position] of Object.entries(loc.attrs ?? {})) {
        if (
          /^(?:on|data-)|(?:key|nonce|auth|secret|token|password|value|session|content|srcdoc|integrity|cookie)/i.test(
            name,
          )
        ) {
          omit.push([position.startOffset, position.endOffset])
        }
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child)
  }
  let visible = ''
  let cursor = 0
  for (const [start, end] of omit.sort((a, b) => a[0] - b[0])) {
    if (end <= start || end <= cursor) continue
    visible += source.slice(cursor, start) + '[redacted]'
    cursor = end
  }
  return redact(visible + source.slice(cursor), key)
}
