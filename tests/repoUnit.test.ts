import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runUnitTests } from '../server/repoUnit.ts'

const scan = (files: Record<string, string>, signal = new AbortController().signal) =>
  runUnitTests(new Map(Object.entries(files)), signal)

test('unit worker uses relative TS imports, async assertions and an accurate failure location', async () => {
  const fixture = {
    'lib/math.ts': 'export function sum(a:number,b:number){return a+b}',
    'checks/math.test.ts': [
      "import {test} from 'node:test'",
      "import assert from 'node:assert/strict'",
      "import {sum} from '../lib/math.js'",
      "test('adds',()=>assert.equal(sum(2,2),4))",
      "test('rejection',async()=>await assert.rejects(async()=>{throw Error('sentinel')}, /sentinel/))",
      "test('hidden name',()=>assert.deepStrictEqual([sum(1,2)],['private-actual']))",
    ].join('\n'),
  }
  const broken = await scan(fixture)
  assert.equal(broken.checks[0].status, 'failed')
  assert.match(broken.checks[0].detail, /3 tests executed · 2 passed, 1 failed/)
  assert.equal(broken.findings.length, 1)
  assert.equal(broken.findings[0].file, 'checks/math.test.ts')
  assert.equal(broken.findings[0].line, 6)
  assert.equal(broken.findings[0].code, 'unit-failed')
  assert.doesNotMatch(JSON.stringify(broken), /private-actual|hidden name|sentinel/)
  fixture['checks/math.test.ts'] = fixture['checks/math.test.ts'].replace("'private-actual'", '3')
  const corrected = await scan(fixture)
  assert.equal(corrected.checks[0].status, 'passed')
  assert.deepEqual(corrected.findings, [])
  assert.deepEqual(
    corrected.checks.map((c) => c.name),
    broken.checks.map((c) => c.name),
  )
})

test('fixtures use CommonJS, Jest globals and isolated, offline contexts', async () => {
  const result = await scan({
    'helpers/index.js': 'module.exports = x => x * 2',
    'a.test.cjs': `const test=require('node:test'), assert=require('assert').strict
      const twice=require('./helpers')
      globalThis.otherSuite='visible'
      test('works',()=>assert.strictEqual(twice(3),6))`,
    'b.spec.js': `describe('isolation',()=>{
      it('fresh context',()=>expect(globalThis.otherSuite).toBeUndefined())
      it('offline',()=>expect([typeof process,typeof fetch,typeof window,typeof setTimeout]).toEqual(Array(4).fill('undefined')))
    })`,
    'c.spec.mts': "import {it,expect} from 'vitest'; it('assertion',()=>expect('abc').not.toContain('d'))",
  })
  assert.equal(result.checks[0].status, 'passed', JSON.stringify(result))
  assert.match(result.checks[0].detail, /4 passed.*Suite coverage 3\/3/)
})

test('unsupported imports, malformed syntax, skips and unresolvable promises stay explicit', async () => {
  const result = await scan({
    'external.test.ts': "require('node:fs');test('unused',()=>{})",
    'package.spec.ts': "require('typescript');test('unused',()=>{})",
    'absolute.test.js': "require('/a.js');test('unused',()=>{})",
    'outside.test.js': "require('../a.js');test('unused',()=>{})",
    'dynamic.test.js': "const dep='./a.js';require(dep);test('unused',()=>{})",
    'a.js': 'module.exports=true',
    'pending.test.js': "test('pending',()=>new Promise(()=>{}))",
    'todo.test.ts': "test.todo('pending');test.skip('skipped',()=>{});test('context',t=>t.skip())",
    'invalid.test.js': "test('bad',=>{})",
    'unsupported.spec.js': "test('unsupported',()=>expect(0).toMatchSnapshot())",
  })
  assert.equal(result.checks.length, 10)
  assert.ok(
    result.checks.every((c) => c.status === 'skipped'),
    JSON.stringify(result),
  )
  assert.match(result.checks[0].detail, /0 tests executed.*Suite coverage 0\/9/)
  assert.deepEqual(result.findings, [])
  assert.equal((await scan({ 'index.ts': 'export {}' })).checks[0].status, 'skipped')
})

test('CPU and memory limits prevent a runaway suite from passing', async () => {
  const result = await scan({
    'cpu.test.js': "test('loop',()=>{while(true){}})",
    'memory.test.js': "it('allocation',()=>new ArrayBuffer(32 * 1024 * 1024))",
    'safe.test.js': "it('next',()=>expect(1).toBe(1))",
  })
  assert.notEqual(result.checks[0].status, 'passed')
  assert.equal(result.checks[1].status, 'skipped')
  assert.equal(result.checks[2].status, 'skipped')
  assert.equal(result.checks[3].status, 'passed')
  assert.ok(result.truncated)
})

test('setup errors do not count as test cases and unawaited assertion failures are retained', async () => {
  const result = await scan({
    'setup.spec.js': "throw Error('private'); test('unreached',()=>{})",
    'rejection.spec.ts':
      "import assert from 'node:assert'; test('async',()=>{assert.rejects(Promise.resolve(3))})",
  })
  assert.match(result.checks[0].detail, /1 test executed · 0 passed, 1 failed.*Suite coverage 1\/2/)
  assert.equal(result.checks[2].status, 'skipped')
  assert.equal(result.findings[0].file, 'rejection.spec.ts')
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('unit worker supports preemptive and in-flight cancellation', async () => {
  const controller = new AbortController()
  const running = scan({ 'long.test.js': "test('loop',()=>{while(true){}})" }, controller.signal)
  const timer = setTimeout(() => controller.abort(), 25)
  try {
    await assert.rejects(running, { name: 'AbortError' })
    await assert.rejects(scan({}, controller.signal), { name: 'AbortError' })
  } finally {
    clearTimeout(timer)
  }
})
