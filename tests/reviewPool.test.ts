import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { ReviewPool, CoreWindow } from '../server/reviewPool'

test('rolling Core limits handle bursts at both boundaries', () => {
  const now = 10_000_000
  const padded = new CoreWindow(Array(30).fill(now), 250)
  assert.equal(padded.next(now + 60_000), now + 60_250)
  assert.equal(padded.next(now + 60_250), 0)
  const minute = new CoreWindow(Array(30).fill(now))
  assert.equal(minute.next(now + 59999), now + 60000)
  assert.equal(minute.next(now + 60000), 0)
  const hour = new CoreWindow(Array.from({ length: 750 }, (_, i) => now + i * 2000))
  assert.equal(hour.next(now + 3_599_999), now + 3_600_000)
  assert.equal(hour.next(now + 3_600_000), 0)
})

test('40 reviews can grow well beyond five, keeping a single local worker', async () => {
  const pool = new ReviewPool(40)
  const log = () => {}
  const balances = () => 200
  let local = 0,
    peakLocal = 0,
    peakRemote = 0
  const work = Array.from({ length: 40 }, async (_, i) => {
    const release = await pool.local()
    local++
    peakLocal = Math.max(peakLocal, local)
    await wait(1)
    local--
    release()
    return i
  })
  const remote = Array.from({ length: 25 }, async (_, i) =>
    pool.request(new AbortController().signal, log, 1, balances, async () => {
      peakRemote = Math.max(peakRemote, pool.view().active)
      await wait(12)
      pool.success()
      return i
    }),
  )
  assert.deepEqual(
    await Promise.all(work),
    Array.from({ length: 40 }, (_, i) => i),
  )
  assert.deepEqual(
    await Promise.all(remote),
    Array.from({ length: 25 }, (_, i) => i),
  )
  assert.equal(peakLocal, 1)
  assert.ok(peakRemote > 5)
  assert.equal(pool.view().active, 0)
  assert.equal(pool.view().peak, peakRemote)
  for (let n = 0; n < 60; n++) pool.success()
  assert.equal(pool.view().limit, 40)
  pool.refused(1)
  assert.equal(pool.view().limit, 20)
  pool.success()
  assert.equal(pool.view().limit, 20)
})

test('concurrent requests wait out transient holds without shrinking the response allowance', async () => {
  const pool = new ReviewPool(40)
  let holds = 0,
    billed = 0,
    peak = 0
  const balance = () => 1 - holds - billed
  await Promise.all(
    Array.from({ length: 8 }, () =>
      pool.request(
        new AbortController().signal,
        () => {},
        0.59,
        balance,
        async (available) => {
          assert.ok(available >= 0.59)
          holds += 0.59
          peak = Math.max(peak, holds)
          await wait(3)
          holds -= 0.59
          billed += 0.01
        },
      ),
    ),
  )
  assert.equal(peak, 0.59)
  assert.equal(holds, 0)
  assert.equal(pool.view().peak, 1)
})

test('aborting a long shared cooldown never invokes transport', async () => {
  const pool = new ReviewPool(40)
  pool.refused(2000)
  const controller = new AbortController()
  let calls = 0
  const pending = pool.request(
    controller.signal,
    () => {},
    1,
    () => 200,
    async () => {
      calls++
    },
  )
  controller.abort()
  await assert.rejects(pending, /abort/i)
  assert.equal(calls, 0)
  assert.equal(pool.view().active, 0)
})

test('rolling request windows start at dispatch after the synchronous ledger checkpoint', async (t) => {
  const start = 10_000_000
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const pool = new ReviewPool(40, new CoreWindow())
  const signal = new AbortController().signal
  for (let i = 0; i < 30; i++) {
    await pool.request(
      signal,
      () => {},
      1,
      () => 200,
      async () => {
        // Vary the simulated checkpoint delay, just like a busy disk.
        t.mock.timers.tick(i === 0 ? 82 : 1)
      },
    )
  }
  assert.equal(pool.view().resumeAt, start + 82 + 60_000)
  t.mock.timers.tick(60_000 - 29)
  assert.equal(pool.view().resumeAt, undefined)
})
