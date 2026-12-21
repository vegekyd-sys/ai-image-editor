import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function taskCreated(id = '11111111-1111-4111-8111-111111111111') {
  return Response.json({ code: '200', output: { task_id: id, task_status: 'RUNNING' } })
}

function taskCompleted() {
  return Response.json({ code: '200', output: {
    task_id: '11111111-1111-4111-8111-111111111111', task_status: 'SUCCEEDED',
    image_url: 'https://files.miorouter.com/output.webp',
  } })
}

describe('MioRouter Qwen Image Edit Spicy integration', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('MIOROUTER_API_KEY', 'test-mio-key')
    vi.stubEnv('MULEROUTER_IMAGE_POLL_INTERVAL_MS', '0')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('submits one image, polls, downloads, and keeps the original task', async () => {
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url)
      const method = init?.method || 'GET'
      calls.push({
        url: requestUrl,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      if (requestUrl === 'https://files.miorouter.com/output.webp') {
        return new Response(new Uint8Array([82, 73, 70, 70]), {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        })
      }
      if (method === 'POST') return taskCreated()
      return taskCompleted()
    }))

    const { qwenSpicyBackend } = await import('@/lib/models/qwen-spicy')
    const result = await qwenSpicyBackend.generate({
      image: 'data:image/jpeg;base64,aW1hZ2U=',
      prompt: 'Add warm window light without changing the face.',
    })

    expect(result).toEqual({
      image: 'data:image/webp;base64,UklGRg==',
      provider: 'miorouter',
    })
    expect(calls[0]).toMatchObject({
      url: 'https://api.miorouter.com/vendors/mtree/Quenepa_image_edit_pro/v1/generation',
      method: 'POST',
      body: {
        model: 'mtree/Quenepa_image_edit_pro',
        input: { payload: {
          image: 'data:image/jpeg;base64,aW1hZ2U=',
          prompt: 'Add warm window light without changing the face.',
        } },
      },
    })
    expect(calls.map(call => call.method)).toEqual(['POST', 'GET', 'GET'])
  })

  it('uses Z-Image Spicy only for Qwen text-to-image compatibility', async () => {
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url)
      if (requestUrl === 'https://files.miorouter.com/output.webp') {
        return new Response(new Uint8Array([82, 73, 70, 70]), {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        })
      }
      if (init?.method === 'POST') {
        body = JSON.parse(String(init.body))
        return taskCreated()
      }
      return taskCompleted()
    }))

    const { qwenSpicyBackend } = await import('@/lib/models/qwen-spicy')
    const result = await qwenSpicyBackend.generate({ prompt: 'A red lacquer teapot.', aspectRatio: '16:9' })

    expect(result.provider).toBe('miorouter')
    expect(body).toEqual({
      model: 'mtree/Zimage1.0_pro',
      input: { payload: { prompt: 'A red lacquer teapot.', width: 1536, height: 864 } },
    })
  })

  it('submits one primary image plus up to two reference images', async () => {
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === 'https://files.miorouter.com/output.webp') {
        return new Response(new Uint8Array([82, 73, 70, 70]), {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        })
      }
      if (init?.method === 'POST') {
        body = JSON.parse(String(init.body))
        return taskCreated()
      }
      return taskCompleted()
    }))
    const { qwenSpicyBackend } = await import('@/lib/models/qwen-spicy')
    const request = {
      prompt: 'Combine the person and background.',
      references: [
        { url: 'https://example.com/base.jpg', role: 'base' },
        { url: 'https://example.com/person.jpg', role: 'person' },
        { url: 'https://example.com/background.jpg', role: 'background' },
      ],
    }

    expect(qwenSpicyBackend.canHandle(request)).toBe(true)
    await expect(qwenSpicyBackend.generate(request)).resolves.toMatchObject({ provider: 'miorouter' })
    expect(body).toEqual({
      model: 'mtree/Quenepa_image_edit_pro',
      input: { payload: {
        image: 'https://example.com/base.jpg',
        image_2: 'https://example.com/person.jpg',
        image_3: 'https://example.com/background.jpg',
        prompt: 'Combine the person and background.',
      } },
    })
  })

  it('keeps the base and first references when NSFW editing exceeds the input limit or asks for a ratio', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === 'https://files.miorouter.com/output.webp') return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { 'content-type': 'image/webp' } })
      if (init?.method === 'POST') return taskCreated()
      return taskCompleted()
    })
    vi.stubGlobal('fetch', fetchMock)
    const { qwenSpicyBackend } = await import('@/lib/models/qwen-spicy')
    const request = {
      image: 'https://example.com/base.jpg',
      prompt: 'Combine everything.',
      isNsfw: true,
      aspectRatio: '8:1',
      imageResolution: '4K' as const,
      background: 'transparent' as const,
      references: [
        { url: 'https://example.com/one.jpg', role: 'one' },
        { url: 'https://example.com/two.jpg', role: 'two' },
        { url: 'https://example.com/three.jpg', role: 'three' },
      ],
    }

    expect(qwenSpicyBackend.canHandle(request)).toBe(true)
    await expect(qwenSpicyBackend.generate(request)).resolves.toMatchObject({ provider: 'miorouter' })
    const submission = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(String(submission[1]?.body)).input.payload).toEqual({ image: request.image, image_2: 'https://example.com/one.jpg', image_3: 'https://example.com/two.jpg', prompt: request.prompt })
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })

  it('surfaces provider failures instead of returning a fake successful image', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return taskCreated()
      return new Response(JSON.stringify({
        output: { task_id: '11111111-1111-4111-8111-111111111111', task_status: 'FAILED', code: 'test_provider_failure' },
      }), { status: 200 })
    }))

    const { generateWithMuleRouterQwenEdit } = await import('@/lib/mulerouter-image')
    await expect(generateWithMuleRouterQwenEdit(['image'], 'prompt')).rejects.toThrow('test_provider_failure')
  })

  it('preserves a completed paid task when its image CDN cannot be downloaded', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(init?.method ?? 'GET')
      if (init?.method === 'POST') return taskCreated()
      if (String(url) === 'https://files.miorouter.com/output.webp') throw new Error('certificate rejected')
      return taskCompleted()
    }))

    const { generateWithMuleRouterQwenEdit } = await import('@/lib/mulerouter-image')
    await expect(generateWithMuleRouterQwenEdit(['image'], 'prompt')).rejects.toThrow('was preserved')
    expect(calls.filter(method => method === 'POST')).toHaveLength(1)
    expect(calls).not.toContain('DELETE')
  })
})
