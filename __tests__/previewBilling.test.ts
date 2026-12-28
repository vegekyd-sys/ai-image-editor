import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import sharp from 'sharp'

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  requireCredits: vi.fn(),
  deductByTokens: vi.fn(),
  deductCredits: vi.fn(),
  getToolPrice: vi.fn(),
  getTokenRate: vi.fn(),
  isBillingEnabled: vi.fn(),
  findProject: vi.fn(),
  uploadImage: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => {
    const lookup = { select: () => lookup, eq: () => lookup, maybeSingle: mocks.findProject }
    return {
      auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' } } } }) },
      from: () => lookup,
    }
  },
}))
vi.mock('@/lib/supabase/storage', async original => ({
  ...await original<typeof import('@/lib/supabase/storage')>(),
  uploadImage: mocks.uploadImage,
}))
vi.mock('@/lib/model-router', () => ({ generateImage: mocks.generateImage }))
vi.mock('@/lib/billing/credits', () => ({
  requireCredits: mocks.requireCredits,
  deductByTokens: mocks.deductByTokens,
  deductCredits: mocks.deductCredits,
  isBillingEnabled: mocks.isBillingEnabled,
}))
vi.mock('@/lib/billing/token-rates', async original => ({ ...await original<typeof import('@/lib/billing/token-rates')>(), getTokenRate: mocks.getTokenRate }))
vi.mock('@/lib/billing/pricing', () => ({ getToolPrice: mocks.getToolPrice }))

import { POST } from '@/app/api/preview/route'
import { NanoBanana3RequestError } from '@/lib/models/nano-banana-3'

function request(extra: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/preview', {
    method: 'POST',
    headers: extra.projectId ? { accept: 'application/x-ndjson' } : undefined,
    body: JSON.stringify({ image: 'data:image/png;base64,YQ==', editPrompt: 'Edit the image', ...extra }),
  })
}

const projectId = '8d5af9f0-9154-4682-8193-83afe4fd61cb'
const originalUrl = 'https://storage.example/original.png'

const nanoImage = { image: 'nano-image', model: 'gemini-3', usage: { modelId: 'gemini-nano-banana-3', inputTokens: 10, outputTokens: 20, providerCostUsd: 0.04 } }

describe('Tips preview billing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.MOCK_AI
    mocks.getToolPrice.mockImplementation(async (name: string) => ({
      credits: name === 'edit_image_qwen-spicy' ? 8 : 2,
      isFree: false,
    }))
    mocks.requireCredits.mockResolvedValue({ ok: true, balance: 100 })
    mocks.getTokenRate.mockResolvedValue({ model_id: 'gemini-nano-banana-3', markup: 2 })
    mocks.generateImage.mockResolvedValue(nanoImage)
    mocks.deductCredits.mockResolvedValue({ charged: 8, remaining: 92 })
    mocks.deductByTokens.mockResolvedValue({ charged: 2, remaining: 98 })
    mocks.isBillingEnabled.mockResolvedValue(true)
    mocks.findProject.mockResolvedValue({ data: { id: projectId }, error: null })
    mocks.uploadImage.mockResolvedValue(originalUrl)
  })

  it.each([
    { isNsfw: true },
    { isNsfw: true, background: 'transparent', aspectRatio: '8:1' },
  ])('quotes Spicy only for flagged projects %j', async fields => {
    mocks.generateImage.mockResolvedValue({ image: 'spicy-image', model: 'qwen-spicy', fallbackUsed: false })
    const response = await POST(request(fields))
    expect(response.status).toBe(200)
    expect((await response.json()).image).toBe('spicy-image')
    expect(mocks.getToolPrice).toHaveBeenCalledWith('edit_image_qwen-spicy')
    expect(mocks.requireCredits).toHaveBeenCalledWith('user-1', 8)
    expect(mocks.deductCredits).toHaveBeenCalledWith('user-1', null, 'edit_image_qwen-spicy')
    if (fields.isNsfw) expect(mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({ model: 'qwen-spicy', aspectRatio: undefined }))
  })

  it.each([{ background: 'transparent', aspectRatio: '8:1' }, ...['enhance', 'creative', 'wild', 'captions'].map(category => ({ category }))])('charges actual Banana 3 usage on %j', async fields => {
    const response = await POST(request(fields))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ image: 'nano-image', ...('background' in fields ? { background: 'transparent' } : {}) })
    expect(mocks.generateImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'gemini-3', ...fields }))
    expect(mocks.getTokenRate).toHaveBeenCalledWith('gemini-nano-banana-3')
    expect(response.headers.get('server-timing')).toContain('gemini-3')
    expect(mocks.requireCredits).toHaveBeenCalledWith('user-1', 11)
    expect(mocks.deductByTokens).toHaveBeenCalledExactlyOnceWith('user-1', 'preview', 'gemini-nano-banana-3', 10, 20, expect.any(Number), undefined, undefined, 0.04)
  })

  it('returns a lightweight preview and uploads the exact original image bytes', async () => {
    const width = 128
    const height = 64
    const pixels = Buffer.alloc(width * height * 4)
    for (let i = 0; i < pixels.length; i += 4) {
      const tint = (i * 16807 + (i >>> 3)) % 50
      pixels.set([80 + tint, 120 + tint, 160 + tint, 127], i)
    }
    const original = await sharp(pixels, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 0 }).toBuffer()
    const image = 'data:image/png;base64,' + original.toString('base64')
    mocks.generateImage.mockResolvedValue({ ...nanoImage, image })

    let finishUpload!: (url: string) => void
    mocks.uploadImage.mockImplementationOnce(() => new Promise<string>(resolve => { finishUpload = resolve }))

    const response = await POST(request({ projectId, category: 'enhance' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/x-ndjson')
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    const first = JSON.parse((await reader.read()).value!)
    expect(first.image).toBeUndefined()
    expect(first.displayImage).toMatch(/^data:image\/webp;base64,/)
    expect(JSON.stringify(first).length).toBeLessThan(image.length / 4)
    const display = sharp(Buffer.from(first.displayImage.split(',')[1], 'base64'))
    expect(mocks.uploadImage).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'user-1', projectId, expect.stringMatching(/^tip-/), image)
    finishUpload(originalUrl)
    expect(JSON.parse((await reader.read()).value!).image).toBe(originalUrl)
    expect((await reader.read()).done).toBe(true)
    expect(await display.metadata()).toMatchObject({ width, height, hasAlpha: true })
    expect((await display.extractChannel('alpha').raw().toBuffer()).every(alpha => alpha === 127)).toBe(true)
  })

  it('returns the inline original if storage is unavailable without repeating generation or billing', async () => {
    const image = 'data:image/png;base64,YQ=='
    mocks.generateImage.mockResolvedValue({ ...nanoImage, image })
    mocks.uploadImage.mockResolvedValue(null)

    const response = await POST(request({ projectId, category: 'enhance' }))
    expect(response.status).toBe(200)
    const result = JSON.parse((await response.text()).trim())
    expect(result.image).toBe(image)
    expect(result.displayImage).toBeUndefined()
    expect(mocks.generateImage).toHaveBeenCalledOnce()
    expect(mocks.deductByTokens).toHaveBeenCalledOnce()
  })

  it('rejects an unowned project before invoking the model', async () => {
    mocks.findProject.mockResolvedValue({ data: null, error: null })
    const response = await POST(request({ projectId, category: 'enhance' }))
    expect(response.status).toBe(404)
    expect(mocks.generateImage).not.toHaveBeenCalled()
    expect(mocks.uploadImage).not.toHaveBeenCalled()
  })

  it('returns the uncertain Banana 3 task ID without switching providers', async () => {
    mocks.generateImage.mockRejectedValue(new NanoBanana3RequestError('The response could not be verified.', 'existing-task'))
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ taskId: 'existing-task', code: 'preview_generation_failed' })
    expect(mocks.generateImage).toHaveBeenCalledTimes(1)
    expect(mocks.deductByTokens).not.toHaveBeenCalled()
  })

  it('rejects insufficient credit before requesting an image', async () => {
    mocks.requireCredits.mockResolvedValueOnce({ ok: false, response: Response.json({ error: 'insufficient_credits' }, { status: 402 }) })
    expect((await POST(request({ category: 'enhance' }))).status).toBe(402)
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })

  it.each(['usage', 'debit'])('withholds the image on a missing %s', async failure => {
    if (failure === 'usage') mocks.generateImage.mockResolvedValueOnce({ image: 'unsettled', model: 'gemini-3' })
    else mocks.deductByTokens.mockRejectedValueOnce(new Error('ledger unavailable'))
    const response = await POST(request({ projectId }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'billing_reconciliation_required' })
    expect(mocks.uploadImage).not.toHaveBeenCalled()
    expect(mocks.deductCredits).not.toHaveBeenCalled()
  })

  it.each([true, false])('fails closed before submission if there is no price (flagged=%s)', async isNsfw => {
    mocks.getToolPrice.mockResolvedValue(null)
    mocks.getTokenRate.mockResolvedValue(null)
    expect((await POST(request({ isNsfw }))).status).toBe(503)
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })

  it('never switches models or charges on an ambiguous failure', async () => {
    mocks.generateImage.mockRejectedValueOnce(new Error('network timeout'))
    expect((await POST(request())).status).toBe(500)
    expect(mocks.generateImage).toHaveBeenCalledOnce()
    expect(mocks.deductCredits).not.toHaveBeenCalled()
    expect(mocks.deductByTokens).not.toHaveBeenCalled()
  })
})
