import { afterEach, expect, it, vi } from 'vitest'
import { createVideo } from '@/lib/skills/create-video'
import { getVideoStatus } from '@/lib/skills/get-video-status'
import { prepareRedberry } from '@/lib/miorouter-redberry'
import { REDBERRY, REDBERRY_TURBO, REDBERRY_MODELS } from '@/lib/redberry-contract'
import { getMediaPrices, quoteVideo } from '@/lib/billing/media-pricing'
import { estimateModelPrice } from '@/lib/model-price-tool'
import { resolveVideoGenerationRoute, validateVideoModelRequest } from '@/lib/video-model-capabilities'

vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({
  from: () => ({ select: () => ({ order: () => ({ data: [{ id: 'other' }] }) }) }),
}) }))

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
const script = 'A blue ceramic sailboat'
const images = ['https://example.com/1.png', 'https://example.com/2.png']

it.each([
  [REDBERRY, '720p', .106, .106], [REDBERRY, '1080p', .212, .212],
  [REDBERRY_TURBO, '720p', .148, .089],
  [REDBERRY_TURBO, '1080p', .296, .178], [REDBERRY_TURBO, '4k', .54, .328], [REDBERRY_TURBO, '4k-hdr', .625, .328],
] as const)('submits and quotes %s %s with separate input seconds', async (model, resolution, output, input) => {
  vi.stubEnv('MIOROUTER_API_KEY', 'test')
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('REDBERRY_PREVIEW_PRICING', '1')
  const url = 'https://files.miorouter.com/test.mp4'
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ code: '200', output: { task_id: 'task_1', task_status: 'PENDING' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, output: { task_id: 'task_1', task_status: 'SUCCEEDED', video_url: [url] } }))
  vi.stubGlobal('fetch', fetcher)
  const route = resolveVideoGenerationRoute({ model, resolution })
  expect(route.providerModel).toBe(REDBERRY_MODELS[model])
  const quote = await quoteVideo({ model, resolution, durationSec: 5, referenceVideoDurationSec: 2.5 })
  expect(quote.supplierCostUsd).toBeCloseTo(5 * output + 2.5 * input)
  const estimate = await estimateModelPrice({ kind: 'video', model, resolution, duration_seconds: 5, image_count: 0,
    video_reference_count: 1, reference_video_seconds: 2.5, audio_reference_count: 0 })
  expect(estimate).toMatchObject({ credits: quote.credits, status: 'estimated' })
  expect(fetcher).not.toHaveBeenCalled()
  const result = await createVideo({ videoModel: model, script, images: [], videoResolution: resolution })
  expect(result.success).toBe(true)
  const endpoint = 'https://api.miorouter.com/vendors/' + route.providerModel + '/v1/generation'
  expect(fetcher.mock.calls[0][0]).toBe(endpoint)
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ model: route.providerModel, input: { payload: {
    resolution: resolution.startsWith('4k') ? '4K' : resolution.toUpperCase(), duration: 5, audio: true,
    reference_task_type: 'auto', disable_content_moderation: true, dynamic_range: resolution === '4k-hdr' ? 'hdr' : 'sdr',
  } } })
  expect(await getVideoStatus({ taskId: result.taskId! })).toMatchObject({ status: 'completed', videoUrl: url })
  expect(fetcher.mock.calls[1][0]).toBe(endpoint + '/task_1')
})

it.each([REDBERRY, REDBERRY_TURBO] as const)('rejects 480p for %s before billing or submission', async model => {
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('REDBERRY_PREVIEW_PRICING', '1')
  expect(prepareRedberry(model, { script, images: [] }).payload.resolution).toBe('720P')
  expect(() => prepareRedberry(model, { script, images: [], videoResolution: '480p' })).toThrow(/does not support 480p/)
  await expect(quoteVideo({ model, resolution: '480p', durationSec: 5 })).rejects.toThrow(/480p/)
})

it('keeps preview prices out of production', async () => {
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('REDBERRY_PREVIEW_PRICING', '1')
  expect(await getMediaPrices()).toHaveLength(1)
})

it('distinguishes frames from references and rejects invalid configurations', () => {
  const frames = prepareRedberry(REDBERRY, { script, images, imageWorkflow: 'image-to-video' })
  expect(frames.payload.media?.map(m => m.type)).toEqual(['first_frame', 'last_frame'])
  expect(frames.payload.resolution).toBe('720P')
  const refs = prepareRedberry(REDBERRY_TURBO, { script, images, videoUrls: ['https://example.com/a.mp4'] })
  expect(refs.payload.media?.map(m => m.type)).toEqual(['reference_image', 'reference_image', 'reference_video'])
  expect(refs.payload.reference_task_type).toBe('reference')
  for (const opts of [{ outputDuration: 1 }, { outputDuration: 16 }, { outputDuration: 3.5 }, { imageReferenceCount: 8 },
    { videoReferenceCount: 11 }, { referenceVideoDuration: 45.1 }, { imageWorkflow: 'image-to-video', imageReferenceCount: 1, videoReferenceCount: 1 },
    { operation: 'edit' }, { resolution: '4k' }, { resolution: '4k-hdr' }, { resolution: '2k' }] as const)
    expect(validateVideoModelRequest({ model: REDBERRY, ...opts })).toBeTruthy()
  expect(validateVideoModelRequest({ model: REDBERRY, imageReferenceCount: 7, referenceVideoDuration: 45, outputDuration: 15 })).toBeNull()
})
