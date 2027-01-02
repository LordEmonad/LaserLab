import assert from 'node:assert/strict'
import test from 'node:test'
import { files } from './replay.mjs'
import { evaluate, timing } from './score.mjs'

test('an unchanged starter earns only the three trivial behaviors', () => {
  const outcomes = evaluate(files)
  assert.equal(Object.keys(outcomes).length, 17)
  assert.deepEqual(
    Object.keys(outcomes).filter((key) => outcomes[key]),
    ['fresh array', 'bounds', 'empty stats'],
  )
})

test('the evaluator accepts a reference implementation and rejects a wrong tie break', () => {
  const source = {
    ...files,
    'normalize.ts': `export const normalize=xs=>Array.from(new Map(xs.filter(x=>Object.values(x).every(v=>Number.isSafeInteger(v)&&v>=0)).map(x=>[x.tick,x])).values()).sort((a,b)=>a.tick-b.tick)`,
    'stats.ts': `export function stats(xs){
  if(!xs.length)return null
  const peak=xs.reduce((a,b)=>a.population>=b.population?a:b)
  const first=xs[0],last=xs[xs.length-1]
  return {peakTick:peak.tick,peakPopulation:peak.population,net:last.population-first.population,turnover:last.births-first.births+last.deaths-first.deaths}
 }`,
    'report.ts': `import {normalize} from './normalize.ts'
 import {stats} from './stats.ts'
 export function report(xs){
 const s=stats(normalize(xs))
 return s?'peak='+s.peakPopulation+'@'+s.peakTick+' net='+(s.net>=0?'+':'')+s.net+' turnover='+s.turnover:'empty'
 }`,
  }
  assert.equal(Object.values(evaluate(source)).filter(Boolean).length, 17)
  source['stats.ts'] = source['stats.ts'].replace('>=', '>')
  assert.equal(evaluate(source)['peak tie and counter offsets'], false)
})

test('the evaluator cannot import host modules or access process or network', () => {
  for (const expr of ['process.env', 'require("node:fs").readdirSync(".")', 'fetch("/")']) {
    assert.deepEqual(evaluate({ ...files, 'report.ts': files['report.ts'] + '\n' + expr }), {})
  }
})

test('parallel requests contribute wall time once and incomplete timings stay unknown', () => {
  const calls = [
    { ms: 5, end: 15 },
    { ms: 7, end: 9 },
    { ms: 8, end: 23 },
    { ms: 25, end: 29 },
  ]
  assert.deepEqual(timing(calls), { firstResponseMs: 10, inFlightMs: 22 })
  assert.equal(timing([...calls, { ms: 33 }]), null)
  assert.equal(timing([]), null)
})
