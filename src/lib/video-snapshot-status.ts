import { happyWanTaskProvider } from '@/lib/happywan-contract'
import type { getSupabaseAdmin } from '@/lib/supabase/service'
import { getKlingTask } from '@/lib/kling'
import { getKlingTask as getKlingTaskPiAPI } from '@/lib/piapi'
import { uploadVideo, isPermanentUrl } from '@/lib/supabase/storage'
import type { VideoMeta } from '@/types'
import { buildVideoFailureActions } from '@/lib/artifact-actions'
import {
  drainRemotionExportQueue,
  getRemotionExportJob,
  shouldRunRemotionExportInline,
} from '@/lib/remotion-export'

type SupabaseAdmin = ReturnType<typeof getSupabaseAdmin>

/**
 * Work that may run after the status is known. The HTTP route hands it to
 * Next's after(); the Agent awaits it so a reported completion is already
 * saved on the timeline.
 */
export type DeferVideoWork = (kind: 'persist' | 'poster' | 'remotion-drain', task: () => Promise<void>) => void

export interface VideoSnapshotRow {
  id: string
  project_id: string
  video_meta: unknown
  image_url?: string | null
}

export interface VideoSnapshotStatusResult {
  body: Record<string, unknown>
  httpStatus?: number
}

function runRemotionExportAfterResponse(defer: DeferVideoWork, jobId: string) {
  defer('remotion-drain', async () => {
    try {
      if (!shouldRunRemotionExportInline()) return
      await drainRemotionExportQueue({ source: `video-snapshot:${jobId}` })
    } catch (err) {
      console.error(`[video-snapshot] Remotion export queue drain failed after ${jobId}:`, err)
    }
  })
}

function repairVideoPosterAfterResponse(defer: DeferVideoWork, options: {
  admin: SupabaseAdmin
  ownerUserId: string
  projectId: string
  snapshotId: string
  videoUrl: string | null | undefined
  currentImageUrl?: string | null
}) {
  defer('poster', async () => {
    const { ensureVideoPosterForSnapshot } = await import('@/lib/video-poster-repair')
    await ensureVideoPosterForSnapshot(options)
  })
}

async function fetchProviderVideoBuffer(videoUrl: string): Promise<Uint8Array | null> {
  if (videoUrl.startsWith('https://generativelanguage.googleapis.com/') || videoUrl.startsWith('data:')) {
    const { fetchGoogleOmniVideoBytes } = await import('@/lib/google-omni-video')
    return fetchGoogleOmniVideoBytes(videoUrl)
  }
  const res = await fetch(videoUrl)
  if (!res.ok) return null
  return new Uint8Array(await res.arrayBuffer())
}

function persistProviderVideoAfterResponse(defer: DeferVideoWork, options: {
  admin: SupabaseAdmin
  ownerUserId: string
  projectId: string
  snapshotId: string
  videoMeta: VideoMeta
  providerVideoUrl: string
  currentImageUrl?: string | null
}) {
  defer('persist', async () => {
    try {
      const buffer = await fetchProviderVideoBuffer(options.providerVideoUrl)
      if (!buffer) return

      const { probeMP4Dimensions, probeMP4Duration } = await import('@/lib/mp4-probe')
      const needsPermanentSource = ['magi-2', 'happywan'].includes(options.videoMeta.model ?? '')
      const measured = probeMP4Dimensions(buffer)
      if (needsPermanentSource && !measured) return
      const dims = measured || { width: 1080, height: 1920 }

      const permanentUrl = await uploadVideo(options.admin, options.ownerUserId, options.projectId, options.snapshotId, buffer)
      if (permanentUrl) {
        const finalMeta: VideoMeta = {
          ...options.videoMeta,
          status: 'completed',
          videoUrl: permanentUrl,
          providerUrl: options.providerVideoUrl,
          videoPath: needsPermanentSource
            ? `${options.ownerUserId}/${options.projectId}/videos/${options.snapshotId}.mp4`
            : `${options.ownerUserId}/projects/${options.projectId}/animation/${options.snapshotId}.mp4`,
          ...(options.videoMeta.model === 'happywan' ? { duration: probeMP4Duration(buffer) ?? options.videoMeta.duration } : {}),
          width: dims.width,
          height: dims.height,
        }
        const update = options.admin
          .from('snapshots')
          .update({ video_meta: finalMeta })
          .eq('id', options.snapshotId)
        if (needsPermanentSource) update.eq('video_meta->>taskId', options.videoMeta.taskId)
        await update
        console.log(`Video snapshot ${options.snapshotId} persisted (${dims.width}x${dims.height})`)

        const { ensureVideoPosterForSnapshot } = await import('@/lib/video-poster-repair')
        await ensureVideoPosterForSnapshot({
          admin: options.admin,
          ownerUserId: options.ownerUserId,
          projectId: options.projectId,
          snapshotId: options.snapshotId,
          videoUrl: permanentUrl,
          currentImageUrl: options.currentImageUrl,
          videoBuffer: buffer,
        })
      }
    } catch (err) {
      console.error('Video snapshot persist error:', err)
    }
  })
}

/**
 * Advance one video snapshot from its provider or job and persist the result.
 * Shared by the App poll route and the Agent's get_video_status tool.
 */
export async function resolveVideoSnapshotStatus(options: {
  admin: SupabaseAdmin
  snap: VideoSnapshotRow
  ownerUserId: string
  locale: Parameters<typeof buildVideoFailureActions>[1]
  defer: DeferVideoWork
}): Promise<VideoSnapshotStatusResult> {
  const { admin, snap, ownerUserId, locale, defer } = options
  const snapshotId = snap.id
  const videoMeta = snap.video_meta as VideoMeta

  // If already completed with permanent URL, return immediately (no provider call)
  const needsPermanentSource = ['magi-2', 'happywan'].includes(videoMeta.model ?? '')
  if (videoMeta.status === 'completed' && videoMeta.videoUrl && (!needsPermanentSource || isPermanentUrl(videoMeta.videoUrl))) {
    const isPermanent = isPermanentUrl(videoMeta.videoUrl)
    const isRemotionExport = videoMeta.taskId?.startsWith('remotion-export-') === true
    if (isPermanent || isRemotionExport) {
      repairVideoPosterAfterResponse(defer, {
        admin,
        ownerUserId,
        projectId: snap.project_id,
        snapshotId,
        videoUrl: videoMeta.videoUrl,
        currentImageUrl: snap.image_url,
      })
      return { body: { status: 'completed', videoUrl: videoMeta.videoUrl, snapshotId, imageUrl: snap.image_url || undefined, stage: videoMeta.pipelineStage, baseVideoUrl: videoMeta.baseVideoUrl, enhancementStatus: videoMeta.enhancementStatus, actualResolution: videoMeta.resolution, requestedResolution: videoMeta.requestedResolution } }
    }
    persistProviderVideoAfterResponse(defer, {
      admin,
      ownerUserId,
      projectId: snap.project_id,
      snapshotId,
      videoMeta,
      providerVideoUrl: videoMeta.videoUrl,
      currentImageUrl: snap.image_url,
    })
    // The provider asset is already playable. Return it while Makaron Storage
    // persistence continues in after(), matching the provider-first App contract.
    return { body: { status: 'completed', videoUrl: videoMeta.videoUrl, snapshotId, imageUrl: snap.image_url || undefined, stage: videoMeta.pipelineStage, baseVideoUrl: videoMeta.baseVideoUrl, enhancementStatus: videoMeta.enhancementStatus, actualResolution: videoMeta.resolution, requestedResolution: videoMeta.requestedResolution } }
  }
  if (videoMeta.status === 'failed') {
    return { body: {
      status: 'failed',
      snapshotId,
      imageUrl: snap.image_url || undefined,
      error: videoMeta.error,
      completionActions: buildVideoFailureActions(videoMeta, locale),
    } }
  }

  if (!videoMeta.taskId) {
    return { body: { error: 'No task ID' }, httpStatus: 400 }
  }

  if (videoMeta.taskId.startsWith('remotion-export-pending-') || videoMeta.taskId.startsWith('remotion-export-')) {
    const isPendingSnapshot = videoMeta.taskId.startsWith('remotion-export-pending-')
    const jobId = videoMeta.taskId.slice(
      isPendingSnapshot ? 'remotion-export-pending-'.length : 'remotion-export-'.length,
    )
    const job = await getRemotionExportJob(jobId)
    if (!job) return { body: { status: 'processing', snapshotId, imageUrl: snap.image_url || undefined } }
    if (job.status === 'completed' && job.storage_url) {
      const updatedMeta: VideoMeta = {
        ...videoMeta,
        taskId: `remotion-export-${job.id}`,
        status: 'completed',
        videoUrl: job.storage_url,
        providerUrl: job.storage_url,
        videoPath: job.workspace_path || videoMeta.videoPath,
        duration: job.duration_seconds || videoMeta.duration,
        width: job.width || videoMeta.width,
        height: job.height || videoMeta.height,
      }
      await admin.from('snapshots').update({ video_meta: updatedMeta }).eq('id', snapshotId)
      repairVideoPosterAfterResponse(defer, {
        admin,
        ownerUserId,
        projectId: snap.project_id,
        snapshotId,
        videoUrl: job.storage_url,
        currentImageUrl: snap.image_url,
      })
      return { body: { status: 'completed', videoUrl: job.storage_url, snapshotId, imageUrl: snap.image_url || undefined } }
    }
    if (job.status === 'failed') {
      const updatedMeta: VideoMeta = {
        ...videoMeta,
        taskId: `remotion-export-${job.id}`,
        status: 'failed',
        error: job.error || 'Remotion export failed',
      }
      await admin.from('snapshots').update({ video_meta: updatedMeta }).eq('id', snapshotId)
      return { body: {
        status: 'failed',
        snapshotId,
        imageUrl: snap.image_url || undefined,
        error: updatedMeta.error,
        completionActions: buildVideoFailureActions(updatedMeta, locale),
      } }
    }
    runRemotionExportAfterResponse(defer, job.id)
    return { body: { status: 'processing', snapshotId, imageUrl: snap.image_url || undefined } }
  }

  // Poll provider — route by taskId prefix
  // task-unified-* = Evolink SeeDance, mr-wan30-* = MuleRouter Wan, cgt-* = SeeDance (Volcengine), mc-* = Motion Control, xai-* = Grok, google-omni-* = Gemini Omni, minimax-h3-* = MiniMax H3, else = Kling
  const isEvolink = videoMeta.taskId.startsWith('task-unified-')
  const isMuleRouter = videoMeta.taskId.startsWith('mr-wan30-')
  const isSeedance = videoMeta.taskId.startsWith('cgt-')
  const isMotionControl = videoMeta.taskId.startsWith('mc-')
  const isXai = videoMeta.taskId.startsWith('xai-')
  const isGoogleOmni = videoMeta.taskId.startsWith('google-omni-')
  const isMinimax = videoMeta.taskId.startsWith('minimax-h3-')
  const isFalH3Max = videoMeta.taskId.startsWith('fal-h3max-')
  const isSyncLipsync = videoMeta.taskId.startsWith('sync3-')
  const provider = process.env.ANIMATE_PROVIDER || 'kling'
  let result: { taskId: string; status: string; videoUrl?: string; error?: string } & Partial<import('@/lib/skills/get-video-status').GetVideoStatusResult>
  const realTaskId = isMotionControl ? videoMeta.taskId.slice(3) : videoMeta.taskId

  if (videoMeta.taskId.startsWith('video-retake-')) {
    const { advanceVideoRetake } = await import('@/lib/video-retake')
    result = { taskId: videoMeta.taskId, ...await advanceVideoRetake(videoMeta.taskId, ownerUserId) }
    if (result.status === 'completed' && result.videoUrl) repairVideoPosterAfterResponse(defer, { admin, ownerUserId, projectId: snap.project_id, snapshotId, videoUrl: result.videoUrl, currentImageUrl: snap.image_url })
    return { body: { ...result, snapshotId, imageUrl: snap.image_url || undefined } }
  } else if (videoMeta.taskId.startsWith('video-pipeline-')) {
    const { advanceVideoPipeline } = await import('@/lib/video-upscale-pipeline')
    result = { taskId: videoMeta.taskId, ...await advanceVideoPipeline(videoMeta.taskId, ownerUserId) }
  } else if (isMuleRouter) {
    const { getMuleRouterVideoTask } = await import('@/lib/mulerouter-video')
    result = await getMuleRouterVideoTask(videoMeta.taskId)
  } else if (isEvolink) {
    const { getEvolinkTask } = await import('@/lib/evolink')
    result = await getEvolinkTask(videoMeta.taskId)
  } else if (isSeedance) {
    const { getSeedanceTask } = await import('@/lib/seedance')
    result = await getSeedanceTask(videoMeta.taskId)
  } else if (isMotionControl) {
    const { getKlingMotionControlTask } = await import('@/lib/kling')
    result = await getKlingMotionControlTask(realTaskId)
    result.taskId = videoMeta.taskId
  } else if (isXai) {
    const { getXaiVideoTask } = await import('@/lib/xai-video')
    result = await getXaiVideoTask(videoMeta.taskId, ownerUserId)
  } else if (isGoogleOmni) {
    if (videoMeta.taskId.startsWith('google-omni-job-') && !videoMeta.videoUrl && !videoMeta.providerUrl) {
      const {
        GOOGLE_OMNI_TIMEOUT_ERROR,
        isGoogleOmniPlaceholderExpired,
      } = await import('@/lib/google-omni-video')
      if (isGoogleOmniPlaceholderExpired(videoMeta.createdAt)) {
        const { handleVideoFailure } = await import('@/lib/video-lifecycle')
        await handleVideoFailure(snapshotId, GOOGLE_OMNI_TIMEOUT_ERROR)
        const failedMeta: VideoMeta = {
          ...videoMeta,
          status: 'failed',
          error: GOOGLE_OMNI_TIMEOUT_ERROR,
        }
        return { body: {
          status: 'failed',
          snapshotId,
          imageUrl: snap.image_url || undefined,
          error: GOOGLE_OMNI_TIMEOUT_ERROR,
          completionActions: buildVideoFailureActions(failedMeta, locale),
        } }
      }
      return { body: { status: 'processing', snapshotId, imageUrl: snap.image_url || undefined } }
    }
    const { getGoogleOmniVideoTask } = await import('@/lib/google-omni-video')
    result = await getGoogleOmniVideoTask(videoMeta.taskId, videoMeta.videoUrl || videoMeta.providerUrl)
  } else if (isMinimax) {
    const { getMinimaxVideoTask } = await import('@/lib/minimax-video')
    result = await getMinimaxVideoTask(videoMeta.taskId)
  } else if (happyWanTaskProvider(videoMeta.taskId)) {
    result = { taskId: videoMeta.taskId, ...await (await import('@/lib/modelstudio-happywan')).getHappyWanVideoTask(videoMeta.taskId) }
  } else if (isFalH3Max) {
    const { waitForFalH3MaxVideoTask } = await import('@/lib/fal-h3-max-video')
    // H3 Max Turbo usually finishes a 5s/768p clip in roughly the time one normal
    // provider poll takes end-to-end. Keep this request open briefly so the
    // App receives the Fal playback URL without several authenticated round trips.
    result = await waitForFalH3MaxVideoTask(videoMeta.taskId)
  } else if (isSyncLipsync) {
    const { getSyncLipsyncTask } = await import('@/lib/sync-lipsync')
    result = await getSyncLipsyncTask(videoMeta.taskId)
  } else if (provider === 'piapi') {
    result = await getKlingTaskPiAPI(videoMeta.taskId)
  } else {
    result = await getKlingTask(videoMeta.taskId)
  }

  if (happyWanTaskProvider(videoMeta.taskId) && (result.status === 'completed' || result.status === 'failed')) {
    await (await import('@/lib/billing/mcp-video')).settleMcpVideoStatus(ownerUserId, videoMeta.taskId, result.status)
  }
  if (result.status === 'completed' && result.videoUrl) {
    const updatedMeta: VideoMeta = { ...videoMeta, status: 'completed', videoUrl: result.videoUrl, providerUrl: result.videoUrl, ...(result.stage ? { pipelineStage: result.stage, baseVideoUrl: result.baseVideoUrl, enhancementStatus: result.enhancementStatus, requestedResolution: result.requestedResolution, resolution: result.actualResolution ?? videoMeta.resolution } : {}) }

    // Keep the MAGI-2 snapshot eligible for background polling while its
    // provider URL is copied to permanent project storage.
    if (!needsPermanentSource) {
      await admin.from('snapshots').update({ video_meta: updatedMeta }).eq('id', snapshotId)
    }

    persistProviderVideoAfterResponse(defer, {
      admin,
      ownerUserId,
      projectId: snap.project_id,
      snapshotId,
      videoMeta: updatedMeta,
      providerVideoUrl: result.videoUrl,
      currentImageUrl: snap.image_url,
    })

    // Return completed immediately with provider URL — frontend can play it right away
    // after() will persist to Storage in background, subsequent loads use permanent URL
    return { body: { ...result, status: 'completed', snapshotId, imageUrl: snap.image_url || undefined } }
  }

  if (result.status === 'failed') {
    const { handleVideoFailure } = await import('@/lib/video-lifecycle')
    await handleVideoFailure(snapshotId, result.error)
    return { body: {
      status: 'failed',
      snapshotId,
      imageUrl: snap.image_url || undefined,
      error: result.error,
      completionActions: buildVideoFailureActions({ ...videoMeta, status: 'failed', error: result.error }, locale),
    } }
  }

  return { body: { ...result, snapshotId, imageUrl: snap.image_url || undefined } }
}
