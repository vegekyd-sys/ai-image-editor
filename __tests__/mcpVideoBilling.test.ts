import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn(), quote: vi.fn(), allowed: vi.fn(), balance: vi.fn(), enabled: vi.fn(), log: vi.fn(), previous: vi.fn() }))
vi.mock('@/lib/skills/create-video', () => ({ createVideo: mocks.create }))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ rpc: mocks.rpc, from: () => {
  const query = { select: () => query, eq: () => query, maybeSingle: mocks.previous }
  return query
} }) }))
vi.mock('@/lib/grok-subscription', () => ({ isGrokSubscriptionAllowedUser: mocks.allowed }))
vi.mock('@/lib/billing/media-pricing', () => ({ quoteVideo: mocks.quote }))
vi.mock('@/lib/billing/credits', () => ({ isBillingEnabled: mocks.enabled, requireCredits: mocks.balance, recordSubscriptionUsage: mocks.log }))
import { submitMcpVideo, settleMcpVideoStatus } from '@/lib/billing/mcp-video'

const input = { script: 'A landscape', images: [], videoModel: 'wan-3.0', duration: 5 }
const owner = { userId: 'owner', apiKeyId: 'key', toolName: 'makaron_create_video' }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.allowed.mockResolvedValue(false)
  mocks.enabled.mockResolvedValue(true)
  mocks.balance.mockResolvedValue({ ok: true })
  mocks.quote.mockResolvedValue({ credits: 30, priceId: 'rate', priceVersion: 'v1' })
  mocks.rpc.mockResolvedValue({ data: { created: true }, error: null })
  mocks.create.mockImplementation(async args => {
    try {
      await args.onBeforeProviderSubmit({ model: args.videoModel, durationSec: 5, imageCount: 0 })
      return { success: true, taskId: 'task', message: 'created' }
    } catch (e) { return { success: false, message: String(e), submissionUncertain: true } }
  })
})
it('reserves before provider creation and does not post-charge again', async () => {
  const result = await submitMcpVideo(input, owner)
  expect(result.success).toBe(true)
  expect(mocks.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_mcp_video', 'finish_mcp_video_submission'])
  expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_user_id: 'owner', p_quote: { credits: 30 } })
})
it('does not submit or reserve when balance is insufficient', async () => {
  mocks.balance.mockResolvedValue({ ok: false, balance: 2 })
  expect((await submitMcpVideo(input, owner)).success).toBe(false)
  expect(mocks.rpc).not.toHaveBeenCalled()
})
it('isolates concurrent reservations', async () => {
  await Promise.all([submitMcpVideo(input, owner), submitMcpVideo(input, owner)])
  const ids = mocks.rpc.mock.calls.filter(call => call[0] === 'reserve_mcp_video').map(call => call[1].p_id)
  expect(new Set(ids).size).toBe(2)
})
it('returns an existing task on idempotent replay', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { created: false, task_id: 'prior', status: 'submitted' }, error: null })
  expect(await submitMcpVideo(input, owner)).toMatchObject({ success: true, taskId: 'prior' })
  expect(mocks.rpc).toHaveBeenCalledTimes(1)
})
it('replays a returned ID after an initial call without an explicit ID, even after prices change', async () => {
  await submitMcpVideo(input, owner)
  const reservation = mocks.rpc.mock.calls[0][1]
  mocks.previous.mockResolvedValue({ data: { fingerprint: reservation.p_fingerprint, task_id: 'task', status: 'submitted' } })
  mocks.quote.mockRejectedValue(new Error('Pricing subsequently unavailable'))
  mocks.create.mockClear()
  const result = await submitMcpVideo({ billingRequestId: reservation.p_id, ...input }, owner)
  expect(result).toMatchObject({ success: true, taskId: 'task', retryable: false })
  expect(mocks.create).not.toHaveBeenCalled()
  await expect(submitMcpVideo({ ...input, duration: 10, billingRequestId: reservation.p_id }, owner)).rejects.toThrow('parameters changed')
})
it('holds uncertain submissions and refunds only definite rejection', async () => {
  for (const uncertain of [true, false]) {
    mocks.create.mockImplementationOnce(async args => {
      await args.onBeforeProviderSubmit({ model: 'wan-3.0', durationSec: 5 })
      return { success: false, message: 'error', submissionUncertain: uncertain }
    })
    const result = await submitMcpVideo(input, owner)
    if (uncertain) expect(result).toMatchObject({ retryable: false, errorCode: 'SUBMISSION_UNCERTAIN' })
    expect(mocks.rpc).toHaveBeenLastCalledWith('finish_mcp_video_submission', expect.objectContaining({ p_state: uncertain ? 'uncertain' : 'refunded' }))
  }
})
it('does not refund on poll transport errors', async () => {
  await settleMcpVideoStatus('owner', 'task', 'failed', true)
  expect(mocks.rpc).not.toHaveBeenCalled()
  await settleMcpVideoStatus('owner', 'task', 'failed')
  expect(mocks.rpc).toHaveBeenCalledWith('settle_mcp_video', { p_user_id: 'owner', p_task_id: 'task', p_failed: true })
})
it('reuses a canonical Retake receipt across CLI and Agent without reserving again', async () => {
  mocks.previous.mockResolvedValue({ data: { fingerprint: 'CLI channel fingerprint', task_id: 'video-retake-id', status: 'completed' } })
  mocks.create.mockResolvedValue({ success: true, taskId: 'video-retake-id', snapshotId: 'id', status: 'completed', message: 'existing' })
  const result = await submitMcpVideo({ ...input, videoModel: 'seedance-2.5', videoUrl: 'https://example.com/source.mp4',
    retake: { start: 2, end: 4 }, billingRequestId: 'id' }, { ...owner, apiKeyId: null, toolName: 'retake_video' })
  expect(result.status).toBe('completed')
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner', billingRequestId: 'id', retake: { start: 2, end: 4 } }))
  expect(mocks.quote).not.toHaveBeenCalled()
  expect(mocks.rpc).not.toHaveBeenCalled()
})
it('keeps subscription free but reserves before a paid fallback', async () => {
  mocks.allowed.mockResolvedValue(true)
  mocks.create.mockImplementationOnce(async args => {
    await args.onBeforeProviderSubmit({ model: 'grok', durationSec: 5 })
    expect(mocks.rpc).not.toHaveBeenCalled()
    await args.onBeforeGrokApiFallback()
    return { success: true, taskId: 'paid-fallback', provider: 'xai', message: 'created' }
  })
  await submitMcpVideo({ ...input, videoModel: 'grok' }, owner)
  expect(mocks.rpc).toHaveBeenCalledWith('reserve_mcp_video', expect.any(Object))
  expect(mocks.log).not.toHaveBeenCalled()
})
it('marks synchronous completed videos terminal without polling an unrecoverable task ID', async () => {
  mocks.create.mockImplementationOnce(async args => {
    await args.onBeforeProviderSubmit({ model: 'google-omni', durationSec: 5 })
    return { success: true, taskId: 'google-omni-task', status: 'completed', videoUrl: 'https://example.com/video.mp4', message: 'completed' }
  })
  expect((await submitMcpVideo({ ...input, videoModel: 'google-omni' }, owner)).success).toBe(true)
  expect(mocks.rpc).toHaveBeenLastCalledWith('finish_mcp_video_submission', expect.objectContaining({ p_state: 'completed' }))
})
it('attributes an Agent Retake/video reservation to the run, project and source', async () => {
  const { runWithBillingAttribution } = await import('@/lib/billing/attribution')
  await runWithBillingAttribution({ runId: 'run-1', projectId: 'project-1', source: 'cli', apiKeyId: 'key' },
    () => submitMcpVideo({ ...input, projectId: 'project-from-input' }, { ...owner, toolName: 'retake_video' }))
  expect(mocks.rpc.mock.calls[0]).toEqual(['reserve_mcp_video', expect.objectContaining({
    p_tool: 'retake_video', p_source: 'cli', p_run_id: 'run-1', p_project_id: 'project-1',
  })])
})
it('keeps plain hosted MCP calls on source mcp and falls back to the input project', async () => {
  await submitMcpVideo({ ...input, projectId: 'project-from-input' }, owner)
  expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_source: 'mcp', p_run_id: null, p_project_id: 'project-from-input' })
})
it('still reserves through the original signature when the attribution migration is missing', async () => {
  mocks.rpc
    .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.reserve_mcp_video' } })
    .mockResolvedValue({ data: { created: true }, error: null })
  expect((await submitMcpVideo(input, owner)).success).toBe(true)
  const reserveCalls = mocks.rpc.mock.calls.filter(call => call[0] === 'reserve_mcp_video')
  expect(reserveCalls).toHaveLength(2)
  expect(reserveCalls[1][1]).not.toHaveProperty('p_run_id')
  expect(reserveCalls[1][1]).toMatchObject({ p_user_id: 'owner', p_quote: { credits: 30 } })
})
it('native 4K returns the complete no-charge quote until a sufficient ceiling is supplied', async () => {
  mocks.quote.mockResolvedValue({ credits: 946, supplierCostUsd: 4.728, durationSec: 4, referenceVideoDurationSec: 0, priceId: 'native4k', priceVersion: 'v1' })
  const native = { ...input, videoModel: 'seedance-2.5-native', videoResolution: '4k' as const }
  for (const maxCredits of [undefined, 900]) {
    expect(await submitMcpVideo({ ...native, maxCredits }, owner)).toMatchObject({ errorCode: 'NATIVE_4K_COST_DISCLOSURE_REQUIRED', costQuote: { credits: 946 } })
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.balance).not.toHaveBeenCalled()
  }
  expect((await submitMcpVideo({ ...native, maxCredits: 946 }, owner)).success).toBe(true)
  expect(mocks.rpc).toHaveBeenCalledWith('reserve_mcp_video', expect.objectContaining({ p_quote: expect.objectContaining({ credits: 946 }) }))
})
it('native 4K still discloses supplier expense when Makaron billing is disabled', async () => {
  mocks.enabled.mockResolvedValue(false)
  mocks.quote.mockResolvedValue({ credits: 946, supplierCostUsd: 4.728, durationSec: 4, referenceVideoDurationSec: 0 })
  expect(await submitMcpVideo({ ...input, videoModel: 'seedance-2.5-native', videoResolution: '4k' }, owner)).toMatchObject({ errorCode: 'NATIVE_4K_COST_DISCLOSURE_REQUIRED' })
  expect(mocks.rpc).not.toHaveBeenCalled()
})
it('native 4K receipt replay ignores a changed ceiling but never changed generation parameters', async () => {
  const native = { ...input, videoModel: 'seedance-2.5-native', videoResolution: '4k' as const, maxCredits: 946 }
  await submitMcpVideo(native, owner)
  const reservation = mocks.rpc.mock.calls[0][1]
  mocks.previous.mockResolvedValue({ data: { fingerprint: reservation.p_fingerprint, task_id: 'native-original', status: 'submitted' } })
  mocks.create.mockClear()
  expect(await submitMcpVideo({ ...native, maxCredits: undefined, billingRequestId: reservation.p_id }, owner)).toMatchObject({ taskId: 'native-original', retryable: false })
  expect(mocks.create).not.toHaveBeenCalled()
})

it('binds Seedance 2.6 to one charged receipt even if a later quote changes', async () => {
  const args = { ...input, videoModel: 'seedance-2.6' }
  const result = await submitMcpVideo(args, owner)
  expect(result.billingQuote?.credits).toBe(30)
  const reservation = mocks.rpc.mock.calls[0][1]
  expect(reservation.p_model).toBe(args.videoModel)
  mocks.previous.mockResolvedValue({ data: { fingerprint: reservation.p_fingerprint, task_id: 'sd26-abc',
    quote: { durationSec: 5, credits: 30 }, status: 'submitted' } })
  const replay = await submitMcpVideo({ ...args, billingRequestId: reservation.p_id }, owner)
  expect(replay).toMatchObject({ taskId: 'sd26-abc', provider: 'evolink-seedance26', videoModel: args.videoModel,
    outputDuration: 5, billingQuote: { credits: 30 } })
  expect(mocks.create).toHaveBeenCalledTimes(1)
  expect(mocks.quote).toHaveBeenCalledTimes(1)
})

it.each(['4k', '4k-hdr'] as const)('Redberry Turbo %s discloses, reserves once and replays', async videoResolution => {
  const request = { ...input, videoModel: 'redberry-1.0-turbo', videoResolution }
  const quote = { credits: 625, priceId: 'video:redberry-1.0-turbo:' + videoResolution + ':generate', durationSec: 5, referenceVideoDurationSec: 0 }
  mocks.quote.mockResolvedValue(quote)
  expect(await submitMcpVideo(request, owner)).toMatchObject({ errorCode: 'NATIVE_4K_COST_DISCLOSURE_REQUIRED', costQuote: { credits: 625 } })
  expect(mocks.rpc).not.toHaveBeenCalled()
  expect(await submitMcpVideo({ ...request, maxCredits: 625 }, owner)).toMatchObject({ success: true, billingQuote: quote })
  const params = mocks.rpc.mock.calls[0][1]
  mocks.previous.mockResolvedValue({ data: { fingerprint: params.p_fingerprint, task_id: 'mio-rb1-turbo-task_1', quote } })
  mocks.create.mockClear()
  expect(await submitMcpVideo({ ...request, billingRequestId: params.p_id }, owner)).toMatchObject({
    videoModel: request.videoModel, provider: 'miorouter', providerModel: 'mtree/Redberry1.0_Turbo', billingQuote: quote,
  })
  expect(mocks.create).not.toHaveBeenCalled()
})

it('caps MAGI-2.5 before admission and replays the original quote and provider route', async () => {
  const job = { ...input, videoModel: 'magi-2.5', videoUrls: ['https://example.com/clip.mp4'] }
  const quote = { credits: 128, referenceVideoDurationSec: 4.8, durationSec: 5 }
  mocks.quote.mockResolvedValue(quote)
  expect(await submitMcpVideo({ ...job, maxCredits: 127 }, owner)).toMatchObject({ success: false })
  expect(mocks.rpc).not.toHaveBeenCalled()
  expect(await submitMcpVideo({ ...job, maxCredits: 128 }, owner)).toMatchObject({ success: true, billingQuote: quote })
  const reservation = mocks.rpc.mock.calls[0][1]
  mocks.previous.mockResolvedValue({ data: { fingerprint: reservation.p_fingerprint, task_id: 'prior', status: 'completed', quote } })
  mocks.create.mockClear()
  const replay = await submitMcpVideo({ ...job, billingRequestId: reservation.p_id }, owner)
  expect(replay).toMatchObject({ taskId: 'prior', provider: 'evolink', providerModel: 'magi-2.5-reference-to-video', billingQuote: quote })
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.rpc).toHaveBeenCalledTimes(2)
})
