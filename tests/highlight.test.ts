import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectLang, highlight, type Token, type TokenKind } from '../src/highlight'

function kinds(lines: Token[][], kind: TokenKind): string[] {
  return lines
    .flat()
    .filter((token) => token.kind === kind)
    .map((token) => token.text)
}

function join(lines: Token[][]): string {
  return lines.map((line) => line.map((token) => token.text).join('')).join('\n')
}

const TRICKY = [
  '',
  '\n',
  'a\n',
  '\n\na',
  'const x = "unterminated\nnext line',
  'const s = `template\n${1 + 2}\nstill open',
  '/* block\ncomment */ const y = 1',
  '// line comment\nconst z = 0x1f + 1_000n',
  "const re = /ab+/g; const q = 'it\\'s'",
  '<!-- open comment\n<div class="x" data-y=\'z\'>text & more</div>',
  'body { color: red; /* open\n comment */ background: url("x") }',
  '{"a": "b\\"c", "n": 1e-3, "arr": [true, false, null]}',
  'def f(x):\n    return """triple\nquote""" + r"raw\\n" + "escaped\\"q"',
  'if [ -f "$x" ]; then\n  echo ${HOME:-/tmp} `date` # note\nfi',
  'plain text with \\n backslash and\ttabs',
  'const a = 1\r\nconst b = "x"\r\n',
]

const LANGS = [
  undefined,
  'plain',
  'js',
  'ts',
  'tsx',
  'typescript',
  'html',
  'xml',
  'css',
  'json',
  'python',
  'py',
  'shell',
  'sh',
  'bash',
  'unknown-lang',
]

test('highlight never loses or reorders characters across languages', () => {
  for (const lang of LANGS) {
    for (const code of TRICKY) {
      const lines = highlight(code, lang)
      assert.equal(join(lines), code, `round-trip failed for ${lang ?? 'default'}: ${JSON.stringify(code)}`)
      assert.equal(lines.length, code.split('\n').length, `line count failed for ${lang ?? 'default'}`)
    }
  }
})

test('javascript and typescript classify keywords, strings, numbers and comments', () => {
  const lines = highlight("const answer = 42 // note\nlet name = 'lab'\nexport default answer", 'ts')
  assert.deepEqual(kinds([lines[0]], 'keyword'), ['const'])
  assert.deepEqual(kinds([lines[0]], 'number'), ['42'])
  assert.deepEqual(kinds([lines[0]], 'comment'), ['// note'])
  assert.deepEqual(kinds([lines[1]], 'keyword'), ['let'])
  assert.deepEqual(kinds([lines[1]], 'string'), ["'lab'"])
  assert.deepEqual(kinds([lines[2]], 'keyword'), ['export', 'default'])
})

test('javascript template literals and block comments span lines', () => {
  const code = 'const t = `a ${x}\nstill` /* one\n two */\nconst done = 1'
  const lines = highlight(code, 'js')
  assert.deepEqual(kinds([lines[0]], 'keyword'), ['const'])
  assert.equal(kinds([lines[0]], 'string').join(''), '`a ${x}')
  assert.equal(kinds([lines[1]], 'string').join(''), 'still`')
  assert.deepEqual(kinds([lines[1]], 'comment'), ['/* one'])
  assert.deepEqual(kinds([lines[2]], 'comment'), [' two */'])
  assert.deepEqual(kinds([lines[3]], 'keyword'), ['const'])
  assert.equal(join(lines), code)
})

test('html classifies tags, attributes, strings and comments', () => {
  const code = '<div class="row" data-x=1>Hi <!-- note --></div>'
  const lines = highlight(code, 'html')
  assert.deepEqual(kinds(lines, 'tag'), ['div', 'div'])
  assert.deepEqual(kinds(lines, 'attr'), ['class', 'data-x'])
  assert.deepEqual(kinds(lines, 'string'), ['"row"', '1'])
  assert.deepEqual(kinds(lines, 'comment'), ['<!-- note -->'])
  assert.equal(join(lines), code)
})

test('css classifies selectors, at-rules, properties, strings, numbers and comments', () => {
  const code =
    'body {\n  color: #fff;\n  margin: 0 auto;\n}\n@media (max-width: 600px) {\n  .card { padding: 1rem; content: "x"; /* c */ }\n}'
  const lines = highlight(code, 'css')
  assert.deepEqual(kinds(lines, 'keyword'), ['@media'])
  assert.deepEqual(kinds(lines, 'tag'), ['body', 'card'])
  assert.deepEqual(kinds(lines, 'attr'), ['color', 'margin', 'max-width', 'padding', 'content'])
  assert.deepEqual(kinds(lines, 'number'), ['0', '600px', '1rem'])
  assert.deepEqual(kinds(lines, 'string'), ['"x"'])
  assert.deepEqual(kinds(lines, 'comment'), ['/* c */'])
  assert.equal(join(lines), code)
})

test('json classifies keys, strings, numbers and literals', () => {
  const code = '{"name": "lab", "n": -3, "ok": true, "arr": ["x"]}'
  const lines = highlight(code, 'json')
  assert.deepEqual(kinds(lines, 'attr'), ['"name"', '"n"', '"ok"', '"arr"'])
  assert.deepEqual(kinds(lines, 'string'), ['"lab"', '"x"'])
  assert.deepEqual(kinds(lines, 'number'), ['-3'])
  assert.deepEqual(kinds(lines, 'keyword'), ['true'])
  assert.equal(join(lines), code)
})

test('python classifies keywords, prefixed strings, triple strings, comments and numbers', () => {
  const code = 'def greet(name):\n    return f"hi {name}"  # comment\nx = 3\ny = """one\ntwo"""'
  const lines = highlight(code, 'python')
  assert.deepEqual(kinds(lines, 'keyword'), ['def', 'return'])
  assert.deepEqual(kinds(lines, 'string'), ['f"hi {name}"', '"""one', 'two"""'])
  assert.deepEqual(kinds(lines, 'comment'), ['# comment'])
  assert.deepEqual(kinds(lines, 'number'), ['3'])
  assert.equal(join(lines), code)
})

test('shell classifies keywords, strings, variables, comments and numbers', () => {
  const code = 'if [ -f "a b" ]; then\n  echo $HOME ${NAME} 42 # hi\nfi'
  const lines = highlight(code, 'sh')
  assert.deepEqual(kinds(lines, 'keyword'), ['if', 'then', 'fi'])
  assert.deepEqual(kinds(lines, 'string'), ['"a b"'])
  assert.deepEqual(kinds(lines, 'attr'), ['$HOME', '${NAME}'])
  assert.deepEqual(kinds(lines, 'comment'), ['# hi'])
  assert.deepEqual(kinds(lines, 'number'), ['42'])
  assert.equal(join(lines), code)
})

test('detectLang maps react-markdown classes to language families', () => {
  assert.equal(detectLang('language-tsx'), 'ts')
  assert.equal(detectLang('language-ts'), 'ts')
  assert.equal(detectLang('language-js'), 'js')
  assert.equal(detectLang('hljs language-typescript'), 'ts')
  assert.equal(detectLang('language-py'), 'python')
  assert.equal(detectLang('language-sh'), 'shell')
  assert.equal(detectLang('language-plaintext'), 'plain')
  assert.equal(detectLang('language-unknown'), 'unknown')
  assert.equal(detectLang(undefined), undefined)
  assert.equal(detectLang('hljs'), undefined)
})

test('unknown languages fall back to plain lines', () => {
  const code = 'const x = 1\n// not highlighted'
  assert.deepEqual(highlight(code, 'cobol'), [
    [{ text: 'const x = 1', kind: 'plain' }],
    [{ text: '// not highlighted', kind: 'plain' }],
  ])
  assert.deepEqual(highlight(code, 'plain'), highlight(code, 'cobol'))
})

test('empty input keeps split line semantics consistently', () => {
  assert.deepEqual(highlight(''), [[]])
  assert.deepEqual(highlight('', 'ts'), [[]])
  assert.equal(join(highlight('')), '')
  assert.deepEqual(highlight('a\n', 'plain'), [[{ text: 'a', kind: 'plain' }], []])
  assert.deepEqual(highlight('\n\n', 'js'), [[], [], []])
})

test('handles 2000-line inputs quickly', () => {
  const code = Array.from({ length: 2000 }, (_, i) => `const v${i} = "value ${i}" // line ${i}`).join('\n')
  const start = performance.now()
  const lines = highlight(code, 'ts')
  const elapsed = performance.now() - start
  assert.equal(lines.length, 2000)
  assert.equal(join(lines), code)
  assert.ok(elapsed < 2000, `highlight took ${elapsed.toFixed(1)}ms`)
})
