// @vitest-environment node
import { readFileSync } from 'fs'
import path from 'path'
/**
 * Characterization of every place that advances an async video's status.
 * Each entry point (App snapshot route, Agent run route, cron, MCP status,
 * legacy animate route) is pinned to the provider call it makes, the database
 * writes it performs and the body it returns, so the status refactor can be
 * checked against the pre-refactor behaviour.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const p = vi.hoisted(() => ({
  evolink: vi.fn(), mule: vi.fn(), seedance: vi.fn(), kling: vi.fn(), klingMc: vi.fn(), piapi: vi.fn(),
  xai: vi.fn(), omni: vi.fn(), omniBytes: vi.fn(), minimax: vi.fn(), happywan: vi.fn(), fal: vi.fn(), falWait: vi.fn(),
  sync: vi.fn(), retake: vi.fn(), pipeline: vi.fn(), settle: vi.fn(), fail: vi.fn(), poster: vi.fn(),
  upload: vi.fn(), remotionJob: vi.fn(), drain: vi.fn(), worker: vi.fn(), after: vi.fn(), db: null as null | ReturnType<typeof makeDb>,
}))

vi.mock('next/server', async importOriginal => ({ ...await importOriginal<typeof import('next/server')>(), after: p.after }))
vi.mock('@/lib/evolink', () => ({ getEvolinkTask: p.evolink }))
vi.mock('@/lib/mulerouter-video', () => ({ getMuleRouterVideoTask: p.mule }))
vi.mock('@/lib/seedance', () => ({ getSeedanceTask: p.seedance }))
vi.mock('@/lib/kling', () => ({ getKlingTask: p.kling, getKlingMotionControlTask: p.klingMc }))
vi.mock('@/lib/piapi', () => ({ getKlingTask: p.piapi }))
vi.mock('@/lib/xai-video', () => ({ getXaiVideoTask: p.xai }))
vi.mock('@/lib/google-omni-video', () => ({
  getGoogleOmniVideoTask: p.omni, fetchGoogleOmniVideoBytes: p.omniBytes,
  GOOGLE_OMNI_TIMEOUT_ERROR: 'omni timed out',
  isGoogleOmniPlaceholderExpired: (createdAt?: string) => createdAt === 'expired',
}))
vi.mock('@/lib/minimax-video', () => ({ getMinimaxVideoTask: p.minimax }))
vi.mock('@/lib/modelstudio-happywan', () => ({ getHappyWanVideoTask: p.happywan }))
vi.mock('@/lib/fal-h3-max-video', () => ({ getFalH3MaxVideoTask: p.fal, waitForFalH3MaxVideoTask: p.falWait }))
vi.mock('@/lib/sync-lipsync', () => ({ getSyncLipsyncTask: p.sync }))
vi.mock('@/lib/video-retake', () => ({ advanceVideoRetake: p.retake, reconcileVideoRetakes: async () => 0 }))
vi.mock('@/lib/video-upscale-pipeline', () => ({ advanceVideoPipeline: p.pipeline, reconcileVideoPipelines: async () => 0 }))
vi.mock('@/lib/billing/mcp-video', () => ({ settleMcpVideoStatus: p.settle, reconcileMcpVideos: async () => 0 }))
vi.mock('@/lib/seed-audio15-jobs', () => ({ reconcileSeedAudioTasks: async () => 0 }))
vi.mock('@/lib/video-lifecycle', () => ({ handleVideoFailure: p.fail }))
vi.mock('@/lib/video-task-checks', () => ({ claimVideoTaskCheck: async () => true, pruneVideoTaskChecks: async () => {} }))
vi.mock('@/lib/video-poster-repair', () => ({ ensureVideoPosterForSnapshot: p.poster }))
vi.mock('@/lib/mp4-probe', () => ({ probeMP4Dimensions: () => ({ width: 720, height: 1280 }), probeMP4Duration: () => 5.2 }))
vi.mock('@/lib/supabase/storage', () => ({
  uploadVideo: p.upload,
  videoObjectPath: (user: string, project: string, id: string) => `${user}/${project}/videos/${id}.mp4`,
  isPermanentUrl: (url: string) => url.startsWith('https://cdn.makaron.app/storage/'),
}))
vi.mock('@/lib/remotion-export', () => ({
  getRemotionExportJob: p.remotionJob, drainRemotionExportQueue: p.drain,
  shouldRunRemotionExportInline: () => true, runNextRemotionExportJob: p.worker,
}))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => p.db }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'owner' } }) }))
vi.mock('@/lib/agent-execution-dispatch', () => ({ dispatchAgentExecutionAttempt: vi.fn() }))
vi.mock('@/lib/workspace', () => ({ resolveWorkspaceFile: vi.fn() }))
vi.mock('@/lib/billing/run-usage', () => ({ getRunUsage: vi.fn(async () => ({})) }))
vi.mock('@/lib/billing/credits', () => ({ getBalance: vi.fn(async () => ({ balance: 0 })) }))

import { resolveVideoSnapshotStatus } from '@/lib/video-snapshot-status'
import { getVideoStatus } from '@/lib/skills/get-video-status'
import { GET as cronGET } from '@/app/api/cron/video-poll/route'
import { GET as animateGET } from '@/app/api/animate/[taskId]/route'
import { GET as runGET } from '@/app/api/agent/run/[id]/route'

type Write = { table: string; value: Record<string, unknown>; filters: unknown[][] }
/** Awaitable Supabase builder: reads come from `tables`, updates are recorded. */
function makeDb(tables: Record<string, unknown | ((filters: unknown[][]) => unknown)>) {
  const writes: Write[] = []
  const from = (table: string) => {
    const filters: unknown[][] = []
    let updating = false
    const result = () => {
      if (updating) return { data: { id: 'changed' }, error: null }
      const value = tables[table]
      return { data: typeof value === 'function' ? (value as (f: unknown[][]) => unknown)(filters) : value ?? null, error: null, count: 1 }
    }
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'lt', 'gte', 'gt', 'filter', 'or', 'neq', 'is']) {
      q[m] = (...args: unknown[]) => { if (m !== 'select') filters.push([m, ...args]); return q }
    }
    q.update = (value: Record<string, unknown>) => { updating = true; writes.push({ table, value, filters }); return q }
    q.single = async () => result()
    q.maybeSingle = async () => result()
    q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject)
    return q
  }
  return { from, writes, rpc: vi.fn(async () => ({ data: null, error: null })) }
}

const RETAKE = 'video-retake-11111111-1111-4111-8111-111111111111'
const PIPELINE = 'video-pipeline-22222222-2222-4222-8222-222222222222'
const JOB = '33333333-3333-4333-8333-333333333333'
const STORED = 'https://cdn.makaron.app/storage/v1/object/public/images/owner/p/videos/snap.mp4'

/** taskId → [provider mock, args the current App route passes] */
const DISPATCH: Array<[string, keyof typeof p, unknown[]]> = [
  ['task-unified-1', 'evolink', ['task-unified-1']],
  ['mr-wan30-1', 'mule', ['mr-wan30-1']],
  ['cgt-1', 'seedance', ['cgt-1']],
  ['mc-abc', 'klingMc', ['abc']],
  ['xai-1', 'xai', ['xai-1', 'owner']],
  ['minimax-h3-1', 'minimax', ['minimax-h3-1']],
  ['modelstudio-happywan-1', 'happywan', ['modelstudio-happywan-1']],
  ['fal-happywan-1', 'happywan', ['fal-happywan-1']],
  ['sync3-1', 'sync', ['sync3-1']],
  [RETAKE, 'retake', [RETAKE, 'owner']],
  [PIPELINE, 'pipeline', [PIPELINE, 'owner']],
  ['kling-1', 'kling', ['kling-1']],
]

const providerFns = ['evolink', 'mule', 'seedance', 'kling', 'klingMc', 'piapi', 'xai', 'omni', 'minimax', 'happywan', 'fal', 'falWait', 'sync', 'retake', 'pipeline'] as const

// Warm the mocked modules: concurrent first dynamic imports of one mocked
// module can otherwise resolve the real file in vitest.
beforeAll(async () => {
  await Promise.all([import('@/lib/video-retake'), import('@/lib/video-upscale-pipeline'), import('@/lib/billing/mcp-video'), import('@/lib/seed-audio15-jobs')])
})

beforeEach(() => {
  vi.resetAllMocks()
  for (const name of providerFns) p[name].mockImplementation(async (taskId: string) => ({ taskId, status: 'processing' }))
  p.upload.mockResolvedValue('https://cdn.makaron.app/storage/v1/object/public/images/owner/p/videos/snap.mp4')
  p.omniBytes.mockResolvedValue(new Uint8Array([1, 2, 3]))
  p.fail.mockResolvedValue(true)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([9, 9, 9]), { status: 200 })))
  vi.stubEnv('CRON_SECRET', 'test')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

function calledOnly(name: keyof typeof p, args: unknown[]) {
  expect(p[name]).toHaveBeenCalledWith(...args)
  for (const other of providerFns) if (other !== name) expect(p[other], other).not.toHaveBeenCalled()
}

// ─── App snapshot route / Agent tool ───────────────────────────────────────
describe('App snapshot status', () => {
  const tasks: Array<[string, () => Promise<void>]> = []
  const defer = (kind: string, task: () => Promise<void>) => { tasks.push([kind, task]) }
  const run = (meta: Record<string, unknown>, image_url: string | null = 'placeholder.png') => {
    p.db = makeDb({})
    tasks.length = 0
    return resolveVideoSnapshotStatus({ admin: p.db as never, snap: { id: 'snap', project_id: 'p', video_meta: meta, image_url }, ownerUserId: 'owner', locale: 'en', defer })
  }

  it.each(DISPATCH)('polls %s through its provider', async (taskId, fn, args) => {
    const { body } = await run({ status: 'processing', taskId })
    calledOnly(fn, args)
    expect(body).toMatchObject({ status: 'processing', snapshotId: 'snap', imageUrl: 'placeholder.png' })
  })

  it('waits briefly for fal H3 and passes the stored Omni URL', async () => {
    await run({ status: 'processing', taskId: 'fal-h3max-1' })
    calledOnly('falWait', ['fal-h3max-1'])
    vi.clearAllMocks()
    await run({ status: 'processing', taskId: 'google-omni-1', providerUrl: 'https://g/omni.mp4' })
    expect(p.omni).toHaveBeenCalledWith('google-omni-1', 'https://g/omni.mp4')
  })

  it('uses PiAPI for Kling-style ids when configured', async () => {
    vi.stubEnv('ANIMATE_PROVIDER', 'piapi')
    await run({ status: 'processing', taskId: 'kling-1' })
    calledOnly('piapi', ['kling-1'])
  })

  it('records a provider completion, returns the playable URL and persists it', async () => {
    p.evolink.mockResolvedValue({ taskId: 'task-unified-1', status: 'completed', videoUrl: 'https://provider/v.mp4', progress: 100 })
    const { body } = await run({ status: 'processing', taskId: 'task-unified-1', prompt: 'x' })
    expect(body).toEqual({ taskId: 'task-unified-1', status: 'completed', videoUrl: 'https://provider/v.mp4', progress: 100, snapshotId: 'snap', imageUrl: 'placeholder.png' })
    expect(p.db!.writes[0].value.video_meta).toEqual({ status: 'completed', taskId: 'task-unified-1', prompt: 'x', videoUrl: 'https://provider/v.mp4', providerUrl: 'https://provider/v.mp4' })
    expect(tasks.map(([kind]) => kind)).toEqual(['persist'])
    await tasks[0][1]()
    expect(p.upload).toHaveBeenCalledWith(p.db, 'owner', 'p', 'snap', expect.any(Uint8Array))
    expect(p.db!.writes[1].value.video_meta).toMatchObject({ status: 'completed', videoUrl: STORED, providerUrl: 'https://provider/v.mp4', width: 720, height: 1280, videoPath: 'owner/p/videos/snap.mp4' })
    expect(p.db!.writes[0].filters).toContainEqual(['eq', 'video_meta->>status', 'processing'])
    // The copy never finishes a card that failed or was cancelled meanwhile.
    expect(p.db!.writes[1].filters).toContainEqual(['in', 'video_meta->>status', ['processing', 'completed']])
    expect(p.poster).toHaveBeenCalledWith(expect.objectContaining({ snapshotId: 'snap', videoUrl: STORED, videoBuffer: expect.any(Uint8Array) }))
  })

  it('keeps HappyWan processing until its permanent copy is saved, then settles billing', async () => {
    p.happywan.mockResolvedValue({ status: 'completed', videoUrl: 'https://provider/hw.mp4' })
    const { body } = await run({ status: 'processing', taskId: 'modelstudio-happywan-1', model: 'happywan' })
    expect(body).toMatchObject({ status: 'completed', videoUrl: 'https://provider/hw.mp4' })
    expect(p.settle).toHaveBeenCalledWith('owner', 'modelstudio-happywan-1', 'completed')
    expect(p.db!.writes).toHaveLength(0)
    await tasks[0][1]()
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ videoUrl: STORED, videoPath: 'owner/p/videos/snap.mp4', duration: 5.2 })
    expect(p.db!.writes[0].filters).toContainEqual(['eq', 'video_meta->>taskId', 'modelstudio-happywan-1'])
  })

  it('fails and refunds through the lifecycle', async () => {
    p.kling.mockResolvedValue({ taskId: 'kling-1', status: 'failed', error: 'nsfw' })
    const { body } = await run({ status: 'processing', taskId: 'kling-1' })
    expect(p.fail).toHaveBeenCalledWith('snap', 'nsfw')
    expect(body).toMatchObject({ status: 'failed', error: 'nsfw', snapshotId: 'snap', completionActions: expect.any(Array) })
  })

  it('answers stored states without a provider call', async () => {
    const stored = await run({ status: 'completed', taskId: 'kling-1', videoUrl: STORED, pipelineStage: 'completed' })
    expect(stored.body).toEqual({ status: 'completed', videoUrl: STORED, snapshotId: 'snap', imageUrl: 'placeholder.png', stage: 'completed', baseVideoUrl: undefined, enhancementStatus: undefined, actualResolution: undefined, requestedResolution: undefined })
    expect(tasks.map(([kind]) => kind)).toEqual(['poster'])
    const failed = await run({ status: 'failed', taskId: 'kling-1', error: 'boom' })
    expect(failed.body).toMatchObject({ status: 'failed', error: 'boom' })
    expect(await run({ status: 'processing' })).toMatchObject({ body: { error: 'No task ID' }, httpStatus: 400 })
    for (const name of providerFns) expect(p[name]).not.toHaveBeenCalled()
  })

  it('persists a stored provider URL in the background', async () => {
    const { body } = await run({ status: 'completed', taskId: 'kling-1', videoUrl: 'https://provider/v.mp4' })
    expect(body).toMatchObject({ status: 'completed', videoUrl: 'https://provider/v.mp4' })
    expect(tasks.map(([kind]) => kind)).toEqual(['persist'])
  })

  it('never revives a cancelled video', async () => {
    const { body, outcome } = await run({ status: 'abandoned', taskId: 'kling-1' })
    expect(body).toEqual({ status: 'abandoned', snapshotId: 'snap', imageUrl: 'placeholder.png' })
    expect(outcome.status).toBe('abandoned')
    expect(p.kling).not.toHaveBeenCalled()
  })

  it('leaves the copy to the caller that recorded the completion', async () => {
    p.evolink.mockResolvedValue({ status: 'completed', videoUrl: 'https://provider/v.mp4' })
    p.db = makeDb({})
    const lost = { ...p.db, from: (table: string) => {
      const q = p.db!.from(table) as Record<string, unknown>
      return { ...q, update: (value: Record<string, unknown>) => ({ eq: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: null }) }) }) }), value }) }
    } }
    tasks.length = 0
    const { outcome } = await resolveVideoSnapshotStatus({ admin: lost as never, snap: { id: 'snap', project_id: 'p', video_meta: { status: 'processing', taskId: 'task-unified-1' } }, ownerUserId: 'owner', locale: 'en', defer })
    expect(outcome).toEqual({ status: 'completed', videoUrl: 'https://provider/v.mp4', stored: false })
    expect(tasks).toHaveLength(0)
  })

  it('answers with the recorded state when the card was cancelled meanwhile', async () => {
    p.evolink.mockResolvedValue({ status: 'completed', videoUrl: 'https://provider/v.mp4' })
    p.db = makeDb({ snapshots: { id: 'snap', project_id: 'p', image_url: 'placeholder.png', video_meta: { status: 'abandoned', taskId: 'task-unified-1' } } })
    const lost = { ...p.db, from: (table: string) => {
      const q = p.db!.from(table) as Record<string, unknown>
      return { ...q, update: (value: Record<string, unknown>) => ({ eq: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: null }) }) }) }), value }) }
    } }
    const { body, outcome } = await resolveVideoSnapshotStatus({ admin: lost as never, snap: { id: 'snap', project_id: 'p', video_meta: { status: 'processing', taskId: 'task-unified-1' } }, ownerUserId: 'owner', locale: 'en', defer })
    expect(body).toMatchObject({ status: 'abandoned' })
    expect(outcome.status).toBe('abandoned')
  })

  it('lets the Retake job own its snapshot', async () => {
    p.retake.mockResolvedValue({ success: true, status: 'completed', videoUrl: STORED, message: 'done' })
    const { body } = await run({ status: 'processing', taskId: RETAKE })
    expect(body).toEqual({ taskId: RETAKE, success: true, status: 'completed', videoUrl: STORED, message: 'done', snapshotId: 'snap', imageUrl: 'placeholder.png' })
    expect(p.db!.writes).toHaveLength(0)
    expect(p.fail).not.toHaveBeenCalled()
    // Retake already repaired its poster when it published the snapshot.
    expect(tasks).toHaveLength(0)
  })

  it('records pipeline stage fields on completion', async () => {
    p.pipeline.mockResolvedValue({ success: true, status: 'completed', videoUrl: STORED, stage: 'completed', baseVideoUrl: 'https://cdn.makaron.app/storage/base.mp4', enhancementStatus: 'completed', requestedResolution: '1080p', actualResolution: '1080p', width: 1080, height: 1920, message: 'HD' })
    await run({ status: 'processing', taskId: PIPELINE, resolution: '480p' })
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ width: 1080, height: 1920 })
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ status: 'completed', videoUrl: STORED, pipelineStage: 'completed', baseVideoUrl: 'https://cdn.makaron.app/storage/base.mp4', enhancementStatus: 'completed', requestedResolution: '1080p', resolution: '1080p' })
    // The pipeline saved its output already: no second upload.
    expect(tasks.map(([kind]) => kind)).toEqual(['poster'])
  })

  it('expires an unanswered Omni job and keeps a fresh one processing', async () => {
    expect((await run({ status: 'processing', taskId: 'google-omni-job-1', createdAt: 'fresh' })).body).toEqual({ status: 'processing', snapshotId: 'snap', imageUrl: 'placeholder.png' })
    const expired = await run({ status: 'processing', taskId: 'google-omni-job-1', createdAt: 'expired' })
    expect(p.fail).toHaveBeenCalledWith('snap', 'omni timed out')
    expect(expired.body).toMatchObject({ status: 'failed', error: 'omni timed out' })
    expect(p.omni).not.toHaveBeenCalled()
  })

  it('settles Remotion exports from their job', async () => {
    p.remotionJob.mockResolvedValue({ id: JOB, status: 'completed', storage_url: STORED, width: 1920, height: 1080, duration_seconds: 8, project_id: 'p', user_id: 'owner' })
    const done = await run({ status: 'processing', taskId: `remotion-export-pending-${JOB}` })
    expect(done.body).toEqual({ status: 'completed', videoUrl: STORED, snapshotId: 'snap', imageUrl: 'placeholder.png' })
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ taskId: `remotion-export-${JOB}`, status: 'completed', videoUrl: STORED, width: 1920, height: 1080, duration: 8 })
    p.remotionJob.mockResolvedValue({ id: JOB, status: 'rendering', project_id: 'p', user_id: 'owner' })
    await run({ status: 'processing', taskId: `remotion-export-${JOB}` })
    expect(tasks.map(([kind]) => kind)).toEqual(['remotion-drain'])
  })
})

// ─── MCP / CLI task status ─────────────────────────────────────────────────
describe('task status by id', () => {
  it.each([
    ['task-unified-1', 'evolink', 'Video is rendering. This typically takes 3-5 minutes.', true],
    ['cgt-1', 'seedance', 'Video is rendering. This typically takes 3-5 minutes.', true],
    ['kling-1', 'kling', 'Video is rendering. This typically takes 3-5 minutes.', true],
    ['mr-wan30-1', 'mule', 'MuleRouter Wan video is rendering.', true],
    ['minimax-h3-1', 'minimax', 'MiniMax H3 video is rendering.', true],
    ['sync3-1', 'sync', 'Lip-sync video is rendering.', true],
    ['fal-h3max-1', 'fal', 'fal H3 Turbo video is rendering.', true],
    ['fal-h3max-reference-1', 'fal', 'FAL H3 Max video is rendering.', true],
    ['xai-1', 'xai', 'Grok video is rendering. It is usually around 30-40 seconds.', true],
  ] as const)('%s', async (taskId, fn, message, success) => {
    expect(await getVideoStatus({ taskId, userId: 'owner' })).toEqual({ success, status: 'processing', videoUrl: undefined, error: undefined, message })
    expect(p[fn]).toHaveBeenCalledOnce()
  })

  it('formats completion and failure per provider', async () => {
    p.mule.mockResolvedValue({ status: 'completed', videoUrl: 'u' })
    expect(await getVideoStatus({ taskId: 'mr-wan30-1' })).toEqual({ success: true, status: 'completed', videoUrl: 'u', error: undefined, message: 'MuleRouter Wan video rendering completed!' })
    p.sync.mockResolvedValue({ status: 'failed', error: 'e' })
    expect(await getVideoStatus({ taskId: 'sync3-1' })).toEqual({ success: false, status: 'failed', videoUrl: undefined, error: 'e', message: 'Lip-sync rendering failed: e' })
    p.evolink.mockResolvedValue({ status: 'failed', error: 'e' })
    expect(await getVideoStatus({ taskId: 'task-unified-1' })).toEqual({ success: true, status: 'failed', videoUrl: undefined, error: 'e', message: 'Video rendering failed: e' })
    p.xai.mockResolvedValue({ status: 'completed', videoUrl: 'u', costUsd: 0.5 })
    expect((await getVideoStatus({ taskId: 'xai-1' })).message).toBe('Grok video rendering completed (reported cost $0.5000)!')
    p.happywan.mockResolvedValue({ status: 'processing', taskId: 'modelstudio-happywan-1', extra: 1 })
    expect(await getVideoStatus({ taskId: 'modelstudio-happywan-1' })).toEqual({ status: 'processing', taskId: 'modelstudio-happywan-1', extra: 1, success: true, message: 'HappyWan video is rendering.' })
  })

  it('strips the Motion Control routing prefix before asking Kling', async () => {
    p.klingMc.mockResolvedValue({ taskId: 'abc', status: 'completed', videoUrl: 'u' })
    expect(await getVideoStatus({ taskId: 'mc-abc' })).toEqual({ success: true, status: 'completed', videoUrl: 'u', error: undefined, message: 'Video rendering completed!' })
    calledOnly('klingMc', ['abc'])
  })

  it('passes Retake and pipeline results through', async () => {
    p.retake.mockResolvedValue({ success: true, status: 'processing', message: 'r' })
    expect(await getVideoStatus({ taskId: RETAKE, userId: 'owner' })).toEqual({ success: true, status: 'processing', message: 'r' })
    expect(p.retake).toHaveBeenCalledWith(RETAKE, 'owner')
  })

  it('cannot re-fetch Omni without its saved output', async () => {
    p.omni.mockResolvedValue({ status: 'failed', error: 'no url' })
    expect(await getVideoStatus({ taskId: 'google-omni-1' })).toMatchObject({ status: 'failed', queryFailed: true, success: false })
    expect(p.omni).toHaveBeenCalledWith('google-omni-1', undefined)
  })

  it('reports query errors without claiming a provider failure', async () => {
    p.kling.mockRejectedValue(new Error('down'))
    expect(await getVideoStatus({ taskId: 'kling-1' })).toEqual({ success: false, status: 'failed', message: 'Failed to query video status: down', queryFailed: true })
  })
})

// ─── Cron ──────────────────────────────────────────────────────────────────
describe('stale video cron', () => {
  const cron = async (meta: Record<string, unknown>, createdAt = new Date(Date.now() - 11 * 60_000).toISOString()) => {
    p.db = makeDb({ snapshots: [{ id: 'snap', project_id: 'p', image_url: 'placeholder.png', created_at: createdAt, projects: { user_id: 'owner' }, video_meta: meta }], remotion_export_jobs: [] })
    const res = await cronGET({ headers: new Headers({ authorization: 'Bearer test' }) } as NextRequest)
    return res.json()
  }

  // The route's own Retake/pipeline imports resolve the real modules under
  // vitest; their delegation is covered by the App and run-route tables.
  it.each(DISPATCH.filter(([taskId]) => ![RETAKE, PIPELINE].includes(taskId)))('polls %s', async (taskId, fn, args) => {
    await cron({ status: 'processing', taskId })
    calledOnly(fn, args)
  })

  it('times out an ownerless card after 30 minutes without asking the provider', async () => {
    p.db = makeDb({ snapshots: [{ id: 'snap', project_id: 'p', image_url: null, created_at: new Date(Date.now() - 31 * 60_000).toISOString(), projects: null, video_meta: { status: 'processing', taskId: 'task-unified-1' } }], remotion_export_jobs: [] })
    await cronGET({ headers: new Headers({ authorization: 'Bearer test' }) } as NextRequest)
    expect(p.evolink).not.toHaveBeenCalled()
    expect(p.fail).toHaveBeenCalledWith('snap', 'Timed out after 30 minutes')
  })

  it('copies ordinary provider completions before provider URLs expire', async () => {
    p.evolink.mockResolvedValue({ taskId: 'task-unified-1', status: 'completed', videoUrl: 'https://provider/v.mp4' })
    expect(await cron({ status: 'processing', taskId: 'task-unified-1' })).toMatchObject({ processed: 1 })
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ status: 'completed', videoUrl: 'https://provider/v.mp4', providerUrl: 'https://provider/v.mp4' })
    expect(p.upload).toHaveBeenCalledOnce()
    expect(p.db!.writes[1].value.video_meta).toMatchObject({ videoUrl: STORED, videoPath: 'owner/p/videos/snap.mp4' })
    expect(p.poster).toHaveBeenCalledOnce()
  })

  it('copies Gemini output through its file API', async () => {
    p.omni.mockResolvedValue({ status: 'completed', videoUrl: 'data:video/mp4;base64,AAAA' })
    await cron({ status: 'processing', taskId: 'google-omni-1', providerUrl: 'data:video/mp4;base64,AAAA' })
    expect(p.omniBytes).toHaveBeenCalledWith('data:video/mp4;base64,AAAA')
    expect(p.db!.writes.at(-1)!.value.video_meta).toMatchObject({ videoUrl: STORED })
  })

  it('copies HappyWan before completing it', async () => {
    p.happywan.mockResolvedValue({ status: 'completed', videoUrl: 'https://provider/hw.mp4' })
    await cron({ status: 'processing', taskId: 'modelstudio-happywan-1', model: 'happywan' })
    expect(p.upload).toHaveBeenCalledOnce()
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ status: 'completed', videoUrl: STORED, videoPath: 'owner/p/videos/snap.mp4' })
    expect(p.db!.writes[0].filters).toContainEqual(['in', 'video_meta->>status', ['processing', 'completed']])
  })

  it('fails and times out stale tasks', async () => {
    p.kling.mockResolvedValue({ status: 'failed', error: 'x' })
    await cron({ status: 'processing', taskId: 'kling-1' })
    expect(p.fail).toHaveBeenCalledWith('snap', 'x')
    vi.clearAllMocks(); p.fail.mockResolvedValue(true)
    p.kling.mockResolvedValue({ status: 'processing' })
    await cron({ status: 'processing', taskId: 'kling-1' }, new Date(Date.now() - 31 * 60_000).toISOString())
    expect(p.fail).toHaveBeenCalledWith('snap', 'Timed out after 30 minutes')
  })
})

// ─── Legacy animate route ──────────────────────────────────────────────────
describe('legacy animate route', () => {
  const animate = async (taskId: string) => {
    p.db = makeDb({ project_animations: { id: 'anim', project_id: 'p', projects: { user_id: 'owner' }, video_url: 'https://g/omni.mp4' } })
    const res = await animateGET(new NextRequest(`https://makaron.app/api/animate/${taskId}`), { params: Promise.resolve({ taskId }) })
    return res.json()
  }

  it.each(DISPATCH.filter(([taskId]) => taskId !== 'xai-1'))('polls %s', async (taskId, fn, args) => {
    await animate(taskId)
    calledOnly(fn, args)
  })

  it('records completion and persists to the animation row', async () => {
    p.kling.mockResolvedValue({ taskId: 'kling-1', status: 'completed', videoUrl: 'https://provider/v.mp4' })
    expect(await animate('kling-1')).toEqual({ taskId: 'kling-1', status: 'completed', videoUrl: 'https://provider/v.mp4' })
    expect(p.db!.writes[0]).toMatchObject({ table: 'project_animations', value: { status: 'completed', video_url: 'https://provider/v.mp4' } })
    await p.after.mock.calls[0][0]()
    expect(p.upload).toHaveBeenCalledWith(p.db, 'owner', 'p', 'anim', expect.any(Uint8Array))
    expect(p.db!.writes[1]).toMatchObject({ table: 'project_animations', value: { video_url: STORED } })
  })

  it('reads the saved Omni output and marks failures', async () => {
    await animate('google-omni-1')
    expect(p.omni).toHaveBeenCalledWith('google-omni-1', 'https://g/omni.mp4')
    p.kling.mockResolvedValue({ taskId: 'kling-1', status: 'failed' })
    await animate('kling-1')
    expect(p.db!.writes[0]).toMatchObject({ table: 'project_animations', value: { status: 'failed' } })
  })
})

// ─── Agent run route (CLI) ─────────────────────────────────────────────────
describe('agent run route', () => {
  const runRoute = async (snapshotMeta: Record<string, unknown> | null, events: unknown[], animation?: Record<string, unknown>) => {
    p.db = makeDb({
      agent_runs: { id: 'run', status: 'completed', user_id: 'owner', project_id: 'p', metadata: {}, started_at: new Date().toISOString() },
      agent_events: events,
      snapshots: snapshotMeta ? { id: 'snap', project_id: 'p', image_url: 'placeholder.png', video_meta: snapshotMeta } : null,
      project_animations: animation ?? null,
    })
    const res = await runGET(new NextRequest('https://makaron.app/api/agent/run/run'), { params: Promise.resolve({ id: 'run' }) })
    return (await res.json()).output.find((item: { type: string }) => item.type === 'video')
  }
  const snapshotEvent = (taskId: string) => [{ type: 'video_snapshot', seq: 1, data: { taskId, snapshotId: 'snap' } }]

  it.each(DISPATCH)('polls %s for a processing snapshot', async (taskId, fn, args) => {
    const item = await runRoute({ status: 'processing', taskId }, snapshotEvent(taskId))
    calledOnly(fn, args)
    expect(item).toMatchObject({ status: 'rendering', snapshot_id: 'snap' })
  })

  it('waits for the permanent copy before reporting completion', async () => {
    p.evolink.mockResolvedValue({ taskId: 'task-unified-1', status: 'completed', videoUrl: 'https://provider/v.mp4' })
    const item = await runRoute({ status: 'processing', taskId: 'task-unified-1' }, snapshotEvent('task-unified-1'))
    expect(item.status).toBe('rendering')
    expect(p.db!.writes[0].value.video_meta).toMatchObject({ status: 'completed', videoUrl: 'https://provider/v.mp4' })
    await p.after.mock.calls[0][0]()
    expect(p.upload).toHaveBeenCalledOnce()
    expect(p.db!.writes[1].value.video_meta).toMatchObject({ videoUrl: STORED, width: 720, height: 1280 })
  })

  it('reports stored completion, failure and Retake delivery', async () => {
    expect(await runRoute({ status: 'completed', taskId: 'kling-1', videoUrl: STORED, width: 720, height: 1280 }, snapshotEvent('kling-1')))
      .toMatchObject({ status: 'completed', url: STORED, width: 720, height: 1280 })
    expect(await runRoute({ status: 'failed', taskId: 'kling-1', error: 'boom' }, snapshotEvent('kling-1')))
      .toMatchObject({ status: 'failed', error: 'boom', completion_actions: expect.any(Array) })
    p.retake.mockResolvedValue({ status: 'completed', videoUrl: STORED })
    expect(await runRoute({ status: 'processing', taskId: RETAKE }, snapshotEvent(RETAKE))).toMatchObject({ status: 'completed', url: STORED })
    p.kling.mockRejectedValue(new Error('down'))
    expect(await runRoute({ status: 'processing', taskId: 'kling-1' }, snapshotEvent('kling-1'))).toMatchObject({ status: 'rendering' })
  })

  it('reads a finished Omni video from its saved output instead of failing it', async () => {
    p.omni.mockImplementation(async (taskId: string, url?: string) => url ? { taskId, status: 'completed', videoUrl: url } : { taskId, status: 'failed', error: 'no url' })
    const item = await runRoute({ status: 'processing', taskId: 'google-omni-1', providerUrl: 'https://g/omni.mp4' }, snapshotEvent('google-omni-1'))
    expect(p.omni).toHaveBeenCalledWith('google-omni-1', 'https://g/omni.mp4')
    expect(p.fail).not.toHaveBeenCalled()
    expect(item.status).toBe('rendering')
  })

  it('settles Remotion exports instead of asking Kling', async () => {
    p.remotionJob.mockResolvedValue({ id: JOB, status: 'completed', storage_url: STORED, project_id: 'p', user_id: 'owner' })
    const item = await runRoute({ status: 'processing', taskId: `remotion-export-${JOB}` }, snapshotEvent(`remotion-export-${JOB}`))
    expect(item).toMatchObject({ status: 'completed', url: STORED })
    expect(p.kling).not.toHaveBeenCalled()
  })

  it('polls legacy animation tasks', async () => {
    p.kling.mockResolvedValue({ taskId: 'kling-1', status: 'completed', videoUrl: 'https://provider/v.mp4' })
    const item = await runRoute(null, [{ type: 'animation_task', seq: 1, data: { taskId: 'kling-1' } }], { id: 'anim', status: 'processing', project_id: 'p', projects: { user_id: 'owner' } })
    expect(item).toMatchObject({ status: 'completed', url: 'https://provider/v.mp4' })
    expect(p.db!.writes[0]).toMatchObject({ table: 'project_animations', value: { status: 'completed', video_url: 'https://provider/v.mp4' } })
  })
})

describe('sources keep status reads light', () => {
  const read = (file: string) => readFileSync(path.join(__dirname, '..', file), 'utf8')
  it('runs no Remotion export from a CLI status read, and the sweep always asks the provider', () => {
    expect(read('src/app/api/agent/run/[id]/route.ts')).toContain("if (kind !== 'remotion-drain') after(task)")
    expect(read('src/app/api/cron/video-poll/route.ts')).toContain('persistTimeoutMs: 90_000, force: true')
  })
})
