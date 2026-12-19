import { falVideoReferences as museReferences, idPattern, pollReservedVideo } from './fal-reserved-video'
export { museReferences }
import { falQueueHeaders } from './fal-h3-max-video'
import { probeMP4Duration } from './mp4-probe'
import { readProviderImage } from './provider-image-preflight'
import { resolveVideoProviderModel, validateVideoModelRequest } from './video-model-capabilities'
import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import type { GetVideoStatusResult } from './skills/get-video-status'

const model = 'muse-video-2'
const queue = 'https://queue.fal.run/meta/muse-video-2'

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
  return pollReservedVideo(taskId, owner, model, 'muse2-', queue, 'Muse Video 2')
}
