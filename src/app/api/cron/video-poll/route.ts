import { happyWanTaskProvider } from '@/lib/happywan-contract'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { handleVideoFailure } from '@/lib/video-lifecycle'
import type { VideoMeta } from '@/types'
import { reconcileMcpVideos } from '@/lib/billing/mcp-video'
import { videoProviderFor } from '@/lib/video-providers'
import { pruneVideoTaskChecks } from '@/lib/video-task-checks'
import { keepsProcessingUntilStored, resolveVideoSnapshotStatus, settleRemotionExportSnapshot } from '@/lib/video-snapshot-status'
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
      // The worker or the snapshot API may have settled this card since the scan.
      if ((await settleRemotionExportSnapshot(admin, snap, job))?.changed) processed++
      continue
    }
    // Copy-first models and Makaron jobs with their own lifecycle never time out here.
    const timesOut = !keepsProcessingUntilStored(vm) && !happyWanTaskProvider(vm.taskId) && !videoProviderFor(vm.taskId).storesOutput
    const createdAt = vm.createdAt || snap.created_at
    const createdAtMs = new Date(createdAt).getTime()
    const age = Number.isFinite(createdAtMs) ? Date.now() - createdAtMs : 0
    if (!ownerUserId) {
      if (timesOut && age > 30 * 60 * 1000 && await tryHandleVideoFailure(snap.id, 'Timed out after 30 minutes')) processed++
      continue
    }

    try {
      // Nobody is waiting on this response: finish the copy and poster inline.
      const work: Array<() => Promise<void>> = []
      const { outcome } = await resolveVideoSnapshotStatus({
        admin, snap, ownerUserId, locale: 'en', waitBriefly: false, persistTimeoutMs: 90_000, force: true,
        defer: (kind, task) => { if (kind !== 'remotion-drain') work.push(task) },
      })
      for (const task of work) await task()
      if (outcome.status === 'completed' || outcome.status === 'failed') processed++
      else if (timesOut && age > 30 * 60 * 1000) {
        if (await tryHandleVideoFailure(snap.id, 'Timed out after 30 minutes')) processed++
      }
    } catch (e) {
      console.error(`[cron/video-poll] Error polling ${snap.id}:`, e)
      if (timesOut && age > 30 * 60 * 1000) {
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

  await pruneVideoTaskChecks(admin).catch(() => {})

  return NextResponse.json({
    processed,
    audioProcessed: await audioReconciliation,
    mcpProcessed: await mcpReconciliation,
    pipelineProcessed: await pipelineReconciliation,
    retakeProcessed: await retakeReconciliation,
    total: stale?.length || 0,
    remotionProcessed,
    ...(remotionError ? { remotionError } : {}),
  })
}
