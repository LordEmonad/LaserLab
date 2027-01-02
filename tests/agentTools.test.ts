import assert from 'node:assert/strict'
import { redact } from '../server/modelPrivacy'
import { after, before, test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  AGENT_TOOL_NAMES,
  agentToolDefs,
  globFilesTool,
  grepFilesTool,
  readFileTool,
  runShellTool,
  shellReceipt,
  shellTimeoutSeconds,
  shellResultPreview,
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
  const shell = agentToolDefs.find((d) => d.function.name === 'run_shell')!
  assert(shell.function.description.includes(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'))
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

test('redaction preserves numbered source after a colon and hides Windows paths', async () => {
  const source = '// All commands included:\nexport const active = true\n'
  const path = 'description.ts'
  await writeFile(join(root, path), source)
  try {
    const raw = await readFileTool(root, { path })
    assert.equal(redact(raw, ''), raw)
    assert.match(JSON.parse(raw).content, /included:\n   2\| export const active/)
    const local = 'C:\\Examples\\person\\project'
    for (const text of [local, 'source=' + local, JSON.stringify({ path: local })]) {
      const value = redact(text, '')
      assert.match(value, /\[local path\]/)
      assert(!value.includes('person'))
    }
  } finally {
    await rm(join(root, path))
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
  const output: string[] = []
  const raw = await runShellTool(
    root,
    { command: `echo nope > "${marker}"` },
    { allowed: false, onOutput: (text) => output.push(text) },
  )
  assert.deepEqual(output, [])
  assert.deepEqual(shellResultPreview(raw), { text: 'Shell access was not granted.', problem: true })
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

  const quoted = parseJson<ShellOk>(
    await runShellTool(
      root,
      {
        command: 'node -e "console.log(process.argv[1] + \' works\')" "two words"',
      },
      { allowed: true },
    ),
  )
  assert.equal(quoted.exitCode, 0, quoted.stderr)
  assert.equal(quoted.stdout.trim(), 'two words works')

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

test(
  'run_shell streams complete lines before exit and masks credentials across writes',
  { timeout: 20000 },
  async () => {
    const original = process.env.FORTYTWO_API_KEY
    const key = 'synthetic-provider-for-live-preview'
    process.env.FORTYTWO_API_KEY = key
    const updates: string[] = []
    try {
      // The command waits for a live observation before it completes the key.
      await writeFile(
        join(root, 'watch.cjs'),
        [
          "const fs = require('node:fs')",
          "process.stdout.write('started\\r\\nsynthetic-provider-')",
          "process.stderr.write('first warning\\n')",
          'const check = setInterval(() => {',
          "  if (!fs.existsSync('observed')) return",
          '  clearInterval(check)',
          "  process.stdout.write('for-live-preview\\n')",
          "  process.stderr.write('password=another-secret\\n')",
          "  const boundary = '-'.repeat(5)",
          "  process.stderr.write(boundary + 'BEGIN PRIVATE KEY' + boundary + '\\nprivate-content\\n' + boundary + 'END PRIVATE KEY' + boundary + '\\n')",
          "  process.stdout.write('\\x1b[32mfinished\\x1b[0m\\nunfinished')",
          '}, 25)',
        ].join('\n'),
      )
      const result = parseJson<ShellOk>(
        await runShellTool(
          root,
          { command: 'node watch.cjs', timeoutSeconds: 10 },
          {
            allowed: true,
            onOutput(snapshot) {
              updates.push(snapshot)
              if (snapshot.includes('started') && process.env.FORTYTWO_API_KEY === key) {
                process.env.FORTYTWO_API_KEY = 'updated-fixture'
                writeFileSync(join(root, 'observed'), 'seen')
              }
            },
          },
        ),
      )
      assert.equal(result.exitCode, 0)
      assert.ok(updates.length >= 2)
      assert.ok(updates.some((value) => value.includes('stdout\nstarted') && !value.includes('finished')))
      for (const snapshot of updates) {
        assert.doesNotMatch(
          snapshot,
          /synthetic-provider|for-live-preview|another-secret|private-content|\x1b|\r|unfinished/,
        )
      }
      assert.match(updates.at(-1)!, /stderr\nfirst warning/)
      assert.match(updates.at(-1)!, /\[redacted\]/)
      assert.match(updates.at(-1)!, /finished/)
      const final = shellResultPreview(JSON.stringify(result))
      assert.equal(final.problem, false)
      assert.match(final.text, /Exit code 0/)
      assert.match(final.text, /finished\nunfinished/)
      assert.doesNotMatch(
        final.text,
        /synthetic-provider|for-live-preview|another-secret|private-content|\x1b|\r/,
      )
    } finally {
      if (original === undefined) delete process.env.FORTYTWO_API_KEY
      else process.env.FORTYTWO_API_KEY = original
    }
  },
)

test('run_shell coalesces bursts, bounds previews, and never publishes a line cut at the collector cap', async () => {
  await writeFile(
    join(root, 'burst.cjs'),
    [
      "process.stdout.write('item\\n'.repeat(3000) + 'partial-marker' + 'x'.repeat(70000) + '\\n')",
      "process.stderr.write('warning\\n'.repeat(1500))",
    ].join('\n'),
  )
  const output: string[] = []
  const result = parseJson<ShellOk>(
    await runShellTool(
      root,
      { command: 'node burst.cjs' },
      {
        allowed: true,
        onOutput(value) {
          output.push(value)
          throw Error('observer disconnected')
        },
      },
    ),
  )
  assert.equal(result.exitCode, 0)
  assert.match(result.stdout, /\[truncated\]/)
  assert.match(result.stderr, /warning/)
  assert.ok(output.length > 0 && output.length < 10)
  assert.match(output.at(-1)!, /item/)
  assert.match(output.at(-1)!, /warning/)
  for (const value of output) {
    assert.ok(value.length <= 8192)
    assert.doesNotMatch(value, /partial-marker/)
  }
  const final = shellResultPreview(JSON.stringify(result))
  assert.ok(final.text.length <= 8192)
  assert.match(final.text, /\[truncated\]/)
  assert.doesNotMatch(final.text, /partial-marker/)
})

test('run_shell retains late diagnostics on both pipes, including in a worker receipt', async () => {
  await writeFile(
    join(root, 'diagnostics.cjs'),
    [
      "process.stdout.write('old stdout\\n' + 'passing check\\n'.repeat(4000) + 'last test failed\\n')",
      "process.stderr.write('old stderr\\n' + 'ordinary warning\\n'.repeat(4000) + 'late diagnostic\\n')",
      "process.stderr.write('failure at EOF')",
      'process.exitCode = 7',
    ].join('\n'),
  )
  const snapshots: string[] = []
  const raw = await runShellTool(
    root,
    { command: 'node diagnostics.cjs' },
    { allowed: true, onOutput: (snapshot) => snapshots.push(snapshot) },
  )
  const result = parseJson<ShellOk>(raw)
  for (const stream of [result.stdout, result.stderr]) {
    assert.ok(stream.length <= 16000 + 16)
    assert.match(stream, /…\[truncated\]$/)
    assert.doesNotMatch(stream, /old std/)
  }
  assert.match(snapshots.at(-1)!, /last test failed/)
  assert.match(snapshots.at(-1)!, /late diagnostic/)
  assert.doesNotMatch(snapshots.at(-1)!, /failure at EOF/)
  const preview = shellResultPreview(raw)
  assert.equal(preview.problem, true)
  const receipt = shellReceipt(preview.text)
  assert.ok(preview.text.length <= 8192)
  assert.ok(receipt.length <= 800)
  for (const value of [receipt, preview.text]) {
    assert.match(value, /^Exit code 7/)
    assert.match(value, /stdout[\s\S]*last test failed/)
    assert.match(value, /stderr[\s\S]*late diagnostic\nfailure at EOF/)
  }
  assert.equal(shellReceipt('Exit code 0'), 'Exit code 0')
  assert.match(
    shellReceipt('Command timed out\n\nstdout\n' + 'line\n'.repeat(300) + 'last line'),
    /^Command timed out[\s\S]*last line$/,
  )
})

test('rolling shell output masks packet splits, key blocks and overlong lines before eviction', async () => {
  const original = process.env.FORTYTWO_API_KEY
  const previousSecret = process.env.LL_TEST_MULTILINE_SECRET
  process.env.FORTYTWO_API_KEY = 'synthetic-key-for-local-test'
  process.env.LL_TEST_MULTILINE_SECRET = 'first-half\nsecond-half'
  try {
    await writeFile(
      join(root, 'overflow.cjs'),
      [
        "const fs = require('node:fs')",
        "const dashes = '-'.repeat(5)",
        "process.stdout.write('initial\\n'.repeat(2500) + 'checkpoint\\nsynthetic-key-for-')",
        "process.stderr.write(dashes + 'BEGIN PRIVATE KEY' + dashes + '\\n' + 'private-fragment\\n'.repeat(3000))",
        'const check = setInterval(() => {',
        "  if (!fs.existsSync('read-overflow')) return",
        '  clearInterval(check)',
        "  process.stdout.write('local-test\\n' + 'x'.repeat(90000) + 'forbidden tail\\nfinished\\n')",
        "  process.stderr.write(dashes + 'END PRIVATE KEY' + dashes + '\\nlast warning\\n')",
        "  process.stderr.write('first-half\\nsecond-half\\n' + 'row\\n'.repeat(3996))",
        '}, 25)',
      ].join('\n'),
    )
    const snapshots: string[] = []
    const raw = await runShellTool(
      root,
      { command: 'node overflow.cjs', timeoutSeconds: 10 },
      {
        allowed: true,
        onOutput(snapshot) {
          snapshots.push(snapshot)
          if (snapshot.includes('checkpoint')) writeFileSync(join(root, 'read-overflow'), 'seen')
        },
      },
    )
    const preview = shellResultPreview(raw)
    assert.equal(preview.problem, false, preview.text)
    assert.ok(snapshots.length >= 2)
    assert.match(snapshots.at(-1)!, /finished/)
    assert.match(parseJson<ShellOk>(raw).stderr, /^\[redacted\]\nrow/)
    assert.match(preview.text, /stderr/)
    assert.match(preview.text, /\[redacted\]/)
    for (const value of [...snapshots, preview.text, raw]) {
      assert.doesNotMatch(
        value,
        /synthetic-key-for-|local-test|private-fragment|forbidden tail|first-half|second-half/,
      )
    }
  } finally {
    if (original === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = original
    if (previousSecret === undefined) delete process.env.LL_TEST_MULTILINE_SECRET
    else process.env.LL_TEST_MULTILINE_SECRET = previousSecret
  }
})

test('shell result previews label both streams, flag failures and reject untrusted error payloads', () => {
  const command = { exitCode: 0, timedOut: false, stdout: 'done', stderr: 'warning\n' }
  const preview = (overrides: Partial<ShellOk>) =>
    shellResultPreview(JSON.stringify({ ...command, ...overrides }))
  assert.deepEqual(preview({}), { text: 'Exit code 0\n\nstdout\ndone\n\nstderr\nwarning', problem: false })
  assert.match(preview({ exitCode: 17 }).text, /Exit code 17/)
  assert.equal(preview({ exitCode: 17 }).problem, true)
  assert.equal(preview({ exitCode: null }).problem, true)
  const timeout = preview({ timedOut: true, stdout: 'working\npart-of-secret' })
  assert.equal(timeout.problem, true)
  assert.match(timeout.text, /timed out/)
  assert.match(timeout.text, /working/)
  assert.doesNotMatch(timeout.text, /part-of-secret/)
  const cancelled = preview({ aborted: true, exitCode: null })
  assert.equal(cancelled.problem, true)
  assert.match(cancelled.text, /stopped/)
  for (const bad of [
    'private-error',
    JSON.stringify({ error: 'private-error' }),
    JSON.stringify({ stdout: 'private-error' }),
    JSON.stringify({ ...command, exitCode: 'private-error' }),
  ]) {
    const final = shellResultPreview(bad)
    assert.equal(final.problem, true)
    assert.doesNotMatch(final.text, /private-error/)
  }
})

test('shell result previews redact terminal controls and configured values before clipping', () => {
  const key = 'preview-test-fixture'
  const previous = process.env.FORTYTWO_API_KEY
  process.env.FORTYTWO_API_KEY = key
  try {
    const preview = shellResultPreview(
      JSON.stringify({
        exitCode: 0,
        timedOut: false,
        stdout: 'before\n' + key + '!\n' + 'ok\n'.repeat(1330) + 'end',
        stderr: '\x1b[35mpreview-test-\x1b[0mfixture\n\u202Esecret=hidden-example\n',
      }),
    )
    assert.equal(preview.problem, false)
    assert.match(preview.text, /\[redacted\]/)
    assert.match(preview.text, /end/)
    assert.doesNotMatch(preview.text, /fixture|hidden-example|\x1b|\u202E/)
  } finally {
    if (previous === undefined) delete process.env.FORTYTWO_API_KEY
    else process.env.FORTYTWO_API_KEY = previous
  }
})

// The screenshot harness exits after launching a preview server. Its own
// shell can be gone by the time the timeout tries to find the server.
test(
  'run_shell releases inherited pipes when a preview outlives its launcher',
  { timeout: 18000 },
  async () => {
    const pidFile = join(root, 'preview.pid')
    await writeFile(
      join(root, 'preview.cjs'),
      [
        "require('node:fs').writeFileSync('preview.pid', String(process.pid))",
        "console.log('preview started')",
        "setTimeout(() => console.log('preview survived'), 9000)",
      ].join('\n'),
    )
    await writeFile(
      join(root, 'launch.cjs'),
      [
        "const preview = require('node:child_process').spawn('node', ['preview.cjs'], { shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })",
        'preview.stdout.resume()',
        'preview.stderr.resume()',
        "setInterval(() => { if (require('node:fs').existsSync('preview.pid')) {",
        "  console.log('screenshots saved')",
        '  process.exit(0)',
        '} }, 25)',
      ].join('\n'),
    )
    const started = Date.now()
    const result = parseJson<ShellOk>(
      await runShellTool(root, { command: 'node launch.cjs 2>&1', timeoutSeconds: 5 }, { allowed: true }),
    )
    assert.equal(result.exitCode, 0, result.stderr)
    assert.equal(result.timedOut, false)
    assert.match(result.stdout, /screenshots saved/)
    assert.doesNotMatch(result.stdout, /preview survived/)
    assert.ok(Date.now() - started < 5000, 'leftover preview held the worker until its timeout')
    const pid = Number(await readFile(pidFile, 'utf8'))
    assert.ok(Number.isInteger(pid) && pid > 0)
    // Process teardown is asynchronous. Allow the OS to release the PID.
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH')
        return
      }
      await delay(50)
    }
    assert.fail('The preview outlived its command')
  },
)

test('timing out one command leaves an active sibling running', { timeout: 20000 }, async () => {
  await writeFile(
    join(root, 'sibling.cjs'),
    [
      "const fs = require('node:fs')",
      "console.log('sibling ready')",
      "const poll = setInterval(() => { if (fs.existsSync('continue-sibling')) {",
      "  console.log('sibling finished')",
      '  clearInterval(poll)',
      '} }, 25)',
    ].join('\n'),
  )
  let signalReady!: () => void
  const ready = new Promise<void>((resolve) => {
    signalReady = resolve
  })
  const sibling = runShellTool(
    root,
    { command: 'node sibling.cjs', timeoutSeconds: 12 },
    {
      allowed: true,
      onOutput(snapshot) {
        if (snapshot.includes('sibling ready')) signalReady()
      },
    },
  )
  assert.equal(await Promise.race([ready, sibling]), undefined, 'sibling exited too soon')
  try {
    const stalled = parseJson<ShellOk>(
      await runShellTool(
        root,
        {
          command: 'node -e "setTimeout(() => console.log(123), 8000)"',
          timeoutSeconds: 1,
        },
        { allowed: true },
      ),
    )
    assert.equal(stalled.timedOut, true)
    assert.equal(stalled.exitCode, null)
  } finally {
    await writeFile(join(root, 'continue-sibling'), '')
  }
  const result = parseJson<ShellOk>(await sibling)
  assert.equal(result.exitCode, 0, result.stderr)
  assert.match(result.stdout, /sibling finished/)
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

test('run_shell abort stops descendants holding the output pipe open', { timeout: 20000 }, async () => {
  // Killing only the shell leaves this grandchild alive with our stdout pipe.
  await writeFile(
    join(root, 'parent.cjs'),
    `require('node:child_process').spawn(process.execPath, ['-e',
      "console.log('child ready'); setTimeout(() => console.log('child survived'), 6000)"
    ], { stdio: 'inherit', windowsHide: true })`,
  )
  const controller = new AbortController()
  let stopped = 0
  const result = parseJson<ShellOk>(
    await runShellTool(
      root,
      { command: 'node parent.cjs', timeoutSeconds: 12 },
      {
        allowed: true,
        signal: controller.signal,
        onOutput(snapshot) {
          if (!snapshot.includes('child ready')) return
          stopped = Date.now()
          controller.abort()
        },
      },
    ),
  )
  assert.equal(result.aborted, true)
  assert.equal(result.timedOut, false)
  assert.match(result.stdout, /child ready/)
  assert.doesNotMatch(result.stdout, /child survived/)
  assert.ok(Date.now() - stopped < 4500, 'a descendant kept the command open after abort')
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

test('long command timeouts require an explicit duration and keep a server-side limit', () => {
  const shell = agentToolDefs.find((tool) => tool.function.name === 'run_shell')!
  const fields = shell.function.parameters.properties as Record<string, { maximum: number }>
  assert.equal(fields.timeoutSeconds.maximum, 600)
  assert.equal(shellTimeoutSeconds(), 60)
  assert.equal(shellTimeoutSeconds(180), 180)
  assert.equal(shellTimeoutSeconds(420.5), 420)
  assert.equal(shellTimeoutSeconds(900), 600)
  assert.equal(shellTimeoutSeconds(NaN), 60)
  assert.equal(shellTimeoutSeconds(0), 1)
})
