// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
  after: vi.fn(),
}))

vi.mock('next/server', async original => ({ ...await original<typeof import('next/server')>(), after: mocks.after }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'owner' } }) }))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }))
vi.mock('@/lib/supabase/storage', () => ({ uploadVideo: vi.fn(), isPermanentUrl: vi.fn() }))
vi.mock('@/lib/skills/create-video', () => ({ createVideo: vi.fn() }))
vi.mock('@/lib/grok-subscription', () => ({ isGrokSubscriptionAllowedUser: vi.fn() }))
vi.mock('@/lib/billing/media-pricing', () => ({ quoteVideo: vi.fn() }))
vi.mock('@/lib/billing/credits', () => ({ isBillingEnabled: vi.fn(), requireCredits: vi.fn(), recordSubscriptionUsage: vi.fn() }))
vi.mock('@/lib/video-upscale-pipeline', () => ({ reconcileVideoPipelines: async () => 0 }))
vi.mock('@/lib/video-retake', () => ({ reconcileVideoRetakes: async () => 0 }))
vi.mock('@/lib/seed-audio15-jobs', () => ({ reconcileSeedAudioTasks: async () => 0 }))
vi.mock('@/lib/video-poster-repair', () => ({ ensureVideoPosterForSnapshot: vi.fn() }))
vi.mock('@/lib/remotion-export', () => ({
  runNextRemotionExportJob: async () => null,
  drainRemotionExportQueue: vi.fn(),
  getRemotionExportJob: vi.fn(),
  shouldRunRemotionExportInline: vi.fn(),
}))

import { GET as pollCron } from '@/app/api/cron/video-poll/route'
import { GET as pollAnimation } from '@/app/api/animate/[taskId]/route'
import { GET as pollSnapshot } from '@/app/api/video-snapshot/[snapshotId]/route'
import { getVideoStatus } from '@/lib/skills/get-video-status'

const foreignTask = 'fal-happywan-01999999-0000-7000-8000-000000000001'
const legacyTask = 'opaque-legacy-task'
const now = '2026-12-08T00:00:00.000Z'
const old = '2026-12-01T00:00:00.000Z'
const klingBase = 'https://api-beijing.klingai.com/v1/videos/omni-video'
const piapiBase = 'https://api.piapi.ai/api/v1/task'
const fetchMock = vi.fn()

function modelStudioTask(index: number) {
  return `modelstudio-happywan-01999999-0000-7000-8000-${String(index).padStart(12, '0')}`
}

function mockDatabase(reservations: string[], snapshots: Array<string | { taskId?: string; createdAt: string }> = []) {
  const rows = {
    mcp_video_reservations: reservations.map((task_id, i) => ({ id: `reservation-${i}`, task_id, user_id: 'owner', created_at: old })),
    snapshots: snapshots.map((snapshot, i) => ({
      id: `snapshot-${i}`, project_id: 'project', projects: { user_id: 'owner' },
      created_at: typeof snapshot === 'string' ? old : snapshot.createdAt,
      video_meta: { taskId: typeof snapshot === 'string' ? snapshot : snapshot.taskId, status: 'processing', creditsCharged: 50 },
    })),
  }
  mocks.from.mockImplementation((table: keyof typeof rows) => {
    let data = [...(rows[table] ?? [])]
    const query = {
      select: () => query,
      eq: () => query,
      lt: () => query,
      filter: () => query,
      or: (expression: string) => {
        const filter = /^and\(([^()]+)\),(.+)$/.exec(expression)
        if (!filter) throw new Error(`Unexpected snapshot filter: ${expression}`)
        const readPrefixes = (conditions: string, operator: string) => conditions.split(',').map(condition => {
          const match = /^video_meta->>taskId\.(not\.like|like)\.([a-z0-9-]+)\*$/.exec(condition)
          if (!match || match[1] !== operator) throw new Error(`Unexpected snapshot filter: ${condition}`)
          return match[2]
        })
        const explicitPrefixes = readPrefixes(filter[1], 'not.like')
        const installedPrefixes = readPrefixes(filter[2], 'like')
        data = rows.snapshots.filter(snapshot => {
          const taskId = snapshot.video_meta.taskId
          return taskId != null && (
            installedPrefixes.some(prefix => taskId.startsWith(prefix))
            || !explicitPrefixes.some(prefix => taskId.startsWith(prefix))
          )
        })
        return query
      },
      order: (column: 'created_at' | 'last_checked_at') => {
        if (table === 'snapshots' && column === 'created_at') {
          data.sort((a, b) => a[column].localeCompare(b[column]))
        }
        return query
      },
      limit: async (count: number) => ({ data: data.slice(0, count), error: null }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
      update: (values: unknown) => { mocks.update(table, values); return query },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
    }
    return query
  })
}

function cronRequest() {
  return new NextRequest('https://example.test/api/cron/video-poll', { headers: { authorization: 'Bearer test' } })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  vi.stubEnv('CRON_SECRET', 'test')
  vi.stubEnv('ANIMATE_PROVIDER', 'kling')
  vi.stubEnv('KLING_ACCESS_KEY', 'test')
  vi.stubEnv('KLING_SECRET_KEY', 'test')
  vi.stubEnv('PIAPI_API_KEY', 'test')
  vi.stubEnv('FAL_KEY', 'test')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(async url => {
    if (String(url).startsWith(klingBase)) {
      return Response.json({ code: 1201, message: 'Task not found' }, { status: 400 })
    }
    throw new Error('Unexpected provider lookup')
  })
  mocks.rpc.mockResolvedValue({ data: [{ processed: true, refunded_credits: 50 }], error: null })
  mockDatabase([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('video status with tasks from another deployment', () => {
  it('leaves five shared reservations and an expired snapshot unsettled without querying Kling', async () => {
    const foreignTasks = Array.from({ length: 5 }, (_, i) => foreignTask.slice(0, -1) + (i + 1))
    mockDatabase(foreignTasks, [foreignTask])

    const response = await pollCron(cronRequest())
    expect(response.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await response.json()).toMatchObject({ mcpProcessed: 0, processed: 0, total: 0 })
    expect(mocks.rpc).not.toHaveBeenCalled()
    // Retain the existing scan cadence while leaving all billing state untouched.
    expect(mocks.update.mock.calls).toEqual(foreignTasks.map(() => ['mcp_video_reservations', { last_checked_at: now }]))
  })

  it('skips the same ModelStudio HappyWan task in Snapshot cron and MCP reconciliation', async () => {
    const taskId = modelStudioTask(1)
    mockDatabase([taskId], [taskId])

    const response = await pollCron(cronRequest())
    expect(response.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await response.json()).toMatchObject({ mcpProcessed: 0, processed: 0, total: 0 })
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.update.mock.calls).toEqual([['mcp_video_reservations', { last_checked_at: now }]])
  })

  it.each(['fal', 'ModelStudio HappyWan'])('shares Snapshot slots among supported tasks behind 60 older %s tasks', async namespace => {
    const olderForeignTasks = Array.from({ length: 60 }, (_, i) =>
      namespace === 'fal' ? `fal-other-video-${i}` : modelStudioTask(i + 1))
    const createdAt = '2026-12-07T23:45:00.000Z'
    const queue = 'https://queue.fal.run/minimax'
    const h3 = [
      ['fal-h3max-legacy', `${queue}/h3-max/requests/legacy`],
      ['fal-h3max-turbo-turbo', `${queue}/h3-max-turbo/requests/turbo`],
      ['fal-h3max-reference-reference', `${queue}/h3-max/requests/reference`],
    ]
    const supported = [legacyTask, ...h3.map(([taskId]) => taskId)]
    mockDatabase([], [
      ...supported.map(taskId => ({ taskId, createdAt })),
      { createdAt: old },
      ...olderForeignTasks,
    ])
    const completionUrl = 'https://example.test/video.mp4'
    fetchMock.mockImplementation(async url => {
      if (url === `${klingBase}/${legacyTask}`) {
        return Response.json({ code: 0, data: { task_status: 'succeed', task_result: { videos: [{ url: completionUrl }] } } })
      }
      if (h3.some(([, h3Url]) => url === h3Url + '/status')) return Response.json({ status: 'COMPLETED' })
      if (h3.some(([, h3Url]) => url === h3Url)) return Response.json({ video: { url: completionUrl } })
      throw new Error(`Unexpected provider lookup: ${url}`)
    })

    expect(await (await pollCron(cronRequest())).json()).toMatchObject({ mcpProcessed: 0, processed: 4, total: 4 })
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual(
      [`${klingBase}/${legacyTask}`, ...h3.flatMap(([, url]) => [url, url + '/status'])].sort(),
    )
    expect(mocks.update.mock.calls).toHaveLength(4)
    for (const taskId of supported) {
      expect(mocks.update).toHaveBeenCalledWith('snapshots', { video_meta: expect.objectContaining({ taskId, status: 'completed', videoUrl: completionUrl }) })
    }
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it.each(['kling', 'piapi'])('keeps unmatched provider namespaces out of the %s fallback', async provider => {
    vi.stubEnv('ANIMATE_PROVIDER', provider)
    for (const taskId of ['fal-other-video-test', modelStudioTask(1)]) {
      const result = await getVideoStatus({ taskId, userId: 'owner' })
      expect(result).toMatchObject({ success: false, status: 'processing', queryFailed: true })
      expect(result).not.toHaveProperty('queryUnavailable')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([foreignTask, modelStudioTask(1)])('returns a nonterminal query failure in both public polling routes for %s', async taskId => {
    vi.stubEnv('ANIMATE_PROVIDER', 'piapi')
    mockDatabase([], [taskId])
    const request = new NextRequest('https://example.test')
    const animation = await pollAnimation(request, { params: Promise.resolve({ taskId }) })
    const snapshot = await pollSnapshot(request, { params: Promise.resolve({ snapshotId: 'snapshot-0' }) })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
    for (const response of [animation, snapshot]) {
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ taskId, status: 'processing', queryFailed: true })
    }
  })

  it.each(['fal-h3max-', 'fal-h3max-turbo-', 'fal-h3max-reference-'])('settles confirmed fal status for %s', async prefix => {
    const completed = prefix + 'completed'
    const failed = prefix + 'failed'
    mockDatabase([foreignTask, completed, failed])
    const queue = 'https://queue.fal.run/minimax/h3-max' + (prefix === 'fal-h3max-turbo-' ? '-turbo' : '') + '/requests'
    fetchMock.mockImplementation(async url => {
      if (url === `${queue}/completed/status`) return Response.json({ status: 'COMPLETED' })
      if (url === `${queue}/failed/status`) return Response.json({ status: 'FAILED' })
      if (url === `${queue}/completed`) return Response.json({ video: { url: 'https://example.test/video.mp4' } })
      throw new Error('Unexpected provider lookup')
    })

    expect(await (await pollCron(cronRequest())).json()).toMatchObject({ mcpProcessed: 2 })
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      `${queue}/completed`, `${queue}/completed/status`, `${queue}/failed/status`,
    ])
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
    expect(mocks.rpc).toHaveBeenCalledWith('settle_mcp_video', { p_user_id: 'owner', p_task_id: completed, p_failed: false })
    expect(mocks.rpc).toHaveBeenCalledWith('settle_mcp_video', { p_user_id: 'owner', p_task_id: failed, p_failed: true })
  })

  it('keeps the snapshot and animate routes on the H3 adapter', async () => {
    const taskId = 'fal-h3max-turbo-test'
    mockDatabase([], [taskId])
    fetchMock.mockImplementation(async () => Response.json({ status: 'FAILED' }))
    const request = new NextRequest('https://example.test')

    expect(await (await pollAnimation(request, { params: Promise.resolve({ taskId }) })).json()).toMatchObject({ taskId, status: 'failed' })
    expect(await (await pollSnapshot(request, { params: Promise.resolve({ snapshotId: 'snapshot-0' }) })).json()).toMatchObject({ status: 'failed' })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('https://queue.fal.run/minimax/h3-max-turbo/requests/test/status'))
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('fail_video_snapshot_and_refund', { p_snapshot_id: 'snapshot-0', p_error: expect.any(String) })
  })

  it.each(['kling', 'piapi'])('still polls opaque legacy IDs using %s where the environment selected it', async provider => {
    vi.stubEnv('ANIMATE_PROVIDER', provider)
    const base = provider === 'piapi' ? piapiBase : klingBase
    fetchMock.mockImplementation(async () => Response.json({ code: 0, data: { status: 'processing', task_status: 'processing' } }))
    const request = new NextRequest('https://example.test')

    const taskIds = [legacyTask, 'modelstudio-legacy-task']
    for (const taskId of taskIds) {
      mockDatabase([], [taskId])
      expect(await getVideoStatus({ taskId })).toMatchObject({ success: true, status: 'processing' })
      expect((await pollAnimation(request, { params: Promise.resolve({ taskId }) })).status).toBe(200)
      expect((await pollSnapshot(request, { params: Promise.resolve({ snapshotId: 'snapshot-0' }) })).status).toBe(200)
    }
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(taskIds.flatMap(taskId => Array(3).fill(`${base}/${taskId}`)))
  })
})
