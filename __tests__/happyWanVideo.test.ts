import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateVideoScript } from '@/lib/video-harness'
import { createHappyWanVideo, getHappyWanVideoTask, prepareHappyWanRequest } from '@/lib/fal-happywan'

const image = 'https://example.com/subject.png'
const video = 'https://example.com/source.mp4'
const audio = 'https://example.com/motif.wav'

afterEach(() => vi.unstubAllGlobals())

describe('HappyWan Standard contract', () => {
  it('lets the Agent generate from text without selecting unrelated timeline images', () => {
    const input = { model: 'happywan', prompt: 'A paper boat glides across a puddle.', imageCount: 1, imageUrls: [image] }
    expect(validateVideoScript(input)).toBeNull()
    expect(validateVideoScript({ ...input, imageRefs: [image] })).toMatch(/doesn't reference any media/i)
  })

  it('uses one image as a subject reference and passes native audio independently', () => {
    const request = prepareHappyWanRequest({ script: 'Follow <<<media_1>>>.', images: [image], duration: 45, generateAudio: false })
    expect(request.endpoint).toBe('alibaba/happy-wan/reference-to-video')
    expect(request.payload).toMatchObject({ prompt: 'Follow Image 1.', reference_image_urls: [image], duration: 45, resolution: '720p', audio: false })
    expect(request.payload).not.toHaveProperty('image_url')
  })

  it('rejects keyframes before reserving or submitting, including without an image', async () => {
    const reserve = vi.fn()
    const submit = vi.fn()
    vi.stubGlobal('fetch', submit)
    const result = await createHappyWanVideo({
      script: 'Animate the start frame.', images: [], videoUrls: [video], imageWorkflow: 'image-to-video', onBeforeProviderSubmit: reserve,
    })
    expect(result).toMatchObject({ success: false, retryable: false, errorCode: 'INVALID_HAPPYWAN_INPUT' })
    expect(reserve).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })

  it('uses the first video as the edit source and sends only the new length for forward extend', () => {
    const input = { script: 'Use Audio 1 with Video 1.', images: [], videoUrls: [video], audioUrls: [audio] }
    const edit = prepareHappyWanRequest({ ...input, videoOperation: 'edit' })
    expect(edit.endpoint).toBe('alibaba/happy-wan/edit-video')
    expect(edit.payload).toMatchObject({ video_url: video, reference_audio_urls: [audio] })
    expect(edit.payload).not.toHaveProperty('duration')
    expect(edit.payload).not.toHaveProperty('aspect_ratio')
    expect(prepareHappyWanRequest({ ...input, videoOperation: 'extend', duration: 8 }).payload).toMatchObject({ duration: 8, video_url: video })
  })

  it('treats an explicit terminal queue cancellation as failure', async () => {
    vi.stubEnv('FAL_KEY', 'test')
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(Response.json({ detail: 'Request was cancelled' }, { status: 499 })))
    try {
      expect(await getHappyWanVideoTask('fal-happywan-11111111-1111-4111-8111-111111111111')).toMatchObject({ status: 'failed' })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
