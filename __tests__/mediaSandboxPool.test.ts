import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaSandboxPool, type PooledSandbox } from '@/lib/media-sandbox-pool'

const START = 1_000_000

function makePool(overrides: { background?: (work: Promise<void>) => void } = {}) {
  const stop = vi.fn(async (_value: string) => {})
  const background = vi.fn(overrides.background ?? (() => {}))
  const pool = new MediaSandboxPool<string>({ stop, background })
  return { pool, stop, background }
}

function sandbox(value: string, createdAt = START, lifetimeMs = 240_000): PooledSandbox<string> {
  return { value, createdAt, timeoutAt: createdAt + lifetimeMs }
}

describe('warm media Sandbox pool', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps an idle Sandbox until shortly before its billed minute ends', async () => {
    const { pool, stop } = makePool()
    vi.setSystemTime(START + 8_000)
    await pool.park('user:project', sandbox('sb_1'), async () => {})

    expect(stop).not.toHaveBeenCalled()
    expect(pool.size).toBe(1)

    await vi.advanceTimersByTimeAsync(45_999)
    expect(stop).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(stop).toHaveBeenCalledWith('sb_1')
    expect(pool.size).toBe(0)
  })

  it('hands the idle Sandbox to the next call with the same key and cancels its stop', async () => {
    const { pool, stop } = makePool()
    const reset = vi.fn(async () => {})
    vi.setSystemTime(START + 8_000)
    await pool.park('user:project', sandbox('sb_1'), reset)

    vi.setSystemTime(START + 27_000)
    const taken = await pool.take('user:project')

    expect(taken?.value).toBe('sb_1')
    expect(reset).toHaveBeenCalledTimes(1)
    expect(await pool.take('user:project')).toBeUndefined()

    await vi.advanceTimersByTimeAsync(120_000)
    expect(stop).not.toHaveBeenCalled()
  })

  it('never shares a Sandbox across keys', async () => {
    const { pool } = makePool()
    await pool.park('user-a:project', sandbox('sb_a'), async () => {})

    expect(await pool.take('user-b:project')).toBeUndefined()
    expect((await pool.take('user-a:project'))?.value).toBe('sb_a')
  })

  it('stops immediately when holding would start another billed minute', async () => {
    const { pool, stop } = makePool()
    vi.setSystemTime(START + 56_000)
    await pool.park('user:project', sandbox('sb_1'), async () => {})

    expect(stop).toHaveBeenCalledWith('sb_1')
    expect(pool.size).toBe(0)
  })

  it('uses the next minute once a program has already run into it', async () => {
    const { pool, stop } = makePool()
    vi.setSystemTime(START + 70_000)
    await pool.park('user:project', sandbox('sb_1'), async () => {})

    await vi.advanceTimersByTimeAsync(43_999)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stop).toHaveBeenCalledWith('sb_1')
  })

  it('does not hold a Sandbox past its own platform timeout', async () => {
    const { pool, stop } = makePool()
    vi.setSystemTime(START + 8_000)
    await pool.park('user:project', sandbox('sb_1', START, 30_000), async () => {})

    await vi.advanceTimersByTimeAsync(16_000)
    expect(stop).toHaveBeenCalledWith('sb_1')
  })

  it('keeps one idle Sandbox per key and stops the extra one from a parallel call', async () => {
    const { pool, stop } = makePool()
    vi.setSystemTime(START + 8_000)
    await pool.park('user:project', sandbox('sb_1'), async () => {})
    await pool.park('user:project', sandbox('sb_2'), async () => {})

    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith('sb_2')
    expect((await pool.take('user:project'))?.value).toBe('sb_1')
  })

  it('does not hand out a Sandbox whose workspace could not be restored', async () => {
    const { pool, stop } = makePool()
    vi.setSystemTime(START + 8_000)
    await pool.park('user:project', sandbox('sb_1'), async () => { throw new Error('reset failed') })

    expect(await pool.take('user:project')).toBeUndefined()
    expect(stop).toHaveBeenCalledWith('sb_1')
  })

  it('stops instead of holding when idle work cannot be anchored to the request', async () => {
    const reset = vi.fn(async () => {})
    const { pool, stop } = makePool({ background: () => { throw new Error('outside a request scope') } })
    vi.setSystemTime(START + 8_000)
    await pool.park('user:project', sandbox('sb_1'), reset)

    expect(stop).toHaveBeenCalledWith('sb_1')
    expect(reset).not.toHaveBeenCalled()
    expect(pool.size).toBe(0)
  })

  it('releases the anchored idle work when the Sandbox is taken or stopped', async () => {
    const anchored: Promise<void>[] = []
    const { pool } = makePool({ background: work => { anchored.push(work) } })
    vi.setSystemTime(START + 8_000)

    await pool.park('taken', sandbox('sb_1'), async () => {})
    await pool.take('taken')
    await expect(anchored[0]).resolves.toBeUndefined()

    await pool.park('expired', sandbox('sb_2'), async () => {})
    await vi.advanceTimersByTimeAsync(46_000)
    await expect(anchored[1]).resolves.toBeUndefined()
  })
})
