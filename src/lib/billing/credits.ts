import { getSupabaseAdmin } from '@/lib/supabase/service'
import { getToolPrice, resolveToolName } from './pricing'
import { getTokenRate, providerCostToCredits, tokensToCredits, tokensToCreditsBreakdown } from './token-rates'
import { getConfiguredWelcomeCredits } from './welcome-credits'
import { PricingUnavailableError } from './media-pricing'
import { resolveBillingAttribution, type BillingAttribution } from './attribution'

export type { BillingAttribution, BillingSource } from './attribution'
export { runWithBillingAttribution, enterBillingAttribution, currentBillingAttribution } from './attribution'

// Billing kill switch — cached from DB app_settings
let _billingEnabled: boolean | null = null
let _billingCheckedAt = 0
const BILLING_CACHE_TTL = 60_000 // 1 minute

export class InsufficientCreditsError extends Error {
  constructor(
    public readonly balance: number,
    public readonly required: number,
  ) {
    super(`Insufficient credits: balance=${balance}, required=${required}`)
    this.name = 'InsufficientCreditsError'
  }
}

export function isInsufficientCreditsError(error: unknown): error is InsufficientCreditsError {
  return error instanceof InsufficientCreditsError
}

export async function isBillingEnabled(): Promise<boolean> {
  if (_billingEnabled !== null && Date.now() - _billingCheckedAt < BILLING_CACHE_TTL) return _billingEnabled
  const admin = getSupabaseAdmin()
  const { data, error } = await admin.from('app_settings').select('value').eq('key', 'billing_enabled').single()
  if (error || !data || !['true', 'false'].includes(data.value)) {
    throw new PricingUnavailableError('Billing configuration unavailable. Please retry.')
  }
  _billingEnabled = data.value === 'true'
  _billingCheckedAt = Date.now()
  return _billingEnabled
}

export function invalidateBillingCache() { _billingEnabled = null }

export type SubscriptionUsageProvider = 'codex-subscription' | 'grok-subscription'

function subscriptionUsageModelId(modelId: string, provider: SubscriptionUsageProvider): string {
  const normalized = modelId.trim() || 'unknown'
  return normalized.includes(provider) ? normalized : `${normalized}:${provider}`
}

/**
 * Record usage served by a personal subscription without touching Makaron credits.
 * This intentionally ignores the billing kill switch: Usage is telemetry, while
 * credits_charged=0 makes the free subscription route explicit in the ledger.
 */
export async function recordSubscriptionUsage(
  userId: string,
  provider: SubscriptionUsageProvider,
  toolName: string,
  modelId: string,
  options?: {
    inputTokens?: number | null
    outputTokens?: number | null
    cacheReadTokens?: number | null
    cacheWriteTokens?: number | null
    durationMs?: number | null
    apiKeyId?: string | null
    attribution?: BillingAttribution
  },
): Promise<void> {
  const attribution = resolveBillingAttribution(options?.attribution)
  const apiKeyId = options?.apiKeyId ?? attribution.apiKeyId ?? null
  const row = {
    user_id: userId,
    api_key_id: apiKeyId,
    tool_name: toolName,
    model_used: subscriptionUsageModelId(modelId, provider),
    credits_charged: 0,
    input_tokens: options?.inputTokens ?? null,
    output_tokens: options?.outputTokens ?? null,
    cache_read_tokens: options?.cacheReadTokens ?? null,
    cache_write_tokens: options?.cacheWriteTokens ?? null,
    duration_ms: options?.durationMs ?? null,
    source: attribution.source ?? (apiKeyId ? 'mcp' : 'app'),
  }
  const admin = getSupabaseAdmin()
  let { error } = await admin.from('usage_logs').insert({
    ...row,
    run_id: attribution.runId ?? null,
    project_id: attribution.projectId ?? null,
  })
  if (error && isMissingAttributionColumnError(error)) {
    warnAttributionMigrationMissing()
    ;({ error } = await admin.from('usage_logs').insert(row))
  }
  if (error) throw new Error(`Subscription usage logging failed: ${error.message}`)
}

/** Record Agent token usage, charging API providers and logging subscription providers at zero cost. */
export async function recordAgentTokenUsage(input: {
  userId: string
  provider: string
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  cacheWriteTelemetryComplete?: boolean
  providerCostUsd?: number
  attribution?: BillingAttribution
}): Promise<{ charged: number; remaining: number }> {
  if (input.provider === 'codex-subscription' || input.provider === 'grok-subscription') {
    await recordSubscriptionUsage(
      input.userId,
      input.provider,
      'agent',
      input.modelId,
      {
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        cacheReadTokens: input.cacheReadTokens ?? 0,
        cacheWriteTokens: input.cacheWriteTelemetryComplete === false
          ? null
          : input.cacheWriteTokens ?? 0,
        attribution: input.attribution,
      },
    )
    return { charged: 0, remaining: 0 }
  }

  return deductByTokens(
    input.userId,
    'agent',
    input.modelId,
    input.inputTokens,
    input.outputTokens,
    undefined,
    undefined,
    {
      cacheRead: input.cacheReadTokens ?? 0,
      cacheWrite: input.cacheWriteTokens ?? 0,
      cacheWriteTelemetryComplete: input.cacheWriteTelemetryComplete,
    },
    input.providerCostUsd,
    input.attribution,
  )
}

async function expireAppleTrialCredits(userId: string): Promise<void> {
  try {
    const result = await getSupabaseAdmin().rpc('expire_apple_trial_credits', {
      p_user_id: userId,
    })
    if (result?.error) {
      console.error('[billing] could not expire Apple trial credits:', result.error)
    }
  } catch (error) {
    console.error('[billing] could not expire Apple trial credits:', error)
  }
}

/**
 * Check if user has enough credits for a tool call.
 */
export async function checkBalance(userId: string, toolName: string): Promise<{ ok: boolean; balance: number; cost: number }> {
  const price = await getToolPrice(toolName)
  if (!price) throw new PricingUnavailableError(`Tool pricing is not configured: ${toolName}`)
  if (price.isFree) return { ok: true, balance: 0, cost: 0 }

  await expireAppleTrialCredits(userId)

  const admin = getSupabaseAdmin()
  const { data } = await admin
    .from('credit_balances')
    .select('balance')
    .eq('user_id', userId)
    .single()
  const balance = data?.balance ?? 0
  return { ok: balance >= price.credits, balance, cost: price.credits }
}

/**
 * Pre-flight credit check for App API routes.
 * Returns a 402 Response if insufficient credits, so the route can short-circuit:
 *   const check = await requireCredits(userId, 5);
 *   if (!check.ok) return check.response;
 */
export async function requireCredits(
  userId: string,
  estimatedCredits: number = 1,
): Promise<{ ok: true; balance: number } | { ok: false; balance: number; response: Response }> {
  if (!(await isBillingEnabled())) return { ok: true, balance: 0 }
  await expireAppleTrialCredits(userId)
  const admin = getSupabaseAdmin()
  const balanceResult = await admin
    .from('credit_balances')
    .select('balance')
    .eq('user_id', userId)
    .single()
  let data = balanceResult.data
  const balanceError = balanceResult.error

  // A transient read failure must never be interpreted as a zero balance.
  // PGRST116 is the expected "no row" response from .single().
  if (balanceError && balanceError.code !== 'PGRST116') {
    throw new Error(`Could not read credit balance: ${balanceError.message}`)
  }

  // Auto-initialize for users without a credit_balances row (e.g. old users)
  if (!data) {
    const welcomeCredits = await getConfiguredWelcomeCredits(admin)
    if (welcomeCredits > 0) {
      const { error } = await admin.rpc('claim_welcome_credits', {
        p_user_id: userId,
        p_credits: welcomeCredits,
        p_channel: 'legacy_auto',
      })
      if (error) throw new Error(`Could not initialize welcome credits: ${error.message}`)
    } else {
      const { error } = await admin.from('credit_balances').upsert({
        user_id: userId,
        balance: 0,
        lifetime_purchased: 0,
        lifetime_used: 0,
      }, { onConflict: 'user_id', ignoreDuplicates: true })
      if (error) throw new Error(`Could not initialize credit balance: ${error.message}`)
    }
    const { data: fresh, error: freshError } = await admin
      .from('credit_balances')
      .select('balance')
      .eq('user_id', userId)
      .single()
    if (freshError) throw new Error(`Could not read initialized credit balance: ${freshError.message}`)
    data = fresh
  }

  const balance = Number(data?.balance ?? 0)

  if (balance >= estimatedCredits) {
    return { ok: true, balance }
  }

  return { ok: false, balance, response: await insufficientCreditsResponse(userId, balance, estimatedCredits) }
}

/** Respond with the balance and required amount from the failed credit check or debit. */
export async function insufficientCreditsResponse(userId: string, balance: number, needed: number): Promise<Response> {
  // Check if this is an unclaimed agent account
  const { data: profile } = await getSupabaseAdmin()
    .from('user_profiles')
    .select('is_agent')
    .eq('id', userId)
    .single()

  const isAgent = profile?.is_agent === true

  return new Response(
    JSON.stringify(isAgent ? {
      error: 'insufficient_credits',
      balance,
      needed,
      action: 'claim',
      message: 'Credits exhausted. Let a human claim and top up your account.',
      claim_command: 'npx makaron-cli claim',
    } : {
      error: 'insufficient_credits',
      balance,
      needed,
      action: 'topup',
      message: 'Insufficient credits.',
      upgradeUrl: 'https://www.makaron.app/dashboard',
    }),
    { status: 402, headers: { 'Content-Type': 'application/json' } },
  )
}

/** PostgREST could not match the RPC with p_run_id/p_project_id: migration 20260919000000 not applied. */
function isMissingRpcSignatureError(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202'
    || /could not find the function/i.test(error.message ?? '')
}

function isMissingAttributionColumnError(error: { code?: string; message?: string }): boolean {
  return error.code === '42703'
    || (/column/i.test(error.message ?? '') && /(run_id|project_id)/.test(error.message ?? ''))
}

let _attributionWarned = false
function warnAttributionMigrationMissing() {
  if (_attributionWarned) return
  _attributionWarned = true
  console.warn('[billing] usage_logs run attribution unavailable — apply supabase/migrations/20260919000000_usage_logs_run_attribution.sql. Charges still recorded without run_id.')
}

/**
 * Atomic deduct + log via single RPC (one transaction — no lost logs, no double-charge).
 */
async function deductAndLog(
  userId: string, credits: number,
  toolName: string, model?: string | null,
  inputTokens?: number | null, outputTokens?: number | null,
  durationMs?: number | null, apiKeyId?: string | null,
  cacheReadTokens?: number | null, cacheWriteTokens?: number | null,
  explicitAttribution?: BillingAttribution | null,
): Promise<number> {
  const admin = getSupabaseAdmin()
  const attribution = resolveBillingAttribution(explicitAttribution)
  const resolvedApiKeyId = apiKeyId || attribution.apiKeyId || null
  const params = {
    p_user_id: userId,
    p_amount: credits,
    p_tool_name: toolName,
    p_model_used: model || null,
    p_input_tokens: inputTokens || null,
    p_output_tokens: outputTokens || null,
    p_duration_ms: durationMs || null,
    p_source: attribution.source ?? (resolvedApiKeyId ? 'mcp' : 'app'),
    p_api_key_id: resolvedApiKeyId,
    p_cache_read_tokens: cacheReadTokens ?? null,
    p_cache_write_tokens: cacheWriteTokens ?? null,
  }
  let { data, error } = await admin.rpc('deduct_and_log', {
    ...params,
    p_run_id: attribution.runId ?? null,
    p_project_id: attribution.projectId ?? null,
  })
  if (error && isMissingRpcSignatureError(error)) {
    // The run-attribution migration has not been applied yet. Never lose a
    // charge over telemetry: retry with the previous signature.
    warnAttributionMigrationMissing()
    ;({ data, error } = await admin.rpc('deduct_and_log', params))
  }
  if (!error) return data ?? 0

  if (error.code === 'P0001' || error.message?.includes('insufficient_credits')) {
    const match = error.message?.match(/balance=(\d+), required=(\d+)/)
    throw new InsufficientCreditsError(
      Number(match?.[1] ?? 0),
      Number(match?.[2] ?? credits),
    )
  }

  throw new Error(`Credit deduction failed: ${error.message}`)
}

/**
 * Deduct credits after a successful tool call (per-action pricing from credit_pricing table).
 */
export async function deductCredits(
  userId: string,
  apiKeyId: string | null,
  mcpToolName: string,
  model?: string,
  durationMs?: number,
  attribution?: BillingAttribution,
): Promise<{ charged: number; remaining: number }> {
  if (!(await isBillingEnabled())) return { charged: 0, remaining: 0 }
  const toolName = resolveToolName(mcpToolName, model)
  const price = await getToolPrice(toolName)
  if (!price) throw new PricingUnavailableError(`Tool pricing is not configured: ${toolName}`)
  if (price.isFree) return { charged: 0, remaining: 0 }

  const remaining = await deductAndLog(userId, price.credits, toolName, model, null, null, durationMs, apiKeyId, null, null, attribution)
  return { charged: price.credits, remaining }
}

/** Record each native search: API searches are charged; subscription searches are zero-credit usage. */
export async function deductWebSearchCalls(
  userId: string,
  calls: number,
  model?: string,
  provider = 'openrouter',
): Promise<void> {
  const safeCalls = Number.isFinite(calls) ? Math.min(5, Math.max(0, Math.floor(calls))) : 0
  for (let index = 0; index < safeCalls; index += 1) {
    if (provider === 'codex-subscription' || provider === 'grok-subscription') {
      await recordSubscriptionUsage(userId, provider, 'web_search', model || 'unknown')
    } else {
      await deductCredits(userId, null, 'web_search', model)
    }
  }
}

/**
 * Deduct credits based on actual token usage for routed model calls.
 * Computes credit cost from token_rates table, then deducts atomically.
 */
export async function deductByTokens(
  userId: string,
  toolName: string,
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  durationMs?: number,
  apiKeyId?: string | null,
  /** Optional cache-aware breakdown. Omit for providers without cache reporting. */
  cacheBreakdown?: {
    cacheRead: number;
    cacheWrite: number;
    /** False means cacheWrite is only the reported lower bound. */
    cacheWriteTelemetryComplete?: boolean;
  },
  /** Provider-reported actual cost. Prefer this for routed providers whose upstream price can vary. */
  providerCostUsd?: number,
  attribution?: BillingAttribution,
): Promise<{ charged: number; remaining: number }> {
  if (!(await isBillingEnabled())) return { charged: 0, remaining: 0 }
  const rate = await getTokenRate(modelId)
  if (!rate) {
    throw new PricingUnavailableError(`Token pricing is not configured: ${modelId}`)
  }

  const credits = providerCostUsd != null
    ? providerCostToCredits(providerCostUsd, rate.markup)
    : cacheBreakdown
    ? tokensToCreditsBreakdown(rate, {
        noCacheInput: inputTokens,
        cacheRead: cacheBreakdown.cacheRead,
        cacheWrite: cacheBreakdown.cacheWrite,
        output: outputTokens,
      })
    : tokensToCredits(rate, inputTokens, outputTokens)
  if (credits <= 0) return { charged: 0, remaining: 0 }

  const remaining = await deductAndLog(
    userId, credits, toolName,
    modelId,
    inputTokens, outputTokens, durationMs,
    apiKeyId,
    cacheBreakdown?.cacheRead ?? null,
    cacheBreakdown?.cacheWriteTelemetryComplete === false
      ? null
      : cacheBreakdown?.cacheWrite ?? null,
    attribution,
  )
  return { charged: credits, remaining }
}

/**
 * Deduct a fixed number of credits (for dynamic pricing like per-second video billing).
 */
export async function deductFixedCredits(
  userId: string,
  credits: number,
  toolName: string,
  model?: string,
  durationMs?: number,
  apiKeyId?: string | null,
  attribution?: BillingAttribution,
): Promise<{ charged: number; remaining: number }> {
  if (!(await isBillingEnabled())) return { charged: 0, remaining: 0 }
  if (credits <= 0) return { charged: 0, remaining: 0 }

  const remaining = await deductAndLog(userId, credits, toolName, model, null, null, durationMs, apiKeyId, null, null, attribution)
  return { charged: credits, remaining }
}

/**
 * Reserve a fixed price on the fast path with the same atomic RPC that performs
 * the debit. The legacy balance initialization path only runs after an atomic
 * insufficient-balance result, keeping established users to one database RPC.
 */
export async function reserveFixedCredits(
  userId: string,
  credits: number,
  toolName: string,
  model?: string,
  durationMs?: number,
  apiKeyId?: string | null,
  attribution?: BillingAttribution,
): Promise<{ charged: number; remaining: number }> {
  try {
    return await deductFixedCredits(userId, credits, toolName, model, durationMs, apiKeyId, attribution)
  } catch (error) {
    if (!isInsufficientCreditsError(error)) throw error

    // Old accounts may predate credit_balances. requireCredits initializes that
    // row (and welcome credits) when absent. Existing insufficient accounts stay
    // on the normal 402 path and are never charged a second time.
    const creditCheck = await requireCredits(userId, credits)
    if (!creditCheck.ok) {
      throw new InsufficientCreditsError(creditCheck.balance, credits)
    }
    return deductFixedCredits(userId, credits, toolName, model, durationMs, apiKeyId, attribution)
  }
}

/**
 * Get user's current credit balance.
 */
export async function getBalance(userId: string): Promise<{ balance: number; lifetimePurchased: number; lifetimeUsed: number }> {
  await expireAppleTrialCredits(userId)
  const admin = getSupabaseAdmin()
  const { data } = await admin
    .from('credit_balances')
    .select('balance, lifetime_purchased, lifetime_used')
    .eq('user_id', userId)
    .single()
  return {
    balance: data?.balance ?? 0,
    lifetimePurchased: data?.lifetime_purchased ?? 0,
    lifetimeUsed: data?.lifetime_used ?? 0,
  }
}

export async function grantCreditsAndRecordPurchase(params: {
  userId: string
  credits: number
  amountUsd: number
  stripeSessionId: string
  stripeInvoiceId?: string | null
  source: string
}): Promise<{ granted: boolean; balance: number }> {
  const admin = getSupabaseAdmin()
  const { data, error } = await admin.rpc('grant_credits_and_record_purchase', {
    p_user_id: params.userId,
    p_credits: params.credits,
    p_amount_usd: params.amountUsd,
    p_stripe_session_id: params.stripeSessionId,
    p_stripe_invoice_id: params.stripeInvoiceId ?? null,
    p_source: params.source,
  })

  if (error) {
    console.error('[billing] grant_credits_and_record_purchase failed:', error)
    throw error
  }

  return {
    granted: data?.granted === true,
    balance: Number(data?.balance ?? 0),
  }
}

export async function refundCredits(
  userId: string,
  credits: number,
  toolName: string,
  explicitAttribution?: BillingAttribution,
): Promise<number> {
  if (credits <= 0) return 0
  const admin = getSupabaseAdmin()
  const attribution = resolveBillingAttribution(explicitAttribution)
  const params = {
    p_user_id: userId,
    p_amount: credits,
    p_tool_name: toolName,
    p_source: attribution.source ?? (attribution.apiKeyId ? 'mcp' : 'app'),
  }
  let { data, error } = await admin.rpc('refund_credits_and_log', {
    ...params,
    p_run_id: attribution.runId ?? null,
    p_project_id: attribution.projectId ?? null,
  })
  if (error && isMissingRpcSignatureError(error)) {
    warnAttributionMigrationMissing()
    ;({ data, error } = await admin.rpc('refund_credits_and_log', params))
  }

  if (error) {
    throw new Error(`Credit refund failed: ${error.message}`)
  }

  return Number(data ?? 0)
}
