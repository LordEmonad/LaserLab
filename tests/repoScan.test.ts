import test from 'node:test'
import assert from 'node:assert/strict'
import { scanRepository, suggestRepoEdit } from '../server/repoScan.ts'

function scan(files: Map<string, string>) {
  return scanRepository(files, new AbortController().signal)
}

test('scanner checks local types, JavaScript syntax, JSON and unresolved imports without source disclosure', async () => {
  const sensitive = 'do-not-return-this-literal'
  const files = new Map([
    ['package.json', '{\n  "name": "' + sensitive + '",\n}'],
    [
      'tsconfig.json',
      '{ // safe JSONC\n"include":["src"], "compilerOptions":{"plugins":[{"name":"./ignored-plugin"}]},}',
    ],
    ['src/API.ts', 'export function total(n:number) { return n*2 }'],
    [
      'src/main.ts',
      [
        'import {total} from "./API.js"',
        'import {remote} from "uninstalled-package"',
        'const wrong: number = "' + sensitive + '"',
        'export const bad=total("' + sensitive + '")',
        'export const opaque=remote()',
        'export const p=import("./missing.ts")',
        'export const n=[1].map(x=>x.toFixed())',
      ].join('\n'),
    ],
    ['src/broken.js', 'const good=0\nconst bad=;'],
    ['src/guard.ts', 'if (Math.random()) { let value = null; value = 1; console.log(value) }'],
    ['readme.md', 'Skipped'],
  ])
  const result = await scan(files)
  assert(!result.truncated)
  assert(!JSON.stringify(result).includes(sensitive))
  const diagnostics = result.findings.map((f) => [f.file, f.line, f.code])
  assert.deepEqual(diagnostics, [
    ['package.json', 3, 'json-syntax'],
    ['src/broken.js', 2, 'TS1109'],
    ['src/main.ts', 3, 'TS2322'],
    ['src/main.ts', 4, 'TS2345'],
    ['src/main.ts', 6, 'import-missing'],
  ])
  assert(result.findings.every((f) => f.column && f.column >= 1))
  assert(result.checks.some((c) => c.name === 'Coverage limits' && c.status === 'skipped'))
  assert.equal(suggestRepoEdit(files, result.findings), undefined)
})

test('a unique case mismatch can be repaired and verified in memory', async () => {
  const from = 'src/ui/panel.ts'
  const files = new Map([
    [from, 'import {sum} from "../Math"\r\nexport const result=sum(1,2)'],
    ['src/math/index.ts', 'export const sum=(a:number,b:number)=>a+b'],
  ])
  const before = await scan(files)
  assert.deepEqual(
    before.findings.map((f) => f.code),
    ['import-case'],
  )
  const fix = suggestRepoEdit(files, before.findings)
  assert(fix)
  assert.equal(fix.file, from)
  assert.equal(fix.before, '"../Math"')
  assert.equal(fix.after, '"../math"')
  const copy = new Map(files)
  copy.set(from, files.get(from)!.replace(fix.before, fix.after))
  const after = await scan(copy)
  assert.deepEqual(after.findings, [])
  assert(after.checks.some((c) => c.name === 'TypeScript types' && c.status === 'passed'))
  assert(files.get(from)?.includes('"../Math"'))
  files.set(from, files.get(from)! + '\nexport * from "../Math"')
  assert.equal(suggestRepoEdit(files, before.findings), undefined)
})

test('compiler never resolves host modules or project scripts and reports narrowed coverage', async () => {
  const result = await scan(
    new Map([
      [
        'src/index.js',
        [
          'throw new Error("scan must not execute this file")',
          'require("../../server/engine.ts")',
          'import "../server/repoCompiler.ts"',
          'import { Worker } from "node:worker_threads"',
          '// import "./ignored-comment"',
          'const inert = "require(\\\'./not-code\\\')"',
        ].join('\n'),
      ],
      ['package.json', '{"scripts":{"test":"exit 1","build":"exit 2"}}'],
      ['src/huge.ts', ' '.repeat(2 * 1024 * 1024 + 1)],
      ['../outside.ts', 'throw new Error("out of scope")'],
    ]),
  )
  assert.equal(result.truncated, true)
  assert.deepEqual(
    result.findings.map((f) => [f.code, f.line]),
    [
      ['import-missing', 2],
      ['import-missing', 3],
    ],
  )
  assert(result.checks.some((c) => c.status === 'skipped' && /Partial scan/.test(c.detail)))
})

test('resource controls support cancellation before and during worker startup', async () => {
  const controller = new AbortController()
  const files = new Map([['src/a.ts', 'export const n = 1']])
  const running = scanRepository(files, controller.signal)
  controller.abort()
  await assert.rejects(running, { name: 'AbortError' })
  await assert.rejects(scanRepository(files, controller.signal), { name: 'AbortError' })
})
