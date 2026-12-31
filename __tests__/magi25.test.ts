import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seededMediaPrices } from './helpers/media-prices'
import { quoteVideo } from '@/lib/billing/media-pricing'
import { buildMagi2Payload, validateMagi2Prompt } from '@/lib/magi2'
import { createVideo, type CreateVideoInput } from '@/lib/skills/create-video'
import { getEvolinkTask } from '@/lib/evolink'
import { getDefaultVideoModelId, resolveVideoProviderModel, validateVideoModelRequest } from '@/lib/video-model-capabilities'

const probes = vi.hoisted(() => ({ images: vi.fn(), videos: vi.fn(), audio: vi.fn() }))
vi.mock('@/lib/magi25-preflight', () => ({ validateMagi25Images: probes.images, measureMagi25Videos: probes.videos }))
vi.mock('@/lib/video-audio-reference-preflight', () => ({ validateVideoAudioReferences: probes.audio }))
const model = 'magi-2.5'
const url = 'https://cdn.example.com/'
const images = [url + 'a.jpg', url + 'b.jpg']
const videoUrls = [url + 'one.mp4', url + 'two.mov']
const audioUrls = [url + 'ding.wav']
const base = { videoModel: model, script: 'Fox and rabbit bow.', images: [] }
const id = 'task-unified-12345-test'
const prices = seededMediaPrices()
const fetchMock = vi.fn()
const reserve = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('EVOLINK_API_KEY', 'test')
  vi.stubGlobal('fetch', fetchMock)
  probes.videos.mockResolvedValue([])
  fetchMock.mockResolvedValue(Response.json({ id }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('explicit MAGI-2.5', () => {
  it('leaves Auto and MAGI-2 alone, selects keyframes only explicitly', async () => {
    expect(getDefaultVideoModelId()).toBe('kling-4-flash')
    expect(resolveVideoProviderModel({ model: 'magi-2', imageReferenceCount: 2 })).toBe('magi-2-reference-to-video')
    expect(resolveVideoProviderModel({ model, imageReferenceCount: 2 })).toBe('magi-2.5-reference-to-video')
    expect(resolveVideoProviderModel({ model, hasAudioReference: true })).toBe('magi-2.5-reference-to-video')
    for (const frames of [[], images.slice(0, 1), images]) {
      const providerModel = frames.length ? 'magi-2.5-image-to-video' : 'magi-2.5-text-to-video'
      fetchMock.mockResolvedValueOnce(Response.json({ id, model: providerModel }))
      const result = await createVideo({ ...base, images: frames, imageWorkflow: frames.length ? 'image-to-video' : undefined,
        generateAudio: false, onBeforeProviderSubmit: reserve })
      expect(result).toMatchObject({ success: true, taskId: id, providerModel, provider: 'evolink' })
      expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toEqual({
        model: providerModel, quality: '1080p', aspect_ratio: 'auto', duration: 5, generate_audio: false, prompt: base.script,
        ...(frames.length ? { image_urls: frames } : {}),
      })
    }
  })
  it('keeps both keyframes in order when the prompt mentions only the last one', async () => {
    expect(await createVideo({ ...base, script: 'Finish at <<<image_2>>>.', images,
      imageWorkflow: 'image-to-video', onBeforeProviderSubmit: reserve })).toMatchObject({ success: true })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ image_urls: images, prompt: 'Finish at Image 2.' })
  })
  it('allows the documented limits and rejects invalid workflows before any charge', async () => {
    expect(validateMagi2Prompt('图'.repeat(20000), model)).toBeNull()
    expect(validateMagi2Prompt('🌱'.repeat(15001), model)).toMatch(/60,000/)
    expect(validateMagi2Prompt('a'.repeat(20001), model)).toMatch(/20,000/)
    expect(validateVideoModelRequest({ model, imageReferenceCount: 50, videoReferenceCount: 10, audioReferenceCount: 10, outputDuration: 30 })).toBeNull()
    for (const invalid of [{ duration: 3 }, { duration: 30.1 }, { duration: -1 }, { videoResolution: '720p' },
      { videoOperation: 'extend', videoUrls }, { videoOperation: 'edit', videoUrls }, { videoUrls, videoReferType: 'base' },
      { imageWorkflow: 'image-to-video', images, audioUrls }, { imageWorkflow: 'image-to-video' },
      { imageWorkflow: 'reference-to-video' }, { images: Array(51).fill(images[0]) }, { audioUrls: Array(11).fill(audioUrls[0]) },
      { videoUrls: Array(11).fill(videoUrls[0]) }, { images: ['http://example.org/input.png'] }] satisfies Partial<CreateVideoInput>[])
      expect((await createVideo({ ...base, ...invalid, onBeforeProviderSubmit: reserve })).success).toBe(false)
    expect(reserve).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(() => buildMagi2Payload({ model: 'magi-2.5-video-edit', prompt: 'change', images })).toThrow()
  })
  it('measures every source before reservation, ignoring supplied durations and rounding only the credit total', async () => {
    const input = { ...base, images, videoUrls, audioUrls, referenceVideoDuration: 1,
      referenceVideoMetas: videoUrls.map(() => ({ width: 640, height: 480, durationSec: 2, fileSizeBytes: 42 })),
      onBeforeProviderSubmit: reserve }
    for (const seconds of [[2.4], [1.99, 2.4], [15, 15.01]]) {
      probes.videos.mockResolvedValueOnce(seconds.map(durationSec => ({ durationSec })))
      expect((await createVideo(input)).success).toBe(false)
    }
    expect(reserve).not.toHaveBeenCalled()
    probes.videos.mockResolvedValueOnce([{ durationSec: 2.15 }, { durationSec: 2.65 }])
    expect(await createVideo(input)).toMatchObject({ success: true, providerModel: 'magi-2.5-reference-to-video' })
    expect(probes.audio).toHaveBeenCalledBefore(reserve)
    expect(reserve).toHaveBeenCalledBefore(fetchMock)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ image_urls: images, video_urls: videoUrls, audio_urls: audioUrls, generate_audio: true })
    const usage = reserve.mock.calls[0][0]
    expect(usage).toMatchObject({ referenceVideoDurationSec: 4.8, durationSec: 5 })
    expect(await quoteVideo(usage, prices)).toMatchObject({ supplierCostUsd: .64, credits: 128 })
    expect(await quoteVideo({ ...usage, referenceVideoDurationSec: 4.81 }, prices)).toMatchObject({ credits: 129 })
    await expect(quoteVideo(usage, prices.map(p => ({ ...p, input_usd_per_second: 0 })))).rejects.toThrow()
  })
  it('never falls back or resubmits on rejected or uncertain receipts', async () => {
    for (const [status, uncertain] of [[422, false], [503, true], [200, true]] as const) {
      fetchMock.mockResolvedValueOnce(Response.json({}, { status }))
      expect(await createVideo({ ...base, onBeforeProviderSubmit: reserve })).toMatchObject({
        success: false, submissionUncertain: uncertain, retryable: false,
      })
    }
    expect(fetchMock).toHaveBeenCalledTimes(3)
    fetchMock.mockResolvedValueOnce(Response.json({ id, model: 'magi-2-text-to-video' }))
    expect(await createVideo({ ...base, onBeforeProviderSubmit: reserve })).toMatchObject({
      success: false, submissionUncertain: true, retryable: false, message: expect.stringContaining(id),
    })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    fetchMock.mockResolvedValueOnce(Response.json({ id, model: 'magi-2-text-to-video', status: 'failed' }))
    await expect(getEvolinkTask(id, 'magi-2.5-text-to-video')).rejects.toThrow(/Unexpected/)
  })
})
