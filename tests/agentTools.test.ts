import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  AGENT_TOOL_NAMES,
  agentToolDefs,
  globFilesTool,
  grepFilesTool,
  readFileTool,
  runShellTool,
} from '../server/agentTools'

const WIN = process.platform === 'win32'

type Failure = { error: string }
type ReadOk = {
  path: string
  content: string
  startLine: number
  endLine: number
  totalLines: number
  truncated: boolean
}
type GlobOk = { files: string[]; truncated: boolean }
type GrepOk = { matches: Array<{ file: string; line: number; text: string }>; truncated: boolean }
type ShellOk = { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; aborted?: true }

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

before(async () => {
  await mkdir(resolve('tests/fixtures'), { recursive: true })
  base = await mkdtemp(join(resolve('tests/fixtures'), 'agenttools-'))
  root = join(base, 'project')
  await mkdir(join(root, 'src', 'lib'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(join(root, 'dist'), { recursive: true })
  await mkdir(join(root, '.hidden'), { recursive: true })
  await writeFile(join(base, 'outside.txt'), "const needle = 'outside secret'\n")
  await writeFile(join(root, 'README.md'), '# Readme\nneedle at root\n')
  await writeFile(join(root, 'notes.md'), 'notes without the word\n')
  await writeFile(
    join(root, 'src', 'a.ts'),
    "export const alpha = 1\nexport const beta = 2\nconst needle = 'find me'\n",
  )
  await writeFile(join(root, 'src', 'lib', 'deep.ts'), "export function deep() {\n  return 'needle'\n}\n")
  await writeFile(join(root, 'src', 'view.tsx'), "export const View = () => 'needle'\n")
  await writeFile(join(root, 'src', 'notes.md'), '# Src notes\nneedle in src markdown\n')
  await writeFile(join(root, 'docs', 'guide.md'), '# Guide\nNEEDLE upper\n')
  await writeFile(join(root, 'node_modules', 'pkg', 'index.ts'), "export const ignored = 'needle'\n")
  await writeFile(join(root, 'dist', 'bundle.ts'), "export const bundled = 'needle'\n")
  await writeFile(join(root, '.hidden', 'secret.ts'), "export const hidden = 'needle'\n")
  await writeFile(join(root, 'binary.bin'), Buffer.from([0x00, 0x01, 0x02, 0xff]))
  await writeFile(join(root, 'bad-utf8.bin'), Buffer.from([0x68, 0x69, 0xc3, 0x28]))
  await writeFile(join(root, 'lines.txt'), 'one\ntwo\nthree\nfour\nfive\n')
  await writeFile(
    join(root, 'many.txt'),
    Array.from({ length: 2105 }, (_, i) => 'line ' + (i + 1)).join('\n') + '\n',
  )
  await writeFile(join(root, 'literal.txt'), 'literal (test) [x]\n')
  await writeFile(join(root, 'long.txt'), 'truncate-me ' + 'x'.repeat(600) + '\n')
})

after(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

test('agent tool definitions match exported names and JSON schema shape', () => {
  assert.equal(agentToolDefs.length, 4)
  assert.deepEqual(
    agentToolDefs.map((def) => def.function.name),
    [...AGENT_TOOL_NAMES],
  )
  for (const def of agentToolDefs) {
    assert.equal(def.type, 'function')
    assert.ok(def.function.description.length > 30)
    assert.equal(def.function.parameters.type, 'object')
    assert.equal(typeof def.function.parameters.properties, 'object')
  }
})

test('read_file returns numbered lines and window metadata', async () => {
  const result = parseJson<ReadOk>(await readFileTool(root, { path: 'src/a.ts' }))
  assert.deepEqual(result, {
    path: 'src/a.ts',
    content: "   1| export const alpha = 1\n   2| export const beta = 2\n   3| const needle = 'find me'",
    startLine: 1,
    endLine: 3,
    totalLines: 3,
    truncated: false,
  })

  const window = parseJson<ReadOk>(await readFileTool(root, { path: 'src/a.ts', offset: 2, limit: 1 }))
  assert.equal(window.content, '   2| export const beta = 2')
  assert.equal(window.startLine, 2)
  assert.equal(window.endLine, 2)
  assert.equal(window.totalLines, 3)
  assert.equal(window.truncated, true)

  const tail = parseJson<ReadOk>(await readFileTool(root, { path: 'lines.txt', offset: 4 }))
  assert.equal(tail.content, '   4| four\n   5| five')
  assert.equal(tail.startLine, 4)
  assert.equal(tail.endLine, 5)
  assert.equal(tail.totalLines, 5)
  assert.equal(tail.truncated, false)

  const windowsPath = parseJson<ReadOk>(await readFileTool(root, { path: 'src\\a.ts' }))
  assert.equal(windowsPath.path, 'src/a.ts')
})

test('read_file defaults to 400 lines and clamps limit to 2000', async () => {
  const first = parseJson<ReadOk>(await readFileTool(root, { path: 'many.txt' }))
  assert.equal(first.totalLines, 2105)
  assert.equal(first.startLine, 1)
  assert.equal(first.endLine, 400)
  assert.equal(first.truncated, true)
  assert.equal(first.content.split('\n').length, 400)
  assert.ok(first.content.endsWith(' 400| line 400'))

  const clamped = parseJson<ReadOk>(await readFileTool(root, { path: 'many.txt', limit: 5000 }))
  assert.equal(clamped.startLine, 1)
  assert.equal(clamped.endLine, 2000)
  assert.equal(clamped.truncated, true)
  assert.equal(clamped.content.split('\n').length, 2000)

  const lastPage = parseJson<ReadOk>(await readFileTool(root, { path: 'many.txt', offset: 2100 }))
  assert.equal(lastPage.startLine, 2100)
  assert.equal(lastPage.endLine, 2105)
  assert.equal(lastPage.truncated, false)
  assert.ok(lastPage.content.startsWith('2100| line 2100'))
})

test('read_file reports missing files, directories, binaries and bad arguments', async () => {
  assert.deepEqual(parseJson<Failure>(await readFileTool(root, { path: 'nope.txt' })), {
    error: 'File not found or not readable.',
  })
  assert.deepEqual(parseJson<Failure>(await readFileTool(root, { path: 'src' })), {
    error: 'This path is a directory. Use path without a file name or glob_files.',
  })

  for (const path of ['binary.bin', 'bad-utf8.bin']) {
    const parsed = parseJson<Record<string, unknown>>(await readFileTool(root, { path }))
    assert.equal(typeof parsed.error, 'string', path + ' should be rejected as binary')
    assert.equal('content' in parsed, false)
  }

  assert.equal(parseError(await readFileTool(root, { path: 'src/a.ts', offset: 0 })), 'Invalid arguments.')
  assert.equal(parseError(await readFileTool(root, { path: 'src/a.ts', limit: 0 })), 'Invalid arguments.')
  const extraArgs = { path: 'src/a.ts', extra: true }
  assert.equal(parseError(await readFileTool(root, extraArgs)), 'Invalid arguments.')
})

test('read_file rejects traversal, absolute paths and NUL bytes', async () => {
  const attempts = [
    '../outside.txt',
    'src/../../outside.txt',
    '..\\outside.txt',
    join(base, 'outside.txt'),
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    'src/a.ts\0',
  ]
  for (const path of attempts) {
    const raw = await readFileTool(root, { path })
    assert.equal(typeof parseError(raw), 'string')
    assert.ok(!raw.includes('outside secret'), 'leaked file outside root for ' + JSON.stringify(path))
    const parsed = parseJson<Record<string, unknown>>(raw)
    assert.equal('content' in parsed, false)
  }
})

test('glob_files matches nested patterns and skips ignored folders and hidden files', async () => {
  const ts = parseJson<GlobOk>(await globFilesTool(root, { pattern: '**/*.ts' }))
  assert.deepEqual(ts, { files: ['src/a.ts', 'src/lib/deep.ts'], truncated: false })

  const md = parseJson<GlobOk>(await globFilesTool(root, { pattern: '*.md' }))
  assert.deepEqual(md.files, ['README.md', 'notes.md'])

  const nestedMd = parseJson<GlobOk>(await globFilesTool(root, { pattern: '**/*.md' }))
  assert.deepEqual(nestedMd.files, ['README.md', 'docs/guide.md', 'notes.md', 'src/notes.md'])

  const braced = parseJson<GlobOk>(await globFilesTool(root, { pattern: '{src,docs}/**/*.{ts,md}' }))
  assert.deepEqual(braced.files, ['docs/guide.md', 'src/a.ts', 'src/lib/deep.ts', 'src/notes.md'])

  const hidden = parseJson<GlobOk>(await globFilesTool(root, { pattern: '.hidden/**' }))
  assert.deepEqual(hidden.files, ['.hidden/secret.ts'])

  const scoped = parseJson<GlobOk>(await globFilesTool(root, { pattern: '*.md', path: 'docs' }))
  assert.deepEqual(scoped.files, ['docs/guide.md'])
})

test('glob_files applies limits, reports truncation and rejects bad patterns', async () => {
  const limited = parseJson<GlobOk>(await globFilesTool(root, { pattern: '**/*', limit: 2 }))
  assert.equal(limited.files.length, 2)
  assert.equal(limited.truncated, true)
  assert.deepEqual(limited.files, [...limited.files].sort())

  const full = parseJson<GlobOk>(await globFilesTool(root, { pattern: '**/*' }))
  assert.equal(full.truncated, false)
  assert.ok(full.files.length > 2)
  assert.ok(full.files.every((file) => !file.startsWith('node_modules/') && !file.startsWith('dist/')))
  assert.ok(full.files.every((file) => !file.startsWith('.')))
  assert.deepEqual(full.files, [...full.files].sort())

  for (const pattern of ['{a,b', '../*.ts', '', '/abs/*.ts', 'a}']) {
    assert.equal(parseError(await globFilesTool(root, { pattern })), 'Invalid pattern.', pattern)
  }
  assert.equal(
    parseError(await globFilesTool(root, { pattern: '*.ts', path: '../' })),
    'Folder not found or not accessible.',
  )
})

test('grep_files searches with regex, literal, case sensitivity and include filters', async () => {
  const regex = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle' }))
  assert.equal(regex.truncated, false)
  assert.deepEqual(regex.matches.map((match) => match.file).sort(), [
    'README.md',
    'docs/guide.md',
    'src/a.ts',
    'src/lib/deep.ts',
    'src/notes.md',
    'src/view.tsx',
  ])
  const inA = regex.matches.find((match) => match.file === 'src/a.ts')
  assert.deepEqual(inA, { file: 'src/a.ts', line: 3, text: "const needle = 'find me'" })
  const inDeep = regex.matches.find((match) => match.file === 'src/lib/deep.ts')
  assert.deepEqual(inDeep, { file: 'src/lib/deep.ts', line: 2, text: "return 'needle'" })

  const literal = parseJson<GrepOk>(await grepFilesTool(root, { pattern: '(test) [x]', literal: true }))
  assert.deepEqual(literal.matches, [{ file: 'literal.txt', line: 1, text: 'literal (test) [x]' }])
  const asRegex = parseJson<GrepOk>(await grepFilesTool(root, { pattern: '(test) [x]' }))
  assert.deepEqual(asRegex.matches, [])

  const sensitive = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'NEEDLE', caseSensitive: true }))
  assert.deepEqual(sensitive.matches, [{ file: 'docs/guide.md', line: 2, text: 'NEEDLE upper' }])
  const insensitive = parseJson<GrepOk>(
    await grepFilesTool(root, { pattern: 'NEEDLE', caseSensitive: false }),
  )
  assert.equal(insensitive.matches.length, regex.matches.length)

  const tsOnly = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', include: '*.ts' }))
  assert.deepEqual(tsOnly.matches.map((match) => match.file).sort(), ['src/a.ts', 'src/lib/deep.ts'])
  const tsxOnly = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', include: 'src/**/*.tsx' }))
  assert.deepEqual(tsxOnly.matches, [
    { file: 'src/view.tsx', line: 1, text: "export const View = () => 'needle'" },
  ])
  const mdOnly = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', include: '*.md' }))
  assert.deepEqual(mdOnly.matches.map((match) => match.file).sort(), [
    'README.md',
    'docs/guide.md',
    'src/notes.md',
  ])
  const hidden = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', include: '.hidden/*.ts' }))
  assert.deepEqual(hidden.matches, [
    { file: '.hidden/secret.ts', line: 1, text: "export const hidden = 'needle'" },
  ])
})

test('grep_files narrows by path, trims long lines and enforces limits', async () => {
  const folder = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', path: 'src/lib' }))
  assert.deepEqual(folder.matches, [{ file: 'src/lib/deep.ts', line: 2, text: "return 'needle'" }])

  const single = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', path: 'src/a.ts' }))
  assert.deepEqual(single.matches, [{ file: 'src/a.ts', line: 3, text: "const needle = 'find me'" }])

  const long = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'truncate-me' }))
  assert.equal(long.matches.length, 1)
  assert.equal(long.matches[0].text.length, 400)
  assert.ok(long.matches[0].text.startsWith('truncate-me '))
  assert.equal(long.matches[0].line, 1)

  const limited = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'needle', limit: 1 }))
  assert.equal(limited.matches.length, 1)
  assert.equal(limited.truncated, true)

  const exact = parseJson<GrepOk>(await grepFilesTool(root, { pattern: 'alpha', limit: 1 }))
  assert.equal(exact.matches.length, 1)
  assert.equal(exact.truncated, false)
})

test('grep_files rejects invalid regex, missing paths and bad arguments', async () => {
  assert.deepEqual(parseJson<Failure>(await grepFilesTool(root, { pattern: '(' })), {
    error: 'Invalid pattern.',
  })
  assert.deepEqual(parseJson<Failure>(await grepFilesTool(root, { pattern: '[' })), {
    error: 'Invalid pattern.',
  })
  assert.equal(
    parseError(await grepFilesTool(root, { pattern: 'needle', path: '../outside.txt' })),
    'Path must be relative to the project folder.',
  )
  assert.equal(
    parseError(await grepFilesTool(root, { pattern: 'needle', path: 'missing' })),
    'Path not found or not readable.',
  )
  assert.equal(
    parseError(await grepFilesTool(root, { pattern: 'needle', include: '{bad' })),
    'Invalid include pattern.',
  )
  assert.equal(parseError(await grepFilesTool(root, { pattern: 'needle', limit: 0 })), 'Invalid arguments.')
})

test('run_shell refuses when shell access is not granted and runs nothing', async () => {
  const marker = join(root, 'should-not-exist.txt')
  const raw = await runShellTool(root, { command: `echo nope > "${marker}"` }, { allowed: false })
  assert.deepEqual(parseJson<Failure>(raw), {
    error: 'Shell access was not granted for this turn. Ask the user to enable command permission.',
  })
  await assert.rejects(readFile(marker))
})

test('run_shell runs commands, reports exit codes and hides secret environment variables', async () => {
  const echo = parseJson<ShellOk>(
    await runShellTool(root, { command: 'echo hello-agent' }, { allowed: true }),
  )
  assert.equal(echo.exitCode, 0)
  assert.match(echo.stdout, /hello-agent/)
  assert.equal(echo.stderr, '')
  assert.equal(echo.timedOut, false)
  assert.equal(echo.aborted, undefined)

  const failed = parseJson<ShellOk>(await runShellTool(root, { command: 'exit 3' }, { allowed: true }))
  assert.equal(failed.exitCode, 3)
  assert.equal(failed.timedOut, false)
  assert.equal('error' in failed, false)

  const secret = 'agent-tools-secret-value-12345'
  const previous = process.env.FORTYTWO_API_KEY
  process.env.FORTYTWO_API_KEY = secret
  try {
    const command = WIN ? 'echo %FORTYTWO_API_KEY%' : 'echo "$FORTYTWO_API_KEY"'
    const envResult = parseJson<ShellOk>(await runShellTool(root, { command }, { allowed: true }))
    assert.equal(envResult.exitCode, 0)
    assert.ok(!envResult.stdout.includes(secret), 'secret leaked into stdout: ' + envResult.stdout)
    assert.ok(!envResult.stderr.includes(secret), 'secret leaked into stderr: ' + envResult.stderr)
  } finally {
    if (previous === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = previous
  }

  assert.equal(
    parseError(await runShellTool(root, { command: 'x'.repeat(4001) }, { allowed: true })),
    'Invalid arguments.',
  )
  assert.equal(parseError(await runShellTool(root, { command: '' }, { allowed: true })), 'Invalid arguments.')
  const missingCwd = parseError(
    await runShellTool(join(root, 'missing-folder'), { command: 'echo hi' }, { allowed: true }),
  )
  assert.match(missingCwd, /Unable to start shell/)
})

test('run_shell kills the process tree on timeout', { timeout: 20000 }, async () => {
  const command = WIN ? 'ping -n 6 127.0.0.1 > nul' : 'sleep 5'
  const started = Date.now()
  const result = parseJson<ShellOk>(
    await runShellTool(root, { command, timeoutSeconds: 1 }, { allowed: true }),
  )
  const elapsed = Date.now() - started
  assert.equal(result.timedOut, true)
  assert.notEqual(result.exitCode, 0)
  assert.equal(result.aborted, undefined)
  assert.ok(elapsed < 4500, 'timeout should kill the command quickly, took ' + elapsed + 'ms')
})

test('run_shell aborts when the signal fires or is already aborted', { timeout: 20000 }, async () => {
  const pre = new AbortController()
  pre.abort()
  const preResult = parseJson<ShellOk>(
    await runShellTool(root, { command: 'echo should-not-run' }, { allowed: true, signal: pre.signal }),
  )
  assert.deepEqual(preResult, { exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true })

  const command = WIN ? 'ping -n 6 127.0.0.1 > nul' : 'sleep 5'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 250)
  const started = Date.now()
  try {
    const result = parseJson<ShellOk>(
      await runShellTool(root, { command, timeoutSeconds: 30 }, { allowed: true, signal: controller.signal }),
    )
    const elapsed = Date.now() - started
    assert.equal(result.aborted, true)
    assert.equal(result.timedOut, false)
    assert.notEqual(result.exitCode, 0)
    assert.ok(elapsed < 4500, 'abort should stop the command quickly, took ' + elapsed + 'ms')
  } finally {
    clearTimeout(timer)
  }
})
