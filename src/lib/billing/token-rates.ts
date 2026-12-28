import { withNanoPreviewRates } from './nano-banana-rates'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { PricingUnavailableError } from './media-pricing'
import { isTransientStorageError } from '@/lib/idempotent-storage-retry'
import { isGpt63AstraBillingId } from './gpt63-astra-rate'

export interface TokenRate {
  model_id: string
  display_name: string
  input_per_1m: number   // $/1M input tokens (no-cache)
  output_per_1m: number  // $/1M output tokens
  /** $/1M cache-read tokens. NULL → fallback to input_per_1m. */
  cache_read_per_1m?: number | null
  /** $/1M cache-write tokens. NULL → fallback to input_per_1m. */
  cache_write_per_1m?: number | null
  markup: number         // e.g. 2.0
  is_active: boolean
  updated_at?: string
}

export interface TokenBreakdown {
  noCacheInput: number
  cacheRead: number
  cacheWrite: number
  output: number
}

// 1 credit = $0.01
const CREDIT_VALUE = 0.01

// Authoritative DB prices; no implicit per-model or generic fallback.

export class TokenPricingReadError extends PricingUnavailableError {
  readonly code: string
  constructor(error: unknown, readonly attempts: number) {
    super('Token pricing unavailable. Please retry.')
    // Keep a diagnostic code, never raw database details or connection URLs.
    const code = (error as { code?: unknown } | null)?.code
    this.code = typeof code === 'string' && /^[A-Z0-9_]{1,32}$/i.test(code) ? code : 'TOKEN_PRICING_READ_FAILED'
  }
}

export async function getAllTokenRates(): Promise<TokenRate[]> {
  const admin = getSupabaseAdmin()
  for (let attempt = 0; ; attempt++) {
    let failure: unknown
    try {
      const preview = process.env.VERCEL_ENV === 'preview' && process.env.NANO_FLASH_PREVIEW_PRICING === '1'
      const query = admin.from('token_rates').select('*')
      const { data, error } = await (preview ? query : query.eq('is_active', true)).order('model_id')
      if (!error && data) return preview ? withNanoPreviewRates(data) : data as TokenRate[]
      failure = error
    } catch (error) {
      failure = error
    }
    const code = (failure as { code?: string } | null)?.code
    const transient = ['57014', '40001', '40P01', '55P03'].includes(code ?? '')
      || (!['42501', '42P01', '42703', 'PGRST301'].includes(code ?? '') && isTransientStorageError(failure))
    if (attempt || !transient) throw new TokenPricingReadError(failure, attempt + 1)
    // Only the read is retried. Never retry a debit or use a stale/guessed price.
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

// Exact IDs for metered media. Legacy text families may match a version prefix.
export async function getTokenRate(modelId: string): Promise<TokenRate | null> {
  const all = await getAllTokenRates()
  // Exact match
  const exact = all.find(r => r.model_id === modelId)
  if (exact) return exact
  if (/^(?:google\/)?gemini-(?:3\.1-flash|3-pro)-image(?:-preview)?(?::text)?$/.test(modelId)) return null
  if (isGpt63AstraBillingId(modelId)) return null
  if (modelId === 'deepseek/deepseek-flash' || modelId === 'x-ai/grok-4.7') return null
  if (/^(?:google\/)?gemini-nano-banana-(?:2\.1|3)(?::text)?$/.test(modelId)) return null
  // New image variants require their own active row, never the legacy Image 2 prefix.
  if (/^(?:openai\/)?gpt-image-2\.[56](?:-|$)/.test(modelId)) return null
  if (modelId === 'seedream-5.5' || modelId === 'seedream-5.5-layerize') return null
  if (modelId === 'mj-v8.2' || modelId === 'kling-image-4.0' || modelId === 'flux-3.1-image') return null
  // Strip inference profile prefix (e.g. "us.anthropic.xxx" or "global.anthropic.xxx" -> "anthropic.xxx") and retry
  const stripped = modelId.replace(/^(us|eu|ap|global)\./i, '')
  if (stripped !== modelId) {
    const strippedMatch = all.find(r => r.model_id === stripped)
    if (strippedMatch) return strippedMatch
  }
  // Prefix match: find rates where modelId starts with rate.model_id or vice versa
  const prefix = all.find(r => modelId.startsWith(r.model_id) || r.model_id.startsWith(modelId))
  return prefix ?? null
}

/** Invalidate cache (called after admin updates rates) */
export function invalidateTokenRateCache() {
  // Kept for callers; rates are read fresh across all server instances.
}

/**
 * Convert token usage (with cache breakdown) to credits.
 * Formula applies different rates to no-cache / cache-read / cache-write slices, then markup.
 * cache_read_per_1m / cache_write_per_1m = NULL → fallback to input_per_1m (no regression).
 */
export function tokensToCreditsBreakdown(
  rate: TokenRate,
  t: TokenBreakdown,
): number {
  const cacheReadRate = rate.cache_read_per_1m ?? rate.input_per_1m
  const cacheWriteRate = rate.cache_write_per_1m ?? rate.input_per_1m
  const cost =
    (t.noCacheInput / 1_000_000) * rate.input_per_1m +
    (t.cacheRead / 1_000_000) * cacheReadRate +
    (t.cacheWrite / 1_000_000) * cacheWriteRate +
    (t.output / 1_000_000) * rate.output_per_1m
  const credits = Math.ceil(cost * rate.markup / CREDIT_VALUE)
  const total = t.noCacheInput + t.cacheRead + t.cacheWrite + t.output
  if (credits === 0 && total > 0) return 1
  return credits
}

/**
 * Legacy 2-arg signature kept as shim. Internally routes to tokensToCreditsBreakdown.
 */
export function tokensToCredits(
  rate: TokenRate,
  inputTokens: number,
  outputTokens: number,
): number {
  return tokensToCreditsBreakdown(rate, {
    noCacheInput: inputTokens,
    cacheRead: 0,
    cacheWrite: 0,
    output: outputTokens,
  })
}

export function providerCostToCredits(providerCostUsd: number, markup: number): number {
  if (!Number.isFinite(providerCostUsd) || providerCostUsd <= 0) return 0
  const raw = providerCostUsd * markup / CREDIT_VALUE
  // Avoid an extra credit when a fixed tariff lands just above an integer in binary floating point.
  return Math.ceil(raw - Number.EPSILON * Math.max(1, Math.abs(raw)))
}
