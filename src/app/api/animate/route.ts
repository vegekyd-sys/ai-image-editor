import { z } from 'zod'
import { submitMcpVideo } from '@/lib/billing/mcp-video'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createVideo } from '@/lib/skills/create-video'
import { filterAndRemapImages } from '@/lib/kling'
import {
  deductFixedCredits,
  InsufficientCreditsError,
  isInsufficientCreditsError,
  recordSubscriptionUsage,
  refundCredits,
  requireCredits,
} from '@/lib/billing/credits'
import { getVideoModelRetirementError, getVideoModelCapability, resolveProductVideoModelId, resolveVideoGenerationRoute, resolveVideoOutputDuration, supportsNativeTextToVideo } from '@/lib/video-model-capabilities'
import { native4kQuoteResult, native4kNeedsDisclosure } from '@/lib/billing/seedance25-native4k'
import { isSeedance25Native4k } from '@/lib/video-model-capabilities'
import { quoteVideo } from '@/lib/billing/media-pricing'
import { validateMagi2Prompt } from '@/lib/magi2'
import { isGrokSubscriptionAllowedUser } from '@/lib/grok-subscription'

export const maxDuration = 1800

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { session } } = await supabase.auth.getSession()
    const user = session?.user
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await req.json()
    const { projectId, imageUrls, prompt, duration, aspectRatio, videoModel, videoResolution, videoOperation, videoExtendDirection, imageWorkflow, generateAudio, audioUrls, maxCredits } = body
    const selectedVideoModel = resolveProductVideoModelId(videoModel)
    const isMagi25 = selectedVideoModel === 'magi-2.5'
    const requestId = isMagi25 ? body.billingRequestId ?? crypto.randomUUID() : undefined
    if (isMagi25 && (!z.string().uuid().safeParse(requestId).success ||
        maxCredits != null && !z.number().int().positive().safeParse(maxCredits).success ||
        [imageUrls, audioUrls, body.videoUrls].some(urls => urls != null && !z.array(z.string().min(1)).safeParse(urls).success) ||
        body.videoUrl != null && !z.string().startsWith('https://').safeParse(body.videoUrl).success))
      return NextResponse.json({ error: 'Invalid MAGI-2.5 request.' }, { status: 400 })
    // The reservation and server-owned draft handle require the snapshot path.
    if ((selectedVideoModel === 'seedance-2.6' || selectedVideoModel === 'seedance-2.6-flash')) return NextResponse.json({ error: 'Use /api/video-snapshot for Seedance 2.6.' }, { status: 400 })
    if (selectedVideoModel === 'muse-video-2') return NextResponse.json({ error: 'Use /api/video-snapshot for Muse Video 2.' }, { status: 400 })
    if (selectedVideoModel === 'kling-4.5') return NextResponse.json({ error: 'Use /api/video-snapshot for Kling 4.5.' }, { status: 400 })
    const retirementError = getVideoModelRetirementError(selectedVideoModel)
    if (retirementError) return NextResponse.json({ error: retirementError }, { status: 400 })
    const videoCapability = getVideoModelCapability(selectedVideoModel)
    const videoRoute = resolveVideoGenerationRoute({ model: selectedVideoModel, resolution: videoResolution })
    const native4k = isSeedance25Native4k(selectedVideoModel, videoRoute.resolution)
    const isMagi2 = selectedVideoModel === 'magi-2'
    if (isMagi2 || isMagi25) {
      const promptError = validateMagi2Prompt(prompt, selectedVideoModel)
      if (promptError) return NextResponse.json({ error: promptError }, { status: 400 })
    }
    let disclosureQuote: Awaited<ReturnType<typeof quoteVideo>> | undefined
    let acceptedProtectedTaskId: string | undefined
    const inputImageUrls: string[] = Array.isArray(imageUrls) ? [...imageUrls] : []

    if (!projectId || !prompt || (inputImageUrls.length === 0 && !supportsNativeTextToVideo(selectedVideoModel))) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Verify project belongs to user
    const { data: project } = await supabase
      .from('projects')
      .select('id')
      .eq('id', projectId)
      .eq('user_id', user.id)
      .single()

    if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })

    // Auto-route video references: detect video snapshots in imageUrls
    const { data: dbSnaps } = await supabase
      .from('snapshots')
      .select('type, video_meta')
      .eq('project_id', projectId)
      .order('sort_order')
    const autoVideoUrls: string[] = []
    const referenceVideoMetas: Array<{ width?: number | null; height?: number | null }> = []
    let referenceVideoDuration: number | undefined
    // Explicit MAGI-2.5 lists use compact input indices, independent of timeline slots.
    if (dbSnaps?.length && !(isMagi25 && Array.isArray(body.videoUrls))) {
      const scriptRefs = [...new Set(
        Array.from(prompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), (m: RegExpMatchArray) => Number(m[1]))
      )]
      for (const ref of scriptRefs) {
        const snap = dbSnaps[ref - 1]
        const meta = snap?.video_meta as Record<string, unknown> | null
        const videoUrl = meta?.videoUrl as string | undefined
        if (snap?.type === 'video' && videoUrl) {
          autoVideoUrls.push(videoUrl)
          referenceVideoMetas.push({
            width: Number.isFinite(Number(meta?.width)) ? Number(meta?.width) : null,
            height: Number.isFinite(Number(meta?.height)) ? Number(meta?.height) : null,
          })
          const sourceDuration = Number(meta?.duration)
          if (Number.isFinite(sourceDuration) && sourceDuration > 0) {
            referenceVideoDuration = (referenceVideoDuration ?? 0) + sourceDuration
          }
          inputImageUrls[ref - 1] = ''
        }
      }
    }
    if (!isMagi25 && referenceVideoDuration != null && referenceVideoDuration > videoCapability.maxReferenceVideoDuration + 0.5) {
      return NextResponse.json({ error: `Reference video duration too long (${referenceVideoDuration.toFixed(1).replace(/\.0$/, '')}s). Maximum ${videoCapability.maxReferenceVideoDuration}s with small metadata tolerance.` }, { status: 400 })
    }
    const effectiveDuration = resolveVideoOutputDuration({
      requestedDuration: duration,
      referenceVideoDuration,
      model: selectedVideoModel,
      operation: videoOperation,
    })
    let providerAutoVideoUrls = autoVideoUrls
    if (isMagi25) providerAutoVideoUrls = [...autoVideoUrls, ...(body.videoUrls ?? [])]
    else if (autoVideoUrls.length > 0) {
      const { prepareProviderVideoReferences } = await import('@/lib/provider-video-reference')
      const prepared = await prepareProviderVideoReferences({
        supabase,
        userId: user.id,
        projectId,
        urls: autoVideoUrls,
        reason: videoRoute.provider,
      })
      if (prepared.normalized.length > 0) {
        console.log(`[animate] normalized ${prepared.normalized.length} video reference(s) for provider input`)
      }
      providerAutoVideoUrls = prepared.urls
    }

    const { filteredImages, finalPrompt } = filterAndRemapImages(prompt, inputImageUrls, videoCapability.maxImageReferences ?? 7)
    const videoSec = effectiveDuration === -1 ? referenceVideoDuration ?? 10 : effectiveDuration || 10
    let billingQuote = isMagi25 ? undefined : await quoteVideo({
      model: selectedVideoModel,
      resolution: videoRoute.resolution,
      durationSec: videoSec,
      imageCount: filteredImages.length,
      referenceVideoDurationSec: referenceVideoDuration,
      operation: videoOperation,
    })
    let creditsRequired = billingQuote?.credits ?? 0
    const toolName = selectedVideoModel === 'grok' ? 'create_video_grok' : 'create_video'
    let reservedCredits = 0
    const reserveApiCredits = async () => {
      if (reservedCredits > 0) return
      const creditCheck = await requireCredits(user.id, creditsRequired)
      if (!creditCheck.ok) throw new InsufficientCreditsError(creditCheck.balance, creditsRequired)
      const reservation = await deductFixedCredits(user.id, creditsRequired, toolName, selectedVideoModel, undefined)
      reservedCredits = reservation.charged
    }
    const grokSubscriptionPreferred = selectedVideoModel === 'grok' && await isGrokSubscriptionAllowedUser(user.id)
    if (!grokSubscriptionPreferred && !native4k && !isMagi2 && !isMagi25 && videoRoute.provider !== 'fal-h3-max') {
      try {
        await reserveApiCredits()
      } catch (error) {
        if (isInsufficientCreditsError(error)) {
          return NextResponse.json({ error: 'insufficient_credits', balance: error.balance, needed: error.required, action: 'topup' }, { status: 402 })
        }
        throw error
      }
    }

    try {
      const submitVideo = isMagi25
        ? (input: Parameters<typeof createVideo>[0]) => submitMcpVideo(input, { userId: user.id, apiKeyId: null, toolName })
        : createVideo
      const skillResult = await submitVideo({
        script: prompt,
        images: inputImageUrls,
        duration: effectiveDuration,
        aspectRatio,
        videoModel: selectedVideoModel,
        videoResolution: isMagi25 ? videoResolution : videoRoute.resolution,
        projectId,
        billingToolName: toolName,
        reservedUpscaleCredits: reservedCredits > 0 ? billingQuote?.upscaleCredits ?? 0 : 0,
        videoUrls: providerAutoVideoUrls.length ? providerAutoVideoUrls : undefined,
        referenceVideoDuration,
        referenceVideoMetas: referenceVideoMetas.length ? referenceVideoMetas : undefined,
        videoOperation,
        ...(isMagi25 ? { billingRequestId: requestId, maxCredits, billingSource: 'app' as const,
          videoUrl: body.videoUrl, videoReferType: body.videoReferType, keepOriginalSound: body.keepOriginalSound,
          outputFormat: body.outputFormat, webSearch: body.webSearch, contentFilter: body.contentFilter,
          draftTaskId: body.draftTaskId, endFrameOnly: body.endFrameOnly } : {}),
        ...(isMagi2 || isMagi25 ? {
          imageWorkflow, generateAudio,
          audioUrls: Array.isArray(audioUrls) ? audioUrls : undefined,
        } : {}),
        videoExtendDirection,
        userId: user.id,
        onBeforeGrokApiFallback: grokSubscriptionPreferred ? reserveApiCredits : undefined,
        onBeforeProviderSubmit: isMagi2 || native4k || videoRoute.provider === 'fal-h3-max' ? async usage => {
          billingQuote = await quoteVideo(usage)
          creditsRequired = billingQuote.credits
          if (native4k && native4kNeedsDisclosure(billingQuote, maxCredits)) {
            disclosureQuote = billingQuote
            throw new Error('Native 4K cost disclosure required.')
          }
          await reserveApiCredits()
        } : undefined,
      })

      if (disclosureQuote) {
        const quote = native4kQuoteResult(disclosureQuote)
        return NextResponse.json({ ...quote, error: quote.message }, { status: 409 })
      }
      if (!skillResult.success || !skillResult.taskId) {
        if ((native4k || isMagi2 || isMagi25) && skillResult.submissionUncertain) return NextResponse.json({
          error: skillResult.message, code: 'SUBMISSION_UNCERTAIN', retryable: false,
          message: 'Credits remain reserved. Reconcile the original request; do not submit another paid job.',
        }, { status: 409 })
        if (reservedCredits > 0) {
          await refundCredits(user.id, reservedCredits, toolName)
          reservedCredits = 0
        }
        return NextResponse.json({
          error: skillResult.message,
          ...(skillResult.errorCode ? { code: skillResult.errorCode } : {}),
          ...(skillResult.errorReason ? { reason: skillResult.errorReason } : {}),
          ...(skillResult.errorDetails ? { details: skillResult.errorDetails } : {}),
          ...(skillResult.retryable === false ? { retryable: false } : {}),
          ...(skillResult.repairable != null ? { repairable: skillResult.repairable } : {}),
          ...(skillResult.terminal != null ? { terminal: skillResult.terminal } : {}),
          ...(skillResult.suggestedAction ? { suggestedAction: skillResult.suggestedAction } : {}),
        }, { status: skillResult.retryable === false ? 400 : 500 })
      }

      const taskId = skillResult.taskId
      if (native4k || isMagi2 || isMagi25) acceptedProtectedTaskId = taskId
      const { data: animation, error } = await supabase
        .from('project_animations')
        .insert({
          ...(requestId ? { id: requestId } : {}),
          project_id: projectId,
          piapi_task_id: taskId,
          status: skillResult.status === 'completed' && skillResult.videoUrl ? 'completed' : 'processing',
          prompt: finalPrompt,
          snapshot_urls: filteredImages,
          video_url: skillResult.videoUrl || null,
        })
        .select('id')
        .single()

      if (error?.code === '23505' && requestId) {
        const { data: prior } = await supabase.from('project_animations').select('id')
          .eq('id', requestId).eq('project_id', projectId).eq('piapi_task_id', taskId).maybeSingle()
        if (prior) return NextResponse.json({ animationId: prior.id, taskId, provider: skillResult.provider })
      }
      if (error) throw error

      if (skillResult.provider === 'grok-subscription') {
        try {
          await recordSubscriptionUsage(
            user.id,
            'grok-subscription',
            toolName,
            skillResult.providerModel || videoRoute.providerModel || selectedVideoModel,
          )
        } catch (usageError) {
          console.error('[billing] animate subscription usage logging error:', usageError)
        }
      }

      reservedCredits = 0
      return NextResponse.json({ animationId: animation.id, taskId, provider: skillResult.provider })
    } catch (error) {
      if (acceptedProtectedTaskId) return NextResponse.json({
        error: 'Video was accepted but saving failed. Restore this task; do not resubmit.',
        code: 'PERSISTENCE_RECONCILIATION_REQUIRED', taskId: acceptedProtectedTaskId, retryable: false,
      }, { status: 409 })
      if (reservedCredits > 0) {
        await refundCredits(user.id, reservedCredits, toolName)
      }
      if (isInsufficientCreditsError(error)) {
        return NextResponse.json({
          error: 'insufficient_credits',
          balance: error.balance,
          needed: error.required,
          action: 'topup',
        }, { status: 402 })
      }
      throw error
    }
  } catch (err) {
    console.error('animate POST error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
