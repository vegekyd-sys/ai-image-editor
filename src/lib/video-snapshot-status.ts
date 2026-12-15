import { happyWanTaskProvider } from '@/lib/happywan-contract'
import type { getSupabaseAdmin } from '@/lib/supabase/service'
import { isPermanentUrl } from '@/lib/supabase/storage'
import type { VideoMeta } from '@/types'
import { buildVideoFailureActions } from '@/lib/artifact-actions'
import { isRemotionExportTaskId, remotionExportJobId } from '@/lib/remotion-export-flags'
import { queryVideoTask, videoProviderFor, type VideoTaskResult } from '@/lib/video-providers'
import { saveProviderVideo } from '@/lib/video-persist'
import { getVideoSnapshotPollIntervalMs } from '@/lib/video-snapshot-polling'
import { claimVideoTaskCheck } from '@/lib/video-task-checks'

/**
 * The one place an async video snapshot moves forward. The App poll, the
 * Agent run poll, the Agent's get_video_status tool and the cron sweep all
 * call resolveVideoSnapshotStatus; each only maps the result to its own
 * response format.
 */

type SupabaseAdmin = ReturnType<typeof getSupabaseAdmin>

/**
 * Work that may run after the status is known. The HTTP routes hand it to
 * Next's after(); the Agent and cron await it so a reported completion is
 * already saved on the timeline.
 */
export type DeferVideoWork = (kind: 'persist' | 'poster' | 'remotion-drain', task: () => Promise<void>) => void

export interface VideoSnapshotRow {
  id: string
  project_id: string
  video_meta: unknown
  image_url?: string | null
}

export interface VideoSnapshotOutcome {
  /** `unknown`: the snapshot has no task to advance. */
  status: 'completed' | 'failed' | 'processing' | 'abandoned' | 'unknown'
  videoUrl?: string
  error?: string
  /** The completed video is in Makaron storage (not a provider URL being copied). */
  stored?: boolean
  /** Stored metadata behind a settled outcome. */
  meta?: VideoMeta
}

export interface VideoSnapshotStatusResult {
  body: Record<string, unknown>
  httpStatus?: number
  outcome: VideoSnapshotOutcome
}

/** MAGI-2 and HappyWan stay processing until their permanent copy exists. */
export function keepsProcessingUntilStored(meta: VideoMeta): boolean {
  return ['magi-2', 'happywan'].includes(meta.model ?? '')
}

/** The snapshot fields a provider completion records. */
export function completedVideoMeta(meta: VideoMeta, result: VideoTaskResult & { videoUrl: string }): VideoMeta {
  return {
    ...meta,
    status: 'completed',
    videoUrl: result.videoUrl,
    providerUrl: result.videoUrl,
    ...(result.width && result.height ? { width: result.width, height: result.height } : {}),
    ...(result.stage ? {
      pipelineStage: result.stage,
      baseVideoUrl: result.baseVideoUrl,
      enhancementStatus: result.enhancementStatus,
      requestedResolution: result.requestedResolution,
      resolution: result.actualResolution ?? meta.resolution,
    } : {}),
  }
}

function repairPoster(defer: DeferVideoWork, admin: SupabaseAdmin, ownerUserId: string, snap: VideoSnapshotRow, videoUrl: string) {
  defer('poster', async () => {
    const { ensureVideoPosterForSnapshot } = await import('@/lib/video-poster-repair')
    await ensureVideoPosterForSnapshot({ admin, ownerUserId, projectId: snap.project_id, snapshotId: snap.id, videoUrl, currentImageUrl: snap.image_url })
  })
}

/**
 * Copy a completed provider video into storage and point the snapshot at it.
 * Returns whether the permanent copy was recorded.
 */
export async function storeSnapshotVideo(options: {
  admin: SupabaseAdmin
  ownerUserId: string
  snap: VideoSnapshotRow
  /** The completed metadata to finish (already carries providerUrl and stage fields). */
  meta: VideoMeta
  providerUrl: string
  timeoutMs?: number
}): Promise<boolean> {
  const { admin, ownerUserId, snap, meta, providerUrl } = options
  const keepsProcessing = keepsProcessingUntilStored(meta)
  const saved = await saveProviderVideo({
    admin, ownerUserId, projectId: snap.project_id, videoId: snap.id, providerUrl,
    requireMp4: keepsProcessing, timeoutMs: options.timeoutMs,
  })
  if (!saved) return false

  const finalMeta: VideoMeta = {
    ...meta,
    status: 'completed',
    videoUrl: saved.url,
    providerUrl,
    videoPath: saved.path,
    ...(meta.model === 'happywan' ? { duration: saved.duration ?? meta.duration } : {}),
    width: saved.width ?? 1080,
    height: saved.height ?? 1920,
  }
  // Only finish the task this copy belongs to, and never a card that failed
  // or was cancelled meanwhile.
  let update = admin.from('snapshots').update({ video_meta: finalMeta }).eq('id', snap.id)
    .in('video_meta->>status', ['processing', 'completed'])
  if (meta.taskId) update = update.eq('video_meta->>taskId', meta.taskId)
  await update
  console.log(`Video snapshot ${snap.id} persisted (${finalMeta.width}x${finalMeta.height})`)

  const { ensureVideoPosterForSnapshot } = await import('@/lib/video-poster-repair')
  await ensureVideoPosterForSnapshot({
    admin, ownerUserId, projectId: snap.project_id, snapshotId: snap.id,
    videoUrl: saved.url, currentImageUrl: snap.image_url, videoBuffer: saved.buffer,
  })
  return true
}

function persistAfterStatus(defer: DeferVideoWork, options: Parameters<typeof storeSnapshotVideo>[0]) {
  defer('persist', async () => {
    try {
      await storeSnapshotVideo(options)
    } catch (err) {
      console.error('Video snapshot persist error:', err)
    }
  })
}

export interface RemotionExportJobRow {
  id: string
  status: string
  project_id?: string | null
  user_id?: string | null
  storage_url?: string | null
  workspace_path?: string | null
  duration_seconds?: number | null
  width?: number | null
  height?: number | null
  error?: string | null
}

/**
 * Record a finished Remotion export on its snapshot. Returns null while the
 * export is still running; `changed` is false when another caller settled it.
 */
export async function settleRemotionExportSnapshot(admin: SupabaseAdmin, snap: VideoSnapshotRow, job: RemotionExportJobRow): Promise<{ meta: VideoMeta; changed: boolean } | null> {
  const meta = snap.video_meta as VideoMeta
  const taskId = `remotion-export-${job.id}`
  let settled: VideoMeta
  if (job.status === 'completed' && job.storage_url) {
    settled = {
      ...meta, taskId, status: 'completed',
      videoUrl: job.storage_url, providerUrl: job.storage_url,
      videoPath: job.workspace_path || meta.videoPath,
      duration: job.duration_seconds || meta.duration,
      width: job.width || meta.width,
      height: job.height || meta.height,
    }
  } else if (job.status === 'failed') {
    settled = { ...meta, taskId, status: 'failed', error: job.error || 'Remotion export failed' }
  } else {
    return null
  }
  const { data: changed, error } = await admin.from('snapshots').update({ video_meta: settled })
    .eq('id', snap.id).eq('project_id', snap.project_id)
    .eq('video_meta->>taskId', meta.taskId as string).eq('video_meta->>status', 'processing')
    .select('id').maybeSingle()
  if (error) console.error('[video-snapshot] Remotion snapshot update failed:', error.message)
  return { meta: settled, changed: Boolean(changed) }
}

/**
 * Advance one video snapshot from its provider or job and persist the result.
 */
export async function resolveVideoSnapshotStatus(options: {
  admin: SupabaseAdmin
  snap: VideoSnapshotRow
  ownerUserId: string
  locale: Parameters<typeof buildVideoFailureActions>[1]
  defer: DeferVideoWork
  /** Hold the request open briefly for providers that usually finish within it. */
  waitBriefly?: boolean
  /** Bound the provider download when the copy runs inline. */
  persistTimeoutMs?: number
  /** Query the provider even if another caller just did (provider callbacks). */
  force?: boolean
}): Promise<VideoSnapshotStatusResult> {
  const { admin, snap, ownerUserId, locale, defer, waitBriefly = true, persistTimeoutMs, force = false } = options
  const snapshotId = snap.id
  const videoMeta = snap.video_meta as VideoMeta
  const where = { snapshotId, imageUrl: snap.image_url || undefined }
  const failed = (error: string | undefined, meta: VideoMeta): VideoSnapshotStatusResult => ({
    body: { status: 'failed', ...where, error, completionActions: buildVideoFailureActions(meta, locale) },
    outcome: { status: 'failed', error, meta },
  })

  // Settled states answer from storage without a provider call.
  const keepsProcessing = keepsProcessingUntilStored(videoMeta)
  if (videoMeta.status === 'completed' && videoMeta.videoUrl && (!keepsProcessing || isPermanentUrl(videoMeta.videoUrl))) {
    const stored = isPermanentUrl(videoMeta.videoUrl) || isRemotionExportTaskId(videoMeta.taskId)
    if (stored) {
      repairPoster(defer, admin, ownerUserId, snap, videoMeta.videoUrl)
    } else {
      // The provider asset is already playable; return it while the copy runs.
      persistAfterStatus(defer, { admin, ownerUserId, snap, meta: videoMeta, providerUrl: videoMeta.videoUrl, timeoutMs: persistTimeoutMs })
    }
    return {
      body: { status: 'completed', videoUrl: videoMeta.videoUrl, ...where, stage: videoMeta.pipelineStage, baseVideoUrl: videoMeta.baseVideoUrl, enhancementStatus: videoMeta.enhancementStatus, actualResolution: videoMeta.resolution, requestedResolution: videoMeta.requestedResolution },
      outcome: { status: 'completed', videoUrl: videoMeta.videoUrl, stored, meta: videoMeta },
    }
  }
  if (videoMeta.status === 'failed') return failed(videoMeta.error, videoMeta)
  // A cancelled video never moves again, even if its provider later finishes.
  if (videoMeta.status === 'abandoned') {
    return { body: { status: 'abandoned', ...where }, outcome: { status: 'abandoned', meta: videoMeta } }
  }
  if (!videoMeta.taskId) {
    return { body: { error: 'No task ID' }, httpStatus: 400, outcome: { status: 'unknown' } }
  }

  if (isRemotionExportTaskId(videoMeta.taskId)) {
    const jobId = remotionExportJobId(videoMeta.taskId)
    const { getRemotionExportJob, drainRemotionExportQueue, shouldRunRemotionExportInline } = await import('@/lib/remotion-export')
    const job = jobId ? await getRemotionExportJob(jobId) : null
    const owned = job && job.project_id === snap.project_id && job.user_id === ownerUserId
    const settled = owned ? await settleRemotionExportSnapshot(admin, snap, job) : null
    if (settled?.meta.status === 'completed' && settled.meta.videoUrl) {
      repairPoster(defer, admin, ownerUserId, snap, settled.meta.videoUrl)
      return {
        body: { status: 'completed', videoUrl: settled.meta.videoUrl, ...where },
        outcome: { status: 'completed', videoUrl: settled.meta.videoUrl, stored: true, meta: settled.meta },
      }
    }
    if (settled) return failed(settled.meta.error, settled.meta)
    if (job) {
      defer('remotion-drain', async () => {
        try {
          if (!shouldRunRemotionExportInline()) return
          await drainRemotionExportQueue({ source: `video-snapshot:${job.id}` })
        } catch (err) {
          console.error(`[video-snapshot] Remotion export queue drain failed after ${job.id}:`, err)
        }
      })
    }
    return { body: { status: 'processing', ...where }, outcome: { status: 'processing' } }
  }

  // Gemini Omni runs inside a background job until it writes its output.
  if (videoMeta.taskId.startsWith('google-omni-job-') && !videoMeta.videoUrl && !videoMeta.providerUrl) {
    const { GOOGLE_OMNI_TIMEOUT_ERROR, isGoogleOmniPlaceholderExpired } = await import('@/lib/google-omni-video')
    if (!isGoogleOmniPlaceholderExpired(videoMeta.createdAt)) {
      return { body: { status: 'processing', ...where }, outcome: { status: 'processing' } }
    }
    const { handleVideoFailure } = await import('@/lib/video-lifecycle')
    await handleVideoFailure(snapshotId, GOOGLE_OMNI_TIMEOUT_ERROR)
    return failed(GOOGLE_OMNI_TIMEOUT_ERROR, { ...videoMeta, status: 'failed', error: GOOGLE_OMNI_TIMEOUT_ERROR })
  }

  const provider = videoProviderFor(videoMeta.taskId)
  // Clients poll at this cadence; tell them, and let one query per half
  // cadence reach the provider when several watch the same task. Retake and
  // the upscale pipeline advance their own jobs on every check.
  const nextPollAfterMs = getVideoSnapshotPollIntervalMs([{ videoMeta }])
  if (!force && !provider.storesOutput && !(await claimVideoTaskCheck(admin, videoMeta.taskId, Math.min(3_000, nextPollAfterMs / 2)))) {
    return { body: { status: 'processing', ...where, nextPollAfterMs }, outcome: { status: 'processing' } }
  }
  const result = await queryVideoTask(videoMeta.taskId, {
    userId: ownerUserId,
    storedVideoUrl: videoMeta.videoUrl || videoMeta.providerUrl,
    waitBriefly,
  })
  const body = { ...result, ...where }

  // Retake publishes its own snapshot, poster, failure and billing.
  if (provider.ownsSnapshot) {
    const status = result.queryFailed ? 'processing' : result.status
    return {
      body,
      outcome: status === 'completed' && result.videoUrl
        ? { status: 'completed', videoUrl: result.videoUrl, stored: isPermanentUrl(result.videoUrl) }
        : status === 'failed' ? { status: 'failed', error: result.error } : { status: 'processing' },
    }
  }

  if (happyWanTaskProvider(videoMeta.taskId) && (result.status === 'completed' || result.status === 'failed')) {
    await (await import('@/lib/billing/mcp-video')).settleMcpVideoStatus(ownerUserId, videoMeta.taskId, result.status)
  }

  if (result.status === 'completed' && result.videoUrl) {
    const meta = completedVideoMeta(videoMeta, { ...result, videoUrl: result.videoUrl })
    // A concurrent caller may already have recorded (and copied) this
    // completion; never write the provider URL back over it.
    const recordCompletion = () => {
      const update = admin.from('snapshots').update({ video_meta: meta }).eq('id', snapshotId)
      return videoMeta.status === 'processing' ? update.eq('video_meta->>status', 'processing') : update
    }
    // Makaron jobs that already saved their output need no copy.
    if (provider.storesOutput && isPermanentUrl(result.videoUrl)) {
      await recordCompletion()
      repairPoster(defer, admin, ownerUserId, snap, result.videoUrl)
      return { body: { ...body, status: 'completed' }, outcome: { status: 'completed', videoUrl: result.videoUrl, stored: true, meta } }
    }
    // Record the playable provider URL (MAGI-2/HappyWan stay processing for
    // the background sweep until their permanent copy exists). Only the
    // caller that records the completion starts the copy.
    let copies = true
    if (!keepsProcessing) {
      const { data: recorded } = await recordCompletion().select('id').maybeSingle()
      copies = Boolean(recorded)
      if (!recorded) {
        // The card was settled elsewhere meanwhile (failed, cancelled or
        // completed): answer with what is recorded, never revive it.
        const { data: current } = await admin.from('snapshots')
          .select('id, project_id, image_url, video_meta').eq('id', snapshotId).maybeSingle()
        const currentStatus = (current?.video_meta as VideoMeta | undefined)?.status
        if (current && currentStatus && currentStatus !== 'completed' && currentStatus !== 'processing') {
          return resolveVideoSnapshotStatus({ ...options, snap: current as VideoSnapshotRow })
        }
      }
    }
    if (copies) persistAfterStatus(defer, { admin, ownerUserId, snap, meta, providerUrl: result.videoUrl, timeoutMs: persistTimeoutMs })
    // Return completed immediately with the provider URL; the copy replaces it.
    return { body: { ...body, status: 'completed' }, outcome: { status: 'completed', videoUrl: result.videoUrl, stored: false } }
  }

  if (result.status === 'failed') {
    const { handleVideoFailure } = await import('@/lib/video-lifecycle')
    await handleVideoFailure(snapshotId, result.error)
    return failed(result.error, { ...videoMeta, status: 'failed', error: result.error })
  }

  return { body: { ...body, nextPollAfterMs }, outcome: { status: 'processing' } }
}

/**
 * Record a provider result on a legacy (v1) `project_animations` row and copy
 * a finished video into storage.
 */
export async function recordLegacyAnimationResult(options: {
  admin: SupabaseAdmin
  taskId: string
  result: VideoTaskResult
  defer: DeferVideoWork
}): Promise<void> {
  const { admin, taskId, result, defer } = options
  if (result.status === 'completed' && result.videoUrl) {
    const providerUrl = result.videoUrl
    const { data: anim } = await admin
      .from('project_animations')
      .select('id, project_id, projects(user_id)')
      .eq('piapi_task_id', taskId)
      .single()
    await admin.from('project_animations').update({ status: 'completed', video_url: providerUrl }).eq('piapi_task_id', taskId)
    const projects = anim?.projects as { user_id?: string } | Array<{ user_id?: string }> | undefined
    const ownerUserId = Array.isArray(projects) ? projects[0]?.user_id : projects?.user_id
    if (!anim?.project_id || !ownerUserId) return
    defer('persist', async () => {
      try {
        const saved = await saveProviderVideo({ admin, ownerUserId, projectId: anim.project_id, videoId: anim.id, providerUrl })
        if (saved) {
          await admin.from('project_animations').update({ video_url: saved.url }).eq('id', anim.id)
          console.log(`Video ${anim.id} persisted to Storage`)
        }
      } catch (err) {
        console.error('Video persist error:', err)
      }
    })
  } else if (result.status === 'failed') {
    await admin.from('project_animations').update({ status: 'failed' }).eq('piapi_task_id', taskId)
  }
}
