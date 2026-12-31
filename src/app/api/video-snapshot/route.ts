import { seedanceContentFilter } from '@/lib/seedance-selection'
import { isRedberry } from '@/lib/redberry-contract'
import { kling45TaskPattern } from '@/lib/kling45-contract'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { submitMcpVideo } from '@/lib/billing/mcp-video'
import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { createVideo } from '@/lib/skills/create-video'
import { filterAndRemapImages } from '@/lib/kling'
import {
  isInsufficientCreditsError,
  recordSubscriptionUsage,
  refundCredits,
  reserveFixedCredits,
} from '@/lib/billing/credits'
import { VIDEO_PLACEHOLDER_IMAGE } from '@/lib/editor/timeline-derivations'
import { getVideoModelCapability, resolveRequestedVideoGeneration, resolvePersistedVideoDuration, resolveVideoGenerationRoute, resolveVideoOutputDuration, supportsNativeTextToVideo, validateVideoResolutionRequest } from '@/lib/video-model-capabilities'
import { native4kQuoteResult, native4kNeedsDisclosure } from '@/lib/billing/seedance25-native4k'
import { isSeedance25Native4k } from '@/lib/video-model-capabilities'
import { quoteVideo } from '@/lib/billing/media-pricing'
import { validateMagi2Prompt } from '@/lib/magi2'
import type { VideoMeta } from '@/types'
import { isGrokSubscriptionAllowedUser } from '@/lib/grok-subscription'

export const maxDuration = 1800

function durationMs(startedAt: number): number {
  return Math.max(0, performance.now() - startedAt)
}

function serverTimingHeader(timings: Record<string, number>): string {
  return Object.entries(timings)
    .map(([name, duration]) => `${name};dur=${duration.toFixed(1)}`)
    .join(', ')
}

export async function POST(req: NextRequest) {
  const requestStartedAt = performance.now()
  let authDuration = 0
  let preflightDbDuration = 0
  let billingDuration = 0
  let providerDuration = 0
  let persistDuration = 0
  try {
    const authStartedAt = performance.now()
    const authResult = await authenticateRequest(req)
    authDuration = durationMs(authStartedAt)
    if ('error' in authResult) return authResult.error
    const { userId, supabase, apiKeyId } = authResult.auth

    const {
      projectId,
      imageUrls,
      prompt,
      duration,
      aspectRatio,
      videoModel,
      videoResolution,
      sourceSnapshotIds,
      videoUrl,
      videoReferType,
      keepOriginalSound,
      videoOperation,
      videoExtendDirection,
      generateAudio,
      imageWorkflow,
      audioUrls,
      contentFilter,
      outputFormat,
      webSearch,
      maxCredits,
      draftTaskId, endFrameOnly, billingRequestId,
      videoUrls,
    } = await req.json()
    const selection = resolveRequestedVideoGeneration({ model: videoModel, duration, operation: videoOperation })
    if (selection.model === undefined) return NextResponse.json({ error: selection.error }, { status: 400 })
    const selectedVideoModel = selection.model
    const videoCapability = getVideoModelCapability(selectedVideoModel)
    const videoRoute = resolveVideoGenerationRoute({ model: selectedVideoModel, resolution: videoResolution, imageWorkflow, draftTaskId })
    const native4k = isSeedance25Native4k(selectedVideoModel, videoRoute.resolution)
    const isMagi25 = selectedVideoModel === 'magi-2.5'
    const isMagi2 = selectedVideoModel === 'magi-2'
    const kling45 = selectedVideoModel === 'kling-4.5'
    if ((draftTaskId || endFrameOnly) && !kling45) return NextResponse.json({ error: 'Select Kling 4.5 Preview.' }, { status: 400 })
    if (kling45 && (endFrameOnly || draftTaskId != null && (typeof draftTaskId !== 'string' || !kling45TaskPattern.test(draftTaskId) || videoResolution !== '1080p' || imageUrls?.length))) {
      return NextResponse.json({ error: 'Use a first frame with an optional last frame, or promote a draft alone at 1080p.' }, { status: 400 })
    }
    const usesMeasuredReferences = isMagi25 || selectedVideoModel === 'happywan' || isRedberry(selectedVideoModel)
    const isSeed26 = (selectedVideoModel === 'seedance-2.6' || selectedVideoModel === 'seedance-2.6-flash')
    const isMuseOrSeed26 = isSeed26 || selectedVideoModel === 'muse-video-2'
    const usesReservation = usesMeasuredReferences || isMuseOrSeed26 || kling45
    if (kling45 && (videoOperation && videoOperation !== 'generate' || draftTaskId && imageWorkflow)) {
      return NextResponse.json({ error: 'Kling 4.5 accepts generation only; promote a draft without additional inputs.' }, { status: 400 })
    }
    if (kling45 && videoUrls?.length) return NextResponse.json({ error: 'Kling 4.5 does not accept video references.' }, { status: 400 })
    if (usesReservation) {
      const resolutionError = validateVideoResolutionRequest({ model: selectedVideoModel, resolution: videoResolution })
      if (resolutionError) return NextResponse.json({ error: resolutionError }, { status: 400 })
      if (videoOperation != null && !['generate', 'edit', 'extend'].includes(videoOperation)) {
        return NextResponse.json({ error: 'Use generate, edit or extend.' }, { status: 400 })
      }
      if (maxCredits != null && !z.number().int().positive().safeParse(maxCredits).success) {
        return NextResponse.json({ error: 'Video credit ceiling must be a positive integer.' }, { status: 400 })
      }
    }
    const requestId = usesReservation ? billingRequestId ?? randomUUID() : undefined
    if (usesReservation && !z.string().uuid().safeParse(requestId).success) {
      return NextResponse.json({ error: 'Video requires a valid billing request UUID.' }, { status: 400 })
    }
    const submitVideo = usesReservation
      ? (input: Parameters<typeof createVideo>[0]) => submitMcpVideo(input, { userId, apiKeyId: apiKeyId ?? null, toolName: 'create_video' })
      : createVideo
    if (isMagi25 && ([imageUrls, videoUrls, audioUrls].some(urls => urls != null && (!Array.isArray(urls) || urls.some(url => typeof url !== 'string' || !url)))
        || videoUrl != null && (typeof videoUrl !== 'string' || !videoUrl.startsWith('https://'))))
      return NextResponse.json({ error: 'Invalid MAGI-2.5 references.' }, { status: 400 })
    if (isMagi2 || isMagi25) {
      const promptError = validateMagi2Prompt(prompt, selectedVideoModel)
      if (promptError) return NextResponse.json({ error: promptError }, { status: 400 })
    }
    let disclosureQuote: Awaited<ReturnType<typeof quoteVideo>> | undefined
    let acceptedProtectedTaskId: string | undefined
    const inputImageUrls: string[] = Array.isArray(imageUrls) ? [...imageUrls] : []
    const inputVideoUrl = typeof videoUrl === 'string' && videoUrl.startsWith('http') ? videoUrl : undefined

    if (!projectId || !prompt || (inputImageUrls.length === 0 && !inputVideoUrl && !supportsNativeTextToVideo(selectedVideoModel))) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const preflightDbStartedAt = performance.now()
    const projectQuery = supabase
      .from('projects')
      .select('id, user_id')
      .eq('id', projectId)
      .maybeSingle()

    const snapshotsQuery = supabase
      .from('snapshots')
      .select('id, type, video_meta, image_url, sort_order')
      .eq('project_id', projectId)
      .order('sort_order')

    const [projectResult, snapshotsResult] = await Promise.all([projectQuery, snapshotsQuery])
    preflightDbDuration = durationMs(preflightDbStartedAt)
    const project = projectResult.data
    const dbSnaps = snapshotsResult.data

    if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    if (project.user_id !== userId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    // Save original imageUrls before mutation (for detail view display)
    const originalImageUrlsByIndex = [...inputImageUrls]
    const originalFirstUrl = inputImageUrls.find((u: string) => u?.startsWith('http') && !u.endsWith('.mp4')) || ''

    // Auto-route video references: detect video snapshots in imageUrls
    const autoVideoUrls: string[] = []
    const autoVideoSnapshotIds: string[] = []
    const videoRefIndices = new Set<number>()
    const referenceVideoMetas: Array<{ width?: number | null; height?: number | null; fileSizeBytes?: number | null }> = []
    let referenceVideoDuration: number | undefined
    const scriptRefs = [...new Set(
      Array.from(prompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), (m: RegExpMatchArray) => Number(m[1]))
    )]
    // Explicit MAGI-2.5 lists use compact input indices, independent of timeline slots.
    if (dbSnaps?.length && !(isMagi25 && Array.isArray(videoUrls))) {
      for (const ref of scriptRefs) {
        const snap = dbSnaps[ref - 1]
        const meta = snap?.video_meta as Record<string, unknown> | null
        const videoUrl = meta?.videoUrl as string | undefined
        if (snap?.type === 'video' && videoUrl) {
          autoVideoUrls.push(videoUrl)
          videoRefIndices.add(ref)
          if (typeof snap.id === 'string') autoVideoSnapshotIds.push(snap.id)
          referenceVideoMetas.push({
            width: Number.isFinite(Number(meta?.width)) ? Number(meta?.width) : null,
            height: Number.isFinite(Number(meta?.height)) ? Number(meta?.height) : null,
            fileSizeBytes: Number.isFinite(Number(meta?.fileSizeBytes)) ? Number(meta?.fileSizeBytes) : null,
          })
          const sourceDuration = Number(meta?.duration)
          if (Number.isFinite(sourceDuration) && sourceDuration > 0) {
            referenceVideoDuration = (referenceVideoDuration ?? 0) + sourceDuration
          }
          inputImageUrls[ref - 1] = ''
        }
      }
    }
    const acceptedReferenceDuration = videoCapability.maxReferenceVideoDuration + (videoCapability.referenceVideoDurationTolerance ?? 0)
    if (!isMagi25 && !(selectedVideoModel === 'muse-video-2' && videoOperation === 'extend') && referenceVideoDuration != null && referenceVideoDuration > acceptedReferenceDuration) {
      return NextResponse.json({ error: `Reference video duration too long (${referenceVideoDuration.toFixed(1).replace(/\.0$/, '')}s). Maximum ${videoCapability.maxReferenceVideoDuration}s with small metadata tolerance.` }, { status: 400 })
    }
    const effectiveDuration = resolveVideoOutputDuration({
      requestedDuration: duration,
      referenceVideoDuration,
      model: selectedVideoModel,
      operation: videoOperation,
    })
    const extraVideoUrls: string[] = (usesMeasuredReferences || isMuseOrSeed26) && Array.isArray(videoUrls) ? videoUrls : []
    if (extraVideoUrls.length + autoVideoUrls.length + Number(Boolean(inputVideoUrl)) > (videoCapability.maxVideoReferences ?? 10)) {
      return NextResponse.json({ error: 'Too many video references.' }, { status: 400 })
    }
    const originalVideoUrls = [...(inputVideoUrl ? [inputVideoUrl] : []), ...autoVideoUrls, ...extraVideoUrls]
    let providerInputVideoUrl = inputVideoUrl
    let providerAutoVideoUrls = [...autoVideoUrls, ...extraVideoUrls]
    if (originalVideoUrls.length > 0 && !usesMeasuredReferences && !isMuseOrSeed26) {
      const { prepareProviderVideoReferences } = await import('@/lib/provider-video-reference')
      const prepared = await prepareProviderVideoReferences({
        supabase,
        userId,
        projectId,
        urls: originalVideoUrls,
        reason: videoRoute.provider,
      })
      if (prepared.normalized.length > 0) {
        console.log(`[video-snapshot] normalized ${prepared.normalized.length} video reference(s) for provider input`)
      }
      providerInputVideoUrl = inputVideoUrl ? prepared.urls[0] : undefined
      providerAutoVideoUrls = inputVideoUrl ? prepared.urls.slice(1) : prepared.urls
    }

    const videoSec = effectiveDuration === -1 ? referenceVideoDuration ?? 10 : effectiveDuration || 10
    const { filteredImages } = filterAndRemapImages(prompt, inputImageUrls, videoCapability.maxImageReferences ?? 7)
    // MAGI-2.5 and Seedance 2.6 quote once the reservation adapter measures all sources.
    let billingQuote = isSeed26 || isMagi25 ? undefined : await quoteVideo({
      draftTaskId, imageWorkflow,
      model: selectedVideoModel,
      resolution: videoRoute.resolution,
      durationSec: videoSec,
      imageCount: kling45 && !scriptRefs.length ? inputImageUrls.length : filteredImages.length,
      referenceVideoDurationSec: referenceVideoDuration,
      operation: videoOperation,
      contentFilter,
    })
    let creditsRequired = billingQuote?.credits ?? 0
    const toolName = selectedVideoModel === 'grok' ? 'create_video_grok' : 'create_video'
    let reservedCredits = 0
    const reserveApiCredits = async () => {
      if (reservedCredits > 0) return
      const reservation = await reserveFixedCredits(userId, creditsRequired, toolName, selectedVideoModel, undefined)
      reservedCredits = reservation.charged
    }
    const grokSubscriptionPreferred = selectedVideoModel === 'grok' && await isGrokSubscriptionAllowedUser(userId)
    if (!grokSubscriptionPreferred && !native4k && !isMagi2 && !usesReservation) {
      try {
        const billingStartedAt = performance.now()
        await reserveApiCredits()
        billingDuration = durationMs(billingStartedAt)
      } catch (error) {
        if (isInsufficientCreditsError(error)) {
          return NextResponse.json({ error: 'insufficient_credits', balance: error.balance, needed: error.required, action: 'topup' }, { status: 402 })
        }
        throw error
      }
    }

    try {
      const providerStartedAt = performance.now()
      const skillResult = await submitVideo({
        script: prompt,
        images: inputImageUrls,
        duration: draftTaskId ? duration : effectiveDuration,
        aspectRatio,
        videoModel: selectedVideoModel,
        draftTaskId, endFrameOnly,
        videoResolution: usesReservation ? videoResolution : videoRoute.resolution,
        projectId,
        ...(requestId ? { billingRequestId: requestId, maxCredits, billingSource: apiKeyId ? 'mcp' : 'app' } : {}),
        billingToolName: toolName,
        reservedUpscaleCredits: reservedCredits > 0 ? billingQuote?.upscaleCredits ?? 0 : 0,
        videoUrl: providerInputVideoUrl,
        videoReferType,
        ...(isMuseOrSeed26 ? { timelineVideoIndices: [...videoRefIndices] } : {}),
        videoUrls: providerAutoVideoUrls.length ? providerAutoVideoUrls : undefined,
        referenceVideoDuration,
        referenceVideoMetas: isMagi2 && providerInputVideoUrl ? [{}, ...referenceVideoMetas] : referenceVideoMetas.length ? referenceVideoMetas : undefined,
        keepOriginalSound,
        videoOperation,
        ...(isMagi2 || usesReservation ? {
          imageWorkflow,
          audioUrls: Array.isArray(audioUrls) ? audioUrls : undefined,
        } : {}),
        videoExtendDirection,
        generateAudio,
        contentFilter,
        outputFormat,
        webSearch,
        userId,
        onBeforeGrokApiFallback: grokSubscriptionPreferred ? reserveApiCredits : undefined,
        onBeforeProviderSubmit: isMagi2 || native4k ? async usage => {
          billingQuote = await quoteVideo(usage)
          creditsRequired = billingQuote.credits
          if (native4k && native4kNeedsDisclosure(billingQuote, maxCredits)) {
            disclosureQuote = billingQuote
            throw new Error('Native 4K cost disclosure required.')
          }
          await reserveApiCredits()
        } : undefined,
      })
      providerDuration = durationMs(providerStartedAt)
      if (skillResult.costQuote) return NextResponse.json({ ...skillResult, error: skillResult.message }, { status: 409 })
      if (usesReservation && skillResult.billingQuote) billingQuote = skillResult.billingQuote

      if (disclosureQuote) {
        const quote = native4kQuoteResult(disclosureQuote)
        return NextResponse.json({ ...quote, error: quote.message }, { status: 409 })
      }
      if (!skillResult.success || !skillResult.taskId) {
        if ((native4k || isMagi2 || usesReservation) && skillResult.submissionUncertain) return NextResponse.json({
          error: skillResult.message, code: 'SUBMISSION_UNCERTAIN', retryable: false,
          message: 'Credits remain reserved. Reconcile the original request; do not submit another paid job.',
        }, { status: 409 })
        if (reservedCredits > 0) {
          await refundCredits(userId, reservedCredits, toolName)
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
      if (native4k || isMagi2 || usesReservation) acceptedProtectedTaskId = taskId
      const actualVideoModel = skillResult.videoModel || selectedVideoModel
      const actualVideoRoute = resolveVideoGenerationRoute({ model: actualVideoModel, resolution: videoRoute.resolution, imageWorkflow, draftTaskId })
      const snapshotId = requestId ?? crypto.randomUUID()
      const referencedImageUrls = scriptRefs
        .filter(ref => !videoRefIndices.has(ref))
        .map(ref => originalImageUrlsByIndex[ref - 1])
        .filter((u): u is string => !!u && u.startsWith('http') && !u.endsWith('.mp4'))
      const useAllImages = (kling45 || isMuseOrSeed26 || isMagi25) && !scriptRefs.length ||
        (isMagi25 && imageWorkflow === 'image-to-video')
      const sourceImages = kling45 && scriptRefs.length ? filteredImages : useAllImages ? inputImageUrls.filter(url => url.startsWith('https://')) : referencedImageUrls
      const sourceUrls = [...sourceImages, ...originalVideoUrls].filter(Boolean)
      const providerCostUsd = skillResult.provider === 'grok-subscription' ? undefined : billingQuote?.supplierCostUsd

      const videoMeta: VideoMeta = {
        taskId,
        videoUrl: skillResult.videoUrl || null,
        prompt,
        sourceSnapshotIds: [...(Array.isArray(sourceSnapshotIds) ? sourceSnapshotIds : []), ...autoVideoSnapshotIds],
        sourceUrls: sourceUrls.length > 0
          ? sourceUrls
          : (originalFirstUrl ? [originalFirstUrl] : []),
        status: skillResult.status === 'completed' && skillResult.videoUrl ? 'completed' : 'processing',
        duration: resolvePersistedVideoDuration({
          model: actualVideoModel,
          operation: videoOperation,
          outputDuration: skillResult.outputDuration ?? effectiveDuration,
          referenceVideoDuration,
        }) || null,
        model: actualVideoModel,
        resolution: actualVideoRoute.resolution,
        aspectRatio,
        providerModel: skillResult.providerModel || actualVideoRoute.providerModel,
        providerUrl: skillResult.videoUrl,
        providerMode: actualVideoRoute.providerMode,
        provider: skillResult.provider,
        operation: videoOperation || 'generate',
        ...(kling45 ? { imageWorkflow, draftTaskId } : {}),
        ...(isSeed26 || isMagi25 ? { generateAudio: generateAudio ?? true, imageWorkflow } : {}),
        contentFilter: seedanceContentFilter(actualVideoModel, contentFilter),
        createdAt: new Date().toISOString(),
        creditsCharged: reservedCredits,
        ...(reservedCredits > 0 || usesReservation ? { billingQuote } : {}),
        ...(providerCostUsd != null ? { providerCostUsd } : {}),
      }

      if (usesReservation) {
        const existing = dbSnaps?.find(snapshot => snapshot.id === snapshotId)
        if (existing) return NextResponse.json({ snapshotId, taskId, videoMeta: existing.video_meta })
      }
      const persistStartedAt = performance.now()
      let { error } = await supabase.rpc('insert_video_snapshot_atomic', {
        p_snapshot_id: snapshotId,
        p_project_id: projectId,
        p_image_url: VIDEO_PLACEHOLDER_IMAGE,
        p_tips: [],
        p_message_id: '',
        p_type: 'video',
        p_video_meta: videoMeta,
      })

      // Preview/local code can run before its database migration is promoted.
      // Reuse the preflight sort data for a bounded one-insert compatibility path.
      if (error?.code === 'PGRST202') {
        console.warn('[video-snapshot] insert_video_snapshot_atomic is unavailable; using legacy insert path')
        const sortOrder = (dbSnaps || []).reduce(
          (next, snapshot) => Math.max(next, Number(snapshot.sort_order ?? -1) + 1),
          0,
        )
        const legacyInsert = await supabase.from('snapshots').insert({
          id: snapshotId,
          project_id: projectId,
          image_url: VIDEO_PLACEHOLDER_IMAGE,
          tips: [],
          message_id: '',
          sort_order: sortOrder,
          type: 'video',
          video_meta: videoMeta,
        })
        error = legacyInsert.error
      }
      persistDuration = durationMs(persistStartedAt)

      if (error && usesReservation && error.code === '23505') {
        const replay = await supabase.from('snapshots').select('video_meta').eq('project_id', projectId).eq('id', snapshotId).maybeSingle()
        if (replay.data) return NextResponse.json({ snapshotId, taskId, videoMeta: replay.data.video_meta })
      }
      if (error) throw error

      if (skillResult.provider === 'grok-subscription') {
        try {
          await recordSubscriptionUsage(
            userId,
            'grok-subscription',
            toolName,
            skillResult.providerModel || actualVideoRoute.providerModel || actualVideoModel,
          )
        } catch (usageError) {
          console.error('[billing] video-snapshot subscription usage logging error:', usageError)
        }
      }

      reservedCredits = 0
      const response = NextResponse.json({ snapshotId, taskId, videoMeta })
      response.headers.set('Server-Timing', serverTimingHeader({
        auth: authDuration,
        preflight_db: preflightDbDuration,
        billing: billingDuration,
        provider_submit: providerDuration,
        persist: persistDuration,
        total: durationMs(requestStartedAt),
      }))
      return response
    } catch (error) {
      if (acceptedProtectedTaskId) return NextResponse.json({
        error: 'The provider accepted the video, but the project save failed. Restore the existing task.',
        code: 'PERSISTENCE_RECONCILIATION_REQUIRED', taskId: acceptedProtectedTaskId, retryable: false,
      }, { status: 409 })
      if (reservedCredits > 0) {
        await refundCredits(userId, reservedCredits, toolName)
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
    console.error('video-snapshot POST error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
