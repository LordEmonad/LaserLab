export type TokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'tag' | 'attr' | 'punct'
export type Token = { text: string; kind: TokenKind }

class Sink {
  tokens: Token[] = []
  push(kind: TokenKind, text: string) {
    if (!text) return
    const last = this.tokens[this.tokens.length - 1]
    if (last && last.kind === kind) last.text += text
    else this.tokens.push({ text, kind })
  }
}

const ALIASES: Record<string, string> = {
  js: 'js',
  jsx: 'js',
  javascript: 'js',
  mjs: 'js',
  cjs: 'js',
  node: 'js',
  ts: 'ts',
  tsx: 'ts',
  typescript: 'ts',
  mts: 'ts',
  cts: 'ts',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  xhtml: 'html',
  vue: 'html',
  css: 'css',
  scss: 'css',
  sass: 'css',
  less: 'css',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  py: 'python',
  python: 'python',
  python3: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  console: 'shell',
  shellsession: 'shell',
  plain: 'plain',
  plaintext: 'plain',
  text: 'plain',
  txt: 'plain',
  md: 'plain',
  markdown: 'plain',
}

function canonical(value: string): string {
  const key = value.toLowerCase()
  return ALIASES[key] ?? key
}

export function detectLang(className?: string): string | undefined {
  if (!className) return undefined
  const match = /(?:^|\s)language-([^\s]+)/i.exec(className)
  return match ? canonical(match[1]) : undefined
}

const JS_KEYWORDS = new Set([
  'abstract',
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'keyof',
  'let',
  'namespace',
  'new',
  'null',
  'of',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'set',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'unique',
  'unknown',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

const PY_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'case',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'match',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
])

const SH_KEYWORDS = new Set([
  'case',
  'coproc',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'select',
  'then',
  'time',
  'until',
  'while',
])

const JS_PUNCT = new Set('{}()[];,.:?=+-*/%!<>&|^~')
const PY_PUNCT = new Set('+-*/%=<>!&|^~:;,.()[]{}@')
const CSS_PUNCT = new Set('{}()[];,.:>+~*=!/#&|?@%-<')
const JSON_PUNCT = new Set('{}[]:,')
const SH_PUNCT = new Set('$|&;<>()[]{}=')

const JS_NUM =
  /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)n?/y
const JS_ID = /[A-Za-z_$][A-Za-z0-9_$]*/y
const PY_NUM =
  /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)[jJ]?/y
const PY_ID = /[A-Za-z_][A-Za-z0-9_]*/y
const PY_PREFIX = /(?:[rRbBuUfF]{1,2})(?=['"])/y
const CSS_NUM = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:%|[A-Za-z]+)?/y
const JSON_NUM = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const SH_ID = /[A-Za-z_][A-Za-z0-9_]*/y
const SH_NUM = /\d+(?:\.\d+)?/y

function matchSticky(re: RegExp, code: string, at: number): string {
  re.lastIndex = at
  const match = re.exec(code)
  return match && match.index === at ? match[0] : ''
}

function scanQuoted(code: string, start: number, quote: string, multiline: boolean, escapes = true): number {
  let i = start + quote.length
  while (i < code.length) {
    const ch = code[i]
    if (escapes && ch === '\\') {
      i += 2
      continue
    }
    if (code.startsWith(quote, i)) return i + quote.length
    if (!multiline && ch === '\n') return i
    i++
  }
  return code.length
}

function splitLines(tokens: Token[]): Token[][] {
  const lines: Token[][] = [[]]
  for (const token of tokens) {
    const parts = token.text.split('\n')
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) lines.push([])
      const text = parts[p]
      if (!text) continue
      const line = lines[lines.length - 1]
      const last = line[line.length - 1]
      if (last && last.kind === token.kind) last.text += text
      else line.push({ text, kind: token.kind })
    }
  }
  return lines
}

function plainLines(code: string): Token[][] {
  return code.split('\n').map((line): Token[] => (line ? [{ text: line, kind: 'plain' }] : []))
}

function scanJs(code: string, out: Sink) {
  let i = 0
  let textStart = 0
  const flush = (end: number) => {
    if (end > textStart) out.push('plain', code.slice(textStart, end))
  }
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1] ?? ''
    if (ch === '/' && next === '/') {
      flush(i)
      let k = i + 2
      while (k < code.length && code[k] !== '\n') k++
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '/' && next === '*') {
      flush(i)
      const end = code.indexOf('*/', i + 2)
      const k = end < 0 ? code.length : end + 2
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      flush(i)
      const k = scanQuoted(code, i, ch, ch === '`')
      out.push('string', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next))) {
      const num = matchSticky(JS_NUM, code, i)
      if (num) {
        flush(i)
        out.push('number', num)
        i = textStart = i + num.length
        continue
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const word = matchSticky(JS_ID, code, i) || ch
      const k = i + word.length
      if (JS_KEYWORDS.has(word)) {
        flush(i)
        out.push('keyword', word)
        i = textStart = k
        continue
      }
      i = k
      continue
    }
    if (JS_PUNCT.has(ch)) {
      flush(i)
      out.push('punct', ch)
      i = textStart = i + 1
      continue
    }
    i++
  }
  flush(code.length)
}

function scanHtml(code: string, out: Sink) {
  let i = 0
  let textStart = 0
  const flush = (end: number) => {
    if (end > textStart) out.push('plain', code.slice(textStart, end))
  }
  while (i < code.length) {
    if (code.startsWith('<!--', i)) {
      flush(i)
      const end = code.indexOf('-->', i + 4)
      const k = end < 0 ? code.length : end + 3
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    const next = code[i + 1] ?? ''
    if (code[i] === '<' && /[A-Za-z!/?]/.test(next)) {
      flush(i)
      let j = i + 1
      if (next === '/' || next === '!' || next === '?') {
        out.push('punct', code.slice(i, j + 1))
        j++
      } else {
        out.push('punct', '<')
      }
      const nameStart = j
      while (j < code.length && /[\w:.-]/.test(code[j])) j++
      if (j > nameStart) out.push('tag', code.slice(nameStart, j))
      let expectValue = false
      while (j < code.length) {
        const ch = code[j]
        if (ch === '>') {
          out.push('punct', '>')
          j++
          break
        }
        if (ch === '/' && code[j + 1] === '>') {
          out.push('punct', '/>')
          j += 2
          break
        }
        if (ch === '?' && code[j + 1] === '>') {
          out.push('punct', '?>')
          j += 2
          break
        }
        if (ch === '<') break
        if (ch === '=') {
          out.push('punct', '=')
          j++
          expectValue = true
          continue
        }
        if (/\s/.test(ch)) {
          let k = j + 1
          while (k < code.length && /\s/.test(code[k])) k++
          out.push('plain', code.slice(j, k))
          j = k
          continue
        }
        if (ch === '"' || ch === "'") {
          const k = scanQuoted(code, j, ch, true, false)
          out.push('string', code.slice(j, k))
          j = k
          expectValue = false
          continue
        }
        let k = j
        while (k < code.length && !/[\s=<>]/.test(code[k]) && !(code[k] === '/' && code[k + 1] === '>')) k++
        if (k === j) {
          out.push('plain', ch)
          j++
          continue
        }
        out.push(expectValue ? 'string' : 'attr', code.slice(j, k))
        expectValue = false
        j = k
      }
      i = textStart = j
      continue
    }
    i++
  }
  flush(code.length)
}

function scanCss(code: string, out: Sink) {
  let i = 0
  let textStart = 0
  let inValue = false
  const flush = (end: number) => {
    if (end > textStart) out.push('plain', code.slice(textStart, end))
  }
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1] ?? ''
    if (ch === '/' && next === '*') {
      flush(i)
      const end = code.indexOf('*/', i + 2)
      const k = end < 0 ? code.length : end + 2
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '"' || ch === "'") {
      flush(i)
      const k = scanQuoted(code, i, ch, false)
      out.push('string', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '{') {
      flush(i)
      out.push('punct', '{')
      inValue = false
      i = textStart = i + 1
      continue
    }
    if (ch === '}') {
      flush(i)
      out.push('punct', '}')
      inValue = false
      i = textStart = i + 1
      continue
    }
    if (ch === ';') {
      flush(i)
      out.push('punct', ';')
      inValue = false
      i = textStart = i + 1
      continue
    }
    if (ch === ':') {
      flush(i)
      out.push('punct', ':')
      if (!inValue) inValue = true
      i = textStart = i + 1
      continue
    }
    if (ch === '@' && /[A-Za-z_-]/.test(next)) {
      let k = i + 2
      while (k < code.length && /[\w-]/.test(code[k])) k++
      flush(i)
      out.push('keyword', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '!' && /[A-Za-z]/.test(next)) {
      let k = i + 2
      while (k < code.length && /[A-Za-z]/.test(code[k])) k++
      flush(i)
      out.push('keyword', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (/[A-Za-z_-]/.test(ch) && !(ch === '-' && /[0-9.]/.test(next))) {
      let k = i + 1
      while (k < code.length && /[\w-]/.test(code[k])) k++
      if (inValue) {
        i = k
        continue
      }
      let p = k
      while (p < code.length && (code[p] === ' ' || code[p] === '\t')) p++
      const word = code.slice(i, k)
      flush(i)
      out.push(code[p] === ':' ? 'attr' : 'tag', word)
      i = textStart = k
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next))) {
      const num = matchSticky(CSS_NUM, code, i)
      if (num) {
        flush(i)
        out.push('number', num)
        i = textStart = i + num.length
        continue
      }
    }
    if (CSS_PUNCT.has(ch)) {
      flush(i)
      out.push('punct', ch)
      i = textStart = i + 1
      continue
    }
    i++
  }
  flush(code.length)
}

function scanJson(code: string, out: Sink) {
  let i = 0
  let textStart = 0
  const flush = (end: number) => {
    if (end > textStart) out.push('plain', code.slice(textStart, end))
  }
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1] ?? ''
    if (ch === '"') {
      flush(i)
      const k = scanQuoted(code, i, '"', false)
      let p = k
      while (p < code.length && /\s/.test(code[p])) p++
      out.push(code[p] === ':' ? 'attr' : 'string', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '/' && next === '/') {
      flush(i)
      let k = i + 2
      while (k < code.length && code[k] !== '\n') k++
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '/' && next === '*') {
      flush(i)
      const end = code.indexOf('*/', i + 2)
      const k = end < 0 ? code.length : end + 2
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '-' || /[0-9]/.test(ch)) {
      const num = matchSticky(JSON_NUM, code, i)
      if (num) {
        flush(i)
        out.push('number', num)
        i = textStart = i + num.length
        continue
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const word = matchSticky(JS_ID, code, i) || ch
      const k = i + word.length
      if (word === 'true' || word === 'false' || word === 'null') {
        flush(i)
        out.push('keyword', word)
        i = textStart = k
        continue
      }
      i = k
      continue
    }
    if (JSON_PUNCT.has(ch)) {
      flush(i)
      out.push('punct', ch)
      i = textStart = i + 1
      continue
    }
    i++
  }
  flush(code.length)
}

function scanPython(code: string, out: Sink) {
  let i = 0
  let textStart = 0
  const flush = (end: number) => {
    if (end > textStart) out.push('plain', code.slice(textStart, end))
  }
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1] ?? ''
    if (ch === '#') {
      flush(i)
      let k = i + 1
      while (k < code.length && code[k] !== '\n') k++
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === "'" || ch === '"') {
      flush(i)
      const triple = code.startsWith(ch.repeat(3), i)
      const k = scanQuoted(code, i, triple ? ch.repeat(3) : ch, triple)
      out.push('string', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const prefix = matchSticky(PY_PREFIX, code, i)
      if (prefix) {
        flush(i)
        const qStart = i + prefix.length
        const quote = code[qStart]
        const triple = code.startsWith(quote.repeat(3), qStart)
        const k = scanQuoted(code, qStart, triple ? quote.repeat(3) : quote, triple)
        out.push('string', code.slice(i, k))
        i = textStart = k
        continue
      }
      const word = matchSticky(PY_ID, code, i) || ch
      const k = i + word.length
      if (PY_KEYWORDS.has(word)) {
        flush(i)
        out.push('keyword', word)
        i = textStart = k
        continue
      }
      i = k
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next))) {
      const num = matchSticky(PY_NUM, code, i)
      if (num) {
        flush(i)
        out.push('number', num)
        i = textStart = i + num.length
        continue
      }
    }
    if (PY_PUNCT.has(ch)) {
      flush(i)
      out.push('punct', ch)
      i = textStart = i + 1
      continue
    }
    i++
  }
  flush(code.length)
}

function scanShell(code: string, out: Sink) {
  let i = 0
  let textStart = 0
  const flush = (end: number) => {
    if (end > textStart) out.push('plain', code.slice(textStart, end))
  }
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1] ?? ''
    if (ch === '#' && (i === 0 || /[\s;|&(]/.test(code[i - 1]))) {
      flush(i)
      let k = i + 1
      while (k < code.length && code[k] !== '\n') k++
      out.push('comment', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      flush(i)
      const k = scanQuoted(code, i, ch, true, ch !== "'")
      out.push('string', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (ch === '$' && /[A-Za-z_{0-9@*#?$!-]/.test(next)) {
      flush(i)
      let k = i + 1
      if (code[k] === '{') {
        const end = code.indexOf('}', k + 1)
        k = end < 0 ? code.length : end + 1
      } else {
        while (k < code.length && /[A-Za-z0-9_]/.test(code[k])) k++
        if (k === i + 1) k = i + 2
      }
      out.push('attr', code.slice(i, k))
      i = textStart = k
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const word = matchSticky(SH_ID, code, i) || ch
      const k = i + word.length
      if (SH_KEYWORDS.has(word)) {
        flush(i)
        out.push('keyword', word)
        i = textStart = k
        continue
      }
      i = k
      continue
    }
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_]/.test(code[i - 1] ?? '')) {
      const num = matchSticky(SH_NUM, code, i)
      if (num) {
        flush(i)
        out.push('number', num)
        i = textStart = i + num.length
        continue
      }
    }
    if (SH_PUNCT.has(ch)) {
      flush(i)
      out.push('punct', ch)
      i = textStart = i + 1
      continue
    }
    i++
  }
  flush(code.length)
}

export function highlight(code: string, lang?: string): Token[][] {
  const family = lang ? canonical(lang) : undefined
  if (!family || family === 'plain') return plainLines(code)
  const out = new Sink()
  switch (family) {
    case 'js':
    case 'ts':
      scanJs(code, out)
      break
    case 'html':
      scanHtml(code, out)
      break
    case 'css':
      scanCss(code, out)
      break
    case 'json':
      scanJson(code, out)
      break
    case 'python':
      scanPython(code, out)
      break
    case 'shell':
      scanShell(code, out)
      break
    default:
      return plainLines(code)
  }
  return splitLines(out.tokens)
}
