import { readFileSync } from 'fs'
import path from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Result = { data?: unknown; error?: { code?: string; message?: string } | null }

/** Fake `video_task_checks`: one advance (update) and one first insert per call. */
function checksTable(update: Result, insert: Result = { error: null }) {
  const calls: string[] = []
  const admin = {
    from: (table: string) => {
      expect(table).toBe('video_task_checks')
      return {
        update: () => {
          calls.push('update')
          const chain = { eq: () => chain, lt: () => chain, select: () => chain, maybeSingle: async () => update }
          return chain
        },
        insert: async () => { calls.push('insert'); return insert },
        delete: () => ({ lt: async () => { calls.push('delete'); return update } }),
      }
    },
  }
  return { admin: admin as never, calls }
}

async function freshModule() {
  vi.resetModules()
  return import('@/lib/video-task-checks')
}

describe('one provider query per task per interval', () => {
  it('lets the caller that advances the check time query the provider', async () => {
    const { claimVideoTaskCheck } = await freshModule()
    const { admin, calls } = checksTable({ data: { task_id: 't' }, error: null })
    expect(await claimVideoTaskCheck(admin, 't')).toBe(true)
    expect(calls).toEqual(['update'])
  })

  it('claims the first check of a task by inserting it', async () => {
    const { claimVideoTaskCheck } = await freshModule()
    const { admin, calls } = checksTable({ data: null, error: null })
    expect(await claimVideoTaskCheck(admin, 't')).toBe(true)
    expect(calls).toEqual(['update', 'insert'])
  })

  it('answers from the snapshot when another caller just checked', async () => {
    const { claimVideoTaskCheck } = await freshModule()
    const { admin } = checksTable({ data: null, error: null }, { error: { code: '23505' } })
    expect(await claimVideoTaskCheck(admin, 't')).toBe(false)
  })

  it('queries every time, as before, until the migration is applied', async () => {
    const { claimVideoTaskCheck } = await freshModule()
    const { admin, calls } = checksTable({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.video_task_checks' in the schema cache" } })
    expect(await claimVideoTaskCheck(admin, 't')).toBe(true)
    expect(await claimVideoTaskCheck(admin, 't')).toBe(true)
    // The missing table is remembered: no further round trips.
    expect(calls).toEqual(['update'])
  })

  it('never blocks a status check on a database error', async () => {
    const { claimVideoTaskCheck, pruneVideoTaskChecks } = await freshModule()
    const broken = { from: () => { throw new Error('connection reset') } } as never
    expect(await claimVideoTaskCheck(broken, 't')).toBe(true)
    await expect(pruneVideoTaskChecks(broken)).resolves.toBeUndefined()
  })
})

describe('status engine with the check lease', () => {
  const kling = vi.fn()
  const pipeline = vi.fn()
  const claim = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    kling.mockReset().mockResolvedValue({ status: 'processing' })
    pipeline.mockReset().mockResolvedValue({ status: 'processing', stage: 'upscaling' })
    claim.mockReset()
    vi.doMock('@/lib/kling', () => ({ getKlingTask: kling }))
    vi.doMock('@/lib/video-upscale-pipeline', () => ({ advanceVideoPipeline: pipeline }))
    vi.doMock('@/lib/video-task-checks', () => ({ claimVideoTaskCheck: claim, pruneVideoTaskChecks: async () => {} }))
  })

  const resolve = async (taskId: string, createdAt = '2026-12-15T00:00:00.000Z') => {
    const { resolveVideoSnapshotStatus } = await import('@/lib/video-snapshot-status')
    return resolveVideoSnapshotStatus({
      admin: {} as never,
      snap: { id: 'snap', project_id: 'p', image_url: 'poster.jpg', video_meta: { status: 'processing', taskId, createdAt } },
      ownerUserId: 'owner', locale: 'en', defer: () => {},
    })
  }

  it('answers processing from the snapshot when another caller holds the check', async () => {
    claim.mockResolvedValue(false)
    const { body, outcome } = await resolve('kling-task-1')
    expect(body).toEqual({ status: 'processing', snapshotId: 'snap', imageUrl: 'poster.jpg', nextPollAfterMs: 4_000 })
    expect(outcome).toEqual({ status: 'processing' })
    expect(kling).not.toHaveBeenCalled()
    // Half the App's 4s cadence: one App alone is never throttled.
    expect(claim).toHaveBeenCalledWith(expect.anything(), 'kling-task-1', 2_000)
  })

  it('keeps fresh fal H3 Max tasks on the fast cadence', async () => {
    claim.mockResolvedValue(false)
    const { body } = await resolve('fal-h3max-1', new Date().toISOString())
    expect(body.nextPollAfterMs).toBe(500)
    expect(claim).toHaveBeenCalledWith(expect.anything(), 'fal-h3max-1', 250)
  })

  it('tells callers the cadence while a provider is still rendering', async () => {
    claim.mockResolvedValue(true)
    const { body } = await resolve('kling-task-1')
    expect(kling).toHaveBeenCalledOnce()
    expect(body).toMatchObject({ status: 'processing', nextPollAfterMs: 4_000 })
  })

  it('lets a provider callback through the lease', async () => {
    claim.mockResolvedValue(false)
    const { resolveVideoSnapshotStatus } = await import('@/lib/video-snapshot-status')
    await resolveVideoSnapshotStatus({
      admin: {} as never, force: true,
      snap: { id: 'snap', project_id: 'p', video_meta: { status: 'processing', taskId: 'kling-task-1' } },
      ownerUserId: 'owner', locale: 'en', defer: () => {},
    })
    expect(claim).not.toHaveBeenCalled()
    expect(kling).toHaveBeenCalledOnce()
  })

  it('always advances jobs Makaron runs itself', async () => {
    claim.mockResolvedValue(false)
    const { body } = await resolve('video-pipeline-1')
    expect(claim).not.toHaveBeenCalled()
    expect(pipeline).toHaveBeenCalledOnce()
    expect(body).toMatchObject({ stage: 'upscaling' })
  })
})

describe('music status route', () => {
  it('serves the lookup the CLI music wait already calls', async () => {
    vi.resetModules()
    vi.doMock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'u' } }) }))
    vi.doMock('@/lib/skills/get-music-status', () => ({
      getMusicStatus: async () => ({ success: true, status: 'completed', tracks: [{ audioUrl: 'https://a/1.mp3', duration: 30, title: 't', tags: '', trackIndex: 0 }], message: '1 track(s) ready.' }),
    }))
    const { GET } = await import('@/app/api/music/[taskId]/route')
    const res = await GET(new Request('http://x/api/music/abc') as never, { params: Promise.resolve({ taskId: 'abc' }) })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'completed', audioUrl: 'https://a/1.mp3' })
  })
})

describe('CLI waits follow the server cadence', () => {
  const cli = readFileSync(path.resolve(__dirname, '../packages/makaron-cli/bin/makaron.mjs'), 'utf8')

  it('uses the hint in run and video waits', () => {
    const pollRun = cli.slice(cli.indexOf('async function pollRun('), cli.indexOf('async function pollRun(') + 3000)
    expect(pollRun).toContain('waitMs = data.next_poll_after_ms || 3000')
    const pollVideo = cli.slice(cli.indexOf('async function pollVideo('), cli.indexOf('async function pollMusic('))
    expect(pollVideo).toContain('waitMs = data.nextPollAfterMs || 10_000')
  })
})
