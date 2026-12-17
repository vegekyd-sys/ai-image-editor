import { falQueueHeaders, pollFalQueue } from './fal-h3-max-video'
import { probeMP4Duration } from './mp4-probe'
import { readProviderImage } from './provider-image-preflight'
import { getSupabaseAdmin } from './supabase/service'
import { resolveVideoProviderModel, validateVideoModelRequest } from './video-model-capabilities'
import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import type { GetVideoStatusResult } from './skills/get-video-status'

const model = 'muse-video-2'
const queue = 'https://queue.fal.run/meta/muse-video-2'
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/

// Timeline indices can be sparse and interleave stills and videos. fal numbers
// each type separately. Explicit videoUrl precedes timeline video references.
export function museReferences(input: CreateVideoInput) {
  const videos = [...(input.videoUrl ? [input.videoUrl] : []), ...(input.videoUrls ?? [])]
  const audio = input.audioUrls ?? []
  const indices = [...new Set(Array.from(input.script.matchAll(/<<<(?:image|media)_(\d+)>>>/g), m => Number(m[1])))]
  const images = indices.length ? indices.map(n => input.images[n - 1]).filter(Boolean) : input.images.filter(Boolean)
  const types = new Map<number,string>()
  let i = 0
  let v = Number(Boolean(input.videoUrl))
  for (const n of indices) {
    if (input.images[n - 1]) types.set(n, '@Image' + ++i)
    else if (input.timelineVideoIndices?.includes(n)) types.set(n, '@Video' + ++v)
    else throw new Error('Missing Muse timeline reference.')
  }
  const prompt = input.script.trim()
    .replace(/<<<(?:image|media)_(\d+)>>>/g, (_, n) => types.get(Number(n))!)
    .replace(/<<<(audio|video)_(\d+)>>>/g, (_, type, n) => (type === 'audio' ? '@Audio' : '@Video') + n)
  const counts: Record<string,number> = { Image: images.length, Audio: audio.length, Video: videos.length }
  for (const [,type,n] of prompt.matchAll(/@(Image|Video|Audio)(\d+)/g)) {
    if (+n < 1 || +n > counts[type]) throw new Error('Missing Muse reference @' + type + n)
  }
  for (const source of [...images, ...videos, ...audio]) {
    const url = new URL(source)
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use HTTPS media URLs.')
  }
  return { images, videos, audio, prompt }
}

export async function submitMuse(input: CreateVideoInput): Promise<CreateVideoResult> {
  let submitted = false
  try {
    if (!input.userId || !input.onBeforeProviderSubmit || !input.billingRequestId) throw new Error('Authenticated video reservation required.')
    if (input.previousInteractionId || input.keepOriginalSound || input.retake || input.generateAudio === false ||
        input.contentFilter != null || input.outputFormat === 'mov' || input.webSearch || input.videoExtendDirection === 'backward' ||
        input.draftTaskId || input.endFrameOnly || input.imageWorkflow && !['reference-to-video','image-to-video'].includes(input.imageWorkflow))
      throw new Error('Muse Video 2 generates MP4 with native sound and supports forward continuation only.')
    const { images, videos, audio, prompt } = museReferences(input)
    const operation = input.videoOperation ?? 'generate'
    const duration = input.duration ?? 5
    const frame = input.imageWorkflow === 'image-to-video'
    if (!prompt || Array.from(prompt).length > (frame ? 9964 : 10000)) throw new Error('Missing or oversized Muse prompt.')
    const options = {
      model, operation, resolution: input.videoResolution, aspectRatio: input.aspectRatio, outputDuration: duration,
      imageWorkflow: input.imageWorkflow, imageReferenceCount: images.length, hasVideoReference: !!videos.length,
      videoReferenceCount: videos.length, hasAudioReference: !!audio.length, audioReferenceCount: audio.length,
      voiceReferenceCount: input.referenceVoiceIds?.length,
    }
    const invalid = validateVideoModelRequest(options)
    if (invalid) throw new Error(invalid)
    const endpoint = resolveVideoProviderModel(options)!
    const payload = {
      prompt, duration, resolution: '720p',
      ...(input.aspectRatio && input.aspectRatio !== 'auto' ? { aspect_ratio: input.aspectRatio } : {}),
      ...(frame ? { image_url: images[0] } : images.length ? { reference_image_urls: images } : {}),
      ...(audio.length ? { reference_audio_urls: audio } : {}),
      ...(operation === 'extend' ? { video_url: videos[0] } : videos.length ? { video_urls: videos } : {}),
    }
    const headers = falQueueHeaders()
    // Measure actual MP4s before reserving. Client duration hints are untrusted.
    let seconds = 0
    for (const url of videos) {
      const bytes = await readProviderImage(url, 100_000_000, { mediaType: 'video', falAsset: true, evolinkAsset: true })
      const length = probeMP4Duration(bytes)
      if (!length || !Number.isFinite(length) || length < 4) throw new Error('Muse requires MP4 sources of at least four seconds each.')
      seconds += length
    }
    if (operation === 'extend') seconds = Math.min(30, seconds)
    if (seconds > 30) throw new Error('Muse video references exceed 30 seconds combined.')
    await input.onBeforeProviderSubmit({ model, resolution: '720p', operation, durationSec: duration,
      referenceVideoDurationSec: seconds, imageCount: images.length })
    submitted = true
    const response = await fetch('https://queue.fal.run/' + endpoint, {
      method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) {
      submitted = ![400,401,402,403,404,410,413,415,422,429].includes(response.status)
      throw new Error('Muse submission HTTP ' + response.status)
    }
    const { request_id: id } = await response.json()
    if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('Missing Muse receipt.')
    const taskId = 'muse2-' + id
    return { success: true, taskId, provider: 'fal-muse', providerModel: endpoint, videoModel: model,
      outputDuration: duration, status: 'processing', message: 'Muse Video 2. Task ID: ' + taskId }
  } catch (error) {
    return { success: false, retryable: false, submissionUncertain: submitted,
      message: error instanceof Error ? error.message : 'Muse submission failed.' }
  }
}

export async function pollMuse(taskId: string, owner?: string): Promise<GetVideoStatusResult> {
  const id = taskId.slice('muse2-'.length)
  if (!owner || !taskId.startsWith('muse2-') || !idPattern.test(id)) throw new Error('Invalid Muse task.')
  const { data, error } = await getSupabaseAdmin().from('mcp_video_reservations')
    .select('id').eq('user_id', owner).eq('model_id', model).eq('task_id', taskId).single()
  if (error || !data) throw new Error('Muse task unavailable for this account.')
  const result = await pollFalQueue(taskId, queue, id, 'Muse Video 2', async () => {})
  if (result.status === 'completed' && !result.videoUrl?.startsWith('https://')) throw new Error('Missing Muse video. Retry status.')
  await (await import('./billing/mcp-video')).settleMcpVideoStatus(owner, taskId, result.status)
  return { ...result, success: result.status !== 'failed', message: result.error || 'Muse Video 2 ' + result.status }
}
