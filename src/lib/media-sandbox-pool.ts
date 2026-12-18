/**
 * Warm reuse of a Node media Sandbox inside the minute it has already paid for.
 *
 * Vercel bills Sandbox memory per instance in whole minutes. `run_code` calls
 * usually finish in a few seconds and repeat several times within one Agent
 * run, so stopping the Sandbox after every call pays for a full minute and
 * uses a small part of it. An idle Sandbox is therefore kept until shortly
 * before its next billing boundary and handed to the next call with the same
 * key. Holding it never adds a billed minute, and a reused call skips the
 * Sandbox start.
 */

export interface PooledSandbox<T> {
  value: T
  /** Local clock just before the create request, at or before the billed start. */
  createdAt: number
  /** Local estimate of when the platform stops the Sandbox by itself. */
  timeoutAt: number
}

interface IdleEntry<T> {
  sandbox: PooledSandbox<T>
  ready: Promise<boolean>
  cancel: () => void
}

export interface MediaSandboxPoolOptions<T> {
  stop: (value: T) => Promise<void>
  /** Keeps idle work alive after the response, for example `after()` from next/server. */
  background: (work: Promise<void>) => void
  /** Billing granularity of provisioned memory. */
  billingStepMs?: number
  /** How long before the boundary the stop request is sent. */
  stopMarginMs?: number
  /** Time a stop request may take; an age this close to a boundary counts as past it. */
  stopLatencyMs?: number
  /** Shorter idle windows are not worth keeping. */
  minHoldMs?: number
  now?: () => number
}

export class MediaSandboxPool<T> {
  private idle = new Map<string, IdleEntry<T>>()
  private stop: (value: T) => Promise<void>
  private background: (work: Promise<void>) => void
  private billingStepMs: number
  private stopMarginMs: number
  private stopLatencyMs: number
  private minHoldMs: number
  private now: () => number

  constructor(options: MediaSandboxPoolOptions<T>) {
    this.stop = options.stop
    this.background = options.background
    this.billingStepMs = options.billingStepMs ?? 60_000
    this.stopMarginMs = options.stopMarginMs ?? 6_000
    this.stopLatencyMs = options.stopLatencyMs ?? 1_000
    this.minHoldMs = options.minHoldMs ?? 3_000
    this.now = options.now ?? (() => Date.now())
  }

  get size(): number {
    return this.idle.size
  }

  /** Latest time an idle Sandbox may be stopped without entering another billed minute. */
  stopDeadline(sandbox: PooledSandbox<T>, now = this.now()): number {
    const age = Math.max(0, now - sandbox.createdAt)
    const steps = Math.max(1, Math.ceil((age + this.stopLatencyMs) / this.billingStepMs))
    const boundary = sandbox.createdAt + steps * this.billingStepMs
    return Math.min(boundary, sandbox.timeoutAt) - this.stopMarginMs
  }

  /** Hand out the idle Sandbox for this key, if one is ready. */
  async take(key: string): Promise<PooledSandbox<T> | undefined> {
    const entry = this.idle.get(key)
    if (!entry) return undefined
    this.idle.delete(key)
    entry.cancel()
    if (await entry.ready) return entry.sandbox
    await this.stop(entry.sandbox.value).catch(() => undefined)
    return undefined
  }

  /**
   * Keep a healthy Sandbox for the next call, or stop it when keeping it would
   * cost another minute. `reset` restores a clean workspace while it is idle.
   */
  async park(key: string, sandbox: PooledSandbox<T>, reset: () => Promise<void>): Promise<void> {
    const now = this.now()
    const deadline = this.stopDeadline(sandbox, now)
    if (this.idle.has(key) || deadline - now < this.minHoldMs) {
      await this.stop(sandbox.value)
      return
    }

    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    try {
      // A bare timer does not survive the response on Vercel.
      this.background(done)
    } catch {
      finish()
      await this.stop(sandbox.value)
      return
    }

    const timer = setTimeout(() => {
      if (this.idle.get(key) === entry) this.idle.delete(key)
      void this.stop(sandbox.value).catch(() => undefined).finally(finish)
    }, deadline - now)
    const entry: IdleEntry<T> = {
      sandbox,
      ready: reset().then(() => true, () => false),
      cancel: () => {
        clearTimeout(timer)
        finish()
      },
    }
    this.idle.set(key, entry)
  }
}
