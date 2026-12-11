import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  tipsModel: 'google/gemini-nano-banana-2.1',
  generateLite: vi.fn(),
  requireCredits: vi.fn(),
  deductByTokens: vi.fn(),
  deductCredits: vi.fn(),
  getToolPrice: vi.fn(),
  getTokenRate: vi.fn(),
  isBillingEnabled: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' } } } }) } }),
}))
vi.mock('@/lib/model-router', () => ({ generateImage: mocks.generateImage }))
vi.mock('@/lib/gemini', () => ({ generateTipsPreviewImageOpenRouter: mocks.generateLite, get TIPS_PREVIEW_IMAGE_MODEL() { return mocks.tipsModel } }))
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
import { NanoBanana21RequestError } from '@/lib/models/nano-banana-21'

function request(extra: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/preview', {
    method: 'POST',
    body: JSON.stringify({ image: 'data:image/png;base64,YQ==', editPrompt: 'Edit the image', ...extra }),
  })
}

describe('Tips preview billing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.MOCK_AI
    mocks.tipsModel = 'google/gemini-nano-banana-2.1'
    mocks.getToolPrice.mockImplementation(async (name: string) => ({
      credits: name === 'edit_image_qwen-spicy' ? 8 : 2,
      isFree: false,
    }))
    mocks.requireCredits.mockResolvedValue({ ok: true, balance: 100 })
    mocks.generateLite.mockRejectedValue(new NanoBanana21RequestError('Blocked', true))
    mocks.getTokenRate.mockResolvedValue({ model_id: 'google/gemini-nano-banana-2.1', markup: 2 })
    mocks.generateImage.mockResolvedValue({ image: 'spicy-image', model: 'qwen-spicy', fallbackUsed: false })
    mocks.deductCredits.mockResolvedValue({ charged: 8, remaining: 92 })
    mocks.deductByTokens.mockResolvedValue({ charged: 2, remaining: 98 })
    mocks.isBillingEnabled.mockResolvedValue(true)
  })

  it.each([
    { category: 'enhance' },
    { isNsfw: true },
    { isNsfw: true, background: 'transparent', aspectRatio: '8:1' },
  ])('quotes Spicy and bypasses Lite for $category', async fields => {
    const response = await POST(request(fields))
    expect(response.status).toBe(200)
    expect((await response.json()).image).toBe('spicy-image')
    expect(mocks.getToolPrice).toHaveBeenCalledWith('edit_image_qwen-spicy')
    expect(mocks.requireCredits).toHaveBeenCalledWith('user-1', 8)
    expect(mocks.generateLite).not.toHaveBeenCalled()
    expect(mocks.deductCredits).toHaveBeenCalledWith('user-1', null, 'edit_image_qwen-spicy')
    if (fields.isNsfw) expect(mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({ model: 'qwen-spicy', aspectRatio: undefined }))
  })

  it.each([{ background: 'transparent', aspectRatio: '8:1' }, { category: 'creative' }])('charges actual Banana 3 usage on %j', async fields => {
    mocks.tipsModel = 'gemini-nano-banana-3'
    mocks.getTokenRate.mockResolvedValue({ model_id: 'gemini-nano-banana-3', markup: 2 })
    mocks.generateImage.mockResolvedValue({ image: 'nano-image', model: 'gemini-3', usage: { modelId: 'gemini-nano-banana-3', inputTokens: 10, outputTokens: 20, providerCostUsd: 0.04 } })
    const response = await POST(request(fields))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ image: 'nano-image', ...('background' in fields ? { background: 'transparent' } : {}) })
    expect(mocks.generateImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'gemini-3', ...fields }))
    expect(mocks.generateLite).not.toHaveBeenCalled()
    expect(mocks.getTokenRate).toHaveBeenCalledWith('gemini-nano-banana-3')
    expect(mocks.requireCredits).toHaveBeenCalledWith('user-1', 11)
    expect(mocks.deductByTokens).toHaveBeenCalledExactlyOnceWith('user-1', 'preview', 'gemini-nano-banana-3', 10, 20, undefined, undefined, undefined, 0.04)
  })

  it('returns the uncertain Banana 3 task ID without switching providers', async () => {
    mocks.tipsModel = 'gemini-nano-banana-3'
    mocks.getTokenRate.mockResolvedValue({ model_id: 'gemini-nano-banana-3', markup: 2 })
    mocks.generateImage.mockRejectedValue(new NanoBanana3RequestError('The response could not be verified.', 'existing-task'))
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ taskId: 'existing-task', code: 'preview_generation_failed' })
    expect(mocks.generateImage).toHaveBeenCalledTimes(1)
    expect(mocks.generateLite).not.toHaveBeenCalled()
    expect(mocks.deductByTokens).not.toHaveBeenCalled()
  })

  it('checks the Spicy price again before a definite 2.1 rejection can fall back to it', async () => {
    mocks.requireCredits.mockResolvedValueOnce({ ok: true, balance: 2 })
      .mockResolvedValueOnce({ ok: false, balance: 2, response: Response.json({ error: 'insufficient_credits' }, { status: 402 }) })
    const response = await POST(request({ category: 'creative' }))
    expect(response.status).toBe(402)
    expect(mocks.requireCredits.mock.calls.map(call => call[1])).toEqual([8, 8])
    expect(mocks.generateImage).not.toHaveBeenCalled()
    expect(mocks.deductCredits).not.toHaveBeenCalled()
  })

  it('does not return a paid image when the debit or usage log fails', async () => {
    mocks.deductCredits.mockRejectedValue(new Error('database unavailable'))
    const response = await POST(request({ category: 'enhance' }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'billing_reconciliation_required' })
  })

  it.each(['creative', 'wild', 'captions'])('charges actual 2.1 cost before returning its %s image', async category => {
    mocks.generateLite.mockResolvedValue({
      image: 'lite-image',
      usage: { modelId: 'google/gemini-nano-banana-2.1', inputTokens: 10, outputTokens: 20, providerCostUsd: 0.04 },
    })
    const response = await POST(request({ category }))
    expect(response.status).toBe(200)
    expect(mocks.requireCredits).toHaveBeenCalledOnce()
    expect(mocks.deductByTokens).toHaveBeenCalledOnce()
    expect(mocks.deductByTokens).toHaveBeenCalledWith('user-1', 'preview', 'google/gemini-nano-banana-2.1', 10, 20, undefined, undefined, undefined, 0.04)
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })

  it('fails closed when Spicy has no price', async () => {
    mocks.getToolPrice.mockResolvedValue(null)
    const response = await POST(request({ category: 'enhance' }))
    expect(response.status).toBe(503)
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })

  it('does not charge when no image or token usage was returned', async () => {
    mocks.generateImage.mockResolvedValue({ image: null, model: 'qwen-spicy', fallbackUsed: false })
    const response = await POST(request({ category: 'enhance' }))
    expect(response.status).toBe(500)
    expect(mocks.deductCredits).not.toHaveBeenCalled()
    expect(mocks.deductByTokens).not.toHaveBeenCalled()
  })
  it('does not submit another paid model after an uncertain 2.1 outcome', async () => {
    mocks.generateLite.mockRejectedValue(new Error('network timeout'))
    const response = await POST(request({ category: 'wild' }))
    expect(response.status).toBe(503)
    expect(mocks.generateImage).not.toHaveBeenCalled()
    expect(mocks.deductByTokens).not.toHaveBeenCalled()
  })
  it('fails closed before submission if the 2.1 price is absent', async () => {
    mocks.getTokenRate.mockResolvedValue(null)
    expect((await POST(request())).status).toBe(503)
    expect(mocks.generateLite).not.toHaveBeenCalled()
  })
  it('marks moderation fallback and submits Spicy directly once', async () => {
    const response = await POST(request({ category: 'creative' }))
    expect(await response.json()).toMatchObject({ contentBlocked: true })
    expect(mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({ model: 'qwen-spicy' }))
    expect(mocks.generateLite).toHaveBeenCalledTimes(1)
  })

})
