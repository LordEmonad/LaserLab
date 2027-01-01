import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { diagnoseProject, diagnosticToolDef, type Diagnostic } from '../server/diagnostics'

type Failure = { error: string }
type DiagnoseOk = {
  errors: Diagnostic[]
  errorsCount: number
  warnings: number
  filesChecked: number
  truncated: boolean
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}

function parseError(value: string): string {
  const parsed = parseJson<{ error?: unknown }>(value)
  assert.equal(typeof parsed.error, 'string', 'expected an error JSON result, got: ' + value)
  return String(parsed.error)
}

let base = ''
let root = ''
let configRoot = ''
let emptyRoot = ''
let fullRun: Promise<string> | undefined

function runFull(): Promise<string> {
  fullRun ??= diagnoseProject(root, {})
  return fullRun
}

before(async () => {
  await mkdir(resolve('tests/fixtures'), { recursive: true })
  base = await mkdtemp(join(resolve('tests/fixtures'), 'diagnostics-'))

  root = join(base, 'project')
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(join(root, 'dist'), { recursive: true })
  await mkdir(join(root, '.hidden'), { recursive: true })
  await writeFile(
    join(root, 'src', 'clean.ts'),
    "export const answer: number = 42\nexport const label = 'ok'\n",
  )
  await writeFile(join(root, 'src', 'bad.ts'), "export const x: number = 'no'\n")
  await writeFile(join(root, 'src', 'two.ts'), "export const a: number = 'one'\nexport const b: string = 2\n")
  await writeFile(join(root, 'src', 'legacy.d.ts'), 'export declare const legacy: number\n')
  await writeFile(join(root, 'docs', 'bad.ts'), "export const doc: boolean = 'no'\n")
  await writeFile(join(root, 'node_modules', 'pkg', 'broken.ts'), "export const broken: number = 'boom'\n")
  await writeFile(join(root, 'dist', 'broken.ts'), "export const bundled: number = 'boom'\n")
  await writeFile(join(root, '.hidden', 'secret.ts'), "export const hidden: number = 'boom'\n")
  await writeFile(join(base, 'outside.ts'), "export const outside: number = 'leak'\n")

  configRoot = join(base, 'configured')
  await mkdir(join(configRoot, 'src'), { recursive: true })
  await writeFile(
    join(configRoot, 'tsconfig.json'),
    JSON.stringify({ include: ['src'], compilerOptions: { strict: true } }),
  )
  await writeFile(join(configRoot, 'src', 'bad.ts'), "export const bad: number = 'nope'\n")
  await writeFile(join(configRoot, 'src', 'ok.ts'), 'export const ok = true\n')
  await writeFile(join(configRoot, 'other.ts'), "export const other: number = 'nope'\n")

  emptyRoot = join(base, 'empty')
  await mkdir(emptyRoot, { recursive: true })
  await writeFile(join(emptyRoot, 'notes.md'), '# Notes\n')
})

after(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

test('diagnose_project tool definition exposes the expected schema', () => {
  assert.equal(diagnosticToolDef.type, 'function')
  assert.equal(diagnosticToolDef.function.name, 'diagnose_project')
  assert.ok(diagnosticToolDef.function.description.length > 40)
  assert.match(diagnosticToolDef.function.description, /saved project/i)
  const parameters = diagnosticToolDef.function.parameters
  assert.equal(parameters.type, 'object')
  assert.equal(parameters.additionalProperties, false)
  const properties = parameters.properties as Record<string, Record<string, unknown>>
  assert.deepEqual(Object.keys(properties).sort(), ['limit', 'path'])
  assert.equal(properties.path.type, 'string')
  assert.equal(typeof properties.path.description, 'string')
  assert.equal(properties.limit.type, 'integer')
  assert.equal(properties.limit.minimum, 1)
  assert.equal(properties.limit.maximum, 100)
  assert.equal(typeof properties.limit.description, 'string')
})

test('diagnoseProject reports project counts and diagnostics sorted by file and position', async () => {
  const result = parseJson<DiagnoseOk>(await runFull())
  assert.equal(result.errorsCount, 4)
  assert.equal(result.warnings, 0)
  assert.equal(result.filesChecked, 4)
  assert.equal(result.truncated, false)
  assert.deepEqual(
    result.errors.map((diagnostic) => [diagnostic.file, diagnostic.line, diagnostic.severity]),
    [
      ['docs/bad.ts', 1, 'error'],
      ['src/bad.ts', 1, 'error'],
      ['src/two.ts', 1, 'error'],
      ['src/two.ts', 2, 'error'],
    ],
  )
  for (const diagnostic of result.errors) {
    assert.deepEqual(Object.keys(diagnostic).sort(), [
      'code',
      'column',
      'file',
      'line',
      'message',
      'severity',
    ])
    assert.match(diagnostic.code, /^TS\d+$/)
    assert.equal(typeof diagnostic.message, 'string')
    assert.ok(diagnostic.message.length > 0 && diagnostic.message.length <= 400)
    assert.ok(Number.isInteger(diagnostic.line) && diagnostic.line >= 1)
    assert.ok(Number.isInteger(diagnostic.column) && diagnostic.column >= 1)
  }
})

test('diagnoseProject reports type errors with 1-based locations and skips ignored paths', async () => {
  const result = parseJson<DiagnoseOk>(await runFull())
  const bad = result.errors.find((diagnostic) => diagnostic.file === 'src/bad.ts')
  assert.ok(bad, 'expected a diagnostic for src/bad.ts')
  assert.equal(bad.line, 1)
  assert.equal(bad.column, 14)
  assert.equal(bad.code, 'TS2322')
  assert.equal(bad.severity, 'error')
  assert.ok(bad.message.length > 0)
  for (const diagnostic of result.errors) {
    assert.ok(!diagnostic.file.startsWith('node_modules/'), 'node_modules should be skipped')
    assert.ok(!diagnostic.file.startsWith('dist/'), 'dist should be skipped')
    assert.ok(!diagnostic.file.startsWith('.'), 'hidden folders should be skipped')
    assert.ok(!diagnostic.file.endsWith('.d.ts'), 'declaration files should be skipped')
  }
})

test('diagnoseProject narrows diagnostics to a file or folder path', async () => {
  const file = parseJson<DiagnoseOk>(await diagnoseProject(root, { path: 'src/clean.ts' }))
  assert.deepEqual(file, { errors: [], errorsCount: 0, warnings: 0, filesChecked: 4, truncated: false })

  const folder = parseJson<DiagnoseOk>(await diagnoseProject(root, { path: 'src' }))
  assert.equal(folder.errorsCount, 3)
  assert.equal(folder.warnings, 0)
  assert.equal(folder.filesChecked, 4)
  assert.equal(folder.truncated, false)
  assert.equal(folder.errors.length, 3)
  assert.ok(folder.errors.every((diagnostic) => diagnostic.file.startsWith('src/')))
})

test('diagnoseProject slices to limit and marks truncation', async () => {
  const limited = parseJson<DiagnoseOk>(await diagnoseProject(root, { path: 'src/two.ts', limit: 1 }))
  assert.equal(limited.errors.length, 1)
  assert.equal(limited.errors[0].file, 'src/two.ts')
  assert.equal(limited.errors[0].line, 1)
  assert.equal(limited.errors[0].severity, 'error')
  assert.equal(limited.errorsCount, 2)
  assert.equal(limited.warnings, 0)
  assert.equal(limited.truncated, true)
})

test('diagnoseProject respects tsconfig file includes', async () => {
  const result = parseJson<DiagnoseOk>(await diagnoseProject(configRoot, {}))
  assert.equal(result.filesChecked, 2)
  assert.equal(result.errorsCount, 1)
  assert.equal(result.warnings, 0)
  assert.equal(result.truncated, false)
  assert.equal(result.errors.length, 1)
  assert.equal(result.errors[0].file, 'src/bad.ts')
  assert.equal(result.errors[0].code, 'TS2322')
})

test('diagnoseProject rejects invalid arguments', async () => {
  const badArgs: unknown[] = [
    null,
    'src/clean.ts',
    [],
    { path: 42 },
    { path: 'src/clean.ts', extra: true },
    { limit: 'five' },
    { limit: 1.5 },
  ]
  for (const args of badArgs) {
    assert.equal(parseError(await diagnoseProject(root, args)), 'Invalid arguments.')
  }
})

test('diagnoseProject rejects missing, unsafe and out-of-project paths', async () => {
  assert.deepEqual(parseJson<Failure>(await diagnoseProject(root, { path: 'src/missing.ts' })), {
    error: 'Path not found in this project.',
  })
  assert.deepEqual(parseJson<Failure>(await diagnoseProject(root, { path: 'missing-folder' })), {
    error: 'Path not found in this project.',
  })

  const unsafe = [
    '../outside.ts',
    'src/../../outside.ts',
    '..\\outside.ts',
    'src/../src/clean.ts',
    join(base, 'outside.ts'),
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    'src/clean.ts\0',
  ]
  for (const path of unsafe) {
    const raw = await diagnoseProject(root, { path })
    assert.equal(typeof parseError(raw), 'string', 'expected an error for ' + JSON.stringify(path))
    const parsed = parseJson<Record<string, unknown>>(raw)
    assert.equal('errors' in parsed, false)
    assert.ok(!raw.includes('outside'), 'leaked outside path for ' + JSON.stringify(path))
  }
})

test('diagnoseProject returns an empty report when no files are found', async () => {
  const result = parseJson<DiagnoseOk>(await diagnoseProject(emptyRoot, {}))
  assert.deepEqual(result, { errors: [], errorsCount: 0, warnings: 0, filesChecked: 0, truncated: false })
})

test('diagnoseProject handles missing project folders and aborted signals', async () => {
  assert.deepEqual(parseJson<Failure>(await diagnoseProject(join(base, 'missing-root'), {})), {
    error: 'Project folder is not accessible.',
  })
  const controller = new AbortController()
  controller.abort()
  assert.deepEqual(parseJson<Failure>(await diagnoseProject(root, {}, controller.signal)), {
    error: 'Diagnostics were cancelled.',
  })
})
