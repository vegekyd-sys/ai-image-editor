import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateVideoScript } from '@/lib/video-harness'
import { createHappyWanVideo, getHappyWanVideoTask, prepareHappyWanRequest } from '@/lib/modelstudio-happywan'

const image = 'https://example.com/subject.png'
const video = 'https://example.com/source.mp4'
const audio = 'https://example.com/motif.wav'

const task = '11111111-1111-4111-8111-111111111111'
const modelStudioTask = `modelstudio-happywan-${task}`
const outputUrl = 'https://dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com/demo.mp4'
const workspaceHost = 'ws-test.ap-southeast-1.maas.aliyuncs.com'

function mockWorkspace() {
  vi.stubEnv('DASHSCOPE_API_HOST', workspaceHost)
  vi.stubEnv('DASHSCOPE_API_KEY', 'test-key')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('HappyWan Standard contract', () => {
  it('lets the Agent generate from text without selecting unrelated timeline images', () => {
    const input = { model: 'happywan', prompt: 'A paper boat glides across a puddle.', imageCount: 1, imageUrls: [image] }
    expect(validateVideoScript(input)).toBeNull()
    expect(validateVideoScript({ ...input, imageRefs: [image] })).toMatch(/doesn't reference any media/i)
  })

  it('uses one image as a subject reference and passes native audio independently', () => {
    const request = prepareHappyWanRequest({ script: 'Follow <<<media_1>>>.', images: [image], duration: 45, generateAudio: false })
    expect(request.payload).toMatchObject({
      model: 'happywan',
      input: { prompt: 'Follow Image 1.', media: [{ type: 'reference_image', url: image }] },
      parameters: { reference_task_type: 'reference', duration: 45, resolution: '720P', audio: false },
    })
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
    expect(edit.payload).toMatchObject({
      input: { media: [{ type: 'reference_video', url: video }, { type: 'reference_audio', url: audio }] },
      parameters: { reference_task_type: 'edit', ratio: 'adaptive', duration: -1 },
    })
    expect(() => prepareHappyWanRequest({ ...input, videoOperation: 'extend', duration: 8 })).toThrow(/video input only/)
    expect(prepareHappyWanRequest({
      script: 'The camera pulls back.', images: [], videoUrl: video, videoOperation: 'extend', duration: 8,
    }).payload).toMatchObject({
      input: { prompt: 'Extend Video 1 after its end. The camera pulls back.', media: [{ type: 'reference_video', url: video }] },
      parameters: { reference_task_type: 'extend', ratio: 'adaptive', duration: 8 },
    })
  })

  it('reserves before a single official POST and uses the returned task ID', async () => {
    mockWorkspace()
    const reserve = vi.fn().mockResolvedValue(undefined)
    const submit = vi.fn().mockResolvedValue(Response.json({ output: { task_id: task, task_status: 'PENDING' } }))
    vi.stubGlobal('fetch', submit)
    expect(await createHappyWanVideo({
      script: 'A paper boat glides away.', images: [], videoResolution: '480p', duration: 45, onBeforeProviderSubmit: reserve,
    })).toMatchObject({ success: true, taskId: modelStudioTask, provider: 'modelstudio-happywan' })
    expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ resolution: '480p', durationSec: 45 }))
    expect(reserve).toHaveBeenCalledBefore(submit)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledWith(
      `https://${workspaceHost}/api/v1/services/aigc/video-generation/video-synthesis`,
      expect.objectContaining({ method: 'POST', redirect: 'error', headers: expect.objectContaining({ 'X-DashScope-Async': 'enable' }) }),
    )
    expect(JSON.parse(submit.mock.calls[0][1].body)).toMatchObject({ parameters: { reference_task_type: 'auto', duration: 45 } })
    submit.mockReset().mockRejectedValueOnce(new Error('network failure'))
    expect(await createHappyWanVideo({ script: 'Paper boat.', images: [] })).toMatchObject({
      success: false, retryable: false, submissionUncertain: true,
    })
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('keeps running jobs alive, only returns proven outcomes and preserves unknown lookups', async () => {
    mockWorkspace()
    const makeResponse = (status: string, rest: Record<string, unknown> = {}) => Response.json({
      output: { task_id: task, task_status: status, ...rest },
    })
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(makeResponse('RUNNING'))
      .mockResolvedValueOnce(makeResponse('SUCCEEDED', { video_url: outputUrl }))
      .mockResolvedValueOnce(makeResponse('FAILED', { code: 'DataInspectionFailed', message: 'request body' }))
      .mockResolvedValueOnce(makeResponse('UNKNOWN')))
    await expect(getHappyWanVideoTask(modelStudioTask)).resolves.toEqual({ status: 'processing' })
    await expect(getHappyWanVideoTask(modelStudioTask)).resolves.toEqual({ status: 'completed', videoUrl: outputUrl })
    await expect(getHappyWanVideoTask(modelStudioTask)).resolves.toMatchObject({ status: 'failed', error: expect.stringMatching(/content policy/) })
    await expect(getHappyWanVideoTask(modelStudioTask)).rejects.toThrow(/lookup is unavailable/)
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
