import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVideo, type CreateVideoInput } from '@/lib/skills/create-video'
import { getVideoStatus } from '@/lib/skills/get-video-status'
import { quoteVideo, type MediaPrice } from '@/lib/billing/media-pricing'
import { seededMediaPrices } from './helpers/media-prices'
import { estimateVideoCredits, validateVideoModelRequest, resolveVideoProviderModel } from '@/lib/video-model-capabilities'

const stubs = vi.hoisted(() => ({ streams: vi.fn(), probe: vi.fn(), read: vi.fn(), settle: vi.fn(), receipt: vi.fn() }))
vi.mock('@/lib/mp4-probe', () => ({ probeMP4Duration: stubs.probe, probeMP4Dimensions: () => ({width:1280,height:720}) }))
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
const model = 'seedance-2.6'
const img = 'https://cdn.makaron.app/hero.png'
const video = 'https://cdn.makaron.app/scene.mp4'
const audio = 'https://cdn.makaron.app/beat.wav'
const req: CreateVideoInput = { videoModel: model, script: 'Sprint', images: [], userId: 'test',
  billingRequestId: 'test', onBeforeProviderSubmit: reserve }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('EVOLINK_API_KEY', 'test')
  vi.stubGlobal('fetch', send)
  stubs.streams.mockResolvedValue('Video: h264, 30 fps')
  stubs.probe.mockReturnValue(6)
  stubs.receipt.mockResolvedValue({ data: { id: 'owned' } })
  send.mockImplementation(async () => Response.json({ id: 'task-unified-123' }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

vi.mock('sharp', () => ({default: () => ({ metadata: async () => ({format:'png',width:640,height:640}) })}))
vi.mock('@/lib/video-audio-reference-preflight', () => ({ inspectReferenceStreams: stubs.streams, validateVideoAudioReferences: vi.fn() }))

it('distinguishes native text, optional audio, multimodal and boundary frames', async () => {
  expect(resolveVideoProviderModel({ model })).toBe('seedance-2.6-text-to-video')
  expect(await createVideo({ ...req, videoResolution: '4k', generateAudio: false })).toMatchObject({
    videoModel: model, provider: 'evolink-seedance26', providerModel: 'seedance-2.6-text-to-video',
  })
  expect(JSON.parse(send.mock.lastCall![1].body)).toMatchObject({ quality: '4k', duration: 5, generate_audio: false })
  for (const args of [{ images: [img] }, { audioUrls: [audio] }]) {
    expect((await createVideo({ ...req, ...args })).providerModel).toBe('seedance-2.6-reference-to-video')
  }
  expect((await createVideo({ ...req, imageWorkflow: 'image-to-video', images: [img,img] })).providerModel)
    .toBe('seedance-2.6-image-to-video')
  expect(JSON.parse(send.mock.lastCall![1].body)).toEqual({ prompt: 'Sprint', model: 'seedance-2.6-image-to-video', output_format: 'mp4', duration: 5, quality: '720p',
    image_urls: [img,img], aspect_ratio: 'adaptive', generate_audio: true, content_filter: true })
})
it('edits at the first measured duration, remaps sparse references and bills all videos', async () => {
  const result = await createVideo({ ...req, script: '<<<media_3>>> near <<<media_2>>> to <<<audio_1>>>',
    images: ['', img, ''], videoUrl: video, videoUrls: [video], timelineVideoIndices: [3], audioUrls: [audio],
    referenceVideoDuration: 1, videoOperation: 'edit', duration: 10 })
  expect(result.taskId).toBe('sd26-task-unified-123')
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ durationSec: 6, referenceVideoDurationSec: 12 }))
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ model: 'seedance-2.6-video-edit', aspect_ratio: 'adaptive', duration: -1,
    video_urls: [video,video], audio_urls: [audio], image_urls: [img], prompt: '@video2 near @image1 to @audio1' })
})
it('extends with a separate source tariff and minimum source padding', async () => {
  const result = await createVideo({ ...req, videoUrls: [video], videoOperation: 'extend', duration: 8 })
  expect(result.outputDuration).toBe(8)
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ model: 'seedance-2.6-video-extend', duration: 8, video_urls: [video] })
  const row: MediaPrice = { kind: 'video', model_id: model, id: 'video:seedance-2.6:720p:extend', resolution: '720p', operation: 'extend',
    output_usd_per_second: .293, video_reference_usd_per_second: .176,
    input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: 30,
    markup: 2, unfiltered_multiplier: 1.1, is_active: true, updated_at: 'test' }
  const q = { model, operation: 'extend' as const, durationSec: 8, referenceVideoDurationSec: 6 }
  expect((await quoteVideo(q, [row])).supplierCostUsd).toBeCloseTo(.176 * 16)
  await expect(quoteVideo(q, [{...row,video_reference_usd_per_second:null}])).rejects.toThrow()
})
it('rejects invalid source and control combinations before reservation', async () => {
  stubs.streams.mockResolvedValueOnce('Video: h264, 12 fps')
  expect((await createVideo({ ...req, videoUrls: [video] })).success).toBe(false)
  stubs.probe.mockReturnValue(16)
  const invalid: Partial<CreateVideoInput>[] = [
    { images: Array(31).fill(img) }, { audioUrls: Array(11).fill(audio) }, { videoUrls: [video,video] },
    { videoOperation: 'extend' }, { videoOperation: 'edit' }, { script: '@Image2' },
    { imageWorkflow: 'image-to-video', images: [img], audioUrls: [audio] }, { script: '<<<media_3>>>' },
    { duration: 4.5 }, { duration: 3 }, { duration: 31 }, { videoResolution: '480p' }, { webSearch: true },
  ]
  for (const args of invalid) expect((await createVideo({ ...req, ...args })).success).toBe(false)
  expect(reserve).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(validateVideoModelRequest({ model, imageReferenceCount: 30, videoReferenceCount: 10, audioReferenceCount: 10, outputDuration: 30 })).toBeNull()
})
it('never retries a lost receipt and distinguishes a rejected submission', async () => {
  send.mockRejectedValueOnce(new Error('timeout'))
  expect(await createVideo(req)).toMatchObject({success:false,retryable:false,submissionUncertain:true})
  expect(send).toHaveBeenCalledTimes(1)
  send.mockResolvedValueOnce(new Response(null,{status:422}))
  expect(await createVideo(req)).toMatchObject({success:false,submissionUncertain:false})
})
it('checks ownership and distinguishes a persisted inference failure from a poll outage', async () => {
  const taskId = 'sd26-task-unified-123'
  const request = { taskId, userId: 'owner' }
  stubs.receipt.mockResolvedValueOnce({ data: null })
  await getVideoStatus(request)
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  expect((await getVideoStatus(request)).queryFailed).toBe(true)
  expect(stubs.settle).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({ id:'task-unified-123', model:'seedance-2.6-flash-text-to-video', status:'failed' }))
  expect((await getVideoStatus(request)).queryFailed).toBe(true)
  expect(stubs.settle).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({ id:'task-unified-123', model:'seedance-2.6-text-to-video', status:'failed' }))
  expect((await getVideoStatus(request)).status).toBe('failed')
  expect(stubs.settle).toHaveBeenCalledWith('owner', taskId, 'failed')
})

it('keeps Flash on its own five routes and rejects unsupported combinations before reserve', async () => {
  const flash = { ...req, videoModel: 'seedance-2.6-flash' }
  for (const input of [{ contentFilter:false }, { videoResolution:'4k' }, {images:Array(11).fill(img)}, {videoOperation:'extend',videoUrl:video,images:[img]},
      {videoOperation:'edit',videoUrls:[video,video]}, {audioUrls:Array(6).fill(audio)}] as Partial<CreateVideoInput>[]) {
    expect((await createVideo({...flash,...input})).success).toBe(false)
  }
  expect(reserve).not.toHaveBeenCalled()
  for (const [mode, input] of Object.entries({
    'text-to-video': {}, 'image-to-video': {images:[img],imageWorkflow:'image-to-video'},
    'reference-to-video': {videoUrls:[video]}, 'video-edit':{videoOperation:'edit',videoUrl:video},
    'video-extend':{videoOperation:'extend',videoUrl:video},
  })) {
    const result = await createVideo({...flash,...input} as CreateVideoInput)
    expect(result).toMatchObject({taskId:'sd26-f-task-unified-123',providerModel:'seedance-2.6-flash-'+mode})
    expect(JSON.parse(send.mock.lastCall![1].body)).not.toHaveProperty('content_filter')
    expect(send.mock.lastCall![0]).toBe('https://api.evolink.ai/v1/videos/generations')
  }
})

it.each([undefined, true, false])('matches Standard billing and payload on all five routes for filter=%s', async contentFilter => {
  for (const input of [{}, { images: [img], imageWorkflow: 'image-to-video' },
    { videoUrls: [video] }, { videoOperation: 'edit', videoUrl: video },
    { videoOperation: 'extend', videoUrl: video }] as Partial<CreateVideoInput>[]) {
    expect((await createVideo({ ...req, ...input, contentFilter })).success).toBe(true)
    expect(reserve.mock.lastCall![0].contentFilter).toBe(contentFilter !== false)
    expect(JSON.parse(send.mock.lastCall![1].body).content_filter).toBe(contentFilter !== false)
  }
  expect(new Set(send.mock.calls.map(call => JSON.parse(call[1].body).model)).size).toBe(5)
})

it('matches all nine migrated rates, charges the surcharge once and leaves Flash unchanged', async () => {
  const rows = seededMediaPrices()
  const standard = rows.filter(row => row.model_id === model)
  expect(standard).toHaveLength(9)
  for (const row of standard) {
    const resolution = row.resolution as '720p' | '1080p' | '4k'
    const operation = row.operation as 'generate' | 'extend' | 'edit'
    const ref = operation === 'generate' ? 0 : operation === 'edit' ? 5.02 : 6.01
    const args = { model, resolution, operation, durationSec: operation === 'edit' ? ref : 5, referenceVideoDurationSec: ref }
    const rate = ref ? { '720p': .176, '1080p': .434, '4k': .716 }[resolution] : { '720p': .293, '1080p': .721, '4k': 1.164 }[resolution]
    const seconds = operation === 'generate' ? 5 : operation === 'edit' ? 10.1 : 11.1
    for (const contentFilter of [undefined, true, false]) {
      const multiplier = contentFilter === false ? 1.1 : 1
      const credits = Math.ceil(rate * seconds * multiplier * 200 - 1e-9)
      expect(estimateVideoCredits({ ...args, contentFilter })).toBe(credits)
      const quote = await quoteVideo({ ...args, contentFilter }, rows)
      expect(quote).toMatchObject({ credits, multiplier, referenceVideoDurationSec: ref })
      expect(quote.supplierCostUsd).toBeCloseTo(rate * seconds * multiplier, 10)
    }
    await expect(quoteVideo(args, [{...row, unfiltered_multiplier: 1}])).rejects.toThrow(/tariff/)
  }
  expect(await quoteVideo({model: 'seedance-2.6-flash', durationSec: 5}, rows)).toMatchObject({credits: 152, multiplier: 1})
})
