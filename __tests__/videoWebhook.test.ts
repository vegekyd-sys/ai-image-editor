import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ON = { VIDEO_WEBHOOK_SECRET: 'test-secret', VIDEO_WEBHOOK_ORIGIN: 'https://www.makaron.app', VIDEO_WEBHOOK_PROVIDERS: 'evolink,fal' }
const stubEnv = (env: Record<string, string>) => { for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v) }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
  vi.doUnmock('@/lib/supabase/service')
  vi.doUnmock('@/lib/video-snapshot-status')
  vi.doUnmock('next/server')
})

describe('callback URL', () => {
  it('stays off unless secret, public origin and the provider are all configured', async () => {
    const { videoWebhookUrl } = await import('@/lib/video-webhook')
    expect(videoWebhookUrl('fal', 'sync3-')).toBeUndefined()
    stubEnv({ ...ON, VIDEO_WEBHOOK_PROVIDERS: 'evolink' })
    expect(videoWebhookUrl('fal', 'sync3-')).toBeUndefined()
    stubEnv({ ...ON, VIDEO_WEBHOOK_ORIGIN: 'http://localhost:3000' })
    expect(videoWebhookUrl('evolink', '')).toBeUndefined()
    stubEnv(ON)
    const url = new URL(videoWebhookUrl('fal', 'sync3-')!)
    expect(`${url.origin}${url.pathname}`).toBe('https://www.makaron.app/api/video-webhook')
    expect(url.searchParams.get('prefix')).toBe('sync3-')
  })

  it('a preview deployment calls back to itself through access protection; production never sends the bypass', async () => {
    stubEnv({ VIDEO_WEBHOOK_SECRET: 's', VIDEO_WEBHOOK_PROVIDERS: 'evolink', VERCEL_ENV: 'preview', VERCEL_URL: 'app-abc.vercel.app', VERCEL_AUTOMATION_BYPASS_SECRET: 'bp' })
    const { videoWebhookUrl } = await import('@/lib/video-webhook')
    const url = new URL(videoWebhookUrl('evolink', '')!)
    expect(url.origin).toBe('https://app-abc.vercel.app')
    expect(url.searchParams.get('x-vercel-protection-bypass')).toBe('bp')
    stubEnv({ ...ON, VERCEL_ENV: 'production', VERCEL_URL: 'app-abc.vercel.app', VERCEL_AUTOMATION_BYPASS_SECRET: 'bp' })
    const prod = new URL(videoWebhookUrl('evolink', '')!)
    expect(prod.origin).toBe('https://www.makaron.app')
    expect(prod.searchParams.has('x-vercel-protection-bypass')).toBe(false)
    stubEnv({ VIDEO_WEBHOOK_ORIGIN: '' })
    expect(videoWebhookUrl('evolink', '')).toBeUndefined()
  })

  it('accepts only its own signature for that task prefix', async () => {
    stubEnv(ON)
    const { videoWebhookUrl, verifyVideoWebhook } = await import('@/lib/video-webhook')
    const sig = new URL(videoWebhookUrl('fal', 'sync3-')!).searchParams.get('sig')!
    expect(verifyVideoWebhook('sync3-', sig)).toBe(true)
    expect(verifyVideoWebhook('fal-h3max-turbo-', sig)).toBe(false)
    expect(verifyVideoWebhook('sync3-', 'x'.repeat(32))).toBe(false)
  })

  it('reads the provider task id from fal, EvoLink and Ark bodies', async () => {
    const { webhookProviderTaskId } = await import('@/lib/video-webhook')
    expect(webhookProviderTaskId({ request_id: 'r-1', gateway_request_id: 'g', status: 'OK' })).toBe('r-1')
    expect(webhookProviderTaskId({ id: 'task-unified-9', status: 'completed' })).toBe('task-unified-9')
    expect(webhookProviderTaskId({ data: { task_id: 'cgt-3' } })).toBe('cgt-3')
    expect(webhookProviderTaskId('nope')).toBeUndefined()
  })
})

describe('submissions carry the callback when it is on', () => {
  beforeEach(() => stubEnv({ ...ON, FAL_KEY: 'k', EVOLINK_API_KEY: 'k' }))

  it('fal: Sync lip-sync and H3 Max Turbo pass fal_webhook', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify({ request_id: 'r-1' }), { status: 200 }) }))
    const { createSyncLipsyncTask } = await import('@/lib/sync-lipsync')
    await createSyncLipsyncTask({ videoUrl: 'https://e/v.mp4', audioUrl: 'https://e/a.wav' })
    const { createFalH3MaxVideoTask } = await import('@/lib/fal-h3-max-video')
    await createFalH3MaxVideoTask({ prompt: 'a cat', images: [], duration: 5, aspectRatio: '9:16', resolution: '768p' })
    const hooks = urls.map(u => new URL(new URL(u).searchParams.get('fal_webhook')!).searchParams.get('prefix'))
    expect(hooks).toEqual(['sync3-', 'fal-h3max-turbo-'])
  })

  it('EvoLink: Kling 4 sends callback_url in the body', async () => {
    let body: Record<string, unknown> = {}
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => { body = JSON.parse(String(init?.body)); return new Response(JSON.stringify({ id: 'task-unified-1' }), { status: 200 }) }))
    const { createKling4Task } = await import('@/lib/kling4')
    await createKling4Task({ prompt: 'a cat', images: [] })
    expect(new URL(String(body.callback_url)).searchParams.get('prefix')).toBe('')
  })
})

describe('callback route', () => {
  const resolve = vi.fn()
  const tasks: Array<() => Promise<void>> = []
  let snapshot: Record<string, unknown> | null

  beforeEach(() => {
    stubEnv(ON)
    resolve.mockReset().mockResolvedValue({ body: {}, outcome: { status: 'completed' } })
    tasks.length = 0
    snapshot = { id: 'snap', project_id: 'p', image_url: null, video_meta: { status: 'processing', taskId: 'sync3-r-1' }, projects: { user_id: 'owner' } }
    vi.doMock('next/server', async importOriginal => ({ ...await importOriginal<typeof import('next/server')>(), after: (task: () => Promise<void>) => { tasks.push(task) } }))
    vi.doMock('@/lib/video-snapshot-status', () => ({ resolveVideoSnapshotStatus: resolve }))
    const filters: Array<[string, unknown]> = []
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
      limit: () => query,
      maybeSingle: async () => ({ data: filters.some(([c, v]) => c === 'video_meta->>taskId' && v === 'sync3-r-1') ? snapshot : null }),
    }
    vi.doMock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ from: () => query }) }))
  })

  const post = async (prefix: string, sig: string, body: unknown) => {
    const { POST } = await import('@/app/api/video-webhook/route')
    const { NextRequest } = await import('next/server')
    const url = `https://www.makaron.app/api/video-webhook?prefix=${encodeURIComponent(prefix)}&sig=${sig}`
    return POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(body) }))
  }
  const sigFor = async (prefix: string) => new URL((await import('@/lib/video-webhook')).videoWebhookUrl('fal', prefix)!).searchParams.get('sig')!

  it('rejects unsigned callbacks', async () => {
    expect((await post('sync3-', 'bad', { request_id: 'r-1' })).status).toBe(401)
    expect(tasks).toHaveLength(0)
  })

  it('answers at once, then advances the card like a status poll would', async () => {
    const res = await post('sync3-', await sigFor('sync3-'), { request_id: 'r-1', status: 'OK' })
    expect(res.status).toBe(200)
    expect(resolve).not.toHaveBeenCalled()
    for (const task of tasks) await task()
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: 'owner', force: true, waitBriefly: false, snap: expect.objectContaining({ id: 'snap' }) }))
  })

  it('ignores tasks without a timeline card', async () => {
    await post('sync3-', await sigFor('sync3-'), { request_id: 'unknown' })
    for (const task of tasks) await task()
    expect(resolve).not.toHaveBeenCalled()
  })
})
