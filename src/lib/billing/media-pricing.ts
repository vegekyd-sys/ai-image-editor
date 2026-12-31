import { REDBERRY, REDBERRY_TURBO, isRedberry } from '@/lib/redberry-contract'
import { kling45PriceModel } from '@/lib/kling45-contract'
import { HAPPYWAN_MODEL, HAPPYWAN_RATES } from '@/lib/happywan-contract'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { SEEDANCE_MATURE_MULTIPLIER, seedance26BillableSeconds, getVideoModelCapability, normalizeVideoModelId, resolveVideoGenerationRoute, type VideoGenerationOperation, type VideoResolutionInput } from '@/lib/video-model-capabilities'

export interface MediaPrice {
  id: string
  kind: 'video' | 'audio'
  model_id: string
  resolution: string
  operation: string
  output_usd_per_second: number
  video_reference_usd_per_second?: number | null
  input_usd_per_second: number
  input_usd_per_image: number
  free_image_references: number
  input_usd_per_1k_tokens?: number
  free_input_tokens?: number
  input_tokens_per_image_pixel?: number
  input_tokens_per_video_second?: number
  input_tokens_per_audio_second?: number
  markup: number
  unfiltered_multiplier: number
  is_active: boolean
  updated_at: string
}

export interface MediaQuote {
  priceId: string
  priceVersion: string
  supplierCostUsd: number
  credits: number
  durationSec: number
  imageCount: number
  referenceVideoDurationSec: number
  markup: number
  referenceTokens?: number
  billableReferenceTokens?: number
  multiplier: number
  /** Separately refundable post-processing part of an Eco quote. */
  upscaleCredits?: number
  baseCredits?: number
  /** Explanation of the same quantities/rates used above rounding, never a second tariff. */
  billingBasis?: Array<{
    priceId: string
    outputQuantity: number
    outputUnitUsd: number
    inputVideoSeconds: number
    inputVideoUnitUsd: number
    usesVideoReferenceTariff: boolean
    inputImages: number
    inputImageUnitUsd: number
    inputTokens: number
    inputTokenUnitUsd: number
    multiplier: number
    markup: number
  }>
}

export interface VideoQuoteInput {
  imageWorkflow?: 'reference-to-video' | 'image-to-video'
  draftTaskId?: string
  model?: string | null
  resolution?: VideoResolutionInput
  operation?: VideoGenerationOperation
  durationSec: number
  imageCount?: number
  referenceVideoDurationSec?: number
  referenceImagePixels?: number
  referenceAudioDurationSec?: number
  contentFilter?: boolean
  outputFps?: number
}

export class PricingUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PricingUnavailableError'
  }
}

/** No cross-request cache: Admin edits affect the next quote on every instance.
 * A missing migration, disabled row or failed read never falls back to a guessed price.
 */
export async function getMediaPrices(): Promise<MediaPrice[]> {
  const { data, error } = await getSupabaseAdmin().from('media_pricing').select('*').order('id')
  if (error || !data?.length) throw new PricingUnavailableError('Media pricing unavailable. Please retry after pricing is configured.')
  const prices = data as MediaPrice[]
  if (process.env.VERCEL_ENV === 'preview' && process.env.REDBERRY_PREVIEW_PRICING === '1') {
    for (const model_id of [REDBERRY, REDBERRY_TURBO]) {
      const cap = getVideoModelCapability(model_id)
      for (const resolution of cap.supportedResolutions!) {
        const id = `video:${model_id}:${resolution}:generate`
        if (!prices.some(row => row.id === id)) prices.push({
          id, kind: 'video', model_id, resolution, operation: 'generate',
          output_usd_per_second: cap.estimatedCostPerSecondUsdByResolution![resolution]!,
          input_usd_per_second: cap.estimatedInputCostUsdPerVideoSecondByResolution![resolution]!,
          input_usd_per_image: 0, free_image_references: 7, markup: 2, unfiltered_multiplier: 1,
          is_active: true, updated_at: 'redberry-mio-preview-v1',
        })
      }
    }
  }
  if (process.env.VERCEL_ENV === 'preview' && process.env.HAPPYWAN_PREVIEW_PRICING === '1') {
    for (const [resolution, rate] of Object.entries(HAPPYWAN_RATES)) {
      for (const operation of ['generate', 'edit', 'extend']) {
        const id = `video:${HAPPYWAN_MODEL}:${resolution}:${operation}`
        if (!prices.some(row => row.id === id)) prices.push({
          id, kind: 'video', model_id: HAPPYWAN_MODEL, resolution, operation,
          output_usd_per_second: rate, input_usd_per_second: rate, input_usd_per_image: 0,
          free_image_references: 50, markup: 2, unfiltered_multiplier: 1,
          is_active: true, updated_at: 'happywan-modelstudio-preview-v1',
        })
      }
    }
  }
  if (process.env.VERCEL_ENV === 'preview' && process.env.SEEDANCE26_PREVIEW_PRICING === '1') {
    for (const model_id of ['seedance-2.6', 'seedance-2.6-flash']) {
      const cap = getVideoModelCapability(model_id)
      for (const resolution of cap.supportedResolutions!) {
        for (const operation of ['generate', 'edit', 'extend']) {
          const id = `video:${model_id}:${resolution}:${operation}`
          const row = prices.find(price => price.id === id)
          const standard = model_id === 'seedance-2.6'
          const rates = {
            output_usd_per_second: cap.estimatedCostPerSecondUsdByResolution![resolution]!,
            video_reference_usd_per_second: cap.estimatedInputCostUsdPerVideoSecondByResolution![resolution]!,
            unfiltered_multiplier: standard ? SEEDANCE_MATURE_MULTIPLIER : 1,
            updated_at: standard ? 'seedance26-standard-preview-v3' : 'seedance26-evolink-preview-v1',
          }
          if (!row) prices.push({
            id, kind: 'video', model_id, resolution, operation, ...rates,
            input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: cap.maxImageReferences!,
            markup: 2, is_active: true,
          })
          // Preview shares the production database. Overlay only the pre-migration Standard rates.
          else if (standard && row.is_active && row.unfiltered_multiplier === 1 &&
            ((resolution === '720p' && row.output_usd_per_second === .313 && row.video_reference_usd_per_second === .191) ||
             (resolution === '1080p' && row.output_usd_per_second === .781 && row.video_reference_usd_per_second === .475) ||
             (resolution === '4k' && row.output_usd_per_second === 1.25 && row.video_reference_usd_per_second === .766))) {
            Object.assign(row, rates)
          }
        }
      }
    }
  }
  return prices
}

function nonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) throw new PricingUnavailableError(`Invalid pricing quantity: ${name}`)
  return value
}

export function calculateMediaQuote(price: MediaPrice, input: Omit<VideoQuoteInput, 'model' | 'resolution' | 'operation'>): MediaQuote {
  if (!price.is_active) throw new PricingUnavailableError(`Pricing disabled: ${price.id}`)
  const durationSec = nonNegative(input.durationSec, 'duration')
  if (durationSec <= 0) throw new PricingUnavailableError('A known positive duration is required before submission.')
  const imageCount = nonNegative(input.imageCount ?? 0, 'images')
  if (!Number.isInteger(imageCount)) throw new PricingUnavailableError('Image count must be an integer.')
  const referenceVideoDurationSec = nonNegative(input.referenceVideoDurationSec ?? 0, 'reference duration')
  for (const field of ['output_usd_per_second', 'input_usd_per_second', 'input_usd_per_image', 'free_image_references', 'markup', 'unfiltered_multiplier'] as const) {
    nonNegative(price[field], field)
  }
  if (price.output_usd_per_second <= 0 || price.markup <= 0 || price.unfiltered_multiplier < 1) {
    throw new PricingUnavailableError(`Invalid media price: ${price.id}`)
  }
  const referenceImagePixels = nonNegative(input.referenceImagePixels ?? 0, 'reference image pixels')
  const referenceAudioDurationSec = nonNegative(input.referenceAudioDurationSec ?? 0, 'reference audio duration')
  for (const field of ['input_usd_per_1k_tokens', 'free_input_tokens', 'input_tokens_per_image_pixel', 'input_tokens_per_video_second', 'input_tokens_per_audio_second'] as const) nonNegative(price[field] ?? 0, field)
  const referenceTokens = referenceImagePixels * (price.input_tokens_per_image_pixel ?? 0)
    + referenceVideoDurationSec * (price.input_tokens_per_video_second ?? 0)
    + referenceAudioDurationSec * (price.input_tokens_per_audio_second ?? 0)
  const billableReferenceTokens = Math.max(0, referenceTokens - (price.free_input_tokens ?? 0))
  const standard26 = price.model_id === 'seedance-2.6'
  if (standard26 && price.unfiltered_multiplier !== SEEDANCE_MATURE_MULTIPLIER)
    throw new PricingUnavailableError('Seedance 2.6 Standard needs the current EvoLink tariff.')
  const multiplier = input.contentFilter === false ? price.unfiltered_multiplier : 1
  if (price.video_reference_usd_per_second != null) {
    nonNegative(price.video_reference_usd_per_second, 'video reference rate')
    if (price.video_reference_usd_per_second === 0) throw new PricingUnavailableError('Video reference rate must be positive.')
  }
  const seed26 = standard26 || price.model_id === 'seedance-2.6-flash'
  if (seed26 && (referenceVideoDurationSec > 30 || durationSec < 4 || durationSec > 30 ||
      (price.operation !== 'edit' && !Number.isInteger(durationSec)) ||
      (price.operation !== 'generate' && !referenceVideoDurationSec) ||
      (price.operation === 'edit' && referenceVideoDurationSec < durationSec) ||
      (referenceVideoDurationSec > 0 && referenceVideoDurationSec < 2) ||
      (referenceVideoDurationSec > 0 && !price.video_reference_usd_per_second)))
    throw new PricingUnavailableError('Invalid Seedance 2.6 duration or missing reference tariff.')
  if (price.model_id === 'magi-2.5' && (price.operation !== 'generate' || price.resolution !== '1080p'
    || !Number.isInteger(durationSec) || durationSec < 4 || durationSec > 30 || imageCount > 50
    || referenceVideoDurationSec > 30 || (referenceVideoDurationSec > 0 && referenceVideoDurationSec < 2)
    || price.input_usd_per_second <= 0 || price.video_reference_usd_per_second != null || price.input_usd_per_image !== 0))
    throw new PricingUnavailableError('Invalid MAGI-2.5 usage or missing separate video input rate.')
  if (price.model_id === 'seedance-2.5-flash' && referenceVideoDurationSec > 0 && price.video_reference_usd_per_second == null) throw new PricingUnavailableError('Flash reference-video tariff is not configured.')
  if (price.model_id === 'seedance-2.5' && ['1080p', '4k'].includes(price.resolution) && referenceVideoDurationSec > 0 && price.video_reference_usd_per_second == null) throw new PricingUnavailableError('Seedance native high-resolution reference tariff is not configured.')
  const hasVideoReferenceTariff = ['seedance-2.6', 'seedance-2.6-flash', 'seedance-2.5', 'seedance-2.5-flash', 'kling-4', 'kling-4-flash'].includes(price.model_id)
    && referenceVideoDurationSec > 0 && price.video_reference_usd_per_second != null
  // Keep the original input duration in the quote for auditing/settlement.
  // Kling4 edit and Seedance Flash round up; Kling4 Flash rounds to nearest.
  const billableSourceSeconds = price.model_id === 'kling-4-flash'
    ? Math.round(referenceVideoDurationSec)
    : price.model_id === 'seedance-2.5-flash' || price.model_id === 'kling-4' && price.operation === 'edit'
      ? Math.ceil(referenceVideoDurationSec) : referenceVideoDurationSec
  const billedInput = standard26 && hasVideoReferenceTariff
    ? seedance26BillableSeconds(durationSec, referenceVideoDurationSec) - durationSec
    : Math.max(billableSourceSeconds, durationSec)
  const supplierCostUsd = hasVideoReferenceTariff && price.model_id === 'seedance-2.5-flash' && price.operation === 'edit'
    ? 2 * billableSourceSeconds * price.video_reference_usd_per_second! * multiplier
    : hasVideoReferenceTariff
    ? (billedInput + durationSec) * price.video_reference_usd_per_second! * multiplier
    : (
    durationSec * price.output_usd_per_second
    + Math.max(0, imageCount - price.free_image_references) * price.input_usd_per_image
    + referenceVideoDurationSec * price.input_usd_per_second
    + billableReferenceTokens * (price.input_usd_per_1k_tokens ?? 0) / 1000
  ) * multiplier
  const credits = Math.ceil(supplierCostUsd * 100 * price.markup - 1e-9)
  if (!Number.isSafeInteger(credits) || credits <= 0 || credits > 2_147_483_647) {
    throw new PricingUnavailableError('Media quote is outside the supported credit range.')
  }
  return {
    priceId: price.id, priceVersion: price.updated_at, supplierCostUsd,
    credits,
    referenceTokens, billableReferenceTokens,
    durationSec, imageCount, referenceVideoDurationSec, markup: price.markup, multiplier,
    billingBasis: [{
      priceId: price.id,
      outputQuantity: hasVideoReferenceTariff && price.model_id === 'seedance-2.5-flash' && price.operation === 'edit' ? billableSourceSeconds : durationSec,
      outputUnitUsd: hasVideoReferenceTariff ? price.video_reference_usd_per_second! : price.output_usd_per_second,
      inputVideoSeconds: hasVideoReferenceTariff
        ? price.model_id === 'seedance-2.5-flash' && price.operation === 'edit' ? billableSourceSeconds : billedInput
        : referenceVideoDurationSec,
      inputVideoUnitUsd: hasVideoReferenceTariff ? price.video_reference_usd_per_second! : price.input_usd_per_second,
      usesVideoReferenceTariff: hasVideoReferenceTariff,
      inputImages: hasVideoReferenceTariff ? 0 : Math.max(0, imageCount - price.free_image_references),
      inputImageUnitUsd: hasVideoReferenceTariff ? 0 : price.input_usd_per_image,
      inputTokens: hasVideoReferenceTariff ? 0 : billableReferenceTokens,
      inputTokenUnitUsd: hasVideoReferenceTariff ? 0 : (price.input_usd_per_1k_tokens ?? 0) / 1000,
      multiplier, markup: price.markup,
    }],
  }
}

export function videoPriceId(input: Pick<VideoQuoteInput, 'model' | 'resolution' | 'operation' | 'draftTaskId' | 'imageWorkflow'>): string {
  const route = resolveVideoGenerationRoute(input)
  const model = normalizeVideoModelId(input.model)
  if (input.draftTaskId && (input.imageWorkflow || model !== 'kling-4.5' || route.resolution !== '1080p')) throw new PricingUnavailableError('Invalid draft quote.')
  return `video:${model === 'kling-4.5' ? kling45PriceModel(input.draftTaskId, input.imageWorkflow) : model}:${route.resolution}:${input.operation ?? 'generate'}`
}

export async function quoteVideo(input: VideoQuoteInput, pricingSnapshot?: readonly MediaPrice[]): Promise<MediaQuote> {
  const prices = pricingSnapshot ?? await getMediaPrices()
  if (normalizeVideoModelId(input.model) === 'seedance-2.5-eco') {
    const resolution = resolveVideoGenerationRoute(input).resolution
    const ecoBase = prices.find(p => p.id === getVideoModelCapability(input.model).pricing?.basePriceId)
    if (!ecoBase) throw new PricingUnavailableError('Seedance Eco base pricing is not configured.')
    const [base, upscale] = await Promise.all([
      Promise.resolve(calculateMediaQuote({ ...ecoBase, model_id: 'seedance-2.5' }, input)),
      quoteVideo({ model: 'bytedance-video-upscale', resolution, durationSec: input.durationSec }, prices),
    ])
    return { ...base, priceId: videoPriceId(input), priceVersion: `${base.priceVersion}|${upscale.priceVersion}`,
      supplierCostUsd: base.supplierCostUsd + upscale.supplierCostUsd,
      credits: base.credits + upscale.credits, baseCredits: base.credits, upscaleCredits: upscale.credits,
      billingBasis: [...(base.billingBasis ?? []), ...(upscale.billingBasis ?? [])] }
  }
  const id = videoPriceId(input)
  let price = prices.find(row => row.id === id)
  if (!price) throw new PricingUnavailableError(`Video pricing is not configured: ${id}`)
  // Do not open the new channel against the pre-reference fal tariff.
  if ((id === 'video:kling-4.5:480p:generate' && price.output_usd_per_second === 0.049)
    || (id === 'video:kling-4.5:1080p:generate' && price.output_usd_per_second === 0.197))
    throw new PricingUnavailableError('Kling 4.5 fal reference pricing migration required.')
  if (normalizeVideoModelId(input.model) === 'bytedance-video-upscale') {
    const fps = input.outputFps ?? 30
    if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new PricingUnavailableError('Unsupported enhancement frame rate.')
    // The supplier publishes 30fps and 60fps bands; never assume a discount
    // for 24fps or underquote a source above 30fps.
    return calculateMediaQuote({ ...price, output_usd_per_second: price.output_usd_per_second * (fps > 30 ? 2 : 1) }, input)
  }
  if (price.model_id === 'seedance-2.6-flash' && input.contentFilter === false)
    throw new PricingUnavailableError('Seedance 2.6 Flash does not support Mature Mode.')
  if (price.model_id === 'muse-video-2') {
    const source = input.referenceVideoDurationSec ?? 0
    if (source > 0 && !(price.input_usd_per_second > 0)) throw new PricingUnavailableError('Missing Muse video input rate.')
    // Continuation only sends the last 30s of a longer source to Meta.
    if (input.operation === 'extend') return calculateMediaQuote(price, { ...input, referenceVideoDurationSec: Math.min(30, source) })
  }
  if (isRedberry(price.model_id) && !(price.input_usd_per_second > 0 && price.output_usd_per_second > 0))
    throw new PricingUnavailableError('Missing Redberry input or output rate.')
  if (price.model_id === HAPPYWAN_MODEL) {
    price = { ...price, updated_at: `${price.updated_at}|modelstudio-singapore-standard` }
  }
  const maximum = getVideoModelCapability(input.model).maxImageReferences
  return calculateMediaQuote(price, { ...input, imageCount: maximum == null ? input.imageCount : Math.min(input.imageCount ?? 0, maximum) })
}

export async function quoteSeedAudio(input: { durationSeconds?: number | null; providerCreditsUsed?: number | null }): Promise<MediaQuote> {
  const price = (await getMediaPrices()).find(row => row.id === 'audio:evolink-seed-audio:default:generate')
  if (!price) throw new PricingUnavailableError('Seed Audio pricing is not configured.')
  // EvoLink reports 0.17 provider credits per output second. This is a unit
  // conversion, not a second USD price; the USD/second rate comes only from DB.
  const durationSec = input.providerCreditsUsed != null && input.providerCreditsUsed > 0
    ? input.providerCreditsUsed / 0.17 : input.durationSeconds ?? 0
  return calculateMediaQuote(price, { durationSec })
}

export const SUNO_MUSIC_PRICE_ID = 'audio:suno-v6:default:generate'

/** Suno is billed per generation (2 takes), independent of duration.
 * suno-v6 is a per-generation model (see media-price-units): its row's
 * `output_usd_per_second` holds USD per generation; the quantity is the generation count.
 */
export async function quoteSunoMusic(input: { generations?: number | null } = {}): Promise<MediaQuote> {
  const price = (await getMediaPrices()).find(row => row.id === SUNO_MUSIC_PRICE_ID)
  if (!price) throw new PricingUnavailableError('Suno music pricing is not configured.')
  const generations = Math.max(1, Math.ceil(input.generations ?? 1))
  return calculateMediaQuote(price, { durationSec: generations })
}
