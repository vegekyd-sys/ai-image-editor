import { isRedberry } from '@/lib/redberry-contract'
import { kling45TaskPattern } from '@/lib/kling45-contract'
import { resolveRequestedVideoGeneration, resolveVideoGenerationRoute, validateVideoModelRequest, validateVideoResolutionRequest } from '@/lib/video-model-capabilities'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticateRequest } from '@/lib/api-auth'
import { quoteVideo } from '@/lib/billing/media-pricing'

export async function POST(req: Request) {
  const auth = await authenticateRequest(req)
  if ('error' in auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const parsed = z.object({
    imageWorkflow: z.enum(['reference-to-video', 'image-to-video']).optional(),
    draftTaskId: z.string().regex(kling45TaskPattern).optional(),
    model: z.string(), resolution: z.enum(['auto','360p','480p','720p','768p','1080p','2k','4k','4k-hdr']),
    videoUrls: z.array(z.string().url().max(8192).startsWith('https://')).min(1).max(10).optional(),
    imageUrls: z.array(z.string().url()).max(9).optional(),
    contentFilter: z.boolean().optional(),
    durationSec: z.number().positive().max(120), imageCount: z.number().int().nonnegative().max(100),
    operation: z.enum(['generate', 'edit', 'extend']).optional(),
    referenceVideoDurationSec: z.number().finite().nonnegative().max(45).optional(),
  }).strict().safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'invalid_quote' }, { status: 400 })
  const data = parsed.data
  const selection = resolveRequestedVideoGeneration({ model: data.model, duration: data.durationSec, operation: data.operation })
  if (selection.model === undefined) return NextResponse.json({ error: selection.error }, { status: 400 })
  const model = selection.model
  if (data.videoUrls) {
    if (model !== 'magi-2.5') return NextResponse.json({ error: 'invalid_quote' }, { status: 400 })
    const { measureMagi25Videos } = await import('@/lib/magi25-preflight')
    const measured = await measureMagi25Videos(data.videoUrls)
    if (measured.length !== data.videoUrls.length) return NextResponse.json({ error: 'invalid_reference' }, { status: 400 })
    data.referenceVideoDurationSec = measured.reduce((sum, meta) => sum + meta.durationSec!, 0)
  }
  if ((model === 'magi-2.5' || model === 'seedance-2.6-flash') && data.contentFilter === false)
    return NextResponse.json({ error: 'invalid_quote' }, { status: 400 })
  if (model === 'kling-4.5' && data.imageUrls && data.imageCount !== data.imageUrls.length)
    return NextResponse.json({ error: 'invalid_quote' }, { status: 400 })
  const route = resolveVideoGenerationRoute({ model, resolution: data.resolution, imageWorkflow: data.imageWorkflow, draftTaskId: data.draftTaskId })
  if (data.draftTaskId && (data.imageWorkflow || model !== 'kling-4.5' || route.resolution !== '1080p' || data.imageCount || data.imageUrls?.length))
    return NextResponse.json({ error: 'invalid_quote' }, { status: 400 })
  const error = model === 'magi-2.5' || isRedberry(model) || data.model === 'auto' || (model === 'seedance-2.6' || model === 'seedance-2.6-flash') || model === 'muse-video-2' || model === 'kling-4.5' ? validateVideoModelRequest({
    model, resolution: data.resolution, outputDuration: data.durationSec, operation: data.operation,
    imageWorkflow: data.imageWorkflow, imageReferenceCount: data.imageCount, hasVideoReference: (data.referenceVideoDurationSec ?? 0) > 0,
    referenceVideoDuration: data.referenceVideoDurationSec,
  }) : model === 'happywan' ? validateVideoResolutionRequest({ model, resolution: data.resolution }) : null
  if (error) return NextResponse.json({ error }, { status: 400 })
  try {
    const dimensions = parsed.data.model === 'fal-h3-max' && parsed.data.imageUrls
      ? await (await import('@/lib/provider-image-preflight')).measureProviderImages(parsed.data.imageUrls, 'fal-h3-max') : undefined
    const quote = await quoteVideo({ ...data, model, resolution: route.resolution, ...(dimensions ? { imageCount: dimensions.length, referenceImagePixels: dimensions.reduce((sum, image) => sum + image.width * image.height, 0) } : {}) })
    return NextResponse.json({ model, resolution: route.resolution, credits: quote.credits, priceVersion: quote.priceVersion }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'pricing_unavailable' }, { status: 503 })
  }
}
