import { posix } from 'node:path'
import { SourceMap } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import ts from 'typescript'
import { getQuickJS } from 'quickjs-emscripten'
import type { RepoScan } from '../repository.ts'

const {
  files,
  entries,
  total,
  checkName,
}: {
  files: Map<string, string>
  entries: (string | null)[]
  total: number
  checkName: string
} = workerData
const engine = await getQuickJS()
const builtins = new Set([
  'assert',
  'assert/strict',
  'node:assert',
  'node:assert/strict',
  'node:test',
  '@jest/globals',
  'vitest',
])
const extensions = ['.ts', '.js', '.tsx', '.jsx', '.mts', '.cts', '.mjs', '.cjs']
class Unsupported extends Error {}
function resolveLocal(file: string, spec: string) {
  if (!/^\.{1,2}\//.test(spec) || spec.length > 512 || /[\\:\x00-\x1f\x7f?#]/.test(spec)) return
  const name = posix.join(posix.dirname(file), spec)
  if (files.has(name)) return name
  const extension = posix.extname(name)
  if (['.js', '.jsx', '.cjs', '.mjs'].includes(extension)) {
    const target = name.slice(0, -extension.length) + extension.replace('j', 't')
    if (files.has(target)) return target
  }
  for (const base of [name, posix.join(name, 'index')]) {
    for (const ext of extensions) if (files.has(base + ext)) return base + ext
  }
}

// transpileModule never executes a project file. Names are synthetic and all
// dependency resolution is performed below, without a project tsconfig.
function compile(file: string) {
  const result = ts.transpileModule(files.get(file)!, {
    fileName: /\.[jt]sx$/i.test(file) ? 'unit.tsx' : 'unit.ts',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      noResolve: true,
      types: [],
      sourceMap: true,
      removeComments: true,
    },
  })
  if (result.diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error))
    throw new Unsupported('syntax or compilation')
  const code = result.outputText.replace(/^#![^\r\n]*/, '')
  const tree = ts.createSourceFile('unit.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const imports = new Set<string>()
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      if (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0]))
        throw new Unsupported('dynamic require')
      imports.add(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return { code, imports, map: new SourceMap(JSON.parse(result.sourceMapText!)) }
}
const cache = new Map<string, ReturnType<typeof compile>>()
function bundle(entry: string) {
  const queue = [entry],
    modules: ReturnType<typeof compile>[] = []
  const links: [string, string | number][][] = []
  let bytes = 0
  for (const file of queue) {
    bytes += Buffer.byteLength(files.get(file)!)
    if (queue.length > 64 || bytes > 1024 * 1024) throw new Unsupported('module size or count limit')
    const out = cache.get(file) ?? compile(file)
    cache.set(file, out)
    modules.push(out)
    links.push(
      [...out.imports].map((spec) => {
        if (builtins.has(spec)) return [spec, spec]
        const local = resolveLocal(file, spec)
        if (!local || /\.d\.[cm]?ts$/i.test(local))
          throw new Unsupported('external, missing or unsupported dependency')
        if (!queue.includes(local)) queue.push(local)
        return [spec, queue.indexOf(local)]
      }),
    )
  }
  return { modules, links }
}

// All emulated APIs and every function supplied to a target exist exclusively
// in QuickJS. No host callbacks, Node globals or import loader are installed.
// The result contains only status codes and numeric locations, never raw test
// names, assertion values, messages, stack traces or console output.
const harness = String.raw`
(async function (factories, manifest) {
  'use strict'
  const links = JSON.parse(manifest).map(entries=>new Map(entries))
  const tests=[], cache=[], result=[]
  const unsupported = Symbol(), failure = Symbol()
  const reject = () => { throw unsupported }
  const check = condition => { if (!condition) throw failure }
  const stringify=JSON.stringify
  const position = error => {
    const m=/unit-0\.js:(\d+):(\d+)/.exec(error?.stack || '')
    return m ? [+m[1],+m[2]] : [0,0]
  }
  let running=false, overflow=false, pendingAssertions=[]
  function track(promise){
    pendingAssertions.push(promise)
    return promise
  }
  function add(args,skip) {
    if(running) reject()
    if(tests.length>=500) { overflow=true; reject() }
    const cb=args[args.length-1], opts=args.find(x=>x&&typeof x==='object') || {}
    const ignore=skip||opts.skip||opts.todo||typeof cb!=='function'||cb.length>0||
      Object.keys(opts).some(k=>k!=='skip'&&k!=='todo')
    tests.push({cb,ignore,at:position(new Error())})
  }
  const test=(...args)=>add(args,false)
  const skip=(...args)=>add(args,true)
  const describe=(name,cb)=>{
    if (typeof cb!=='function'||cb.length||cb.constructor.name==='AsyncFunction') reject()
    if (cb()?.then) reject()
  }
  Object.assign(test,{skip,todo:skip,only:reject,test,it:test,describe,suite:describe})
  Object.assign(describe,{skip,todo:skip,only:reject})
  function deep(a,b,strict=true,depth=0){
    if(depth>40) reject()
    if(Object.is(a,b))return true
    if(a===null||typeof a!=='object'||b===null||typeof b!=='object')return strict?false:a==b
    if(Array.isArray(a)!==Array.isArray(b))return false
    if(Array.isArray(a)) { if(a.length!==b.length)return false }
    else if(![Object.prototype,null].includes(Object.getPrototypeOf(a))||
            ![Object.prototype,null].includes(Object.getPrototypeOf(b))) reject()
    if(Object.getOwnPropertySymbols(a).length||Object.getOwnPropertySymbols(b).length) reject()
    if(strict&&Object.getPrototypeOf(a)!==Object.getPrototypeOf(b))return false
    const keys=Object.keys(a)
    return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&deep(a[k],b[k],strict,depth+1))
  }
  function matches(e,expected){
    if(e===unsupported)reject()
    if(!expected||typeof expected==='string')return true
    if(expected instanceof RegExp)return expected.test(String(e))
    if(typeof expected==='function') {
      if(expected===Error||expected.prototype instanceof Error)return e instanceof expected
      return expected(e)===true
    }
    if(typeof expected==='object')return Object.keys(expected).every(k=>deep(e?.[k],expected[k]))
    reject()
  }
  function throws(fn,expected){
    if(typeof fn!=='function')reject()
    try { if(fn()?.then)reject() } catch(e) { return matches(e,expected) }
    return false
  }
  function assertion(strict) {
    const assert=v=>check(v)
    const eq=strict?Object.is:(a,b)=>a==b
    return Object.assign(assert,{
      ok:assert,fail:()=>check(false),
      equal:(a,b)=>check(eq(a,b)),notEqual:(a,b)=>check(!eq(a,b)),
      strictEqual:(a,b)=>check(Object.is(a,b)),notStrictEqual:(a,b)=>check(!Object.is(a,b)),
      deepEqual:(a,b)=>check(deep(a,b,strict)),notDeepEqual:(a,b)=>check(!deep(a,b,strict)),
      deepStrictEqual:(a,b)=>check(deep(a,b)),notDeepStrictEqual:(a,b)=>check(!deep(a,b)),
      match:(v,r)=>check(typeof v==='string'&&r.test(v)),doesNotMatch:(v,r)=>check(typeof v==='string'&&!r.test(v)),
      throws:(fn,expected)=>check(throws(fn,expected)),doesNotThrow:fn=>check(!throws(fn)),
      rejects:(fn,expected)=>track((async()=>{
        try { await (typeof fn==='function'?fn():fn) } catch(e){ check(matches(e,expected));return }
        check(false)
      })()),
      doesNotReject:fn=>track((async()=>{await (typeof fn==='function'?fn():fn)})())
    })
  }
  const assert=assertion(false), strict=assertion(true)
  strict.strict=assert.strict=strict
  function expect(v,neg=false){
    const verify = b=>check(!!b!==neg)
    return new Proxy({
      get not(){return expect(v,!neg)},
      toBe:x=>verify(Object.is(x,v)), toEqual:x=>verify(deep(x,v)),toStrictEqual:x=>verify(deep(x,v)),
      toBeTruthy:()=>verify(v),toBeFalsy:()=>verify(!v),toBeNull:()=>verify(v===null),
      toBeUndefined:()=>verify(v===undefined),toBeDefined:()=>verify(v!==undefined),
      toHaveLength:x=>verify(v.length===x),toContain:x=>verify(v.includes(x)),
      toBeGreaterThan:x=>verify(v>x),toBeLessThan:x=>verify(v<x),
      toThrow:x=>verify(throws(v,typeof x==='string'?e=>String(e).includes(x):x)),
    },{get:(t,k)=>k in t?t[k]:reject()})
  }
  const api={test,it:test,describe,suite:describe,expect,assert}
  const libraries = new Map([['node:test',test],['node:assert',assert],['assert',assert],
    ['node:assert/strict',strict],['assert/strict',strict],['vitest',api],['@jest/globals',api]])
  Object.assign(globalThis,api,{console:{log(){},info(){},warn(){},error(){},debug(){}}})
  function load(id) {
    if(cache[id])return cache[id].exports
    const mod=cache[id]={exports:{}}
    const require=spec=>{
      const target=links[id].get(spec)
      if(typeof target==='number')return load(target)
      if(libraries.has(target))return libraries.get(target)
      reject()
    }
    const factory=factories[id]
    factory(mod.exports,mod,require)
    return mod.exports
  }
  function record(error,at) {
    if(error?.name==='InternalError') result.push(['limit',...at])
    else if(error===unsupported)result.push(['skip',...at])
    else if(error===failure)result.push(['assert',...at])
    else if(error instanceof ReferenceError || error instanceof SyntaxError ||
      (error instanceof TypeError && /is not a function/.test(error.message)))result.push(['unsupported',...at])
    else result.push(['throw',...at])
  }
  try { load(0); await Promise.all(pendingAssertions) } catch(e) {
    if(e===failure) result.push(['setup',0,0])
    else if(e?.name==='InternalError')result.push(['limit',0,0])
    else result.push(['initialization',...position(e)])
    return stringify(result)
  }
  if(overflow)reject()
  running=true
  for(const {cb,ignore,at} of tests){
    if(ignore){result.push(['skip',...at]);continue}
    pendingAssertions=[]
    try { await cb(); await Promise.all(pendingAssertions); result.push(['pass',...at]) }
    catch(e){ record(e,at) }
  }
  return stringify(result)
})
`

type Row = [
  'pass' | 'skip' | 'throw' | 'assert' | 'unsupported' | 'limit' | 'setup' | 'initialization',
  number,
  number,
]
function execute(entry: string) {
  const { modules, links } = bundle(entry)
  const runtime = engine.newRuntime()
  runtime.setMemoryLimit(16 * 1024 * 1024)
  runtime.setMaxStackSize(384 * 1024)
  const deadline = performance.now() + 800
  let interrupted = false
  runtime.setInterruptHandler(() => (interrupted ||= performance.now() >= deadline))
  const vm = runtime.newContext()
  const factories = vm.newArray(),
    manifest = vm.newString(JSON.stringify(links))
  try {
    modules.forEach(({ code }, i) => {
      const factory = vm.evalCode(
        '(function(exports,module,require){\n' + code + '\n})',
        'unit-' + i + '.js',
        { type: 'global' },
      )
      try {
        if (factory.error) throw new Unsupported('unsupported syntax or module size')
        vm.setProp(factories, i, factory.value)
      } finally {
        factory.dispose()
      }
    })
    const run = vm.evalCode(harness, 'runner.js', { type: 'global' })
    try {
      if (run.error) throw new Unsupported('runtime initialization')
      const response = vm.callFunction(run.value, vm.undefined, factories, manifest)
      try {
        if (response.error) throw new Unsupported('execution limit')
        let count = 0
        while (runtime.hasPendingJob()) {
          if (interrupted || performance.now() >= deadline || count >= 4096)
            throw new Unsupported('execution limit')
          const pending = runtime.executePendingJobs(32)
          try {
            if (pending.error || !pending.value) throw new Unsupported('execution limit')
            count += pending.value
          } finally {
            pending.dispose()
          }
        }
        const state = vm.getPromiseState(response.value)
        if (state.type === 'pending') throw new Unsupported('unresolved promise')
        if (state.type === 'rejected') {
          state.error.dispose()
          throw new Unsupported('execution limit or unsupported asynchronous behavior')
        }
        try {
          if (interrupted || vm.typeof(state.value) !== 'string') throw new Unsupported('execution limit')
          const raw = vm.getString(state.value)
          if (raw.length > 32768) throw new Unsupported('result size limit')
          const rows: Row[] = JSON.parse(raw)
          if (!Array.isArray(rows) || rows.length > 500) throw new Unsupported('result size limit')
          return rows.map(([kind, line, column]) => {
            if (kind === 'limit') throw new Unsupported('memory, stack or execution limit')
            if (kind === 'setup') throw new Unsupported('assertion outside a registered test')
            if (kind === 'initialization')
              throw new Unsupported('suite initialization failed or uses unsupported APIs')
            if (!['pass', 'skip', 'throw', 'assert', 'unsupported'].includes(kind))
              throw new Unsupported('unsupported result')
            const location = modules[0].map.findOrigin(Math.max(1, line - 1), column || 1)
            return { kind, line: 'lineNumber' in location ? location.lineNumber : 1 }
          })
        } finally {
          state.value.dispose()
        }
      } finally {
        response.dispose()
      }
    } finally {
      run.dispose()
    }
  } finally {
    factories.dispose()
    manifest.dispose()
    vm.dispose()
    runtime.dispose()
  }
}

const scan: RepoScan = { findings: [], checks: [] }
let passed = 0,
  failed = 0,
  skipped = 0,
  covered = 0
const start = performance.now()
const omissions = total - entries.filter(Boolean).length
if (omissions) scan.truncated = true
for (const file of entries) {
  if (!file) continue
  const t = performance.now()
  let detail = '',
    ok = 0,
    bad = 0,
    ignored = 0
  try {
    const rows = execute(file)
    for (const [i, { kind, line }] of rows.entries()) {
      if (kind === 'pass') {
        ok++
        continue
      }
      if (kind === 'skip' || kind === 'unsupported') {
        ignored++
        continue
      }
      bad++
      if (scan.findings.length >= 100) {
        scan.truncated = true
        continue
      }
      scan.findings.push({
        file,
        line,
        code: 'unit-failed',
        severity: 'high',
        title: 'Unit test ' + (i + 1) + (kind === 'assert' ? ' failed an assertion' : ' raised an exception'),
        detail:
          'Check the test registered near this line and its local imports. QuickJS ran the offline subset. Assertion values and console output are withheld.',
      })
    }
    if (ok + bad > 0) covered++
    detail = rows.length
      ? ok + ' passed, ' + bad + ' failed, ' + ignored + ' skipped or unsupported.'
      : 'No runnable tests registered.'
  } catch (e) {
    detail =
      'Skipped · ' + (e instanceof Unsupported ? e.message : 'unsupported suite or resource limit') + '.'
    if (/limit/.test(detail)) scan.truncated = true
  }
  passed += ok
  failed += bad
  skipped += ignored
  scan.checks.push({
    name: 'Unit suite · ' + file,
    status: bad ? 'failed' : !ok || ignored ? 'skipped' : 'passed',
    detail,
    elapsedMs: Math.round(performance.now() - t),
  })
}
const executed = passed + failed
scan.checks.unshift({
  name: checkName,
  status: failed ? 'failed' : !passed || skipped || covered < total ? 'skipped' : 'passed',
  detail:
    executed +
    (executed === 1 ? ' test' : ' tests') +
    ' executed · ' +
    passed +
    ' passed, ' +
    failed +
    ' failed, ' +
    skipped +
    ' skipped or unsupported. ' +
    'Suite coverage ' +
    covered +
    '/' +
    total +
    ' with at least one completed test. ' +
    (omissions ? omissions + ' files omitted by input limits. ' : '') +
    'Offline node:test/assert and basic Jest/Vitest subset. No native APIs, timers, external packages or code coverage.',
  elapsedMs: Math.round(performance.now() - start),
})
parentPort!.postMessage(scan)
