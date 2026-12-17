import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVideo, type CreateVideoInput } from '@/lib/skills/create-video'
import { getVideoStatus } from '@/lib/skills/get-video-status'
import { quoteVideo, type MediaPrice } from '@/lib/billing/media-pricing'
import { validateVideoModelRequest, resolveVideoProviderModel } from '@/lib/video-model-capabilities'

const stubs = vi.hoisted(() => ({ probe: vi.fn(), read: vi.fn(), settle: vi.fn(), receipt: vi.fn() }))
vi.mock('@/lib/mp4-probe', () => ({ probeMP4Duration: stubs.probe }))
vi.mock('@/lib/provider-image-preflight', () => ({ readProviderImage: stubs.read }))
vi.mock('@/lib/billing/mcp-video', () => ({ settleMcpVideoStatus: stubs.settle }))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({
  from: () => {
    const query = { select: () => query, eq: () => query, single: stubs.receipt }
    return query
  },
}) }))
const reserve = vi.fn()
const send = vi.fn()
const model = 'muse-video-2'
const img = 'https://cdn.makaron.app/hero.png'
const video = 'https://cdn.makaron.app/scene.mp4'
const audio = 'https://cdn.makaron.app/beat.wav'
const req: CreateVideoInput = { videoModel: model, script: 'Sprint', images: [], userId: 'test',
  billingRequestId: 'test', onBeforeProviderSubmit: reserve }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('FAL_KEY', 'test')
  vi.stubGlobal('fetch', send)
  stubs.probe.mockReturnValue(6)
  stubs.receipt.mockResolvedValue({ data: { id: 'owned' } })
  send.mockImplementation(async () => Response.json({ request_id: '123' }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('keeps generation routes distinct, including audio alone', async () => {
  expect(resolveVideoProviderModel({ model })).toBe('meta/muse-video-2/text-to-video')
  for (const args of [{ images: [img] }, { audioUrls: [audio] }]) {
    expect((await createVideo({ ...req, ...args })).providerModel).toBe('meta/muse-video-2/reference-to-video')
  }
  expect((await createVideo({ ...req, imageWorkflow: 'image-to-video', images: [img] })).providerModel).toBe('meta/muse-video-2/image-to-video')
  expect(JSON.parse(send.mock.lastCall![1].body)).toEqual({ prompt: 'Sprint', duration: 5, resolution: '720p', image_url: img })
})
it('maps interleaved timeline assets by type and bills every measured source', async () => {
  const result = await createVideo({ ...req, script: '<<<media_3>>> near <<<media_2>>> to <<<audio_1>>>',
    images: ['', img, ''], videoUrl: video, videoUrls: [video], timelineVideoIndices: [3], audioUrls: [audio],
    referenceVideoDuration: 1, videoOperation: 'edit', duration: 10 })
  expect(result.taskId).toBe('muse2-123')
  expect(result.providerModel).toBe('meta/muse-video-2/video-to-video')
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ durationSec: 10, referenceVideoDurationSec: 12 }))
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ video_urls: [video,video], reference_audio_urls: [audio],
    reference_image_urls: [img], prompt: '@Video2 near @Image1 to @Audio1' })
})
it('extends one source, charges the processed tail and returns only new footage', async () => {
  stubs.probe.mockReturnValue(46)
  const result = await createVideo({ ...req, videoUrls: [video], videoOperation: 'extend', duration: 8, images: [img] })
  expect(result.providerModel).toBe('meta/muse-video-2/continue-video')
  expect(result.outputDuration).toBe(8)
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ video_url: video, reference_image_urls: [img] })
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ referenceVideoDurationSec: 30 }))
  const row: MediaPrice = { kind: 'video', model_id: model, id: 'video:muse-video-2:720p:extend', resolution: '720p', operation: 'extend',
    output_usd_per_second: .08, input_usd_per_second: .08, input_usd_per_image: 0, free_image_references: 20,
    markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: 'test' }
  expect((await quoteVideo({ model, operation: 'extend', durationSec: 8, referenceVideoDurationSec: 46 }, [row])).credits).toBe(608)
})
it('fails before billing on invalid inputs and missing markers', async () => {
  stubs.probe.mockReturnValue(16)
  const invalid: Partial<CreateVideoInput>[] = [
    { images: Array(21).fill(img) }, { audioUrls: Array(6).fill(audio) }, { videoUrls: [video,video] },
    { videoOperation: 'extend', videoUrls: [video,video] }, { videoOperation: 'edit' }, { script: '@Image2' },
    { imageWorkflow: 'image-to-video', images: [img], audioUrls: [audio] }, { script: '<<<media_3>>>' },
    { duration: 4.5 }, { duration: 3 }, { duration: 31 }, { videoResolution: '1080p' }, { generateAudio: false },
  ]
  for (const args of invalid) expect((await createVideo({ ...req, ...args })).success).toBe(false)
  expect(reserve).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(validateVideoModelRequest({ model, imageReferenceCount: 20, videoReferenceCount: 5, audioReferenceCount: 5, outputDuration: 30 })).toBeNull()
})
it('checks ownership and distinguishes a persisted inference failure from a poll outage', async () => {
  const taskId = 'muse2-123'
  const request = { taskId, userId: 'owner' }
  stubs.receipt.mockResolvedValueOnce({ data: null })
  await getVideoStatus(request)
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  expect((await getVideoStatus(request)).queryFailed).toBe(true)
  expect(stubs.settle).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({ status: 'COMPLETED' })).mockResolvedValueOnce(
    Response.json({ detail: [{ type: 'downstream_service_unavailable', loc: ['body'] }] }, { status: 504 }))
  expect((await getVideoStatus(request)).status).toBe('failed')
  expect(stubs.settle).toHaveBeenCalledWith('owner', taskId, 'failed')
})

it('settles a completed Muse job with a typed downstream 500 but retries gateway errors', async () => {
  const request = { taskId: 'muse2-456', userId: 'owner' }
  const complete = () => send.mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
  complete().mockResolvedValueOnce(new Response('Bad Gateway', { status: 500 }))
  expect((await getVideoStatus(request)).queryFailed).toBe(true)
  complete().mockResolvedValueOnce(Response.json({
    detail: [{ type: 'downstream_service_error', loc: ['query'] }],
  }, { status: 500 }))
  expect((await getVideoStatus(request)).queryFailed).toBe(true)
  expect(stubs.settle).not.toHaveBeenCalled()
  complete().mockResolvedValueOnce(Response.json({
    detail: [{ type: 'downstream_service_error', loc: ['body'], input: { prompt: 'private input' } }],
  }, { status: 500 }))
  const result = await getVideoStatus(request)
  expect(result.status).toBe('failed')
  expect(JSON.stringify(result)).not.toContain('private input')
  expect(stubs.settle).toHaveBeenCalledExactlyOnceWith('owner', request.taskId, 'failed')
})
