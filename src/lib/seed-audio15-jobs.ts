import type { VideoMeta } from '@/types'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { getSupabaseAdmin } from './supabase/service'
import { isBillingEnabled, requireCredits } from './billing/credits'
import { chargeCompletedProviderTask } from './billing/completed-provider-task'
import { calculateMediaQuote, getMediaPrices, type MediaPrice } from './billing/media-pricing'
import type { BillingAttribution } from './billing/attribution'
import { stableDraftPromotionSnapshotId } from './draft-promotion'
import {
  LOCAL_MIX,
  SEED15,
  VIDEO_SOUND,
  seed15Request,
  seed15Payload,
  type Seed15Request,
} from './seed-audio15-contract'
import { seed15AdmissionSeconds } from './seed-audio15-preflight'
import { saveSeed15Result } from './seed-audio15-results'

export interface AudioJobOwner {
  userId: string
  projectId?: string
  attribution?: BillingAttribution
}
interface Job {
  created_at: string
  project_id: string | null
  request_id: string
  task_id: string | null
  fingerprint: string
  request: Seed15Request
  price: MediaPrice
  artifacts?: Awaited<ReturnType<typeof saveSeed15Result>>
  attribution: BillingAttribution
  status: 'submitting' | 'processing' | 'completed' | 'failed'
  message?: string
  result?: Awaited<ReturnType<typeof saveSeed15Result>> & { credits: number; firstTrackIndex?: number }
}
const base = 'https://api.evolink.ai/v1'
function headers() {
  const key = process.env.EVOLINK_API_KEY?.trim()
  if (!key) throw new Error('EvoLink is not configured.')
  return { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
}
async function owned(owner: AudioJobOwner, id: string) {
  z.string().uuid().parse(id)
  const db = getSupabaseAdmin()
  if (owner.projectId) {
    const p = await db
      .from('projects')
      .select('id')
      .eq('id', owner.projectId)
      .eq('user_id', owner.userId)
      .maybeSingle()
    if (p.error || !p.data) throw new Error('Project is not accessible.')
  }
  const { data, error } = await db
    .from('seed_audio_jobs')
    .select('*')
    .eq('user_id', owner.userId)
    .eq('request_id', id)
    .maybeSingle()
  if (error) throw new Error('Audio task journal unavailable.')
  if (data && data.project_id !== (owner.projectId ?? null))
    throw new Error('Request belongs to another project.')
  return data as Job | null
}
function view(job: Job) {
  return {
    requestId: job.request_id,
    taskId: job.task_id,
    status: job.status,
    model: job.request.model,
    message: job.message,
    ...job.result,
  }
}
async function update(owner: AudioJobOwner, id: string, values: Record<string, unknown>) {
  const { data, error } = await getSupabaseAdmin()
    .from('seed_audio_jobs')
    .update(values)
    .eq('user_id', owner.userId)
    .eq('request_id', id)
    .select()
    .single()
  if (error)
    throw new Error(
      'Receipt update pending. Recover request ' +
        id +
        (values.task_id ? ', provider task ' + values.task_id : ''),
    )
  return view(data as Job)
}

export async function startSeed15(owner: AudioJobOwner, id: string, raw: unknown) {
  const request = seed15Request.parse(raw)
  const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex')
  const previous = await owned(owner, id)
  if (previous) {
    if (previous.fingerprint !== fingerprint)
      throw new Error('Request ID already belongs to different parameters.')
    return view(previous)
  }
  if (request.model !== SEED15 && !owner.projectId) throw new Error('An owned project is required.')
  const local = request.model === LOCAL_MIX
  const price = local
    ? null
    : (await getMediaPrices()).find((r) => r.id === 'audio:' + request.model + ':default:generate')
  if (!local && !price) throw new Error('Exact model pricing is unavailable.')
  const auth = local ? undefined : headers()
  const seconds = await seed15AdmissionSeconds(request)
  const admission = price ? calculateMediaQuote(price, { durationSec: seconds }) : { credits: 0 }
  if (
    admission.credits &&
    (await isBillingEnabled()) &&
    !(await requireCredits(owner.userId, admission.credits)).ok
  )
    throw new Error('Insufficient balance for the estimated audio charge: ' + admission.credits + ' credits.')
  const insert = await getSupabaseAdmin()
    .from('seed_audio_jobs')
    .insert({
      project_id: owner.projectId,
      user_id: owner.userId,
      request_id: id,
      fingerprint,
      request,
      price: price ?? {},
      status: local ? 'processing' : 'submitting',
      task_id: local ? 'mix-' + owner.userId + '-' + id : null,
      attribution: { ...owner.attribution, projectId: owner.projectId },
    })
  if (insert.error?.code === '23505') {
    const claimed = await owned(owner, id)
    if (!claimed || claimed.fingerprint !== fingerprint) throw new Error('Request conflict.')
    return view(claimed)
  }
  if (insert.error) throw new Error('Could not claim audio request.')
  if (local) return view((await owned(owner, id))!)
  let prepared = request
  if (request.model === SEED15 && request.translate_to) {
    try {
      const { prepareSeedTranslation } = await import('./seed-audio15-translation')
      prepared = await prepareSeedTranslation(request, owner.userId)
      await update(owner, id, { request: prepared })
    } catch {
      return update(owner, id, {
        status: 'failed',
        message:
          'Could not prepare the target script. Check the source recording or supply translated_script.',
      })
    }
  }
  if (request.model === VIDEO_SOUND && request.source_range) {
    try {
      const { prepareAudioSelection } = await import('./audio-edit-media')
      const url = await prepareAudioSelection(
        request.video_urls[0],
        request.source_range,
        owner.userId + '/' + owner.projectId + '/seed-audio/' + id,
      )
      prepared = { ...request, video_urls: [url], return_video: false, format: 'wav', sample_rate: 48000 }
    } catch (error) {
      return update(owner, id, {
        status: 'failed',
        message: error instanceof Error ? error.message : 'Video selection preparation failed.',
      })
    }
  }
  // A lost POST response is ambiguous. Leave the claim intact and never issue another POST.
  const uncertain = () =>
    update(owner, id, {
      status: 'submitting',
      message: 'Provider acceptance could not be confirmed. Retain request ' + id + ' for reconciliation.',
    })
  let r: Response
  let body
  try {
    r = await fetch(base + '/audios/generations', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify(seed15Payload(prepared)),
      signal: AbortSignal.timeout(60_000),
    })
    body = await r.json()
  } catch {
    return uncertain()
  }
  if (!r.ok && r.status >= 400 && r.status < 500 && r.status !== 408)
    return update(owner, id, {
      status: 'failed',
      message: body?.error?.message || 'Provider rejected the request.',
    })
  if (!r.ok || typeof body?.id !== 'string') return uncertain()
  return update(owner, id, { status: 'processing', task_id: body.id })
}

// HTTP polling, the background handler and CUI can observe the same terminal task together.
const reads = new Map<string, ReturnType<typeof settleSeed15>>()
export function getSeed15(owner: AudioJobOwner, id: string) {
  const key = JSON.stringify([owner.userId, owner.projectId, id])
  const pending = reads.get(key)
  if (pending) return pending
  const promise = settleSeed15(owner, id).finally(() => reads.delete(key))
  reads.set(key, promise)
  return promise
}
async function settleSeed15(owner: AudioJobOwner, id: string) {
  const job = await owned(owner, id)
  if (!job) throw new Error('Audio job not found.')
  if (job.status !== 'processing' || !job.task_id) return view(job)
  let saved = job.artifacts
  if (!saved && job.request.model === LOCAL_MIX) {
    const { renderProjectMix } = await import('./audio-edit-media')
    saved = await renderProjectMix(job.request, owner.userId + '/' + owner.projectId + '/seed-audio/' + id)
    await update(owner, id, { artifacts: saved })
  }
  if (!saved) {
    const r = await fetch(base + '/tasks/' + encodeURIComponent(job.task_id), {
      headers: headers(),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
    if (!r.ok) throw new Error('EvoLink status temporarily unavailable. Query the same request ID.')
    const body = await r.json()
    if (body.id !== job.task_id) throw new Error('Provider task ID mismatch.')
    if (['failed', 'cancelled'].includes(body.status))
      return update(owner, id, { status: 'failed', message: body.error?.message ?? body.status })
    if (body.status !== 'completed') return view(job)
    const root = owner.userId + '/' + (owner.projectId ?? 'standalone') + '/seed-audio/' + id
    saved = await saveSeed15Result(body, job.request, root)
    await update(owner, id, { artifacts: saved })
  }
  const quote =
    job.request.model === LOCAL_MIX
      ? { credits: 0, supplierCostUsd: 0, priceVersion: 'local' }
      : calculateMediaQuote(job.price, { durationSec: saved.billedSeconds })
  const stableId = (suffix: string) =>
    stableDraftPromotionSnapshotId({ projectId: owner.userId, designPath: 'seed-audio/' + id + '/' + suffix })
  const credits =
    quote.credits === 0
      ? 0
      : await chargeCompletedProviderTask({
          id: stableId('debit'),
          userId: owner.userId,
          model: job.request.model,
          tool: 'create_seed_audio',
          fingerprint: job.fingerprint,
          taskId: job.task_id,
          credits: quote.credits,
          supplierCostUsd: quote.supplierCostUsd,
          attribution: job.attribution,
        })
  const prompt = 'prompt' in job.request ? job.request.prompt : (job.request.title ?? job.request.model)
  let firstTrackIndex: number | undefined
  if (owner.projectId) {
    const db = getSupabaseAdmin()
    const max = await db
      .from('project_music')
      .select('track_index')
      .eq('project_id', owner.projectId)
      .order('track_index', { ascending: false })
      .limit(1)
    if (max.error) throw new Error('Audio Index lookup failed.')
    const allocation = await db.rpc('seed_audio_track_index', {
      p_project: owner.projectId,
      p_request: id,
      p_count: saved.tracks.length,
      p_existing: (max.data?.[0]?.track_index ?? -1) + 1,
    })
    if (allocation.error) throw new Error('Track allocation pending. Query the same request.')
    for (const [index, t] of saved.tracks.entries()) {
      const trackIndex = allocation.data + index
      const write = await db.from('project_music').upsert(
        {
          project_id: owner.projectId,
          user_id: owner.userId,
          suno_task_id: job.task_id,
          track_index: trackIndex,
          prompt,
          audio_url: t.audioUrl,
          duration: t.duration,
          title: t.title,
          tags: [
            'audio',
            job.request.model,
            t.trackType,
            'kind:' + ('kind' in job.request ? job.request.kind : job.request.model),
            'format:' + t.format,
          ]
            .filter(Boolean)
            .join(','),
          status: 'completed',
          selected: false,
        },
        { onConflict: 'suno_task_id,track_index', ignoreDuplicates: true },
      )
      if (write.error) throw new Error('Audio Index publication pending.')
      if (t.videoUrl) {
        const order = await db.rpc('next_sort_order', { p_project_id: owner.projectId })
        if (order.error) throw new Error('Timeline allocation pending.')
        const video = await db.from('snapshots').upsert(
          {
            id: stableId('video'),
            project_id: owner.projectId,
            type: 'video',
            image_url: '/video-placeholder.png',
            tips: [],
            sort_order: order.data,
            message_id: '',
            description: t.title,
            video_meta: {
              origin: 'generated',
              createdAt: new Date(job.created_at).toISOString(),
              prompt,
              provider: 'evolink',
              providerModel: job.request.model.slice(8),
              videoUrl: t.videoUrl,
              model: job.request.model,
              taskId: job.task_id,
              status: 'completed',
              duration: t.videoDuration ?? t.duration,
              sourceUrls: 'video_urls' in job.request ? job.request.video_urls : [],
              sourceSnapshotIds: [],
            } satisfies VideoMeta,
          },
          { onConflict: 'id', ignoreDuplicates: true },
        )
        if (video.error) throw new Error('Video publication pending.')
      }
    }
    firstTrackIndex = allocation.data
  }
  return update(owner, id, {
    status: 'completed',
    result: {
      ...saved,
      credits,
      firstTrackIndex,
      priceVersion: quote.priceVersion,
      completedAt: new Date().toISOString(),
    },
  })
}

export async function waitSeed15(owner: AudioJobOwner, id: string, maxMs = 55_000) {
  const until = Date.now() + maxMs
  let result = await getSeed15(owner, id)
  while (result.status === 'processing' && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    result = await getSeed15(owner, id)
  }
  return result
}

// Finish accepted requests even after the HTTP request or Agent run has ended.
export async function reconcileSeedAudioTasks() {
  const db = getSupabaseAdmin()
  const now = new Date().toISOString()
  const { data, error } = await db
    .from('seed_audio_jobs')
    .select('user_id,project_id,request_id,check_after')
    .eq('status', 'processing')
    .lte('check_after', now)
    .order('check_after')
    .limit(12)
  if (error) throw error
  let settled = 0
  for (const row of data ?? []) {
    const nextCheck = new Date(Date.now() + 300_000).toISOString()
    const claim = await db
      .from('seed_audio_jobs')
      .update({ check_after: nextCheck })
      .eq('user_id', row.user_id)
      .eq('request_id', row.request_id)
      .eq('check_after', row.check_after)
      .eq('status', 'processing')
      .select('request_id')
      .maybeSingle()
    if (claim.error) throw claim.error
    if (!claim.data) continue
    try {
      const result = await getSeed15(
        { userId: row.user_id, projectId: row.project_id ?? undefined },
        row.request_id,
      )
      if (result.status !== 'processing') settled++
    } catch (error) {
      console.error(
        '[seed-audio] Reconciliation pending',
        row.request_id,
        error instanceof Error ? error.message : String(error),
      )
    }
  }
  return settled
}
