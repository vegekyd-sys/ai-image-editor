import { seedanceContentFilter } from './seedance-selection'
import { orderedVideoReferences } from './ordered-video-references'
import { createEvolinkTask, getEvolinkTask, EvolinkSubmissionError, getEvolinkVideoApiKey } from './evolink'
import { getSupabaseAdmin } from './supabase/service'
import { inspectReferenceStreams, validateVideoAudioReferences } from './video-audio-reference-preflight'
import { probeMP4Dimensions, probeMP4Duration } from './mp4-probe'
import { readProviderImage } from './provider-image-preflight'
import { normalizeVideoModelId, normalizeVideoResolution, resolveVideoProviderModel, validateVideoModelRequest } from './video-model-capabilities'
import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import type { GetVideoStatusResult } from './skills/get-video-status'

export async function submitSeedance26(input: CreateVideoInput): Promise<CreateVideoResult> {
  const model = normalizeVideoModelId(input.videoModel)
  const flash = model === 'seedance-2.6-flash'
  if (!flash && model !== 'seedance-2.6') throw new Error('Invalid Seedance 2.6 model.')
  let submitted = false
  try {
    if (!input.userId || !input.onBeforeProviderSubmit || !input.billingRequestId) throw new Error('Authenticated video reservation required.')
    if (flash && input.contentFilter === false) throw new Error('Seedance 2.6 Flash does not support Mature Mode.')
    if (input.previousInteractionId || input.keepOriginalSound || input.retake ||
        input.webSearch || input.videoExtendDirection === 'backward' ||
        input.draftTaskId || input.endFrameOnly || input.motionControl ||
        input.imageWorkflow && !['reference-to-video', 'image-to-video'].includes(input.imageWorkflow))
      throw new Error('Unsupported Seedance 2.6 options. Use forward continuation.')
    const { images, videos, audio, prompt } = orderedVideoReferences({ ...input,
      script: input.script.replace(/@(image|video|audio)(\d+)/gi, (_, type, n) => '@' + type[0].toUpperCase() + type.slice(1).toLowerCase() + n),
    }, 'Seedance 2.6')
    const operation = input.videoOperation ?? 'generate'
    const resolution = normalizeVideoResolution(model, input.videoResolution)
    const frame = input.imageWorkflow === 'image-to-video'
    let duration = input.duration ?? 5
    if (!prompt || Array.from(prompt).length > 10000) throw new Error('Missing or oversized Seedance 2.6 prompt.')
    const options = {
      model, operation, resolution, aspectRatio: input.aspectRatio, outputDuration: duration,
      imageWorkflow: input.imageWorkflow, imageReferenceCount: images.length, hasVideoReference: !!videos.length,
      videoReferenceCount: videos.length, hasAudioReference: !!audio.length, audioReferenceCount: audio.length,
      voiceReferenceCount: input.referenceVoiceIds?.length,
    }
    const invalid = validateVideoModelRequest(options)
    if (invalid) throw new Error(invalid)
    const endpoint = resolveVideoProviderModel(options)!
    getEvolinkVideoApiKey()
    const assets = { evolinkAsset: true }
    for (const url of images) {
      const data = await readProviderImage(url, 30_000_000, assets)
      const { format, width, height } = await (await import('sharp')).default(data).metadata()
      if (!format || !['jpeg','png','webp'].includes(format) || !width || !height ||
          Math.min(width, height) < 300 || Math.max(width, height) > 6000 || width / height < .4 || width / height > 2.5)
        throw new Error('Unsupported Seedance 2.6 image format.')
    }
    await validateVideoAudioReferences(audio, { model: 'Seedance 2.6', maxBytes: 15_000_000,
      formats: ['mp3', 'wav'], minSeconds: 2, evolinkAsset: true })
    // Bill measured media, never caller-provided duration hints.
    let seconds = 0
    for (const url of videos) {
      const bytes = await readProviderImage(url, 200_000_000, { ...assets, mediaType: 'video' })
      const length = probeMP4Duration(bytes)
      const size = probeMP4Dimensions(bytes)
      if (!length || !Number.isFinite(length) || length < 2 || seconds + length > 30 ||
          !size || size.width * size.height < 409600 || size.width * size.height > 8295044 || Math.min(size.width, size.height) < 300 || Math.max(size.width, size.height) > 6000 ||
          size.width / size.height < .4 || size.width / size.height > 2.5)
        throw new Error('Use MP4 video, 2–30s each, ≤30s total, 300–6000px per side, aspect 0.4–2.5.')
      const stream = await inspectReferenceStreams(bytes)
      const fps = Number(stream.match(/Video:.*?\b(\d+(?:\.\d+)?) fps/)?.[1])
      if (!Number.isFinite(fps) || fps < 24 || fps > 60)
        throw new Error('Use a 24–60 fps MP4 source for Seedance 2.6.')
      if (operation === 'edit' && seconds === 0) {
        if (length < 4) throw new Error('Editing requires a source of at least 4s.')
        duration = length
      }
      seconds += length
    }
    const contentFilter = seedanceContentFilter(model, input.contentFilter)
    await input.onBeforeProviderSubmit({ model, resolution, operation, durationSec: duration,
      referenceVideoDurationSec: seconds, imageCount: images.length, contentFilter })
    submitted = true
    const id = await createEvolinkTask({
      model: endpoint, prompt: prompt.replace(/@(Image|Video|Audio)\d+/g, tag => tag.toLowerCase()),
      images, videoUrls: videos, audioUrls: audio, quality: resolution,
      aspectRatio: frame || operation !== 'generate' ? 'adaptive'
        : input.aspectRatio && input.aspectRatio !== 'auto' ? input.aspectRatio : flash ? '16:9' : 'adaptive',
      duration: operation === 'edit' ? -1 : duration,
      generateAudio: input.generateAudio ?? true, contentFilter, outputFormat: input.outputFormat,
    })
    const taskId = (flash ? 'sd26-f-' : 'sd26-') + id
    return { success: true, taskId, provider: 'evolink-seedance26', providerModel: endpoint, videoModel: model,
      outputDuration: duration, status: 'processing', message: 'Seedance 2.6. Task ID: ' + taskId }
  } catch (error) {
    return { success: false, retryable: false, submissionUncertain: submitted && !(error instanceof EvolinkSubmissionError),
      message: error instanceof Error ? error.message : 'Seedance 2.6 submission failed.' }
  }
}

/** Read the original provider job without creating work or settling a reservation. */
export async function readSeedance26Status(taskId: string, owner?: string): Promise<GetVideoStatusResult> {
  const flash = taskId.startsWith('sd26-f-')
  const model = flash ? 'seedance-2.6-flash' : 'seedance-2.6'
  const prefix = flash ? 'sd26-f-' : 'sd26-'
  const id = taskId.slice(prefix.length)
  if (!owner || !taskId.startsWith(prefix) || !/^task-unified-[\w-]+$/.test(id)) throw new Error('Invalid Seedance task.')
  const { data, error } = await getSupabaseAdmin().from('mcp_video_reservations')
    .select('id').eq('user_id', owner).eq('model_id', model).eq('task_id', taskId).single()
  if (error || !data) throw new Error('Seedance task unavailable for this account.')
  const family = new RegExp('^' + model.replace('.', '\\.') + '-(text-to-video|reference-to-video|image-to-video|video-edit|video-extend)$')
  const { status, videoUrl, error: reason } = await getEvolinkTask(id, model + '-', family)
  if (status === 'completed' && !videoUrl?.startsWith('https://')) throw new Error('Missing Seedance video. Retry original status.')
  return { status, videoUrl, error: reason, success: status !== 'failed', message: reason || model + ' ' + status }
}

export async function pollSeedance26(taskId: string, owner?: string): Promise<GetVideoStatusResult> {
  const result = await readSeedance26Status(taskId, owner)
  if (owner) await (await import('./billing/mcp-video')).settleMcpVideoStatus(owner, taskId, result.status)
  return result
}
