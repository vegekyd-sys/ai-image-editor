import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import { REDBERRY_MODELS, redberryTaskModel, redberryTaskPrefix, type RedberryModel } from './redberry-contract'
import { MioSubmissionRejected, queryMioTask, submitMioTask } from './miorouter'
import { prepareReferences, inspectReferences } from './wan-media-references'
import { validateVideoModelRequest } from './video-model-capabilities'

export function prepareRedberry(model: RedberryModel, input: CreateVideoInput) {
  const videos = [...(input.videoUrl ? [input.videoUrl] : []), ...(input.videoUrls ?? [])]
  const audio = input.audioUrls ?? []
  const { prompt, images } = prepareReferences(input.script.trim(), input, videos, 'Redberry')
  const resolution = !input.videoResolution || input.videoResolution === 'auto' ? '720p' : input.videoResolution
  const duration = input.duration ?? 5
  const invalid = validateVideoModelRequest({
    model, resolution, aspectRatio: input.aspectRatio, outputDuration: duration, operation: input.videoOperation,
    imageWorkflow: input.imageWorkflow, imageReferenceCount: images.length, hasVideoReference: videos.length > 0,
    videoReferenceCount: videos.length, audioReferenceCount: audio.length,
  })
  if (invalid) throw new Error(invalid)
  if (!prompt || Array.from(prompt).length > 25_000) throw new Error('Redberry needs a prompt of up to 25,000 characters.')
  if (input.draftTaskId || input.endFrameOnly || input.retake || input.previousInteractionId || input.webSearch || input.motionControl || input.keepOriginalSound ||
      input.referenceVoiceIds?.length || input.videoExtendDirection || input.outputFormat === 'mov' ||
      (input.generateAudio != null && typeof input.generateAudio !== 'boolean'))
    throw new Error('Redberry supports MP4 generation with optional native audio.')
  for (const raw of [...images, ...videos, ...audio]) {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Redberry requires HTTPS media.')
  }
  const frames = input.imageWorkflow === 'image-to-video'
  const media = [
    ...images.map((url, i) => ({ type: frames ? (i ? 'last_frame' : 'first_frame') : 'reference_image', url })),
    ...videos.map(url => ({ type: 'reference_video', url })),
    ...audio.map(url => ({ type: 'reference_audio', url })),
  ]
  return { images, videos, audio, resolution, duration, payload: {
    prompt, duration, resolution: resolution === '4k-hdr' ? '4K' : resolution.toUpperCase(),
    dynamic_range: resolution === '4k-hdr' ? 'hdr' : 'sdr',
    ratio: !input.aspectRatio || input.aspectRatio === 'auto' ? 'adaptive' : input.aspectRatio,
    audio: input.generateAudio ?? true, output_format: 'mp4', disable_content_moderation: true,
    reference_task_type: frames || !media.length ? 'auto' : 'reference',
    ...(media.length ? { media } : {}),
  } }
}

export async function createRedberryVideo(model: RedberryModel, input: CreateVideoInput): Promise<CreateVideoResult> {
  let request: ReturnType<typeof prepareRedberry>
  try {
    request = prepareRedberry(model, input)
    const seconds = await inspectReferences(request, 'Redberry')
    await input.onBeforeProviderSubmit?.({
      model, resolution: request.resolution, operation: 'generate', durationSec: request.duration,
      referenceVideoDurationSec: seconds.reduce((sum, value) => sum + value, 0), imageCount: request.images.length,
    })
  } catch (error) {
    return { success: false, retryable: false, message: (error as Error).message }
  }
  const providerModel = REDBERRY_MODELS[model]
  try {
    const task = await submitMioTask(providerModel, request.payload)
    if (task.status === 'failed') return { success: false, retryable: false, message: task.error ?? 'Redberry failed.' }
    const taskId = redberryTaskPrefix(model) + task.id
    return { success: true, status: task.status, taskId, videoUrl: task.url, videoModel: model,
      provider: 'miorouter', providerModel, outputDuration: request.duration, message: `Redberry task accepted. Task ID: ${taskId}` }
  } catch (error) {
    return { success: false, retryable: false, submissionUncertain: !(error instanceof MioSubmissionRejected), message: (error as Error).message }
  }
}

export async function getRedberryTask(taskId: string) {
  const model = redberryTaskModel(taskId)
  if (!model) throw new Error('Invalid Redberry task ID.')
  const task = await queryMioTask(REDBERRY_MODELS[model], taskId.slice(redberryTaskPrefix(model).length))
  return { taskId, status: task.status, videoUrl: task.url, error: task.error }
}
