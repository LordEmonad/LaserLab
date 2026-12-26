import { freemem } from 'node:os'
import { getHeapStatistics } from 'node:v8'
import type { Capacity } from '../portfolio'

// Core is a per-model, rolling, account-wide quota. Start times here only
// cover LaserLab. Other clients can consume capacity, so also obey refusals.
export class CoreWindow {
  private starts: number[]
  constructor(
    history: number[] = [],
    private readonly marginMs = 0,
  ) {
    this.starts = history.slice().sort((a, b) => a - b)
  }
  record(now: number) {
    this.starts.push(now)
  }
  next(now: number) {
    this.starts = this.starts.filter((t) => t > now - 3_600_000 - this.marginMs)
    const next = Math.max(
      (this.starts.at(-30) ?? -Infinity) + 60_000 + this.marginMs,
      (this.starts.at(-750) ?? -Infinity) + 3_600_000 + this.marginMs,
      0,
    )
    return next > now ? next : 0
  }
}

export class ReviewPool {
  private limit: number
  private active = 0
  private peak = 0
  private throttles = 0
  private pausedUntil = 0
  private recoverAfter = 0
  private listeners = new Set<() => void>()
  private localTail = Promise.resolve()
  constructor(
    readonly maximum: number,
    private quota = new CoreWindow([], 250),
  ) {
    this.limit = Math.min(2, maximum)
  }

  view(): Capacity {
    const now = Date.now()
    const next = Math.max(this.pausedUntil, this.quota.next(now))
    return {
      limit: this.limit,
      maximum: this.maximum,
      active: this.active,
      peak: this.peak,
      throttles: this.throttles,
      resumeAt: next > now ? next : undefined,
    }
  }

  // FIFO for source work, isolated Edge samples and candidate verification.
  async local() {
    const prior = this.localTail
    let release!: () => void
    this.localTail = new Promise<void>((resolve) => {
      release = resolve
    })
    await prior
    return release
  }

  wake() {
    for (const ready of [...this.listeners]) ready()
  }

  private async wait(signal: AbortSignal, until?: number) {
    signal.throwIfAborted()
    await new Promise<void>((resolve) => {
      const finish = () => {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        this.listeners.delete(finish)
        resolve()
      }
      const timer = until ? setTimeout(finish, Math.max(1, until - Date.now())) : undefined
      this.listeners.add(finish)
      signal.addEventListener('abort', finish, { once: true })
    })
    signal.throwIfAborted()
  }

  // Keep at most one extra project preparing local evidence. Stop admitting
  // new snapshots under memory pressure, leaving existing work to drain.
  async room(signal: AbortSignal, count: () => number) {
    while (count() > 0) {
      const tight =
        freemem() < 1_073_741_824 ||
        process.memoryUsage().heapUsed > getHeapStatistics().heap_size_limit * 0.72
      if (!tight && count() < this.limit + Number(this.maximum > 1)) return
      await this.wait(signal)
    }
    signal.throwIfAborted()
  }

  success() {
    if (Date.now() < this.recoverAfter || this.limit >= this.maximum) return
    this.limit++
    this.wake()
  }
  refused(seconds: number) {
    this.throttles++
    this.limit = Math.max(1, Math.floor(this.limit / 2))
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + seconds * 1000)
    this.recoverAfter = this.pausedUntil + 30_000
    this.wake()
  }

  // The ledger check and the synchronous reservation at the start of send()
  // must run in the same turn. Wait for other holds instead of reducing output.
  async request<T>(
    signal: AbortSignal,
    emit: (text: string) => void,
    desired: number,
    balance: () => number,
    send: (usd: number) => Promise<T>,
  ): Promise<T> {
    let last = ''
    while (true) {
      signal.throwIfAborted()
      const now = Date.now()
      const resume = Math.max(this.pausedUntil, this.quota.next(now))
      const funds = balance()
      const reason =
        resume > now
          ? 'Waiting for the Fortytwo request window'
          : this.active >= this.limit
            ? 'Waiting for Laser Blue capacity'
            : this.active && funds < desired
              ? 'Waiting for pending usage to settle'
              : ''
      if (!reason) {
        this.active++
        this.peak = Math.max(this.peak, this.active)
        try {
          // send() synchronously reserves funds, persists the checkpoint
          // and starts fetch. Count the dispatch after that local work.
          const pending = send(funds)
          this.quota.record(Date.now())
          return await pending
        } finally {
          this.active--
          this.wake()
        }
      }
      if (reason !== last) emit(reason)
      last = reason
      await this.wait(signal, resume > now ? resume : undefined)
    }
  }
}
