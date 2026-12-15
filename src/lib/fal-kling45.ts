import sharp from 'sharp'
import { getSupabaseAdmin } from './supabase/service'
import { readProviderImage } from './provider-image-preflight'
import { falQueueHeaders, pollFalQueue } from './fal-h3-max-video'
import { filterAndRemapImages } from './kling'
import { getVideoModelCapability } from './video-model-capabilities'
import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import type { GetVideoStatusResult } from './skills/get-video-status'

const model = 'kling-4.5'
const base = 'kling/v4.5-preview'
const table = 'mcp_video_reservations'
const fortnight = 14 * 86400000
const taskPattern = /^k45-(root|preview)-([a-zA-Z0-9_-]+)$/

async function receipt(taskId: string, owner?: string) {
  if (!owner || !taskPattern.test(taskId)) throw new Error('Invalid Kling task.')
  const { data, error } = await getSupabaseAdmin().from(table)
    .select('quote,created_at,kling_draft,status').eq('user_id', owner).eq('model_id', model).eq('task_id', taskId).single()
  if (error || !data) throw new Error('Kling task unavailable for this account.')
  return data
}

async function frame(url: string) {
  const bytes = await readProviderImage(url, 30_000_000, { falAsset: true })
  const { width, height, format } = await sharp(bytes).metadata()
  if (!width || !height || Math.min(width,height) < 300 || Math.max(width,height) > 2.5 * Math.min(width,height)
    || !['jpeg','png','webp'].includes(format)) throw new Error('Use JPEG, PNG or WebP, ≥300px per side, 2:5–5:2.')
  return url
}

export async function submitKling45(input: CreateVideoInput): Promise<CreateVideoResult> {
  let submitted = false
  try {
    if (!input.userId || !input.onBeforeProviderSubmit || !input.billingRequestId) throw new Error('Authenticated video reservation required.')
    if (input.previousInteractionId || input.keepOriginalSound || input.videoUrl || input.videoUrls?.length || input.audioUrls?.length || input.referenceVoiceIds?.length ||
      input.retake || input.videoOperation && input.videoOperation !== 'generate' || input.imageWorkflow === 'reference-to-video' ||
      input.generateAudio === false || input.contentFilter != null || input.outputFormat === 'mov' || input.webSearch || input.videoExtendDirection)
      throw new Error('Kling 4.5 accepts text, boundary frames or an owned draft only.')
    const resolution = input.videoResolution && input.videoResolution !== 'auto' ? input.videoResolution : '480p'
    if (resolution !== '480p' && resolution !== '1080p') throw new Error('Choose 480p or 1080p.')
    let duration = input.duration ?? 5
    let endpoint: string
    let payload: Record<string, unknown>
    if (input.draftTaskId != null && (typeof input.draftTaskId !== 'string' || !taskPattern.test(input.draftTaskId)))
      throw new Error('Invalid Kling draft task.')
    if (input.endFrameOnly != null && typeof input.endFrameOnly !== 'boolean') throw new Error('Invalid end frame option.')
    const marked = /<<<(?:media|image)_\d+>>>/.test(input.script)
    const { filteredImages: images, finalPrompt } = marked
      ? filterAndRemapImages(input.script, input.images, Infinity)
      : { filteredImages: input.images.filter(Boolean), finalPrompt: input.script }
    if (marked && Array.from(input.script.matchAll(/<<<(?:media|image)_(\d+)>>>/g)).some(m => !input.images[Number(m[1]) - 1]))
      throw new Error('Missing boundary frame.')
    if (input.draftTaskId) {
      if (input.images.some(Boolean) || input.endFrameOnly || resolution !== '1080p') throw new Error('Promote a draft alone at 1080p.')
      const source = await receipt(input.draftTaskId, input.userId)
      const draft = source.kling_draft
      if (source.status !== 'completed' || !source.quote.priceId.endsWith(':480p:generate') || !draft?.id ||
        !(draft.expires > Date.now()) || !(Date.parse(source.created_at) + fortnight > Date.now()))
        throw new Error('Draft unavailable or expired. Use an unexpired 480p draft from your account.')
      duration = source.quote.durationSec
      if (input.duration != null && duration !== input.duration) throw new Error('Use the original draft duration.')
      endpoint = base + '/draft-to-video'
      payload = { draft_id: draft.id }
    } else {
      if (images.length > 2 || input.endFrameOnly && images.length !== 1 || marked && !images.length)
        throw new Error('Provide a start frame, end frame or ordered start/end pair.')
      const prompt = finalPrompt.trim().replace(/<<<(?:media|image)_(\d+)>>>/g, (_, index) => {
        if (!images[Number(index)-1]) throw new Error('Missing boundary frame.')
        return '@image_' + (input.endFrameOnly ? 2 : index)
      })
      const chars = Array.from(prompt)
      const ascii = chars.filter(c => c.charCodeAt(0) < 128).length
      if (!prompt || ascii / 52000 + (chars.length - ascii) / 22000 > 1) throw new Error('Missing or oversized Kling prompt.')
      endpoint = base + (images.length ? '/image-to-video' : '/text-to-video')
      payload = { prompt, duration, resolution, enable_safety_checker: true }
      if (images.length) {
        const frames = await Promise.all(images.map(frame))
        if (!input.endFrameOnly) payload.start_image_url = frames[0]
        if (input.endFrameOnly || frames.length === 2) payload.end_image_url = frames.at(-1)
      } else {
        const ratio = input.aspectRatio ?? '16:9'
        if (ratio !== 'auto' && !getVideoModelCapability(model).supportedAspectRatios?.includes(ratio)) throw new Error('Unsupported Kling ratio.')
        payload.aspect_ratio = ratio
      }
    }
    if (!Number.isInteger(duration) || duration < 3 || duration > 45) throw new Error('Kling requires 3–45 whole seconds.')
    const headers = falQueueHeaders()
    await input.onBeforeProviderSubmit({ model, durationSec: duration, resolution, imageCount: images.length })
    submitted = true
    const response = await fetch('https://queue.fal.run/' + endpoint, { method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error' })
    if (!response.ok) {
      submitted = ![400,401,402,403,404,422,429].includes(response.status)
      throw new Error('Kling 4.5 submission HTTP ' + response.status)
    }
    const { request_id, status_url } = await response.json()
    if (typeof request_id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(request_id)) throw new Error('Missing fal receipt.')
    const queue = typeof status_url === 'string' && status_url.includes('/kling/requests/') ? 'root' : 'preview'
    const taskId = 'k45-' + queue + '-' + request_id
    return { success: true, taskId, provider: 'fal-kling45', providerModel: endpoint, videoModel: model,
      outputDuration: duration, status: 'processing', message: 'Kling 4.5 Preview. Task ID: ' + taskId }
  } catch (error) {
    return { success: false, retryable: false, submissionUncertain: submitted, message: error instanceof Error ? error.message : 'Kling submission failed.' }
  }
}

export async function pollKling45(taskId: string, owner?: string): Promise<GetVideoStatusResult> {
  const row = await receipt(taskId, owner)
  const [,queue,id] = taskPattern.exec(taskId)!
  const isDraft = row.quote.priceId.endsWith(':480p:generate')
  const result = await pollFalQueue(taskId, 'https://queue.fal.run/' + (queue === 'preview' ? base : 'kling'), id, 'Kling 4.5', async body => {
    if (!isDraft || row.kling_draft || typeof body.draft_id !== 'string' || !Number.isSafeInteger(body.draft_expires_at)) return
    const kling_draft = { id: body.draft_id, expires: Math.min(Number(body.draft_expires_at), Date.parse(row.created_at) + fortnight) }
    const { error } = await getSupabaseAdmin().from(table).update({ kling_draft }).eq('task_id', taskId).eq('user_id', owner!)
    if (error) throw new Error('Retry this task to save the draft receipt.')
    row.kling_draft = kling_draft
  })
  const { settleMcpVideoStatus } = await import('./billing/mcp-video')
  await settleMcpVideoStatus(owner!, taskId, result.status)
  return { ...result, draftExpiresAt: row.kling_draft?.expires, success: result.status !== 'failed', message: result.error || (row.kling_draft
    ? 'Kling draft ' + taskId + ' available until ' + new Date(row.kling_draft.expires).toISOString() + '. 1080p is charged separately.'
    : 'Kling 4.5 ' + result.status) }
}
