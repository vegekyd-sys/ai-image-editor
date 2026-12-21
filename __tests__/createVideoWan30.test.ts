import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function taskCreated(id: string) {
  return Response.json({ code: '200', output: { task_id: id, task_status: 'RUNNING' } })
}

describe('Wan 3.0 MioRouter integration', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('MULEROUTER_API_KEY', 'legacy-key')
    vi.stubEnv('MIOROUTER_API_KEY', 'mio-key')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('registers Wan and Prime as two models with resolution-driven FlashVSR routes', async () => {
    const {
      getVideoModelCapability,
      normalizeVideoModelId,
      resolveVideoProviderModel,
      validateVideoModelRequest,
    } = await import('@/lib/video-model-capabilities')

    expect(normalizeVideoModelId('wan3.0')).toBe('wan-3.0')
    expect(normalizeVideoModelId('w3.0-video-prime')).toBe('wan-3.0-prime')
    expect(normalizeVideoModelId('berry-1.0-pro')).toBe('wan-3.0')
    expect(normalizeVideoModelId('w3.0-video-pro')).toBe('wan-3.0')
    expect(normalizeVideoModelId('w3.0-video-prime-pro')).toBe('wan-3.0-prime')
    expect(getVideoModelCapability('wan-3.0')).toMatchObject({
      provider: 'miorouter',
      minOutputDuration: 2,
      maxOutputDuration: 30,
      maxReferenceVideoDuration: 15,
      maxCombinedReferenceAndOutputDuration: 30,
      maxImageReferences: 10,
      maxVideoReferences: 5,
      maxAudioReferences: 5,
      defaultResolution: '1080p',
      supportedResolutions: ['480p', '720p', '1080p', '2k', '4k'],
    })
    expect(getVideoModelCapability('wan-3.0-prime')).toMatchObject({
      provider: 'miorouter',
      defaultResolution: '1080p',
      supportedResolutions: ['480p', '720p', '1080p', '2k', '4k'],
    })
    expect(resolveVideoProviderModel({ model: 'wan-3.0' })).toBe('mtree/Berry1.0')
    expect(resolveVideoProviderModel({ model: 'wan-3.0-prime' })).toBe('mtree/Berry1.0_Turbo')
    expect(resolveVideoProviderModel({ model: 'wan-3.0', resolution: '2k' })).toBe('mtree/Berry1.0_SD')
    expect(resolveVideoProviderModel({ model: 'wan-3.0-prime', resolution: '4k' })).toBe('mtree/Berry1.0_SD_Turbo')
    expect(validateVideoModelRequest({ model: 'wan-3.0', outputDuration: 1 })).toContain('2 seconds or more')
    expect(validateVideoModelRequest({ model: 'wan-3.0-prime', operation: 'edit' })).toContain('does not expose typed video edit')
  })

  it('rejects Wan reference-plus-output requests before calling MioRouter', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'Thirty Second Continuation\nShot 1 (30s): Continue the reference performance.',
      images: [''],
      videoUrls: ['https://example.com/source.mp4'],
      referenceVideoDuration: 5.04,
      duration: 30,
      videoModel: 'wan-3.0',
      videoResolution: '1080p',
    })

    expect(result).toMatchObject({ success: false })
    expect(result.message).toContain('5.04s reference + 30s output = 35.04s')
    expect(result.message).toContain('duration=24')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('submits Standard native text-to-video with the official MioRouter field names', async () => {
    let providerUrl = ''
    let providerBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      providerUrl = String(url)
      providerBody = JSON.parse(String(init?.body || '{}')).input.payload
      return taskCreated('11111111-1111-4111-8111-111111111111')
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'Quiet Orbit\nShot 1 (2s): A paper planet turns under soft studio light.',
      images: [],
      duration: 2,
      aspectRatio: '1:1',
      videoModel: 'wan-3.0',
      videoResolution: '480p',
      generateAudio: false,
    })

    expect(result).toMatchObject({
      success: true,
      taskId: 'mr-wan30-mio-11111111-1111-4111-8111-111111111111',
      providerModel: 'mtree/Berry1.0',
    })
    expect(providerUrl).toBe('https://api.miorouter.com/vendors/mtree/Berry1.0/v1/generation')
    expect(providerBody).toMatchObject({
      prompt: expect.stringContaining('paper planet'),
      duration: 2,
      resolution: '480P',
      ratio: '1:1',
      audio: false,
      prompt_extend: true,
    })
    expect(providerBody).not.toHaveProperty('content_filter')
    expect(providerBody).toHaveProperty('disable_content_moderation', true)
    expect(providerBody).not.toHaveProperty('model')
  })

  it('submits Prime 480p through the fast endpoint and preserves a distinct task prefix', async () => {
    let providerUrl = ''
    let providerBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      providerUrl = String(url)
      providerBody = JSON.parse(String(init?.body || '{}')).input.payload
      return taskCreated('12121212-1212-4212-8212-121212121212')
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'Prime Orbit\nShot 1 (2s): <<<media_1>>> spins under a neon rim light.',
      images: ['https://example.com/prime-reference.jpg'],
      duration: 2,
      videoModel: 'wan-3.0-prime',
      videoResolution: '480p',
      generateAudio: false,
    })

    expect(result).toMatchObject({
      success: true,
      taskId: 'mr-wan30-prime-mio-12121212-1212-4212-8212-121212121212',
      providerModel: 'mtree/Berry1.0_Turbo',
    })
    expect(providerUrl).toBe('https://api.miorouter.com/vendors/mtree/Berry1.0_Turbo/v1/generation')
    expect(providerBody).toMatchObject({
      disable_content_moderation: true,
      media: [{ type: 'reference_image', url: 'https://example.com/prime-reference.jpg' }],
      resolution: '480P',
    })
    expect(providerBody).not.toHaveProperty('first_frame')
  })

  it('submits Wan 4K through Berry1.0_SD based only on the resolution', async () => {
    let providerUrl = ''
    let providerBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      providerUrl = String(url)
      providerBody = JSON.parse(String(init?.body || '{}')).input.payload
      return taskCreated('22222222-2222-4222-8222-222222222222')
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'Crystal City\nShot 1 (3s): A crystalline city glows at blue hour.',
      images: [],
      duration: 3,
      videoModel: 'wan-3.0',
      videoResolution: '4k',
    })

    expect(result).toMatchObject({
      success: true,
      taskId: 'mr-wan30-pro-mio-22222222-2222-4222-8222-222222222222',
      providerModel: 'mtree/Berry1.0_SD',
    })
    expect(providerUrl).toBe('https://api.miorouter.com/vendors/mtree/Berry1.0_SD/v1/generation')
    expect(providerBody).toMatchObject({ resolution: '4K', duration: 3, disable_content_moderation: true })
  })

  it('submits Wan Prime 2K through Berry1.0_SD_Turbo based only on the resolution', async () => {
    let providerUrl = ''
    let providerBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      providerUrl = String(url)
      providerBody = JSON.parse(String(init?.body || '{}')).input.payload
      return taskCreated('23232323-2323-4323-8323-232323232323')
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'Prime Harbor\nShot 1 (2s): A luminous harbor wakes before sunrise.',
      images: [],
      duration: 2,
      videoModel: 'wan-3.0-prime',
      videoResolution: '2k',
    })

    expect(result).toMatchObject({
      success: true,
      taskId: 'mr-wan30-prime-pro-mio-23232323-2323-4323-8323-232323232323',
      providerModel: 'mtree/Berry1.0_SD_Turbo',
    })
    expect(providerUrl).toBe('https://api.miorouter.com/vendors/mtree/Berry1.0_SD_Turbo/v1/generation')
    expect(providerBody).toMatchObject({ resolution: '2K', disable_content_moderation: true })
  })

  it('drops a generic enabled content-filter default before submitting Wan', async () => {
    let providerBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      providerBody = JSON.parse(String(init?.body || '{}')).input.payload
      return taskCreated('24242424-2424-4424-8424-242424242424')
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'Safe Default\nShot 1 (2s): A studio light turns on.',
      images: [],
      duration: 2,
      videoModel: 'wan-3.0',
      contentFilter: true,
    })

    expect(result).toMatchObject({ success: true })
    expect(providerBody).not.toHaveProperty('content_filter')
    expect(providerBody).toHaveProperty('disable_content_moderation', true)
  })

  it('drops a serialized false content-filter value before submitting Wan', async () => {
    let providerBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      providerBody = JSON.parse(String(init?.body || '{}')).input.payload
      return taskCreated('25252525-2525-4525-8525-252525252525')
    }))
    const { createVideo } = await import('@/lib/skills/create-video')
    const result = await createVideo({
      script: 'No Hidden Toggle\nShot 1 (2s): A studio light turns on.',
      images: [],
      duration: 2,
      videoModel: 'wan-3.0-prime',
      contentFilter: false,
    })
    expect(result).toMatchObject({ success: true })
    expect(providerBody).not.toHaveProperty('content_filter')
    expect(providerBody).toHaveProperty('disable_content_moderation', true)
  })

  it('uses reference mode for one image and mixed media on Wan and Prime', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'POST') return new Response(new Uint8Array(), { status: 200 })
      bodies.push(JSON.parse(String(init.body || '{}')).input.payload)
      return taskCreated(`33333333-3333-4333-8333-33333333333${bodies.length}`)
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const imageResult = await createVideo({
      script: 'Portrait Drift\nShot 1 (4s): <<<media_1>>> slowly comes alive.',
      images: ['https://example.com/portrait.jpg'],
      duration: 4,
      videoModel: 'wan-3.0',
    })
    expect(imageResult.success).toBe(true)
    expect(bodies[0]).toMatchObject({
      media: [{ type: 'reference_image', url: 'https://example.com/portrait.jpg' }],
      resolution: '1080P',
    })
    expect(bodies[0]).not.toHaveProperty('first_frame')
    expect(String(bodies[0].prompt)).toContain('Image 1 slowly comes alive')

    const mixedResult = await createVideo({
      script: 'Mixed Motion\nUse <<<media_1>>> as the subject, <<<media_2>>> for motion, and <<<audio_1>>> for pacing.',
      images: ['https://example.com/subject.jpg', ''],
      videoUrls: ['https://example.com/motion.mp4'],
      audioUrls: ['https://example.com/beat.mp3'],
      referenceVideoDuration: 5,
      duration: 6,
      videoModel: 'wan-3.0',
      videoResolution: '1080p',
    })
    expect(mixedResult.success).toBe(true)
    expect(bodies[1]).toMatchObject({
      media: [
        { type: 'reference_image', url: 'https://example.com/subject.jpg' },
        { type: 'reference_video', url: 'https://example.com/motion.mp4' },
        { type: 'reference_audio', url: 'https://example.com/beat.mp3' },
      ],
      resolution: '1080P',
    })
    expect(String(bodies[1].prompt)).toContain('Image 1 as the subject')
    expect(String(bodies[1].prompt)).toContain('Video 1 for motion')
    expect(String(bodies[1].prompt)).toContain('Audio 1 for pacing')

    const proImageResult = await createVideo({
      script: 'Prime 4K Portrait\nShot 1 (4s): <<<media_1>>> turns toward the light.',
      images: ['https://example.com/pro-portrait.jpg'],
      duration: 4,
      videoModel: 'wan-3.0-prime',
      videoResolution: '4k',
    })
    expect(proImageResult.success).toBe(true)
    expect(bodies[2]).toMatchObject({
      media: [{ type: 'reference_image', url: 'https://example.com/pro-portrait.jpg' }],
      resolution: '4K',
    })
    expect(bodies[2]).not.toHaveProperty('first_frame')
  })

  it('uses the existing post-selection harness when the timeline exceeds the model limit', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body || '{}')).input.payload)
      const suffix = String(bodies.length).padStart(12, '0')
      return taskCreated(`44444444-4444-4444-8444-${suffix}`)
    }))

    const { createVideo } = await import('@/lib/skills/create-video')
    const imageSlots = Array.from({ length: 11 }, () => '')
    imageSlots[3] = 'https://example.com/original-media-4.jpg'

    const imageOnly = await createVideo({
      script: 'Selected Still\nShot 1 (4s): Animate <<<media_4>>> only.',
      images: imageSlots,
      duration: 4,
      videoModel: 'wan-3.0',
    })
    expect(imageOnly.success).toBe(true)
    expect(bodies[0]).toMatchObject({
      media: [{ type: 'reference_image', url: 'https://example.com/original-media-4.jpg' }],
    })
    expect(bodies[0]).not.toHaveProperty('reference_videos')
  })

  it.each([
    ['mr-wan30-', 'Berry1.0'],
    ['mr-wan30-prime-', 'Berry1.0_Turbo'],
    ['mr-wan30-pro-', 'Berry1.0_SD'],
    ['mr-wan30-prime-pro-', 'Berry1.0_SD_Turbo'],
  ])('polls new %s tasks with the Mio key and original model', async (prefix, model) => {
    const url = 'https://files.miorouter.com/test.mp4'
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      code: '200', output: { task_id: 'task_123', task_status: 'SUCCEEDED', video_url: [url] },
    }))
    vi.stubGlobal('fetch', fetcher)
    const { getVideoStatus } = await import('@/lib/skills/get-video-status')
    await expect(getVideoStatus({ taskId: prefix + 'mio-task_123' })).resolves.toMatchObject({
      success: true, status: 'completed', videoUrl: url,
    })
    expect(fetcher).toHaveBeenCalledWith(`https://api.miorouter.com/vendors/mtree/${model}/v1/generation/task_123`,
      expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ Authorization: 'Bearer mio-key' }) }))
  })

  it('polls legacy native and FlashVSR task ids against their matching endpoint', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer legacy-key' })
      urls.push(String(url))
      return new Response(JSON.stringify({
        task_info: { id: 'x', status: 'completed', created_at: 'x', updated_at: 'x' },
        videos: ['https://cdn.example.com/result.mp4'],
      }), { status: 200 })
    }))
    const { getMuleRouterVideoTask } = await import('@/lib/mulerouter-video')
    await expect(getMuleRouterVideoTask('mr-wan30-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).resolves.toMatchObject({ status: 'completed' })
    await expect(getMuleRouterVideoTask('mr-wan30-prime-cccccccc-cccc-4ccc-8ccc-cccccccccccc')).resolves.toMatchObject({ status: 'completed' })
    await expect(getMuleRouterVideoTask('mr-wan30-prime-pro-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')).resolves.toMatchObject({ status: 'completed' })
    await expect(getMuleRouterVideoTask('mr-wan30-pro-dddddddd-dddd-4ddd-8ddd-dddddddddddd')).resolves.toMatchObject({ status: 'completed' })
    expect(urls[0]).toContain('/w3.0-video/generation/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    expect(urls[1]).toContain('/w3.0-video-prime/generation/cccccccc-cccc-4ccc-8ccc-cccccccccccc')
    expect(urls[2]).toContain('/w3.0-video-prime-pro/generation/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
    expect(urls[3]).toContain('/w3.0-video-pro/generation/dddddddd-dddd-4ddd-8ddd-dddddddddddd')
  })
})
