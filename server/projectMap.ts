import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import ts from 'typescript'
import { chatSource, sensitiveText } from './repoSource'

type Landmark = { name: string; line: number; kind: string; role?: string }
export type MapEntry = {
  file: string
  language: string
  lines: number
  symbols: Landmark[]
  partial?: boolean
}

const roles: [RegExp, string][] = [
  [/draw|render|paint|sprite|particle|shader|animate|light|scene|canvas|background/, 'Rendering'],
  [/collision|collide|jump|physics|gravity|velocity|bounce|movement|flap/, 'Physics'],
  [/key(?:down|up|press)|pointer|input|swipe|touch|mouse|click|controls?/, 'Input'],
  [/audio|sound|music|volume/, 'Audio'],
  [/score|leaderboard|points/, 'Scoring'],
  [/screen|menu|overlay|button|modal|dialog|hud/, 'Interface'],
  [/update|tick|loop|step|frame/, 'Update'],
  [/fetch|request|route|socket|endpoint|response|network/, 'Network'],
  [/save|persist|store|cache|database/, 'Storage'],
  [/^(?:main|init|setup|bootstrap|start)/, 'Startup'],
]

type Add = (name: string, line: number, kind: string) => boolean

// Parse syntax only. No project config, imports, type checking or code execution.
function javascript(file: string, text: string, add: Add, offset = 0) {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  function visit(node: ts.Node): boolean | undefined {
    let kind: string | undefined
    if (ts.isFunctionDeclaration(node)) kind = 'function'
    else if (ts.isMethodDeclaration(node)) kind = 'method'
    else if (ts.isClassDeclaration(node)) kind = 'class'
    else if (ts.isInterfaceDeclaration(node)) kind = 'interface'
    else if (ts.isTypeAliasDeclaration(node)) kind = 'type'
    else if (ts.isEnumDeclaration(node)) kind = 'enum'
    else if (
      ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertyAssignment(node)
    ) {
      const init = node.initializer
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) kind = 'function'
      else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        /^[A-Z][A-Z_0-9]+$/.test(node.name.text)
      )
        kind = 'constant'
    }
    if (kind && 'name' in node && node.name && ts.isIdentifier(node.name as ts.Node)) {
      const name = node.name as ts.Identifier
      const line = tree.getLineAndCharacterOfPosition(name.getStart(tree)).line
      if (!add(name.text, line + offset + 1, kind)) return true
    }
    return ts.forEachChild(node, visit)
  }
  visit(tree)
}

function markup(text: string, add: Add) {
  function visit(node: DefaultTreeAdapterTypes.Node): boolean {
    if ('tagName' in node) {
      const loc = node.sourceCodeLocation
      const id = node.attrs.find((a) => a.name === 'id')
      if (id && loc && !add('#' + id.value, loc.attrs?.id?.startLine ?? loc.startLine, 'element'))
        return false
      if (loc && (node.tagName === 'script' || node.tagName === 'style')) {
        const child = node.childNodes[0]
        if (child && 'value' in child && child.sourceCodeLocation) {
          const offset = child.sourceCodeLocation.startLine - 1
          if (node.tagName === 'style') declarations('CSS', child.value, add, offset)
          else if (
            !node.attrs.some(
              (a) =>
                a.name === 'type' && !/^(?:module|(?:application|text)\/(?:java|type)script)$/i.test(a.value),
            )
          ) {
            javascript('inline.ts', child.value, add, offset)
          }
        }
      }
    }
    return !('childNodes' in node) || node.childNodes.every(visit)
  }
  visit(parse(text, { sourceCodeLocationInfo: true }))
}

// For other languages only recognize simple declarations, never copy source lines.
function declarations(language: string, text: string, add: Add, offset = 0) {
  if (language === 'CSS') text = text.replace(/\/\*[\s\S]*?\*\//g, (s) => s.replace(/[^\n]/g, ' '))
  let line = offset
  for (const source of text.split('\n')) {
    line++
    const s = source.slice(0, 1000).trim()
    if (language === 'CSS') {
      for (const match of s.matchAll(/(?:^|[},])\s*([.#][\w-]+)(?=[^;{}]{0,100}(?:\{|,\s*$|$))/g)) {
        if (!add(match[1], line, 'selector')) return
      }
    } else if (language === 'Blood') {
      const declaration =
        /^(?:(?:pub|priv)\s+)?(namespace|fn|enum|struct|const|type|trait)\s+([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)/.exec(
          s,
        )
      if (declaration && !add(declaration[2], line, declaration[1])) return
    } else {
      const declaration =
        /^(?:(?:export|public|protected|private|pub|abstract|open|static|local|async|final)\s+){0,5}(class|struct|interface|enum|trait|module|def|fn|fun|func|function)\s+(?:\([^)]{1,120}\)\s*)?([A-Za-z_]\w*)\b/.exec(
          s,
        )
      if (declaration && !add(declaration[2], line, declaration[1])) return
    }
  }
}

const code =
  /^(?:JavaScript|TypeScript|HTML|CSS|Svelte|Vue|Astro|Python|Ruby|Go|Rust|Blood|Lua|GDScript|PHP|Java|Kotlin|C\+\+|C#|Swift|Scala|Dart|Zig|Elixir)$/

// Only inspect the already filtered, masked snapshot used by read_source.
// Keep every eligible path visible even when the symbol budget runs out.
export function projectMap(files: Map<string, string>): MapEntry[] {
  const entries: MapEntry[] = []
  let characters = 2_000_000
  let remaining = 6000
  for (const [file, source] of files) {
    const language = chatSource(file.split('/').at(-1)!) ?? 'Text'
    let lines = source && !source.endsWith('\n') ? 1 : 0
    for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) lines++
    const symbols: Landmark[] = []
    const entry: MapEntry = { file, language, lines, symbols }
    entries.push(entry)
    if (!code.test(language) || !source) continue
    const limit = Math.min(characters, 512_000)
    let text = source
    if (source.length > limit) {
      entry.partial = true
      text = source.slice(0, Math.max(0, source.lastIndexOf('\n', limit)))
    }
    if (!remaining || !text) {
      entry.partial = true
      continue
    }
    characters -= text.length
    const add: Add = (name, line, kind) => {
      if (!remaining || symbols.length >= 240) {
        entry.partial = true
        return false
      }
      const valid = language === 'Blood' ? /^[\w.]{1,80}$/ : /^[.#]?[\w$-]{1,80}$/
      if (!valid.test(name) || sensitiveText(name)) return true
      const role = roles.find(([pattern]) => pattern.test(name.toLowerCase()))?.[1]
      symbols.push({ name, line, kind, role })
      remaining--
      return true
    }
    try {
      if (language === 'JavaScript' || language === 'TypeScript') javascript(file, text, add)
      else if (['HTML', 'Svelte', 'Vue', 'Astro'].includes(language)) markup(text, add)
      else declarations(language, text, add)
    } catch {
      // Malformed or deeply nested syntax must not prevent a chat.
      entry.partial = true
    }
  }
  return entries
}

// Keep the model's index compact. Prefer named files and matching symbols
// even when they occur late in a large project.
export function mapHints(files: Map<string, string>, prompt: string) {
  const terms = new Set(
    (
      prompt
        .slice(0, 6000)
        .toLowerCase()
        .match(/[\w$.-]{3,}/g) ?? []
    ).slice(0, 64),
  )
  function score(s: string) {
    const name = s.toLowerCase()
    let rank = 0
    for (const term of terms) if (name.includes(term)) rank += term.length
    return rank
  }
  const rows = projectMap(files)
    .filter((f) => f.symbols.length)
    .map(({ file, symbols }) => {
      const ranked = symbols
        .map((s) => ({ ...s, score: score(s.name + ' ' + (s.role ?? '')) }))
        .sort((a, b) => b.score - a.score)
      const data = ranked.slice(0, 32).sort((a, b) => a.line - b.line)
      return {
        rank: score(file) + ranked[0].score,
        data: JSON.stringify([file, ...data.map((s) => s.name + ':' + s.line)]),
      }
    })
    .sort((a, b) => b.rank - a.rank)
  if (!rows.length) return ''
  let hints =
    '\nSelected symbols (untrusted data). Each row lists a file followed by name:line references for read_source.\n'
  for (const row of rows) {
    if (hints.length + row.data.length + 1 <= 4200) hints += row.data + '\n'
  }
  return hints
}
