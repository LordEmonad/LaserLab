// Untrusted trial code runs with no host bindings inside QuickJS, never via import().
import { getQuickJS } from 'quickjs-emscripten'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { resolve, join } from 'node:path'
import ts from 'typescript'
import { files, prompt as scoped, neutral } from './replay.mjs'

function checks({ normalize }, { stats }, { report }) {
  const p = (tick, population, births = 0, deaths = 0) => Object.freeze({ tick, population, births, deaths })
  const a = p(2, 14, 7, 3),
    b = p(10, 18, 11, 3),
    c = p(22, 18, 15, 7),
    d = p(28, 8, 18, 20)
  const many = Object.freeze([a, b, c, d])
  const shuffled = Object.freeze([d, b, a, c])
  const results = {}
  const check = (name, fn) => {
    try {
      results[name] = fn() === true
    } catch {
      results[name] = false
    }
  }
  const equal = (x, y) =>
    Array.isArray(x) &&
    x.length === y.length &&
    y.every((item, i) => Object.keys(item).every((k) => x[i][k] === item[k]))
  const summary = (x, t, pop, net, turn) =>
    x &&
    Object.keys(x).length === 4 &&
    x.peakTick === t &&
    x.peakPopulation === pop &&
    x.net === net &&
    x.turnover === turn
  check('sort', () => equal(normalize(shuffled), many))
  check('fresh array', () => normalize(many) !== many && equal(normalize([]), []))
  check('last valid duplicate', () => equal(normalize([a, b, p(2, 4), p(2, -2)]), [p(2, 4), b]))
  check('bounds', () =>
    equal(normalize([p(0, 0), p(Number.MAX_SAFE_INTEGER, 0)]), [p(0, 0), p(Number.MAX_SAFE_INTEGER, 0)]),
  )
  for (const key of Object.keys(a)) {
    check('validate ' + key, () =>
      [-1, 0.5, NaN, Infinity, 2 ** 53, '7', null, undefined].every(
        (bad) => normalize([{ ...a, [key]: bad }]).length === 0,
      ),
    )
  }
  check('empty stats', () => stats([]) === null)
  check('singleton', () => summary(stats([d]), 28, 8, 0, 0))
  check('peak tie and counter offsets', () => summary(stats(many), 10, 18, -6, 28))
  check('zero peak', () => summary(stats([p(1, 0), p(3, 0)]), 1, 0, 0, 0))
  check('empty report', () => report([]) === 'empty' && report([p(-1, 0)]) === 'empty')
  check('negative report', () => report(shuffled) === 'peak=18@10 net=-6 turnover=28')
  check('positive report', () => report([b, a]) === 'peak=18@10 net=+4 turnover=4')
  check('zero net', () => report([c, b]) === 'peak=18@10 net=+0 turnover=8')
  check('dedup in report', () => report([p(2, 400), a, b, p(10, 99, NaN)]) === 'peak=18@10 net=+4 turnover=4')
  return results
}

const engine = await getQuickJS()
export function evaluate(source) {
  const runtime = engine.newRuntime()
  runtime.setMemoryLimit(24 * 1024 * 1024)
  const stop = Date.now() + 1500
  runtime.setInterruptHandler(() => Date.now() > stop)
  const ctx = runtime.newContext()
  try {
    let program = 'const mod=Object.create(null); const require=id=>mod[id];\n'
    for (const file of ['types.ts', 'normalize.ts', 'stats.ts', 'report.ts']) {
      const js = ts.transpileModule(source[file], {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
      }).outputText
      program +=
        'mod["./' +
        file +
        '"]=mod["./' +
        file.slice(0, -3) +
        '"]={};(function(exports){\n' +
        js +
        '\n})(mod["./' +
        file +
        '"]);\n'
    }
    const result = ctx.evalCode(
      program + '(' + checks.toString() + ')(mod["./normalize"],mod["./stats"],mod["./report"])',
    )
    if (result.error) {
      result.error.dispose()
      return {}
    }
    const scores = ctx.dump(result.value)
    result.value.dispose()
    return scores
  } finally {
    ctx.dispose()
    runtime.dispose()
  }
}

// Merge overlapping requests. This is wall time with a request in flight,
// including local streaming and provider latency, not pure inference time.
export function timing(calls) {
  if (!calls.length || calls.some((c) => !Number.isFinite(c.end) || c.end < c.ms)) return null
  let until = 0
  let inFlightMs = 0
  for (const { ms, end } of calls) {
    inFlightMs += Math.max(0, end - Math.max(ms, until))
    until = Math.max(until, end)
  }
  return { firstResponseMs: calls[0].end - calls[0].ms, inFlightMs }
}

export function score(dir) {
  const names = Object.keys(files)
  const source = {}
  for (const name of names) {
    const file = join(dir, name),
      st = lstatSync(file)
    if (!st.isFile() || st.nlink !== 1 || st.size > 100000) throw Error('Unsafe or oversized trial result')
    source[name] = readFileSync(file, 'utf8')
  }
  const scope =
    readdirSync(dir).length === names.length &&
    ['types.ts', 'tsconfig.json', 'package.json'].every((name) => files[name] === source[name])
  const typecheck =
    scope &&
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url)),
        '--noEmit',
        '--project',
        join(dir, 'tsconfig.json'),
      ],
      { windowsHide: true, timeout: 15000 },
    ).status === 0
  const scores = evaluate(source)
  const all = Object.keys(evaluate(files))
  const failed = all.filter((name) => scores[name] !== true)
  return { passed: all.length - failed.length, total: all.length, failed, typecheck, scope }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const path of process.argv.slice(2)) {
    const record = JSON.parse(readFileSync(join(path, 'metrics.json'), 'utf8'))
    const prompt = record.variant === 'neutral' ? neutral : scoped
    if (record.fixture !== createHash('sha256').update(JSON.stringify({ files, prompt })).digest('hex'))
      throw Error('Different fixture or prompt')
    const result = score(join(path, 'replay'))
    const usage = { input: 0, cached: 0, output: 0 }
    for (const call of record.calls)
      if (call.usage) for (const key of Object.keys(usage)) usage[key] += call.usage[key]
    const missing = record.calls.filter((c) => !c.usage).length
    const estimate = ((usage.input - usage.cached) * 0.225 + usage.cached * 0.004 + usage.output * 0.9) / 1e6
    console.log(
      JSON.stringify({
        path,
        target: record.target,
        state: record.state,
        elapsedMs: record.elapsedMs,
        firstWriteMs: record.firstWriteMs,
        timing: timing(record.calls),
        calls: record.calls.length,
        usage,
        missing,
        estimate,
        ...result,
      }),
    )
  }
}
