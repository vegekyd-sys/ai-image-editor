import { isEvolinkVideoSource } from '@/lib/evolink-video-source'
import { deliverEvolinkSnapshot, reconcileVideoOriginals } from '@/lib/video-original-transfer.server'
import { redberryTaskModel } from '@/lib/redberry-contract'
import { happyWanTaskProvider } from '@/lib/happywan-contract'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { handleVideoFailure } from '@/lib/video-lifecycle'
import type { VideoMeta } from '@/types'
import { reconcileMcpVideos } from '@/lib/billing/mcp-video'
import { isRemotionExportTaskId, remotionExportJobId } from '@/lib/remotion-export-flags'

export const maxDuration = 1800

type SnapshotProject = { user_id?: string } | Array<{ user_id?: string }>

function getProjectInfo(projects: SnapshotProject | null | undefined) {
  return Array.isArray(projects) ? projects[0] : projects
}

function getPublishedSnapshotIds(metadata: Record<string, unknown> | null | undefined): string[] {
  if (!metadata) return []
  if (Array.isArray(metadata.publishedSnapshotIds)) {
    return metadata.publishedSnapshotIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
  }
  return typeof metadata.publishedSnapshotId === 'string' && metadata.publishedSnapshotId
    ? [metadata.publishedSnapshotId]
    : []
}

async function tryHandleVideoFailure(snapshotId: string, error?: string): Promise<boolean> {
  try {
    return await handleVideoFailure(snapshotId, error)
  } catch (failureError) {
    console.error(`[cron/video-poll] Failed to persist terminal state for ${snapshotId}:`, failureError)
    return false
  }
}

export async function GET(req: NextRequest) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = getSupabaseAdmin()
  const originalReconciliation = (async () => {
    const { error } = await admin.rpc('recover_video_original_transfers')
    if (error) console.error('[video-original] catch-up unavailable')
    return reconcileVideoOriginals(admin)
  })().catch(() => {
    console.error('[video-original] reconciliation unavailable')
    return 0
  })
  const pipelineReconciliation = import('@/lib/video-upscale-pipeline').then(m => m.reconcileVideoPipelines()).catch(() => 0)
  const retakeReconciliation = import('@/lib/video-retake').then(m => m.reconcileVideoRetakes()).catch(() => 0)
  const audioReconciliation = import('@/lib/seed-audio15-jobs').then(m => m.reconcileSeedAudioTasks()).catch(error => {
    console.error('[cron/video-poll] Audio reconciliation failed:', error)
    return 0
  })
  const mcpReconciliation = reconcileMcpVideos().catch(error => {
    console.error('[cron/video-poll] MCP billing reconciliation failed:', error)
    return 0
  })
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString()

  const { data: stale } = await admin
    .from('snapshots')
    .select('id, project_id, image_url, video_meta, created_at, projects(user_id)')
    .eq('type', 'video')
    .lt('created_at', tenMinAgo)
    .filter('video_meta->>status', 'eq', 'processing')
    .order('created_at', { ascending: true })
    .limit(20)

  // An export can have a second pending timeline card after the worker has
  // already published the canonical one. Resolve it from its own job.
  const exportIds = [...new Set((stale || []).flatMap(snap => {
    const id = remotionExportJobId((snap.video_meta as VideoMeta | null)?.taskId)
    return id ? [id] : []
  }))]
  const exportRows = exportIds.length ? await admin.from('remotion_export_jobs')
    .select('id, project_id, user_id, status, storage_url, workspace_path, duration_seconds, width, height, error')
    .in('id', exportIds).eq('publish', true).eq('output_type', 'video') : null
  if (exportRows?.error) console.error('[cron/video-poll] Remotion job lookup failed:', exportRows.error.message)
  const exportsById = new Map((exportRows?.data || []).map(job => [job.id, job]))

  let processed = 0
  for (const snap of stale || []) {
    const vm = snap.video_meta as VideoMeta
    if (!vm?.taskId) continue
    const ownerUserId = getProjectInfo(snap.projects as SnapshotProject)?.user_id
    if (isRemotionExportTaskId(vm.taskId)) {
      const job = exportsById.get(remotionExportJobId(vm.taskId))
      if (!job || job.project_id !== snap.project_id || job.user_id !== ownerUserId) continue
      let meta: VideoMeta
      if (job.status === 'completed' && job.storage_url) {
        meta = { ...vm, taskId: `remotion-export-${job.id}`, status: 'completed',
          videoUrl: job.storage_url, providerUrl: job.storage_url, videoPath: job.workspace_path || vm.videoPath,
          duration: job.duration_seconds ?? vm.duration, width: job.width ?? vm.width, height: job.height ?? vm.height }
      } else if (job.status === 'failed') {
        meta = { ...vm, status: 'failed', error: job.error || 'Remotion export failed' }
      } else continue
      // The worker or the snapshot API may have settled this card since the scan.
      const { data: changed, error } = await admin.from('snapshots').update({ video_meta: meta })
        .eq('id', snap.id).eq('project_id', snap.project_id)
        .eq('video_meta->>taskId', vm.taskId).eq('video_meta->>status', 'processing')
        .select('id').maybeSingle()
      if (error) console.error('[cron/video-poll] Remotion snapshot update failed:', error.message)
      if (changed) processed++
      continue
    }
    const isHappyWan = happyWanTaskProvider(vm.taskId)
    let needsPermanentSource = redberryTaskModel(vm.taskId) || vm.taskId.startsWith('sd26-') || vm.taskId.startsWith('muse2-') || vm.model === 'magi-2' || vm.model === 'magi-2.5' || isHappyWan
    const createdAt = vm.createdAt || snap.created_at
    const createdAtMs = new Date(createdAt).getTime()
    const age = Number.isFinite(createdAtMs) ? Date.now() - createdAtMs : 0

    try {
      let result: { taskId?: string; status: string; videoUrl?: string; error?: string } & Partial<import('@/lib/skills/get-video-status').GetVideoStatusResult>

      if (vm.taskId.startsWith('video-retake-')) {
        const { advanceVideoRetake } = await import('@/lib/video-retake')
        result = { taskId: vm.taskId, ...await advanceVideoRetake(vm.taskId, ownerUserId) }
      } else if (vm.taskId.startsWith('sd26-')) {
        const { pollSeedance26 } = await import('@/lib/evolink-seedance26')
        result = { taskId: vm.taskId, ...await pollSeedance26(vm.taskId, ownerUserId) }
      } else if (vm.taskId.startsWith('muse2-')) {
        const { pollMuse } = await import('@/lib/fal-muse')
        result = { taskId: vm.taskId, ...await pollMuse(vm.taskId, ownerUserId) }
      } else if (vm.taskId.startsWith('k45-')) {
        const { pollKling45 } = await import('@/lib/kling45')
        result = { taskId: vm.taskId, ...await pollKling45(vm.taskId, ownerUserId) }
      } else if (vm.taskId.startsWith('video-pipeline-')) {
        const { advanceVideoPipeline } = await import('@/lib/video-upscale-pipeline')
        result = { taskId: vm.taskId, ...await advanceVideoPipeline(vm.taskId, ownerUserId) }
      } else if (vm.taskId.startsWith('mr-wan30-')) {
        const { getMuleRouterVideoTask } = await import('@/lib/mulerouter-video')
        result = await getMuleRouterVideoTask(vm.taskId)
      } else if (vm.taskId.startsWith('task-unified-')) {
        const { getEvolinkTask } = await import('@/lib/evolink')
        result = await getEvolinkTask(vm.taskId, vm.model === 'magi-2.5' ? vm.providerModel ?? 'magi-2.5-' : undefined)
      } else if (vm.taskId.startsWith('cgt-')) {
        const { getSeedanceTask } = await import('@/lib/seedance')
        result = await getSeedanceTask(vm.taskId)
      } else if (vm.taskId.startsWith('mc-')) {
        const { getKlingMotionControlTask } = await import('@/lib/kling')
        result = await getKlingMotionControlTask(vm.taskId.slice(3))
      } else if (vm.taskId.startsWith('xai-')) {
        const { getXaiVideoTask } = await import('@/lib/xai-video')
        result = await getXaiVideoTask(vm.taskId, ownerUserId)
      } else if (vm.taskId.startsWith('google-omni-')) {
        const { getGoogleOmniVideoTask } = await import('@/lib/google-omni-video')
        result = await getGoogleOmniVideoTask(vm.taskId, vm.videoUrl || vm.providerUrl)
      } else if (vm.taskId.startsWith('minimax-h3-')) {
        const { getMinimaxVideoTask } = await import('@/lib/minimax-video')
        result = await getMinimaxVideoTask(vm.taskId)
      } else if (redberryTaskModel(vm.taskId)) {
        result = await (await import('@/lib/miorouter-redberry')).getRedberryTask(vm.taskId)
      } else if (isHappyWan) {
        result = await (await import('@/lib/modelstudio-happywan')).getHappyWanVideoTask(vm.taskId)
      } else if (vm.taskId.startsWith('fal-h3max-')) {
        const { getFalH3MaxVideoTask } = await import('@/lib/fal-h3-max-video')
        result = await getFalH3MaxVideoTask(vm.taskId)
      } else if (vm.taskId.startsWith('sync3-')) {
        const { getSyncLipsyncTask } = await import('@/lib/sync-lipsync')
        result = await getSyncLipsyncTask(vm.taskId)
      } else {
        const { getKlingTask } = await import('@/lib/kling')
        result = await getKlingTask(vm.taskId)
      }

      if ((vm.model === 'magi-2.5' || isHappyWan || redberryTaskModel(vm.taskId)) && ownerUserId && (result.status === 'completed' || result.status === 'failed')) {
        await (await import('@/lib/billing/mcp-video')).settleMcpVideoStatus(ownerUserId, vm.taskId, result.status)
      }
      if (result.status === 'failed') {
        if (vm.taskId.startsWith('video-retake-')) processed++
        else if (await tryHandleVideoFailure(snap.id, result.error)) processed++
      } else if (result.status === 'completed' && result.videoUrl) {
        const updatedMeta = { ...vm, status: 'completed' as const, videoUrl: result.videoUrl, providerUrl: result.videoUrl, ...(result.draftExpiresAt ? { draftExpiresAt: result.draftExpiresAt } : {}), ...(result.stage ? { pipelineStage: result.stage, baseVideoUrl: result.baseVideoUrl, enhancementStatus: result.enhancementStatus, requestedResolution: result.requestedResolution, resolution: result.actualResolution ?? vm.resolution } : {}) }
        if (isEvolinkVideoSource(result.videoUrl)) {
          needsPermanentSource = true
          if (!ownerUserId) continue
          const work: Promise<void>[] = []
          await deliverEvolinkSnapshot(admin, ownerUserId, snap.project_id, snap.id, updatedMeta, result.videoUrl, fn => { work.push(fn()) })
          await Promise.all(work)
          processed++
          continue
        }
        if (needsPermanentSource && ownerUserId) {
          const { uploadVideo } = await import('@/lib/supabase/storage')
          const response = await fetch(result.videoUrl, { signal: AbortSignal.timeout(90_000) })
          if (!response.ok) throw new Error(`Provider output download failed (HTTP ${response.status}).`)
          const buffer = new Uint8Array(await response.arrayBuffer())
          const { probeMP4Dimensions, probeMP4Duration } = await import('@/lib/mp4-probe')
          const dimensions = probeMP4Dimensions(buffer)
          if (!dimensions) throw new Error('Provider result is not a readable MP4.')
          const permanentUrl = await uploadVideo(admin, ownerUserId, snap.project_id, snap.id, buffer)
          if (!permanentUrl) throw new Error('Could not save the provider original.')
          Object.assign(updatedMeta, dimensions, {
            ...(isHappyWan ? { duration: probeMP4Duration(buffer) ?? vm.duration } : {}),
            videoUrl: permanentUrl,
            videoPath: `${ownerUserId}/${snap.project_id}/videos/${snap.id}.mp4`,
          })
        }
        const update = admin.from('snapshots').update({ video_meta: updatedMeta }).eq('id', snap.id)
        if (needsPermanentSource) update.eq('video_meta->>taskId', vm.taskId).eq('video_meta->>status', 'processing')
        await update
        if (ownerUserId) {
          const { ensureVideoPosterForSnapshot } = await import('@/lib/video-poster-repair')
          await ensureVideoPosterForSnapshot({
            admin,
            ownerUserId,
            projectId: snap.project_id,
            snapshotId: snap.id,
            videoUrl: updatedMeta.videoUrl,
            currentImageUrl: snap.image_url,
          })
        }
        processed++
      }
      // still processing after 30min → mark timeout
      if (!needsPermanentSource && result.status !== 'completed' && result.status !== 'failed' && !vm.taskId.startsWith('video-retake-') && !vm.taskId.startsWith('k45-') && !vm.taskId.startsWith('video-pipeline-') && age > 30 * 60 * 1000) {
        if (await tryHandleVideoFailure(snap.id, 'Timed out after 30 minutes')) processed++
      }
    } catch (e) {
      console.error(`[cron/video-poll] Error polling ${snap.id}:`, e)
      if (!needsPermanentSource && !vm.taskId.startsWith('video-retake-') && !vm.taskId.startsWith('k45-') && !vm.taskId.startsWith('video-pipeline-') && age > 30 * 60 * 1000) {
        if (await tryHandleVideoFailure(snap.id, 'Provider polling failed after 30 minutes')) processed++
      }
    }
  }

  let remotionProcessed = 0
  let remotionError: string | undefined
  try {
    const { runNextRemotionExportJob } = await import('@/lib/remotion-export')
    const remotionResult = await runNextRemotionExportJob()
    if (remotionResult) {
      remotionProcessed = 1
      const { job } = remotionResult
      const publishedSnapshotIds = job.output_type === 'video' && job.publish && job.storage_url
        ? getPublishedSnapshotIds(job.metadata)
        : []
      if (publishedSnapshotIds.length > 0) {
        const { data: snapshots } = await admin
          .from('snapshots')
          .select('id, image_url')
          .in('id', publishedSnapshotIds)
        const currentImages = new Map((snapshots || []).map((snap) => [snap.id, snap.image_url]))
        const { ensureVideoPosterForSnapshot } = await import('@/lib/video-poster-repair')
        for (const snapshotId of publishedSnapshotIds) {
          await ensureVideoPosterForSnapshot({
            admin,
            ownerUserId: job.user_id,
            projectId: job.project_id,
            snapshotId,
            videoUrl: job.storage_url,
            currentImageUrl: currentImages.get(snapshotId),
          })
        }
      }
    }
  } catch (err) {
    remotionError = err instanceof Error ? err.message : String(err)
    console.error('[cron/video-poll] Error running Remotion export worker:', err)
  }

  return NextResponse.json({
    processed,
    originalsProcessed: await originalReconciliation,
    audioProcessed: await audioReconciliation,
    mcpProcessed: await mcpReconciliation,
    pipelineProcessed: await pipelineReconciliation,
    retakeProcessed: await retakeReconciliation,
    total: stale?.length || 0,
    remotionProcessed,
    ...(remotionError ? { remotionError } : {}),
  })
}
