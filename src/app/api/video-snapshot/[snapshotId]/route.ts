import { isEvolinkVideoSource } from '@/lib/evolink-video-source'
import { deliverEvolinkSnapshot, deferVideoOriginal } from '@/lib/video-original-transfer.server'
import { pendingMediaRepairs } from '@/lib/agent-media-poll'
import { redberryTaskModel } from '@/lib/redberry-contract'
import { happyWanTaskProvider } from '@/lib/happywan-contract'
import { NextRequest, NextResponse } from 'next/server'
import { after } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { getSupabaseAdmin } from '@/lib/supabase/service'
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
import { getRequestLocale } from '@/lib/server-locale'

export const maxDuration = 1800

type SnapshotProject = { user_id?: string; is_public?: boolean } | Array<{ user_id?: string; is_public?: boolean }>

function getProjectInfo(projects: SnapshotProject | null | undefined) {
  return Array.isArray(projects) ? projects[0] : projects
}

function runRemotionExportAfterResponse(jobId: string) {
  after(async () => {
    try {
      if (!shouldRunRemotionExportInline()) return
      await drainRemotionExportQueue({ source: `video-snapshot:${jobId}` })
    } catch (err) {
      console.error(`[video-snapshot] Remotion export queue drain failed after ${jobId}:`, err)
    }
  })
}

function repairVideoPosterAfterResponse(options: {
  admin: ReturnType<typeof getSupabaseAdmin>
  ownerUserId: string
  projectId: string
  snapshotId: string
  videoUrl: string | null | undefined
  currentImageUrl?: string | null
}) {
  after(async () => {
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

function persistProviderVideoAfterResponse(options: {
  admin: ReturnType<typeof getSupabaseAdmin>
  ownerUserId: string
  projectId: string
  snapshotId: string
  videoMeta: VideoMeta
  providerVideoUrl: string
  currentImageUrl?: string | null
}) {
  after(async () => {
    try {
      const buffer = await fetchProviderVideoBuffer(options.providerVideoUrl)
      if (!buffer) return

      const { probeMP4Dimensions, probeMP4Duration } = await import('@/lib/mp4-probe')
      const needsPermanentSource = ['magi-2.5', 'magi-2', 'redberry-1.0', 'redberry-1.0-turbo', 'happywan'].includes(options.videoMeta.model ?? '')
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

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ snapshotId: string }> }
) {
  try {
    const { snapshotId } = await params
    const locale = getRequestLocale(req)
    const admin = getSupabaseAdmin()
    const authResult = await authenticateRequest(req)
    const authUserId = 'auth' in authResult ? authResult.auth.userId : null
    const hasBearerAuth = req.headers.get('authorization')?.startsWith('Bearer ') ?? false

    // Load snapshot with video_meta
    const { data: snap } = await admin
      .from('snapshots')
      .select('id, project_id, video_meta, image_url, projects(user_id, is_public)')
      .eq('id', snapshotId)
      .maybeSingle()

    if (!snap?.video_meta) {
      return NextResponse.json({ error: 'Not a video snapshot' }, { status: 404 })
    }

    const project = getProjectInfo(snap.projects as SnapshotProject)
    const ownerUserId = project?.user_id
    const isPublic = project?.is_public === true
    if (!isPublic && (!authUserId || authUserId !== ownerUserId)) {
      return 'error' in authResult ? authResult.error : NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (hasBearerAuth && 'error' in authResult) return authResult.error
    if (!ownerUserId) return NextResponse.json({ error: 'Project owner not found' }, { status: 404 })

    const videoMeta = snap.video_meta as VideoMeta
    const failedOrRepairing = async (failed: VideoMeta) => {
      const pending = await pendingMediaRepairs(admin, snap.project_id, [snapshotId])
      return pending.has(snapshotId)
        ? NextResponse.json({ status: 'processing', snapshotId, recovering: true })
        : NextResponse.json({
          status: 'failed', snapshotId, imageUrl: snap.image_url || undefined,
          error: failed.error, completionActions: buildVideoFailureActions(failed, locale),
        })
    }

    if (videoMeta.status === 'completed' && videoMeta.videoUrl && isEvolinkVideoSource(videoMeta.videoUrl)) {
      deferVideoOriginal(admin, ownerUserId, videoMeta.videoUrl, after, {
        target: 'snapshot', project_id: snap.project_id, target_id: snapshotId, task_id: videoMeta.taskId,
      })
      return NextResponse.json({ status: 'completed', videoUrl: videoMeta.videoUrl, snapshotId, draftExpiresAt: videoMeta.draftExpiresAt,
        imageUrl: snap.image_url || undefined, stage: videoMeta.pipelineStage, baseVideoUrl: videoMeta.baseVideoUrl,
        enhancementStatus: videoMeta.enhancementStatus, actualResolution: videoMeta.resolution, requestedResolution: videoMeta.requestedResolution })
    }

    // If already completed with permanent URL, return immediately (no provider call)
    const needsPermanentSource = ['magi-2.5', 'magi-2', 'redberry-1.0', 'redberry-1.0-turbo', 'happywan', 'seedance-2.6', 'seedance-2.6-flash'].includes(videoMeta.model ?? '')
    if (videoMeta.status === 'completed' && videoMeta.videoUrl && (!needsPermanentSource || isPermanentUrl(videoMeta.videoUrl))) {
      const isPermanent = isPermanentUrl(videoMeta.videoUrl)
      const isRemotionExport = videoMeta.taskId?.startsWith('remotion-export-') === true
      if (isPermanent || isRemotionExport) {
        repairVideoPosterAfterResponse({
          admin,
          ownerUserId,
          projectId: snap.project_id,
          snapshotId,
          videoUrl: videoMeta.videoUrl,
          currentImageUrl: snap.image_url,
        })
        return NextResponse.json({ status: 'completed', videoUrl: videoMeta.videoUrl, snapshotId, draftExpiresAt: videoMeta.draftExpiresAt, imageUrl: snap.image_url || undefined, stage: videoMeta.pipelineStage, baseVideoUrl: videoMeta.baseVideoUrl, enhancementStatus: videoMeta.enhancementStatus, actualResolution: videoMeta.resolution, requestedResolution: videoMeta.requestedResolution })
      }
      persistProviderVideoAfterResponse({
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
      return NextResponse.json({ status: 'completed', videoUrl: videoMeta.videoUrl, snapshotId, draftExpiresAt: videoMeta.draftExpiresAt, imageUrl: snap.image_url || undefined, stage: videoMeta.pipelineStage, baseVideoUrl: videoMeta.baseVideoUrl, enhancementStatus: videoMeta.enhancementStatus, actualResolution: videoMeta.resolution, requestedResolution: videoMeta.requestedResolution })
    }
    if (videoMeta.status === 'failed') return failedOrRepairing(videoMeta)

    if (!videoMeta.taskId) {
      return NextResponse.json({ error: 'No task ID' }, { status: 400 })
    }

    if (videoMeta.taskId.startsWith('remotion-export-pending-') || videoMeta.taskId.startsWith('remotion-export-')) {
      const isPendingSnapshot = videoMeta.taskId.startsWith('remotion-export-pending-')
      const jobId = videoMeta.taskId.slice(
        isPendingSnapshot ? 'remotion-export-pending-'.length : 'remotion-export-'.length,
      )
      const job = await getRemotionExportJob(jobId)
      if (!job) return NextResponse.json({ status: 'processing', snapshotId, imageUrl: snap.image_url || undefined })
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
        repairVideoPosterAfterResponse({
          admin,
          ownerUserId,
          projectId: snap.project_id,
          snapshotId,
          videoUrl: job.storage_url,
          currentImageUrl: snap.image_url,
        })
        return NextResponse.json({ status: 'completed', videoUrl: job.storage_url, snapshotId, imageUrl: snap.image_url || undefined })
      }
      if (job.status === 'failed') {
        const updatedMeta: VideoMeta = {
          ...videoMeta,
          taskId: `remotion-export-${job.id}`,
          status: 'failed',
          error: job.error || 'Remotion export failed',
        }
        await admin.from('snapshots').update({ video_meta: updatedMeta }).eq('id', snapshotId)
          .eq('video_meta->>taskId', videoMeta.taskId).eq('video_meta->>status', 'processing')
        return failedOrRepairing(updatedMeta)
      }
      runRemotionExportAfterResponse(job.id)
      return NextResponse.json({ status: 'processing', snapshotId, imageUrl: snap.image_url || undefined })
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
      if (result.status === 'completed' && result.videoUrl) repairVideoPosterAfterResponse({ admin, ownerUserId, projectId: snap.project_id, snapshotId, videoUrl: result.videoUrl, currentImageUrl: snap.image_url })
      return NextResponse.json({ ...result, snapshotId, imageUrl: snap.image_url || undefined })
    } else if (videoMeta.taskId.startsWith('sd26-')) {
      const { pollSeedance26 } = await import('@/lib/evolink-seedance26')
      result = { taskId: videoMeta.taskId, ...await pollSeedance26(videoMeta.taskId, ownerUserId) }
    } else if (videoMeta.taskId.startsWith('muse2-')) {
      const { pollMuse } = await import('@/lib/fal-muse')
      result = { taskId: videoMeta.taskId, ...await pollMuse(videoMeta.taskId, ownerUserId) }
    } else if (videoMeta.taskId.startsWith('k45-')) {
      const { pollKling45 } = await import('@/lib/kling45')
      result = { taskId: videoMeta.taskId, ...await pollKling45(videoMeta.taskId, ownerUserId) }
    } else if (videoMeta.taskId.startsWith('video-pipeline-')) {
      const { advanceVideoPipeline } = await import('@/lib/video-upscale-pipeline')
      result = { taskId: videoMeta.taskId, ...await advanceVideoPipeline(videoMeta.taskId, ownerUserId) }
    } else if (isMuleRouter) {
      const { getMuleRouterVideoTask } = await import('@/lib/mulerouter-video')
      result = await getMuleRouterVideoTask(videoMeta.taskId)
    } else if (isEvolink) {
      const { getEvolinkTask } = await import('@/lib/evolink')
      result = await getEvolinkTask(videoMeta.taskId, videoMeta.model === 'magi-2.5' ? videoMeta.providerModel ?? 'magi-2.5-' : undefined)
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
          return failedOrRepairing(failedMeta)
        }
        return NextResponse.json({ status: 'processing', snapshotId, imageUrl: snap.image_url || undefined })
      }
      const { getGoogleOmniVideoTask } = await import('@/lib/google-omni-video')
      result = await getGoogleOmniVideoTask(videoMeta.taskId, videoMeta.videoUrl || videoMeta.providerUrl)
    } else if (isMinimax) {
      const { getMinimaxVideoTask } = await import('@/lib/minimax-video')
      result = await getMinimaxVideoTask(videoMeta.taskId)
    } else if (redberryTaskModel(videoMeta.taskId)) {
      result = await (await import('@/lib/miorouter-redberry')).getRedberryTask(videoMeta.taskId)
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

    if ((videoMeta.model === 'magi-2.5' || redberryTaskModel(videoMeta.taskId) || happyWanTaskProvider(videoMeta.taskId)) && (result.status === 'completed' || result.status === 'failed')) {
      await (await import('@/lib/billing/mcp-video')).settleMcpVideoStatus(ownerUserId, videoMeta.taskId, result.status)
    }
    if (result.status === 'completed' && result.videoUrl) {
      const updatedMeta: VideoMeta = { ...videoMeta, status: 'completed', videoUrl: result.videoUrl, providerUrl: result.videoUrl, ...(result.draftExpiresAt ? { draftExpiresAt: result.draftExpiresAt } : {}), ...(result.stage ? { pipelineStage: result.stage, baseVideoUrl: result.baseVideoUrl, enhancementStatus: result.enhancementStatus, requestedResolution: result.requestedResolution, resolution: result.actualResolution ?? videoMeta.resolution } : {}) }

      if (isEvolinkVideoSource(result.videoUrl)) {
        const videoUrl = await deliverEvolinkSnapshot(admin, ownerUserId, snap.project_id, snapshotId, updatedMeta, result.videoUrl, after)
        if (!videoUrl) return NextResponse.json({ status: 'processing', snapshotId })
        return NextResponse.json({ ...result, videoUrl, status: 'completed', snapshotId, imageUrl: snap.image_url || undefined })
      }
      // Keep the MAGI-2 snapshot eligible for background polling while its
      // provider URL is copied to permanent project storage.
      if (!needsPermanentSource) {
        await admin.from('snapshots').update({ video_meta: updatedMeta }).eq('id', snapshotId)
      }

      persistProviderVideoAfterResponse({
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
      return NextResponse.json({ ...result, status: 'completed', snapshotId, imageUrl: snap.image_url || undefined })
    }

    if (result.status === 'failed') {
      const { handleVideoFailure } = await import('@/lib/video-lifecycle')
      await handleVideoFailure(snapshotId, result.error)
      return failedOrRepairing({ ...videoMeta, status: 'failed', error: result.error })
    }

    return NextResponse.json({ ...result, snapshotId, imageUrl: snap.image_url || undefined })
  } catch (err) {
    console.error('video-snapshot GET error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ snapshotId: string }> }
) {
  try {
    const authResult = await authenticateRequest(req)
    if ('error' in authResult) return authResult.error
    const { userId } = authResult.auth
    const admin = getSupabaseAdmin()

    const { snapshotId } = await params

    const { data: snap } = await admin
      .from('snapshots')
      .select('video_meta, projects(user_id)')
      .eq('id', snapshotId)
      .maybeSingle()

    const project = getProjectInfo(snap?.projects as SnapshotProject)
    if (!snap) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (project?.user_id !== userId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (snap?.video_meta) {
      const videoMeta = snap.video_meta as VideoMeta
      const updatedMeta: VideoMeta = { ...videoMeta, status: 'abandoned' }
      await admin
        .from('snapshots')
        .update({ video_meta: updatedMeta })
        .eq('id', snapshotId)
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('video-snapshot DELETE error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
