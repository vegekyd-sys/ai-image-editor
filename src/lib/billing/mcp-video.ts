import { isRedberry4k, REDBERRY_MODELS, isRedberry } from '@/lib/redberry-contract'
import { kling45Provider } from '@/lib/kling45-contract'
import { happyWanTaskProvider } from '@/lib/happywan-contract'
import { createHash, randomUUID } from 'node:crypto'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { createVideo, type CreateVideoInput, type CreateVideoResult } from '@/lib/skills/create-video'
import { getVideoStatus } from '@/lib/skills/get-video-status'
import { isGrokSubscriptionAllowedUser } from '@/lib/grok-subscription'
import { native4kQuoteResult, native4kNeedsDisclosure } from './seedance25-native4k'
import { isSeedance25Native4k, normalizeVideoModelId, resolveVideoProviderModel } from '@/lib/video-model-capabilities'
import { isBillingEnabled, recordSubscriptionUsage, requireCredits } from './credits'
import { resolveBillingAttribution } from './attribution'
import { quoteVideo, type MediaQuote, type VideoQuoteInput } from './media-pricing'

export interface McpVideoOwner { userId: string; apiKeyId: string | null; toolName: string }

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await getSupabaseAdmin().rpc(name, args)
  if (error) throw new Error(`Video billing: ${error.message}`)
  return data
}

function isMissingRpcSignature(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202' || /could not find the function/i.test(error.message ?? '')
}

/** Reservation state is per tool call, never shared by concurrent calls on an MCP server. */
export async function submitMcpVideo(input: CreateVideoInput, owner: McpVideoOwner): Promise<CreateVideoResult> {
  if (input.motionControl) throw new Error('Hosted MCP motion-control pricing is not configured.')
  const requestId = input.billingRequestId ?? randomUUID()
  const kling45 = normalizeVideoModelId(input.videoModel) === 'kling-4.5'
  const isSeed26 = (normalizeVideoModelId(input.videoModel) === 'seedance-2.6' || normalizeVideoModelId(input.videoModel) === 'seedance-2.6-flash')
  const isMuseOrSeed26 = isSeed26 || normalizeVideoModelId(input.videoModel) === 'muse-video-2'
  const model = normalizeVideoModelId(input.videoModel)
  const redberry = isRedberry(model)
  const isHappyWan = model === 'happywan'
  const magi25 = model === 'magi-2.5'
  const magiReceipt = (quote?: MediaQuote) => magi25 ? {
    provider: 'evolink', videoModel: model, outputDuration: quote?.durationSec, billingQuote: quote,
    providerModel: resolveVideoProviderModel({ model, imageWorkflow: input.imageWorkflow, imageReferenceCount: quote?.imageCount,
      hasVideoReference: Boolean(quote?.referenceVideoDurationSec), hasAudioReference: Boolean(input.audioUrls?.length) }),
  } : {}
  const requiresReservation = magi25 || kling45 || isMuseOrSeed26 || isHappyWan || redberry
  // The returned ID must be reusable even when the first call omitted it.
  // Normalize top-level key order so equivalent requests hash identically.
  const parameters = Object.fromEntries(Object.entries({ ...input, userId: owner.userId, toolName: owner.toolName })
    .filter(([key, value]) => key !== 'billingRequestId' && key !== 'maxCredits' && typeof value !== 'function')
    .sort(([left], [right]) => left.localeCompare(right)))
  const fingerprint = createHash('sha256').update(JSON.stringify(parameters)).digest('hex')
  if (input.billingRequestId) {
    const { data: previous, error } = await getSupabaseAdmin().from('mcp_video_reservations')
      .select('fingerprint,task_id,status,quote').eq('id', requestId).eq('user_id', owner.userId).maybeSingle()
    if (error) throw new Error('Cannot verify prior billing request. Retry with the same request ID.')
    if (previous) {
      // Retake owns a canonical source/range/instruction receipt, shared by GUI
      // Agent and CLI. Its owner and exact effective parameters are checked
      // before returning an existing job; this path never reserves again.
      if (input.retake) return createVideo({ ...input, userId: owner.userId });
      if (previous.fingerprint !== fingerprint) throw new Error('Billing request conflict: parameters changed.')
      return { success: Boolean(previous.task_id), taskId: previous.task_id ?? undefined,
        ...magiReceipt(previous.quote),
        ...(kling45 ? { provider: kling45Provider(previous.task_id), videoModel: 'kling-4.5', outputDuration: previous.quote?.durationSec, billingQuote: previous.quote } : {}),
        ...(isMuseOrSeed26 ? { provider: isSeed26 ? 'evolink-seedance26' : 'fal-muse', videoModel: isSeed26 ? normalizeVideoModelId(input.videoModel) : 'muse-video-2', outputDuration: previous.quote?.durationSec, billingQuote: previous.quote } : {}),
        ...(redberry ? { provider: 'miorouter', providerModel: REDBERRY_MODELS[model], videoModel: model, outputDuration: previous.quote?.durationSec, billingQuote: previous.quote } : {}),
        ...(isHappyWan ? { provider: happyWanTaskProvider(previous.task_id), videoModel: 'happywan', outputDuration: previous.quote?.durationSec, billingQuote: previous.quote } : {}),
        retryable: false,
        message: previous.task_id ? `Existing video. Task ID: ${previous.task_id}` : `Request ${requestId}: ${previous.status}. Do not create another provider job.` }
    }
  }
  const subscription = normalizeVideoModelId(input.videoModel) === 'grok' && await isGrokSubscriptionAllowedUser(owner.userId)
  let usage: VideoQuoteInput | undefined
  let disclosureQuote: MediaQuote | undefined
  const native4k = isSeedance25Native4k(input.videoModel, input.videoResolution)
    || isRedberry4k(model, input.videoResolution)
  let reserved = false
  let reservedQuote: MediaQuote | undefined
  let replay: CreateVideoResult | undefined
  const reserve = async () => {
    if (reserved) return
    const billingEnabled = await isBillingEnabled()
    if (!billingEnabled && !native4k && !requiresReservation) return
    if (!usage) throw new Error('Resolved video usage is required before paid API submission.')
    const quote = await quoteVideo(usage)
    if (native4k && native4kNeedsDisclosure(quote, input.maxCredits)) {
      disclosureQuote = quote
      throw new Error('Native 4K cost disclosure required before submission.')
    }
    if (requiresReservation && input.maxCredits != null && quote.credits > input.maxCredits) {
      throw new Error(`${magi25 ? "MAGI-2.5" : kling45 ? "Kling 4.5" : isSeed26 ? "Seedance 2.6" : isMuseOrSeed26 ? "Muse Video 2" : redberry ? "Redberry" : "HappyWan"} costs ${quote.credits} credits, above the approved maximum of ${input.maxCredits}. Refresh the quote before generating.`)
    }
    if (!billingEnabled && isMuseOrSeed26) throw new Error(isSeed26 ? 'Seedance 2.6 requires billing.' : 'Muse Video 2 requires billing.')
    if (!billingEnabled && magi25) throw new Error('MAGI-2.5 requires billing.')
    if (!billingEnabled && kling45) throw new Error('Kling requires billing.')
    if (!billingEnabled && redberry) throw new Error('Redberry requires an active billing reservation before submission.')
    if (!billingEnabled && isHappyWan) throw new Error('HappyWan requires an active billing reservation before submission.')
    if (!billingEnabled) return
    const balance = await requireCredits(owner.userId, quote.credits)
    if (!balance.ok) throw new Error(`Insufficient credits: need ${quote.credits}, have ${balance.balance}.`)
    const base = {
      p_id: requestId, p_user_id: owner.userId, p_api_key_id: owner.apiKeyId,
      p_tool: owner.toolName, p_model: normalizeVideoModelId(input.videoModel),
      p_fingerprint: fingerprint, p_quote: quote,
    }
    // An Agent run (GUI/CLI) or MCP request owns this charge: carry its run,
    // project and source so run usage summaries include Retake/MCP video.
    const attribution = resolveBillingAttribution()
    const attributed = {
      ...base,
      p_source: attribution.source ?? input.billingSource ?? 'mcp',
      p_run_id: attribution.runId ?? null,
      p_project_id: attribution.projectId ?? input.projectId ?? null,
    }
    const { data: reservation, error: reserveError } = await getSupabaseAdmin().rpc('reserve_mcp_video', attributed)
    let row = reservation
    if (reserveError && isMissingRpcSignature(reserveError)) {
      // Attribution migration 20261107223000 not applied yet: never block a
      // paid submission over telemetry, use the original signature.
      console.warn('[billing] reserve_mcp_video attribution unavailable; apply 20261107223000_mcp_video_run_attribution.sql')
      row = await rpc('reserve_mcp_video', base)
    } else if (reserveError) {
      throw new Error(`Video billing: ${reserveError.message}`)
    }
    if (!row.created) {
      replay = {
        success: Boolean(row.task_id), taskId: row.task_id ?? undefined,
        ...magiReceipt(quote),
        ...(kling45 ? { provider: kling45Provider(row.task_id), videoModel: 'kling-4.5', outputDuration: quote.durationSec, billingQuote: quote } : {}),
        ...(isMuseOrSeed26 ? { provider: isSeed26 ? 'evolink-seedance26' : 'fal-muse', videoModel: isSeed26 ? normalizeVideoModelId(input.videoModel) : 'muse-video-2', outputDuration: quote?.durationSec, billingQuote: quote } : {}),
        ...(redberry ? { provider: 'miorouter', providerModel: REDBERRY_MODELS[model], videoModel: model, outputDuration: quote.durationSec, billingQuote: quote } : {}),
        ...(isHappyWan ? { provider: happyWanTaskProvider(row.task_id), videoModel: 'happywan', outputDuration: quote.durationSec, billingQuote: quote } : {}),
        retryable: false,
        message: row.task_id ? `Existing video. Task ID: ${row.task_id}` : `Request ${requestId} already exists (${row.status}); do not resubmit the provider job.`,
      }
      throw new Error('Existing billing request')
    }
    reserved = true
    reservedQuote = quote
  }
  const result = await createVideo({
    ...input, billingRequestId: requestId, userId: owner.userId, billingToolName: owner.toolName, billingSource: 'mcp',
    onBeforeProviderSubmit: async resolved => {
      usage = resolved; if (!subscription) await reserve()
      return { reservedUpscaleCredits: reservedQuote?.upscaleCredits ?? 0 }
    },
    onBeforeGrokApiFallback: reserve,
  }).catch((error): CreateVideoResult => ({ success: false, submissionUncertain: true, message: error instanceof Error ? error.message : String(error) }))
  if (disclosureQuote) return native4kQuoteResult(disclosureQuote)
  if (replay) return replay
  if (reserved) {
    try {
      await rpc('finish_mcp_video_submission', {
        p_id: requestId, p_user_id: owner.userId, p_task_id: result.taskId ?? null,
        p_state: result.success && result.taskId
          ? result.status === 'completed' && result.videoUrl ? 'completed' : 'submitted'
          : result.submissionUncertain ? 'uncertain' : 'refunded',
      })
    } catch (error) {
      console.error('[billing] MCP submission reconciliation required', { requestId, taskId: result.taskId, error })
      // Preserve the provider receipt; a bookkeeping error must not encourage
      // the client to submit and pay for a duplicate generation.
      return { ...result, ...(requiresReservation && reservedQuote ? { billingQuote: reservedQuote } : {}), retryable: false, message: `${result.message}\nBilling reconciliation required. Request: ${requestId}. Do not resubmit this job.` }
    }
  } else if (result.success && result.provider === 'grok-subscription') {
    await recordSubscriptionUsage(owner.userId, 'grok-subscription', owner.toolName, 'grok', { apiKeyId: owner.apiKeyId ?? undefined })
  }
  if (reserved && result.submissionUncertain && !result.taskId) {
    return { ...result, retryable: false, errorCode: 'SUBMISSION_UNCERTAIN',
      message: `${result.message}\nProvider submission is unconfirmed. Credits remain reserved pending reconciliation. Billing request: ${requestId}. Do not submit another generation; retry only with this same billingRequestId to check its receipt.` }
  }
  return { ...result, ...(requiresReservation && reservedQuote ? { billingQuote: reservedQuote } : {}), message: `${result.message}\nBilling request: ${requestId}` }
}

/** Only confirmed provider failure is refundable; a poll transport error isn't failure. */
export async function settleMcpVideoStatus(userId: string, taskId: string, status: string, queryFailed = false): Promise<void> {
  if (queryFailed || !['completed', 'failed'].includes(status)) return
  await rpc('settle_mcp_video', { p_user_id: userId, p_task_id: taskId, p_failed: status === 'failed' })
}

/** Settle submitted jobs even when the client stops polling. */
export async function reconcileMcpVideos(): Promise<number> {
  const admin = getSupabaseAdmin()
  const { data, error } = await admin.from('mcp_video_reservations')
    .select('id,user_id,task_id,created_at').eq('status', 'submitted')
    .lt('last_checked_at', new Date(Date.now() - 30_000).toISOString())
    .order('last_checked_at').limit(10)
  if (error) throw new Error('MCP billing reconciliation query failed')
  const results = await Promise.all((data ?? []).map(async row => {
    try {
      const result = await getVideoStatus({ taskId: row.task_id, userId: row.user_id })
      const work: Promise<void>[] = []
      if (result.status === 'completed' && result.videoUrl) {
        const { queueVideoOriginal } = await import('../video-original-transfer.server')
        await queueVideoOriginal(admin, row.user_id, result.videoUrl, fn => { work.push(fn()) }, row.task_id)
      }
      await settleMcpVideoStatus(row.user_id, row.task_id, result.status, result.queryFailed)
      await Promise.all(work)
      // Old IDs can disappear from the provider's query API. Keep the receipt
      // and credits for manual reconciliation; never infer failure or resubmit.
      // Fresh jobs and transient/auth errors remain eligible for later polling.
      const createdAt = Date.parse(row.created_at)
      const needsManualReview = result.queryFailed && result.queryUnavailable
        && Number.isFinite(createdAt) && Date.now() - createdAt >= 24 * 60 * 60 * 1000
      const update = await admin.from('mcp_video_reservations').update({
        last_checked_at: new Date().toISOString(),
        ...(needsManualReview ? { status: 'uncertain', updated_at: new Date().toISOString() } : {}),
      }).eq('id', row.id).eq('status', 'submitted')
      if (update.error) throw update.error
      if (needsManualReview) console.warn('[billing] Old video task lookup unavailable; manual reconciliation required', { requestId: row.id })
      return result.queryFailed ? 0 : 1
    } catch (error) {
      console.error('[billing] MCP video reconciliation failed', { requestId: row.id, error })
      return 0
    }
  }))
  return results.reduce<number>((sum, value) => sum + value, 0)
}
