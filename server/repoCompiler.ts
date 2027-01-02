import { readFileSync, readdirSync } from 'node:fs'
import { posix } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import ts from 'typescript'
import type { RepoFinding, RepoScan } from '../repository.ts'
import { pathIndex, resolveLocal } from './repoScan.ts'

const root = '/project/'
const lib = '/standard/'
const limit = 8 * 1024 * 1024
const count = (n: number, noun: string) => String(n) + ' ' + noun + (n === 1 ? '' : 's')
const typed = /\.[cm]?tsx?$/i
const data = /\.jsonc?$/i
const declaration = /\.d\.[cm]?ts$/i
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  moduleDetection: ts.ModuleDetectionKind.Force,
  allowJs: true,
  checkJs: false,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  noEmit: true,
  noFallthroughCasesInSwitch: true,
  skipLibCheck: true,
  types: [],
  typeRoots: [],
}

function compiler(files: Map<string, string>, names: string[], index: ReturnType<typeof pathIndex>) {
  const virtual = new Map(names.map((file) => [root + file, files.get(file)!]))
  // Only bundled TypeScript declarations are read from disk. All filesystem
  // callbacks consulted for project imports and references use the map below.
  const libraryURL = new URL('.', import.meta.resolve('typescript'))
  for (const name of readdirSync(libraryURL)) {
    if (/^lib(?:\.[a-z0-9.-]+)?\.d\.ts$/.test(name)) {
      virtual.set(lib + name, readFileSync(new URL(name, libraryURL), 'utf8'))
    }
  }
  const host: ts.CompilerHost = {
    getDefaultLibFileName: (opts) => lib + ts.getDefaultLibFileName(opts),
    getCurrentDirectory: () => root,
    getCanonicalFileName: (name) => name,
    getNewLine: () => '\n',
    useCaseSensitiveFileNames: () => true,
    readFile: (name) => virtual.get(name),
    fileExists: (name) => virtual.has(name),
    getSourceFile(name, version) {
      const content = virtual.get(name)
      if (content === undefined) return
      return ts.createSourceFile(name, content, version, true)
    },
    getDirectories: () => [],
    writeFile() {
      throw new Error('Compiler output disabled')
    },
    resolveModuleNames(specs, containingFile) {
      return specs.map((spec) => {
        const resolved = resolveLocal(files, index, containingFile.slice(root.length), spec)
        if (!resolved?.file || resolved.correctedSpec || !virtual.has(root + resolved.file)) return
        const extension = declaration.test(resolved.file)
          ? '.d' + posix.extname(resolved.file)
          : posix.extname(resolved.file)
        return { resolvedFileName: root + resolved.file, extension, isExternalLibraryImport: false }
      })
    },
    resolveTypeReferenceDirectives: (names) => names.map(() => undefined),
  }
  return ts.createProgram(
    names.filter((n) => !data.test(n)).map((n) => root + n),
    options,
    host,
  )
}

const hints: Record<number, [string, string]> = {
  1005: ['Missing syntax token', 'Inspect the delimiter, punctuation or keyword at this location.'],
  1109: ['Expression expected', 'Complete the expression and check the preceding operator.'],
  1128: [
    'Unexpected declaration or statement',
    'Check for an extra closing delimiter or incomplete statement.',
  ],
  2304: ['Unresolved identifier', 'Check for a missing declaration, import or ambient type.'],
  2305: ['Missing named export', 'Compare this named import with the exports of its local module.'],
  2322: ['Type assignment mismatch', 'Compare the assigned value with the declared target type.'],
  2339: ['Unknown property', 'Check the property spelling and narrow the receiver before reading it.'],
  2345: ['Argument type mismatch', 'Match this argument to the parameter type of the called function.'],
  2349: [
    'Expression is not callable',
    'Confirm the value is a function and narrow its type before the call.',
  ],
  2367: ['Incompatible comparison', 'The compared types have no overlapping values. Check the condition.'],
  2393: ['Duplicate implementation', 'Remove the redundant function body or use overload signatures.'],
  2451: ['Conflicting declaration', 'Check for duplicate bindings in the same block.'],
  2532: ['Possibly undefined value', 'Guard the value or provide a fallback before accessing it.'],
  2551: ['Likely property typo', 'Check nearby property names on the receiver type.'],
  2552: ['Likely identifier typo', 'Compare the identifier with similarly spelled declarations in scope.'],
  2554: ['Incorrect argument count', 'Check the number of required and optional function parameters.'],
  2724: ['Likely export typo', 'Check the exact spelling of the symbol exported by the target module.'],
  18047: ['Possibly null value', 'Check for null before accessing the value.'],
  18048: ['Possibly undefined value', 'Check for undefined before accessing the value.'],
}
const ambient =
  /^(?:process|Buffer|require|module|exports|__dirname|__filename|global|setImmediate|clearImmediate|describe|it|test|expect|beforeAll|beforeEach|afterAll|afterEach|vi|jest|Deno|Bun|NodeJS|JSX|React|chrome|browser)$/

// Missing package declarations erase inherited members. Only skip this
// secondary diagnostic when the receiver is the subclass's own this/super.
function unavailableBase(program: ts.Program, sf: ts.SourceFile, offset: number) {
  let node: ts.Node = sf
  for (;;) {
    const child = ts.forEachChild(node, (n) => (n.pos <= offset && n.end > offset ? n : undefined))
    if (!child) break
    node = child
  }
  const access = node.parent
  if (
    !access ||
    !ts.isPropertyAccessExpression(access) ||
    ![ts.SyntaxKind.ThisKeyword, ts.SyntaxKind.SuperKeyword].includes(access.expression.kind)
  )
    return false
  const cls = ts.findAncestor(access, ts.isClassLike)
  const base = cls?.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
  return !!base && !!(program.getTypeChecker().getTypeAtLocation(base.expression).flags & ts.TypeFlags.Any)
}

// Honor a root tsconfig's simple source directories. Never expand a path on
// disk. Complex glob/project-reference profiles fall back to all captured TS.
function declaredRoots(files: Map<string, string>) {
  const text = files.get('tsconfig.json')
  if (!text) return []
  const include: unknown = ts.parseConfigFileTextToJson('tsconfig.json', text).config?.include
  if (
    !Array.isArray(include) ||
    include.length > 64 ||
    !include.every((n) => typeof n === 'string' && /^(?:\.\/)?[\w/-]+(?:\/\*\*\/\*)?$/.test(n))
  )
    return []
  const dirs = include.map(
    (name) =>
      name
        .replace(/^\.\//, '')
        .replace(/\/\*\*\/\*$/, '')
        .replace(/\/$/, '') + '/',
  )
  return [...files.keys()].some((key) => typed.test(key) && dirs.some((dir) => key.startsWith(dir)))
    ? dirs
    : []
}

function scan(files: Map<string, string>, truncated: boolean, excluded: number, compare = false): RepoScan {
  const checks: RepoScan['checks'] = [],
    findings: RepoFinding[] = []
  let reported = 0
  const index = pathIndex(files)
  const source: string[] = [],
    json: string[] = []
  let sourceBytes = 0,
    dataBytes = 0,
    omitted = excluded
  const priority = (name: string) => (name.startsWith('src/') ? 0 : 1)
  const sorted = [...files.keys()].sort((a, b) => priority(a) - priority(b) || (a < b ? -1 : a > b ? 1 : 0))
  for (const file of sorted) {
    const size = Buffer.byteLength(files.get(file)!)
    if (data.test(file) && dataBytes + size <= limit) {
      json.push(file)
      dataBytes += size
    } else if (!data.test(file) && source.length < 1200 && sourceBytes + size <= limit) {
      source.push(file)
      sourceBytes += size
    } else {
      truncated = true
      omitted++
    }
  }
  function add(
    file: string,
    line: number,
    column: number,
    code: string,
    title: string,
    detail: string,
    severity: RepoFinding['severity'] = 'high',
  ) {
    reported++
    // Interactive reports stay short. An edit comparison must also catch
    // regressions beyond the visible findings. Fail closed at the larger bound.
    if (findings.length >= (compare ? 10000 : 200)) {
      truncated = true
      return
    }
    findings.push({ file, line, column, code, severity, title, detail })
  }
  function record(name: string, total: number, start: number, initial: number, detail: string) {
    const n = reported - initial
    checks.push({
      name,
      status: n ? 'failed' : total ? 'passed' : 'skipped',
      elapsedMs: Math.round(performance.now() - start),
      detail: detail + (n ? ' ' + count(n, 'diagnostic') + '.' : ''),
    })
  }
  const start = performance.now()
  for (const file of json) {
    const text = files.get(file)!.replace(/^\uFEFF/, '')
    let offset: number | undefined
    const config = /(?:^|\/)[jt]sconfig[\w.-]*\.json$/i.test(file) || /\.jsonc$/i.test(file)
    if (config) {
      // Parse JSONC syntax only. Do not resolve extends, plugins or include globs.
      const parsed = ts.parseConfigFileTextToJson(file, text)
      if (parsed.error) offset = parsed.error.start ?? 0
    } else {
      try {
        const obj = JSON.parse(text)
        if (
          posix.basename(file) === 'package.json' &&
          (!obj ||
            typeof obj !== 'object' ||
            Array.isArray(obj) ||
            (obj.scripts !== undefined &&
              (!obj.scripts ||
                typeof obj.scripts !== 'object' ||
                Array.isArray(obj.scripts) ||
                Object.values(obj.scripts).some((v) => typeof v !== 'string'))))
        ) {
          add(
            file,
            1,
            1,
            'package-shape',
            'Invalid package manifest',
            'Use a JSON object and supply a string command for each script.',
          )
        }
      } catch (error) {
        const match = error instanceof Error && error.message.match(/\bposition (\d+)/)
        offset = match ? Number(match[1]) : text.length
      }
    }
    if (offset !== undefined) {
      const rows = text.slice(0, offset).split(/\r\n?|\n/)
      add(
        file,
        rows.length,
        rows.at(-1)!.length + 1,
        'json-syntax',
        config ? 'Invalid JSON configuration' : 'Invalid JSON',
        'Check commas, quotes and closing delimiters near this location.',
      )
    }
  }
  record(
    'JSON and manifests',
    json.length,
    start,
    0,
    count(json.length, 'file') + ' parsed. JS and TS configs allow comments and trailing commas.',
  )
  let initial = reported
  const build = performance.now()
  const program = source.length ? compiler(files, source.concat(json), index) : undefined
  function diagnose(file: string, sf: ts.SourceFile, diagnostic: ts.Diagnostic, syntax: boolean) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) return
    const { line, character } = sf.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
    const [title, detail] =
      hints[diagnostic.code] ??
      (syntax
        ? ['Source syntax error', 'Check syntax and token boundaries near this position.']
        : [
            'TypeScript diagnostic',
            'Review the TypeScript diagnostic code at this location under the isolated type profile.',
          ])
    add(file, line + 1, character + 1, 'TS' + diagnostic.code, title, detail)
  }
  const parsed: ts.SourceFile[] = []
  for (const file of source) {
    const sf = program?.getSourceFile(root + file)
    if (!sf) {
      truncated = true
      omitted++
      continue
    }
    parsed.push(sf)
    for (const diag of program!.getSyntacticDiagnostics(sf)) diagnose(file, sf, diag, true)
  }
  record(
    'JavaScript and TypeScript syntax',
    parsed.length,
    build,
    initial,
    count(parsed.length, 'source file') + ' parsed with TypeScript ' + ts.version + '.',
  )
  initial = reported
  const graph = performance.now()
  let relative = 0,
    skipped = 0
  for (const sf of parsed) {
    const file = sf.fileName.slice(root.length)
    function visit(node: ts.Node) {
      let arg: ts.Node | undefined
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) arg = node.moduleSpecifier
      else if (ts.isExternalModuleReference(node)) arg = node.expression
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) arg = node.argument.literal
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      )
        arg = node.arguments[0]
      if (arg) {
        const match = ts.isStringLiteralLike(arg) ? resolveLocal(files, index, file, arg.text) : undefined
        if (!match || (!match.file && ts.isStringLiteralLike(arg) && data.test(arg.text))) skipped++
        else {
          relative++
          const { line, character } = sf.getLineAndCharacterOfPosition(arg.getStart(sf))
          if (!match.file)
            add(
              file,
              line + 1,
              character + 1,
              'import-missing',
              'Unresolved local import',
              'No matching source was captured. Check the relative path, generated files and snapshot exclusions.',
            )
          else if (match.correctedSpec)
            add(
              file,
              line + 1,
              character + 1,
              'import-case',
              'Import path casing mismatch',
              'The relative path differs in case from a captured module. Case-sensitive builds can fail.',
            )
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  record(
    'Relative imports',
    relative,
    graph,
    initial,
    count(relative, 'literal source reference') +
      ' checked. ' +
      count(skipped, 'package, dynamic or asset reference') +
      ' outside this check.',
  )
  initial = reported
  const semantics = performance.now()
  let suppressed = 0,
    typedFiles = 0,
    outside = 0
  const dirs = declaredRoots(files)
  for (const sf of parsed) {
    const file = sf.fileName.slice(root.length)
    if (!typed.test(file) || declaration.test(file)) continue
    if (dirs.length && !dirs.some((dir) => file.startsWith(dir))) {
      outside++
      continue
    }
    typedFiles++
    for (const d of program!.getSemanticDiagnostics(sf)) {
      // Bare packages, project plugins and ambient types are not installed.
      // Missing relative imports are independently checked above, including JS.
      const slice = sf.text.slice(d.start ?? 0, (d.start ?? 0) + (d.length ?? 0))
      if (
        [2307, 2688, 2792, 7016, 2875, 2882, 7005, 7006, 7008, 7010, 7011, 7019, 7026, 7031, 7034].includes(
          d.code,
        ) ||
        (d.code === 2339 && unavailableBase(program!, sf, d.start ?? 0)) ||
        ([2304, 2503, 2552, 2580, 2582, 2591, 2593].includes(d.code) && ambient.test(slice)) ||
        (d.code === 2339 &&
          ['env', 'glob', 'globEager', 'hot'].includes(slice) &&
          sf.text.slice(Math.max(0, (d.start ?? 0) - 12), d.start).endsWith('import.meta.'))
      ) {
        suppressed++
        continue
      }
      diagnose(file, sf, d, false)
    }
  }
  record(
    'TypeScript types',
    typedFiles,
    semantics,
    initial,
    count(typedFiles, 'TS file') +
      ' checked with ES2023, DOM and strict null checks. No host packages, project plugins or custom aliases. ' +
      count(suppressed, 'module, implicit-any or ambient diagnostic') +
      ' filtered.' +
      (outside
        ? ' ' + count(outside, 'file') + ' outside declared source roots received syntax checks only.'
        : ''),
  )
  if (omitted || truncated)
    checks.push({
      name: 'Coverage limits',
      status: 'skipped',
      detail:
        count(omitted, 'file') +
        ' outside scanner coverage. ' +
        (truncated
          ? 'Partial scan. Limits are 1,200 source files, 8 MiB each for code and JSON, and 200 displayed findings.'
          : 'Other languages are inventoried only.'),
    })
  findings.sort((a, b) =>
    a.file < b.file
      ? -1
      : a.file > b.file
        ? 1
        : a.line - b.line || (a.column ?? 0) - (b.column ?? 0) || a.code.localeCompare(b.code, 'en'),
  )
  return { checks, findings, ...(truncated ? { truncated: true } : {}) }
}

if (parentPort)
  parentPort.postMessage(
    scan(workerData.files, workerData.truncated, workerData.excluded, workerData.compare),
  )
