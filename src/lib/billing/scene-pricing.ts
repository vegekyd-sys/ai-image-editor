import { z } from 'zod'
import { getTokenRate, providerCostToCredits } from './token-rates'
import { deepSeekFlashProviderCost } from './deepseek-flash-rate'
import { PricingUnavailableError } from './media-pricing'

// The same catalog powers quotes and settlement. Storage is included.
export const sceneRates = { version: 'scene-v1', image: 2, video_per_minute: 20, markup: 2 } as const
const modelId = z.string().regex(/^[a-zA-Z0-9._:@/-]{1,120}$/)
const tokens = z.int().min(0).max(100_000_000)
const call = z.strictObject({
  step: z.enum(['plan', 'embedding', 'ranking', 'agent']),
  model: modelId,
  input: tokens.optional(),
  output: tokens.optional(),
  cached: tokens.optional(),
  records: tokens.optional(),
  via: z.enum(['api', 'subscription']).default('api'),
  usd: z.number().min(0).max(100).optional(),
  at: z.iso.datetime().optional(),
})
export const sceneEvent = z.strictObject({
  run_id: z.uuid(),
  project_id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).nullable(),
  key_id: z.uuid().optional(),
  operation: z.enum(['upload', 'search', 'agent']),
  upload: z.strictObject({
    media: z.enum(['image', 'video']),
    // Only the authenticated Scene service can attest the route. Legacy events are paid.
    via: z.enum(['api', 'subscription', 'mixed']).optional(),
    api_duration_ms: z.int().positive().max(604_800_000).optional(),
    duration_ms: z.int().positive().max(604_800_000).optional(),
    models: z.array(modelId).min(1).max(12),
    version: z.literal(sceneRates.version),
  }).optional(),
  calls: z.array(call).max(256).optional(),
})
export type SceneEvent = z.infer<typeof sceneEvent>

export async function priceSceneEvent(event: SceneEvent, lookup = getTokenRate) {
  if (event.operation === 'upload') {
    const u = event.upload
    if (!u || event.calls || (u.media === 'video' && !u.duration_ms)) {
      throw new PricingUnavailableError('Incomplete upload measurement')
    }
    if (u.via === 'mixed'
      ? u.media !== 'video' || !u.api_duration_ms || u.api_duration_ms >= u.duration_ms!
      : u.api_duration_ms != null) {
      throw new PricingUnavailableError('Invalid upload route measurement')
    }
    const rate = u.via === 'subscription' ? 0
      : u.media === 'image' ? sceneRates.image : sceneRates.video_per_minute
    return {
      units: rate * (u.media === 'image' ? 60_000 : u.api_duration_ms ?? u.duration_ms!),
      models: [...new Set(u.models)].join(', '),
      details: { ...u, rate },
    }
  }
  if (event.upload || !event.calls) throw new PricingUnavailableError('Incomplete model usage')
  const hasAgent = event.calls.some(c => c.step === 'agent')
  if (event.operation === 'search' && hasAgent) throw new PricingUnavailableError('Unexpected agent usage')
  const flash = hasAgent ? await lookup('deepseek/deepseek-flash') : null
  const calls = event.calls.map(c => {
    if (c.step === 'agent') {
      if (c.model !== 'deepseek-flash' || !flash?.is_active || c.input == null ||
          c.output == null || (c.cached ?? 0) > c.input || !c.at || c.via !== 'api') {
        throw new PricingUnavailableError('Missing Agent model rate or usage')
      }
      const usd = deepSeekFlashProviderCost(flash, {
        noCacheInput: c.input - (c.cached ?? 0), cacheRead: c.cached ?? 0,
        cacheWrite: 0, output: c.output,
      }, new Date(c.at))
      return { ...c, usd }
    }
    // Google usage is priced next to the Scene provider, including thinking tokens.
    if (c.usd == null || (c.via === 'subscription' && c.usd !== 0)) {
      throw new PricingUnavailableError('Missing Search model rate or usage')
    }
    return { ...c, usd: c.usd }
  })
  // Round once per user action, not per LLM call or per Agent sub-search.
  const usd = calls.reduce((total, c) => total + Math.round(c.usd * 1e12), 0) / 1e12
  if (!Number.isFinite(usd) || usd < 0 || usd > 1000) throw new PricingUnavailableError('Invalid Scene total')
  return {
    units: providerCostToCredits(usd, sceneRates.markup) * 60_000,
    models: [...new Set(calls.map(c => c.model))].join(', ') || 'cache',
    details: { calls, usd, markup: sceneRates.markup, version: sceneRates.version },
  }
}
