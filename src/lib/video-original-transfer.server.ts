import type { SupabaseClient } from '@supabase/supabase-js'
import type { VideoMeta } from '@/types'
import { isEvolinkVideoSource } from './evolink-video-source'
import { storeEvolinkVideo } from './evolink-video-storage.server'
import { parseOwnedStorageObject } from './supabase/storage'
import { probeVideoDimensionsFromUrl } from './video-dimensions'

const table = 'video_original_transfers'
type Target = { target: 'snapshot' | 'animation'; target_id: string; project_id: string; task_id: string | null }
type Receipt = (Target | { target: 'standalone'; target_id: string; project_id: null; task_id: string }) & { user_id: string; source_url: string }
type Transfer = Receipt & { id: string; attempts: number }
type Watch = Omit<Transfer, 'target' | 'source_url' | 'task_id'> & { target: 'standalone'; source_url: null; task_id: string }
type Schedule = (work: () => Promise<void>) => void

// Older standalone tasks can lack both a project and a billing reservation.
// Leave a receipt at submission so closing the CLI cannot strand their result.
export async function watchStandaloneTask(admin: SupabaseClient, userId: string, taskId: string) {
  if (!/^(?:sd26-(?:f-)?|k45-evo-)?task-unified-[a-zA-Z0-9_-]+$/.test(taskId)) return
  try {
    const { error } = await admin.from(table).upsert({
      user_id: userId, task_id: taskId, target_id: taskId, target: 'standalone', source_url: null,
      retry_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    }, { onConflict: 'user_id,source_url,target,target_id', ignoreDuplicates: true }).abortSignal(AbortSignal.timeout(1500))
    if (error) throw error
  } catch {
    console.error('[video-original] standalone task receipt unavailable')
  }
}

// Completed cards are already durable. Keep receipt and transfer I/O off the playback path.
// A standalone poll only proves knowledge of the task ID, never ownership.
export function deferVideoOriginal(
  admin: SupabaseClient, userId: string, source: string, schedule: Schedule, target: Target | string,
) {
  if (!isEvolinkVideoSource(source)) return
  schedule(async () => {
    if (typeof target === 'string') {
      const [watch, reservation] = await Promise.all([
        admin.from(table).select('id').eq('user_id', userId).eq('task_id', target)
          .eq('target', 'standalone').is('source_url', null).maybeSingle(),
        admin.from('mcp_video_reservations').select('task_id').eq('user_id', userId).eq('task_id', target).maybeSingle(),
      ])
      if (!watch.data && !reservation.data) return
    }
    const work: Promise<void>[] = []
    await queueVideoOriginal(admin, userId, source, fn => { work.push(fn()) }, target)
    await Promise.all(work)
  })
}

// Await only a small durable receipt, never video I/O. A killed after() leaves
// the receipt eligible for cron. Polls never reset the retry count or lease.
export async function queueVideoOriginal(
  admin: SupabaseClient, userId: string, source: string, schedule: Schedule, target: Target | string,
) {
  if (!isEvolinkVideoSource(source)) return
  const values: Receipt = {
    user_id: userId, source_url: source,
    ...(typeof target === 'string' ? { target: 'standalone', target_id: target, project_id: null, task_id: target } : target),
  }
  try {
    const { data, error } = await admin.from(table).upsert<Receipt>(values, {
      onConflict: 'user_id,source_url,target,target_id', ignoreDuplicates: true,
    }).select('*').abortSignal(AbortSignal.timeout(1500)).maybeSingle()
    if (error) throw error
    if (data) schedule(async () => { await runTransfer(admin, data) })
    else if (values.target !== 'standalone') schedule(async () => {
      const { data: prior } = await admin.from(table).select('*').eq('user_id', userId)
        .eq('project_id', values.project_id).eq('target', values.target).eq('target_id', values.target_id)
        .eq('source_url', source).not('stored_at', 'is', null).maybeSingle()
      if (prior && prior.task_id === (values.task_id ?? null)) await copyAndBind(admin, prior)
    })
  } catch {
    // A bookkeeping outage cannot invalidate a provider delivery or cause another paid submission.
    console.error('[video-original] receipt unavailable')
    schedule(async () => {
      try { await copyAndBind(admin, { ...values, id: '', attempts: 0 }) }
      catch { console.error('[video-original] fallback copy failed') }
    })
  }
}

// A later poll must not overwrite a CDN URL or a new task on the same card.
export async function deliverEvolinkSnapshot(
  admin: SupabaseClient, userId: string, projectId: string, snapshotId: string,
  meta: VideoMeta, source: string, schedule: Schedule,
) {
  const target = { target: 'snapshot' as const, target_id: snapshotId, project_id: projectId, task_id: meta.taskId }
  const write = meta.taskId ? admin.from('snapshots').update({
    video_meta: { ...meta, status: 'completed', videoUrl: source, providerUrl: source },
  }).eq('id', snapshotId).eq('project_id', projectId).eq('video_meta->>taskId', meta.taskId)
    .eq('video_meta->>status', 'processing').select('id').maybeSingle() : null
  const result = await write
  if (result?.data) {
    // The committed card itself is durable input for recover_video_original_transfers.
    // Do not make first playback wait for a second database transaction.
    deferVideoOriginal(admin, userId, source, schedule, target)
    return source
  }
  // An overlapping poll may already have published a CDN copy or replaced this task.
  const { data } = await admin.from('snapshots').select('video_meta')
    .eq('id', snapshotId).eq('project_id', projectId).maybeSingle()
  const current = data?.video_meta
  return current?.taskId === meta.taskId && current?.status === 'completed' ? current.videoUrl as string : null
}

// Standalone CLI/MCP receipts also work when the provider no longer recognizes a task.
export async function storedVideoForTask(admin: SupabaseClient, userId: string, taskId: string) {
  if (!/^(task-unified-|sd26-|k45-evo-)/.test(taskId)) return
  try {
    const { data } = await admin.from(table).select('stored_url').eq('target', 'standalone').eq('user_id', userId).eq('task_id', taskId)
      .not('stored_at', 'is', null).order('stored_at', { ascending: false }).limit(1)
      .abortSignal(AbortSignal.timeout(350)).maybeSingle()
    if (!data?.stored_url) return
    const url = parseOwnedStorageObject(data.stored_url)
    if (url?.pathname.startsWith('/storage/v1/object/public/images/' + userId + '/')) return data.stored_url as string
  } catch { /* A lookup failure must not block the original provider status check. */ }
}

export async function storedVideoStatus(admin: SupabaseClient, userId: string, taskId: string) {
  const videoUrl = await storedVideoForTask(admin, userId, taskId)
  if (!videoUrl) return
  let draftExpiresAt: number | undefined
  if (taskId.startsWith('k45-evo-')) {
    const { data } = await admin.from('mcp_video_reservations').select('kling_draft,status')
      .eq('user_id', userId).eq('task_id', taskId).eq('model_id', 'kling-4.5').maybeSingle()
    if (data?.status !== 'completed') return
    draftExpiresAt = data.kling_draft?.expires
  }
  return { taskId, status: 'completed' as const, videoUrl, draftExpiresAt,
    message: draftExpiresAt ? 'Kling draft ' + taskId + ' available until ' + new Date(draftExpiresAt).toISOString() +
      '. 1080p is charged separately.' : 'Video rendering completed!' }
}

async function copyAndBind(admin: SupabaseClient, row: Transfer) {
  const url = await storeEvolinkVideo(admin, row.user_id, row.source_url)
  if (row.target === 'animation') {
    const animation = () => admin.from('project_animations').update({ status: 'completed', video_url: url })
      .eq('id', row.target_id).eq('project_id', row.project_id).eq('piapi_task_id', row.task_id)
    const first = await animation().eq('status', 'processing').select('id').maybeSingle()
    if (first.error) throw first.error
    if (!first.data) {
      const bound = await animation().eq('status', 'completed').eq('video_url', row.source_url).select('id').maybeSingle()
      if (bound.error) throw bound.error
      if (!bound.data) {
        const current = await admin.from('project_animations').select('status,video_url')
          .eq('id', row.target_id).eq('project_id', row.project_id).eq('piapi_task_id', row.task_id).maybeSingle()
        if (current.error || current.data?.status === 'processing' || current.data?.video_url === row.source_url)
          throw new Error('Animation binding incomplete')
      }
    }
  }
  if (row.target !== 'snapshot') return url
  const { data: snap, error } = await admin.from('snapshots').select('video_meta,image_url,projects!inner(user_id)')
    .eq('id', row.target_id).eq('project_id', row.project_id).eq('projects.user_id', row.user_id).maybeSingle()
  if (error) throw error
  const meta = snap?.video_meta as VideoMeta | undefined
  if (!meta || (meta.taskId ?? null) !== row.task_id || meta.status === 'failed' || meta.status === 'abandoned') return url
  if (meta.status === 'processing') throw new Error('Awaiting provider receipt')
  if (meta.videoUrl !== row.source_url) return url
  const dimensions = await probeVideoDimensionsFromUrl(url)
  const videoPath = parseOwnedStorageObject(url)?.pathname.split('/object/public/images/')[1]
  const { data, error: updateError } = await admin.rpc('bind_video_original', {
    p_user: row.user_id, p_project: row.project_id, p_snapshot: row.target_id, p_task: row.task_id ?? null,
    p_source: row.source_url, p_url: url, p_path: videoPath ?? null,
    p_width: dimensions?.width ?? null, p_height: dimensions?.height ?? null,
  })
  if (updateError) throw updateError
  if (!data) throw new Error('Snapshot changed during transfer')
  if (data) {
    const { ensureVideoPosterForSnapshot } = await import('./video-poster-repair')
    await ensureVideoPosterForSnapshot({ admin, ownerUserId: row.user_id, projectId: row.project_id,
      snapshotId: row.target_id, videoUrl: url, currentImageUrl: snap?.image_url }).catch(() => undefined)
  }
  return url
}

async function runTransfer(admin: SupabaseClient, row: Transfer | Watch) {
  const attempt = row.attempts + 1
  const retry = Date.now() + Math.min(3600, 300 * 2 ** Math.min(row.attempts, 4)) * 1000
  try {
    const { data, error } = await admin.from(table).update({ attempts: attempt, retry_at: new Date(retry).toISOString() })
      .eq('id', row.id).eq('attempts', row.attempts).is('stored_at', null).select('id').maybeSingle()
    if (error) throw error
    if (!data) return false
    let stored_url: string | undefined
    if (row.source_url === null) {
      stored_url = await storedVideoForTask(admin, row.user_id, row.task_id)
      if (!stored_url) {
        // Read only the existing task. Never submit, refund or charge from this worker.
        const { getEvolinkTask } = await import('./evolink')
        const result = row.task_id.startsWith('sd26-')
          ? await (await import('./evolink-seedance26')).readSeedance26Status(row.task_id, row.user_id)
          : row.task_id.startsWith('k45-evo-')
            ? await getEvolinkTask(row.task_id.slice('k45-evo-'.length), 'kling-v4.5-preview-')
            : await getEvolinkTask(row.task_id)
        if (result.status === 'failed') {
          await admin.from(table).update({ attempts: 48 }).eq('id', row.id)
          return false
        }
        if (result.status !== 'completed') return false
        if (!result.videoUrl) throw new Error('Missing original')
        stored_url = await storeEvolinkVideo(admin, row.user_id, result.videoUrl)
      }
    } else {
      stored_url = await copyAndBind(admin, row)
    }
    const done = await admin.from(table).update({ stored_at: new Date().toISOString(), stored_url }).eq('id', row.id)
    if (done.error) throw done.error
    return true
  } catch {
    console.error('[video-original] transfer failed', { id: row.id, attempt, exhausted: attempt >= 48 })
    return false
  }
}

export async function reconcileVideoOriginals(admin: SupabaseClient) {
  const { data, error } = await admin.from(table).select('*').is('stored_at', null)
    .lte('retry_at', new Date().toISOString()).lt('attempts', 48).order('retry_at').limit(8)
  if (error) throw new Error('Video original reconciliation unavailable')
  let stored = 0
  const queue = (data || []).values()
  async function work() {
    for (const row of queue) if (await runTransfer(admin, row)) stored++
  }
  await Promise.all([work(), work()])
  return stored
}
