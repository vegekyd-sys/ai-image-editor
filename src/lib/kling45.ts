import { kling45ImageError, kling45ReferenceEndpoint, kling45ReferencePrompt, kling45Provider, kling45PriceModel, kling45TaskPattern as taskPattern } from './kling45-contract'
import { getEvolinkVideoApiKey, getEvolinkTask } from './evolink'
import sharp from 'sharp'
import { getSupabaseAdmin } from './supabase/service'
import { readProviderImage } from './provider-image-preflight'
import { falQueueHeaders, pollFalQueue } from './fal-h3-max-video'
import { filterAndRemapImages } from './kling'
import { getVideoModelCapability } from './video-model-capabilities'
import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import type { GetVideoStatusResult } from './skills/get-video-status'

const model = 'kling-4.5'
const falBase = 'kling/v4.5-preview'
const evoBase = 'kling-v4.5-preview-'
const table = 'mcp_video_reservations'
const week = 7 * 86400000

async function receipt(taskId: string, owner?: string) {
  if (!owner || !taskPattern.test(taskId)) throw new Error('Invalid Kling task.')
  const { data, error } = await getSupabaseAdmin().from(table)
    .select('quote,created_at,kling_draft,status').eq('user_id', owner).eq('model_id', model).eq('task_id', taskId).single()
  if (error || !data) throw new Error('Kling task unavailable for this account.')
  return data
}

async function frame(url: string) {
  const bytes = await readProviderImage(url, 30_000_000, { falAsset: true, evolinkAsset: true })
  const { width, height, format } = await sharp(bytes).metadata()
  if (!width || !height || Math.min(width,height) < 300 || Math.max(width,height) > 2.5 * Math.min(width,height)
    || !['jpeg','png'].includes(format)) throw new Error('Use JPEG or PNG, ≥300px per side, 2:5–5:2.')
  return url
}

export async function submitKling45(input: CreateVideoInput): Promise<CreateVideoResult> {
  let submitted = false
  try {
    if (!input.userId || !input.onBeforeProviderSubmit || !input.billingRequestId) throw new Error('Authenticated video reservation required.')
    if (input.previousInteractionId || input.keepOriginalSound || input.videoUrl || input.videoUrls?.length || input.audioUrls?.length || input.referenceVoiceIds?.length ||
      input.retake || input.videoOperation && input.videoOperation !== 'generate' ||
      input.generateAudio === false || input.contentFilter != null || input.outputFormat === 'mov' || input.webSearch || input.videoExtendDirection)
      throw new Error('Kling 4.5 accepts text, ordered references, boundary frames or an owned draft only.')
    const resolution = input.videoResolution && input.videoResolution !== 'auto' ? input.videoResolution : '480p'
    if (resolution !== '480p' && resolution !== '1080p') throw new Error('Choose 480p or 1080p.')
    let duration = input.duration ?? 5
    let endpoint: string
    let payload: Record<string, unknown>
    if (input.draftTaskId != null && (typeof input.draftTaskId !== 'string' || !taskPattern.test(input.draftTaskId)))
      throw new Error('Invalid Kling draft task.')
    if (input.endFrameOnly != null && input.endFrameOnly !== false) throw new Error('A last frame requires a first frame.')
    const reference = input.imageWorkflow === 'reference-to-video'
    const fal = input.draftTaskId ? kling45Provider(input.draftTaskId) === 'fal-kling45' : reference
    if (reference && input.images.filter(Boolean).length > 9) throw new Error('At most 9 reference images.')
    const marked = /<<<(?:media|image)_\d+>>>/.test(input.script)
    if (reference && marked && /@image_?\d+/i.test(input.script)) throw new Error('Invalid Kling @ImageN reference. Use either timeline markers or @ImageN.')
    const { filteredImages: images, finalPrompt } = marked
      ? filterAndRemapImages(input.script, input.images, Infinity)
      : { filteredImages: input.images.filter(Boolean), finalPrompt: input.script }
    if (marked && Array.from(input.script.matchAll(/<<<(?:media|image)_(\d+)>>>/g)).some(m => !input.images[Number(m[1]) - 1]))
      throw new Error(reference ? 'Missing reference image.' : 'Missing boundary frame.')
    if (input.draftTaskId) {
      if (input.imageWorkflow || input.images.some(Boolean) || input.endFrameOnly || resolution !== '1080p') throw new Error('Promote a draft alone at 1080p.')
      const source = await receipt(input.draftTaskId, input.userId)
      const draft = source.kling_draft
      if (source.status !== 'completed' || source.quote.priceId !== `video:${kling45PriceModel(input.draftTaskId)}:480p:generate` || !draft?.id ||
        !(draft.expires > Date.now()) || !(Date.parse(source.created_at) + (fal ? 2 : 1) * week > Date.now()))
        throw new Error('Draft unavailable or expired. Use an unexpired 480p draft from your account.')
      duration = source.quote.durationSec
      if (input.duration != null && duration !== input.duration) throw new Error('Use the original draft duration.')
      if (!fal && draft.id !== taskPattern.exec(input.draftTaskId)![2]) throw new Error('Invalid draft receipt.')
      endpoint = fal ? falBase + '/draft-to-video' : evoBase + 'draft-to-video'
      payload = fal ? { draft_id: draft.id } : { model: endpoint, source_task_id: draft.id }
    } else {
      const imageError = kling45ImageError(input.imageWorkflow, images.length)
      if (imageError) throw new Error(imageError)
      if (reference && !marked && images.length !== input.images.length) throw new Error('Missing reference image.')
      const prompt = reference ? kling45ReferencePrompt(finalPrompt.trim(), images.length) : finalPrompt.trim().replace(/<<<(?:media|image)_(\d+)>>>/g, (_, index) => {
        if (!images[Number(index)-1]) throw new Error('Missing boundary frame.')
        return '@image_' + index
      })
      const chars = Array.from(prompt)
      const ascii = chars.filter(c => c.charCodeAt(0) < 128).length
      if (!prompt || (!reference && Buffer.byteLength(prompt) > 60000) || ascii / 52000 + (chars.length - ascii) / 22000 > 1) throw new Error('Missing or oversized Kling prompt.')
      const ratio = input.aspectRatio ?? '16:9'
      if ((reference || !images.length) && ratio !== 'auto' && !getVideoModelCapability(model).supportedAspectRatios?.includes(ratio)) throw new Error('Unsupported Kling ratio.')
      if (reference) {
        endpoint = kling45ReferenceEndpoint
        payload = { prompt, duration, resolution, aspect_ratio: ratio, image_urls: await Promise.all(images.map(frame)) }
      } else {
        endpoint = evoBase + (images.length ? 'image-to-video' : 'text-to-video')
        payload = { model: endpoint, prompt, duration, quality: resolution }
        if (images.length) {
          const frames = await Promise.all(images.map(frame))
          payload.image_start = frames[0]
          if (frames.length === 2) payload.image_end = frames[1]
        } else payload.aspect_ratio = ratio === 'auto' ? 'adaptive' : ratio
      }
    }
    if (!Number.isInteger(duration) || duration < 3 || duration > 45) throw new Error('Kling requires 3–45 whole seconds.')
    const headers = fal ? falQueueHeaders() : {
      Authorization: 'Bearer ' + getEvolinkVideoApiKey(), 'Content-Type': 'application/json',
    }
    await input.onBeforeProviderSubmit({ model, durationSec: duration, resolution, imageCount: images.length, imageWorkflow: input.imageWorkflow, draftTaskId: input.draftTaskId })
    submitted = true
    const url = fal ? 'https://queue.fal.run/' + endpoint : 'https://api.evolink.ai/v1/videos/generations'
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(60000) })
    if (!response.ok) {
      submitted = ![400,401,402,403,404,410,413,415,422,429].includes(response.status)
      if (response.status === 410 && input.draftTaskId) throw new Error('Draft unavailable or expired.')
      throw new Error('Kling 4.5 submission HTTP ' + response.status)
    }
    const body = await response.json()
    const id = fal ? body.request_id : body.id
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id) || (!fal && (!id.startsWith('task-unified-') || body.model && body.model !== endpoint))) throw new Error('Missing Kling receipt.')
    const queue = !fal ? 'evo' : typeof body.status_url === 'string' && body.status_url.includes('/kling/requests/') ? 'root' : 'preview'
    const taskId = 'k45-' + queue + '-' + id
    return { success: true, taskId, provider: fal ? 'fal-kling45' : 'evolink-kling45', providerModel: endpoint, videoModel: model,
      outputDuration: duration, status: 'processing', message: 'Kling 4.5 Preview. Task ID: ' + taskId }
  } catch (error) {
    return { success: false, retryable: false, submissionUncertain: submitted, message: error instanceof Error ? error.message : 'Kling submission failed.' }
  }
}

export async function pollKling45(taskId: string, owner?: string): Promise<GetVideoStatusResult> {
  const row = await receipt(taskId, owner)
  const [,queue,id] = taskPattern.exec(taskId)!
  const evo = queue === 'evo'
  const isDraft = row.quote.priceId.endsWith(':480p:generate')
  const saveDraft = async (handle: unknown, expiry: unknown) => {
    if (!isDraft || row.kling_draft || typeof handle !== 'string' || !handle || typeof expiry !== 'number' || !Number.isSafeInteger(expiry)) return
    const kling_draft = { id: handle, expires: Math.min(expiry, Date.parse(row.created_at) + (evo ? 1 : 2) * week) }
    const { error } = await getSupabaseAdmin().from(table).update({ kling_draft }).eq('task_id', taskId).eq('user_id', owner!)
    if (error) throw new Error('Retry this task to save the draft receipt.')
    row.kling_draft = kling_draft
  }
  const result = evo
    ? { ...await getEvolinkTask(id, evoBase), taskId }
    : await pollFalQueue(taskId, 'https://queue.fal.run/' + (queue === 'preview' ? falBase : 'kling'), id, 'Kling 4.5',
      body => saveDraft(body.draft_id, body.draft_expires_at))
  if (evo && result.status === 'completed') {
    if (!result.videoUrl?.startsWith('https://')) throw new Error('Missing Kling result URL. Check this task again.')
    if ('draftExpiresAt' in result) await saveDraft(id, result.draftExpiresAt)
  }
  const { settleMcpVideoStatus } = await import('./billing/mcp-video')
  await settleMcpVideoStatus(owner!, taskId, result.status)
  return { ...result, draftExpiresAt: row.kling_draft?.expires, success: result.status !== 'failed', message: result.error || (row.kling_draft
    ? 'Kling draft ' + taskId + ' available until ' + new Date(row.kling_draft.expires).toISOString() + '. 1080p is charged separately.'
    : 'Kling 4.5 ' + result.status) }
}
