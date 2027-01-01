import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mapHints, projectMap } from '../server/projectMap'
import { lookup } from '../server/chatCode'

test('project map uses source line numbers without exposing literals or comments', () => {
  const files = new Map<string, string>([
    [
      'app.tsx',
      [
        '// function falsePositive() {}',
        'const text = "function fake() {}"',
        'export type Theme = { size: number }',
        'export class Game {',
        '  drawFrame() { return <canvas/> }',
        '  jump = () => 7',
        '}',
        'export const onPointer = () => 4',
        'function playSound() {}',
      ].join('\r\n'),
    ],
    [
      'index.html',
      [
        '<!-- <span id="ghost"> -->',
        '<canvas',
        'id="stage"></canvas>',
        '<style>',
        ' .score {color: red}',
        '</style>',
        '<script>',
        ' function render(){}',
        '</script>',
      ].join('\n'),
    ],
    ['levels.py', 'class World:\n    def step(self): pass\n'],
    ['notes.txt', 'function falsePositive(){}'],
    ['empty.ts', ''],
  ])
  const map = projectMap(files)
  assert.deepEqual(
    map.map((f) => f.lines),
    [9, 9, 2, 1, 0],
  )
  assert.deepEqual(
    map.flatMap((f) => f.symbols.map((s) => s.name)),
    [
      'Theme',
      'Game',
      'drawFrame',
      'jump',
      'onPointer',
      'playSound',
      '#stage',
      '.score',
      'render',
      'World',
      'step',
    ],
  )
  assert.equal(map[0].symbols.find((s) => s.name === 'drawFrame')?.role, 'Rendering')
  assert.equal(map[0].symbols.find((s) => s.name === 'jump')?.role, 'Physics')
  assert.equal(map[0].symbols.find((s) => s.name === 'onPointer')?.role, 'Input')
  for (const file of map) {
    for (const symbol of file.symbols) {
      const line = lookup(files, 'read_source', { file: file.file, line: symbol.line }).text.split('\n')[1]
      assert.ok(line.includes(symbol.name.replace(/^#/, '')), symbol.name)
    }
  }
  assert.doesNotMatch(mapHints(files, 'draw'), /falsePositive|fake|red|ghost|<canvas>/)
})

test('bounded context highlights relevant files and symbols and keeps all paths accessible', () => {
  const files = new Map<string, string>()
  assert.equal(mapHints(files, 'nothing'), '')
  for (let n = 0; n < 80; n++) {
    files.set(
      'lib/module' + n + '.ts',
      Array.from({ length: 40 }, (_, i) => 'export function processItem' + i + '(){}').join('\n'),
    )
  }
  files.set('game.js', files.get('lib/module2.ts') + '\nfunction changeGravity(){}')
  files.set('min.js', 'x'.repeat(600000))
  files.set('dense.py', 'def xyz(): pass\n'.repeat(600))
  const map = projectMap(files)
  assert.equal(map.length, files.size)
  assert.equal(map.at(-2)?.partial, true)
  assert.equal(map.at(-1)?.symbols.length, 240)
  assert.equal(map.at(-1)?.partial, true)
  const hints = mapHints(files, 'Please improve changeGravity in game.js')
  assert.ok(hints.length <= 4200)
  assert.match(hints.split('\n')[2], /"game\.js".*changeGravity:41/)
})

test('Blood declarations link to readable source without including comments or strings', () => {
  const files = new Map([
    [
      'scene/page.blood',
      [
        'namespace scene',
        'pub struct Page {}',
        'priv fn render() {}',
        'pub fn Page.content_key()->str {"fn fake()"}',
        '// pub fn commented()',
      ].join('\n'),
    ],
  ])
  const [entry] = projectMap(files)
  assert.equal(entry.language, 'Blood')
  assert.deepEqual(
    entry.symbols.map((s) => [s.name, s.line]),
    [
      ['scene', 1],
      ['Page', 2],
      ['render', 3],
      ['Page.content_key', 4],
    ],
  )
  assert.match(mapHints(files, 'content_key'), /Page.content_key:4/)
  assert.match(lookup(files, 'read_source', { file: entry.file, line: 4 }).text, /pub fn Page\.content_key/)
})

test('project map tolerates malformed syntax and ignores sensitive identifier-like strings', () => {
  const files = new Map([
    ['broken.ts', '('.repeat(70000)],
    ['menu.html', '<div id="ghp_' + 'A'.repeat(40) + '"></div><div id="view"></div>'],
  ])
  const map = projectMap(files)
  assert.deepEqual(
    map[1].symbols.map((s) => s.name),
    ['#view'],
  )
  assert.doesNotMatch(mapHints(files, 'menu'), /ghp_/)
})
