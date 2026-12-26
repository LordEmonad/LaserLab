import { parse, type DefaultTreeAdapterMap } from 'parse5'

type Change = { file: string; before: string; after: string }
type Attributes = Map<string, { literal: string; value: string; end: number }>

// Accept a deliberately small subset of HTML. Keep unchanged attributes byte-for-byte.
function openingTag(text: string) {
  if (text.length > 1200 || /[\u0000-\u0008\u000b\u000e-\u001f\u007f]|[{}]|\[redacted\]/i.test(text)) return
  const head = /^<([a-zA-Z][a-zA-Z0-9]*)/.exec(text)
  if (!head) return
  const attributes: Attributes = new Map()
  const token =
    /[ \t\r\n]+([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:[ \t\r\n]*=[ \t\r\n]*(?:"([^"<>]*)"|'([^'<>]*)'|([a-zA-Z0-9_.:-]+)))?/y
  let cursor = head[0].length
  while (cursor < text.length) {
    token.lastIndex = cursor
    const match = token.exec(text)
    if (!match) break
    const name = match[1].toLowerCase()
    if (attributes.has(name)) return
    attributes.set(name, {
      end: token.lastIndex,
      literal: match[0].trimStart(),
      value: match[2] ?? match[3] ?? match[4] ?? '',
    })
    cursor = token.lastIndex
  }
  const end = text.slice(cursor)
  if (!/^[ \t\r\n]*\/?>$/.test(end) || !text.endsWith('>')) return
  return { tag: head[1], attributes, selfClosing: end.endsWith('/>') }
}

function permitted(tag: string, attribute: string, value: string) {
  const label = /^[\p{Letter}\p{Number}\p{Mark} ,.!?()'‘’–—:/-]{0,140}$/u.test(value)
  switch (attribute) {
    case 'lang':
      return tag === 'html' && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/.test(value)
    case 'role':
      return tag === 'div' && ['group', 'region'].includes(value)
    case 'alt':
      return tag === 'img' && label
    case 'aria-label':
      return (
        ['a', 'button', 'input', 'nav', 'video', 'textarea', 'select', 'section', 'div'].includes(tag) &&
        label &&
        !!value.trim()
      )
    case 'loading':
      return ['img', 'iframe'].includes(tag) && ['lazy', 'eager'].includes(value)
    case 'decoding':
      return tag === 'img' && ['async', 'sync', 'auto'].includes(value)
    case 'fetchpriority':
      return ['img', 'link', 'script'].includes(tag) && ['high', 'low', 'auto'].includes(value)
    case 'defer':
      return tag === 'script' && ['', 'defer'].includes(value)
    case 'preload':
      return ['video', 'audio'].includes(tag) && ['auto', 'metadata', 'none'].includes(value)
    case 'width':
    case 'height':
      return ['img', 'video'].includes(tag) && /^[1-9]\d{0,3}$/.test(value)
    default:
      return false
  }
}

/** Exclude lookalikes in comments, script strings, attribute values, templates and foreign content. */
function isElementAt(source: string, start: number, length: number): boolean {
  const stack: DefaultTreeAdapterMap['node'][] = [parse(source, { sourceCodeLocationInfo: true })]
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const range = node.sourceCodeLocation?.startTag
      if (range?.startOffset === start && range.endOffset === start + length) return true
    }
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child)
  }
  return false
}

/** Pass the full, unmodified source at application time. A tag-only check is for previews. */
export function isSafePatch({ file, before, after }: Change, source?: string): boolean {
  if (file !== 'index.html' || before === after) return false
  const from = openingTag(before)
  const to = openingTag(after)
  if (!from || !to || from.tag !== to.tag || from.selfClosing !== to.selfClosing) return false
  for (const name of from.attributes.keys()) if (!to.attributes.has(name)) return false
  const changes = [...to.attributes].filter(
    ([name, attr]) => from.attributes.get(name)?.literal !== attr.literal,
  )
  if (changes.length !== 1) return false
  const [name, attr] = changes[0]
  if (from.attributes.get(name)?.value === attr.value || !permitted(from.tag.toLowerCase(), name, attr.value))
    return false
  const unchanged = (attrs: Attributes) => [...attrs.keys()].filter((key) => key !== name).join(' ')
  if (unchanged(from.attributes) !== unchanged(to.attributes)) return false
  if (source === undefined) return true
  const start = source.indexOf(before)
  if (start < 0 || start !== source.lastIndexOf(before)) return false
  const updated = source.slice(0, start) + after + source.slice(start + before.length)
  return isElementAt(source, start, before.length) && isElementAt(updated, start, after.length)
}

// Give the model pointers to existing tags in the consented excerpt. The model
// chooses the element, attribute and value. Only this module constructs HTML.
export const editableAttributes = [
  'lang',
  'role',
  'alt',
  'aria-label',
  'loading',
  'decoding',
  'fetchpriority',
  'defer',
  'preload',
  'width',
  'height',
] as const
export function targetsFor(source: string) {
  if (!source) return []
  const stack: DefaultTreeAdapterMap['node'][] = [parse(source, { sourceCodeLocationInfo: true })]
  const targets: { target: string; tag: string }[] = []
  let bytes = 0
  while (stack.length && targets.length < 128) {
    const node = stack.pop()!
    if ('childNodes' in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
    if (!('tagName' in node) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
    const range = node.sourceCodeLocation?.startTag
    if (
      !range ||
      ![
        'html',
        'div',
        'img',
        'button',
        'a',
        'nav',
        'video',
        'select',
        'section',
        'iframe',
        'link',
        'script',
        'audio',
      ].includes(node.tagName)
    )
      continue
    const tag = source.slice(range.startOffset, range.endOffset)
    const parsed = openingTag(tag)
    if (!parsed || source.indexOf(tag) !== source.lastIndexOf(tag)) continue
    if (node.tagName === 'div' && !parsed.attributes.has('aria-label')) continue
    if (bytes + tag.length > 16000) break
    targets.push({ target: 'T' + (targets.length + 1), tag })
    bytes += tag.length
  }
  return targets
}

export function resolveEdit(
  edit: { target: string; attribute: string; value: string },
  targets: ReturnType<typeof targetsFor>,
  source: string,
  original: string,
): { change: Change } | { reason: string } {
  const before = targets.find((t) => t.target === edit.target)?.tag
  if (!before) return { reason: 'Unknown or ambiguous source target.' }
  if (!original.includes(before)) return { reason: 'Target text differs in the original source.' }
  const tag = openingTag(before)
  if (!tag || !permitted(tag.tag.toLowerCase(), edit.attribute, edit.value))
    return { reason: 'Attribute or value is outside the allowed grammar for this element.' }
  const attr = tag.attributes.get(edit.attribute)
  if (attr?.value === edit.value) return { reason: 'The attribute already has this value.' }
  const literal = edit.attribute + '="' + edit.value + '"'
  const after = attr
    ? before.slice(0, attr.end - attr.literal.length) + literal + before.slice(attr.end)
    : before.replace(/(\s*\/?>)$/, (_, end: string) => ' ' + literal + end)
  const change = { file: 'index.html', before, after }
  if (!isSafePatch(change, source) || !isSafePatch(change, original))
    return { reason: 'The single-attribute edit did not pass the HTML context check.' }
  return { change }
}
