import type { SupabaseClient } from '@supabase/supabase-js'
import type { VideoMeta } from '@/types'
import { isEvolinkVideoSource } from './evolink-video-source'
import { storeEvolinkVideo } from './evolink-video-storage.server'
import { parseOwnedStorageObject } from './supabase/storage'
import { probeVideoDimensionsFromUrl } from './video-dimensions'

const table = 'video_original_transfers'
type Target = { target: 'snapshot' | 'animation'; target_id: string; project_id: string; task_id: string | null }
type Receipt = (Target | { target: 'standalone'; target_id: string; project_id: null; task_id: null }) & { user_id: string; source_url: string }
type Transfer = Receipt & { id: string; attempts: number }
type Schedule = (work: () => Promise<void>) => void

// Await only a small durable receipt, never video I/O. A killed after() leaves
// the receipt eligible for cron. Polls never reset the retry count or lease.
export async function queueVideoOriginal(
  admin: SupabaseClient, userId: string, source: string, schedule: Schedule, target?: Target,
) {
  if (!isEvolinkVideoSource(source)) return
  const values: Receipt = { user_id: userId, source_url: source, ...(target ?? { target: 'standalone', target_id: userId, project_id: null, task_id: null }) }
  try {
    const { data, error } = await admin.from(table).upsert<Receipt>(values, {
      onConflict: 'user_id,source_url,target,target_id', ignoreDuplicates: true,
    }).select('*').abortSignal(AbortSignal.timeout(1500)).maybeSingle()
    if (error) throw error
    if (data) schedule(async () => { await runTransfer(admin, data) })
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
    .eq('video_meta->>status', 'processing') : null
  const [result] = await Promise.all([write, queueVideoOriginal(admin, userId, source, schedule, target)])
  if (result?.error) console.error('[video-original] snapshot receipt update failed', snapshotId)
}

async function copyAndBind(admin: SupabaseClient, row: Transfer) {
  const url = await storeEvolinkVideo(admin, row.user_id, row.source_url)
  if (row.target === 'animation') {
    const { error } = await admin.from('project_animations').update({ video_url: url })
      .eq('id', row.target_id).eq('project_id', row.project_id).eq('piapi_task_id', row.task_id)
      .eq('status', 'completed').eq('video_url', row.source_url)
    if (error) throw error
  }
  if (row.target !== 'snapshot') return
  const { data: snap, error } = await admin.from('snapshots').select('video_meta,image_url,projects!inner(user_id)')
    .eq('id', row.target_id).eq('project_id', row.project_id).eq('projects.user_id', row.user_id).maybeSingle()
  if (error) throw error
  const meta = snap?.video_meta as VideoMeta | undefined
  if (!meta || (meta.taskId ?? null) !== row.task_id || meta.status === 'failed' || meta.status === 'abandoned') return
  if (meta.status === 'processing') throw new Error('Awaiting provider receipt')
  if (meta.videoUrl !== row.source_url) return
  const dimensions = await probeVideoDimensionsFromUrl(url)
  const videoPath = parseOwnedStorageObject(url)?.pathname.split('/object/public/images/')[1]
  const update = admin.from('snapshots').update({
    video_meta: { ...meta, ...dimensions, videoUrl: url, videoPath, providerUrl: row.source_url },
  }).eq('id', row.target_id).eq('project_id', row.project_id).eq('video_meta->>status', 'completed')
    .eq('video_meta->>videoUrl', row.source_url)
  if (row.task_id) update.eq('video_meta->>taskId', row.task_id)
  else update.is('video_meta->>taskId', null)
  const { data, error: updateError } = await update.select('id').maybeSingle()
  if (updateError) throw updateError
  if (data) {
    const { ensureVideoPosterForSnapshot } = await import('./video-poster-repair')
    await ensureVideoPosterForSnapshot({ admin, ownerUserId: row.user_id, projectId: row.project_id,
      snapshotId: row.target_id, videoUrl: url, currentImageUrl: snap?.image_url }).catch(() => undefined)
  }
}

async function runTransfer(admin: SupabaseClient, row: Transfer) {
  const attempt = row.attempts + 1
  const retry = Date.now() + Math.min(3600, 300 * 2 ** Math.min(row.attempts, 4)) * 1000
  try {
    const { data, error } = await admin.from(table).update({ attempts: attempt, retry_at: new Date(retry).toISOString() })
      .eq('id', row.id).eq('attempts', row.attempts).is('stored_at', null).select('id').maybeSingle()
    if (error) throw error
    if (!data) return false
    await copyAndBind(admin, row)
    const done = await admin.from(table).update({ stored_at: new Date().toISOString() }).eq('id', row.id)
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
