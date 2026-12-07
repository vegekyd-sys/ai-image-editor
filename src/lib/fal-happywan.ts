import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import { HAPPYWAN_MODEL } from './happywan-contract'
import { resolveVideoProviderModel, validateVideoModelRequest } from './video-model-capabilities'
import { VideoTaskLookupUnavailable } from './video-provider-error'

export const HAPPYWAN_TASK_PREFIX = 'fal-happywan-'
const queue = 'https://queue.fal.run/alibaba/happy-wan'

function headers() {
  const key = process.env.FAL_KEY?.trim()
  if (!key) throw new Error('HappyWan requires FAL_KEY.')
  return { Authorization: `Key ${key}`, 'Content-Type': 'application/json' }
}

function prepareReferences(prompt: string, input: CreateVideoInput, videos: string[]) {
  const mapped = new Map<number, string>()
  const images: string[] = []
  let videoIndex = input.videoUrl ? 1 : 0
  const text = prompt.replace(/<<<(?:image|media)_(\d+)>>>/gi, (_match, raw: string) => {
    const index = Number(raw)
    const existing = mapped.get(index)
    if (existing) return existing
    const image = input.images[index - 1]
    let label: string
    if (image) label = `Image ${images.push(image)}`
    else if (index > 0 && index <= input.images.length && videoIndex < videos.length) label = `Video ${++videoIndex}`
    else throw new Error(`HappyWan media reference ${index} has no corresponding input.`)
    mapped.set(index, label)
    return label
  }).replace(/<<<(image|video|audio)_(\d+)>>>|@audio(\d+)/gi, (_match, type: string | undefined, index: string | undefined, audio: string | undefined) => {
    const number = Number(index ?? audio)
    const kind = type?.toLowerCase() === 'video' ? 'Video' : 'Audio'
    const count = kind === 'Video' ? videos.length : input.audioUrls?.length ?? 0
    if (number < 1 || number > count) throw new Error(`HappyWan ${kind} ${number} has no corresponding input.`)
    return `${kind} ${number}`
  })
  return { prompt: text, images: mapped.size ? images : input.images.filter(Boolean) }
}

export function prepareHappyWanRequest(input: CreateVideoInput) {
  const operation = input.videoOperation ?? 'generate'
  const videos = [...(input.videoUrl ? [input.videoUrl] : []), ...(input.videoUrls ?? [])]
  const audio = input.audioUrls ?? []
  const { prompt, images } = prepareReferences(input.script.trim(), input, videos)
  const resolution = input.videoResolution === 'auto' || !input.videoResolution ? '720p' : input.videoResolution
  const duration = operation === 'edit' ? undefined : input.duration ?? 5
  const invalid = validateVideoModelRequest({
    model: HAPPYWAN_MODEL, operation, resolution, aspectRatio: input.aspectRatio, outputDuration: duration,
    imageWorkflow: input.imageWorkflow, imageReferenceCount: images.length, hasVideoReference: videos.length > 0,
    videoReferenceCount: videos.length, audioReferenceCount: audio.length,
  })
  if (invalid) throw new Error(invalid)
  if (!prompt || Array.from(prompt).length > 20_000) throw new Error('HappyWan requires a prompt of at most 20,000 characters.')
  if ((input.imageWorkflow && input.imageWorkflow !== 'reference-to-video') ||
    (input.generateAudio != null && typeof input.generateAudio !== 'boolean')) {
    throw new Error('HappyWan requires subject references and a boolean native-audio setting.')
  }
  if (!['generate', 'edit', 'extend'].includes(operation) || input.previousInteractionId || input.webSearch
    || input.outputFormat === 'mov' || input.keepOriginalSound || input.referenceVoiceIds?.length
    || input.contentFilter === false || (input.videoExtendDirection && (operation !== 'extend' || input.videoExtendDirection !== 'forward'))) {
    throw new Error('HappyWan supports MP4 generation, source-length editing and forward extension with optional native audio.')
  }
  for (const url of [...images, ...videos, ...audio]) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || url.length > 8192) {
      throw new Error('HappyWan reference media requires public HTTPS download URLs.')
    }
  }
  const endpoint = resolveVideoProviderModel({ model: HAPPYWAN_MODEL, operation,
    imageReferenceCount: images.length, hasVideoReference: videos.length > 0, hasAudioReference: audio.length > 0 })!
  const referenceVideos = operation === 'generate' ? videos : videos.slice(1)
  return {
    endpoint, operation, duration, resolution, images, videos, audio,
    payload: {
      prompt, resolution, audio: input.generateAudio ?? true,
      ...(operation === 'generate' ? { aspect_ratio: input.aspectRatio && input.aspectRatio !== 'auto' ? input.aspectRatio : 'adaptive' } : { video_url: videos[0] }),
      ...(duration == null ? {} : { duration }),
      ...(images.length ? { reference_image_urls: images } : {}),
      ...(referenceVideos.length ? { reference_video_urls: referenceVideos } : {}),
      ...(audio.length ? { reference_audio_urls: audio } : {}),
    },
  }
}

async function inspectReferences({ images, videos, audio }: ReturnType<typeof prepareHappyWanRequest>) {
  const [{ default: sharp }, { readProviderImage }, { inspectProviderMedia }] = await Promise.all([
    import('sharp'), import('./provider-image-preflight'), import('./provider-media-inspection'),
  ])
  for (const [i, url] of images.entries()) {
    try {
      const meta = await sharp(await readProviderImage(url, 30_000_000, { falAsset: true }), { limitInputPixels: 64_000_000 }).metadata()
      if (!['jpeg', 'png', 'webp', 'heif'].includes(meta.format ?? '') ||
        [meta.width, meta.height].some(side => !side || side < 240 || side > 8000)) throw new Error()
    } catch {
      throw new Error(`HappyWan image ${i + 1} must be JPEG, PNG, WebP or HEIC, 240–8000 px per side and at most 30 MB.`)
    }
  }
  const videoSeconds: number[] = []
  for (const [kind, urls] of [['video', videos], ['audio', audio]] as const) {
    let total = 0
    for (const [i, url] of urls.entries()) {
      const clip = await inspectProviderMedia(url, kind, kind === 'video' ? 100_000_000 : 15_000_000).catch(() => null)
      const validTrack = clip && (kind === 'video'
        ? clip.formats.includes('mp4') && clip.fps >= 24 && clip.fps <= 60
        : clip.hasAudio && clip.formats.some(format => ['wav', 'mp3'].includes(format)))
      if (!validTrack || !clip || !Number.isFinite(clip.seconds) || clip.seconds < 2 || clip.seconds > 45) {
        const format = kind === 'video' ? 'MP4/MOV at 24–60 fps, up to 100 MB' : 'WAV/MP3, up to 15 MB'
        throw new Error(`HappyWan ${kind} ${i + 1} must be readable, 2–45 seconds, ${format}.`)
      }
      total += clip.seconds
      if (total > 45) throw new Error(`HappyWan ${kind} references must total at most 45 seconds.`)
      if (kind === 'video') videoSeconds.push(clip.seconds)
    }
  }
  return videoSeconds
}

export async function createHappyWanVideo(input: CreateVideoInput): Promise<CreateVideoResult> {
  let request: ReturnType<typeof prepareHappyWanRequest>
  let videoSeconds: number[]
  let auth: ReturnType<typeof headers>
  try {
    request = prepareHappyWanRequest(input)
    auth = headers()
    videoSeconds = await inspectReferences(request)
  } catch (error) {
    return { success: false, retryable: false, errorCode: 'INVALID_HAPPYWAN_INPUT', message: (error as Error).message }
  }
  const outputDuration = request.operation === 'edit' ? videoSeconds[0] : request.duration!
  const referenceVideoDurationSec = videoSeconds.reduce((sum, seconds) => sum + seconds, 0)
  try {
    await input.onBeforeProviderSubmit?.({
      model: HAPPYWAN_MODEL, resolution: request.resolution, operation: request.operation,
      durationSec: outputDuration, referenceVideoDurationSec, imageCount: request.images.length,
    })
  } catch (error) {
    return { success: false, retryable: false, message: (error as Error).message }
  }

  try {
    const response = await fetch(`https://queue.fal.run/${request.endpoint}`, {
      method: 'POST', headers: { ...auth, 'x-app-fal-disable-fallback': 'true' }, body: JSON.stringify(request.payload), signal: AbortSignal.timeout(45_000),
    })
    if ([400, 401, 402, 403, 404, 413, 415, 422, 429].includes(response.status)) {
      return { success: false, retryable: false, errorCode: 'HAPPYWAN_REJECTED', message: `HappyWan rejected the submission (HTTP ${response.status}).` }
    }
    const body = response.ok ? await response.json() : null
    if (typeof body?.request_id !== 'string' || !/^[\da-f-]{36}$/i.test(body.request_id)) throw new Error('No queue receipt')
    return { success: true, status: 'pending', taskId: `${HAPPYWAN_TASK_PREFIX}${body.request_id}`,
      videoModel: HAPPYWAN_MODEL, provider: HAPPYWAN_TASK_PREFIX.slice(0, -1), providerModel: request.endpoint,
      outputDuration, message: `HappyWan accepted the video. Task ID: ${HAPPYWAN_TASK_PREFIX}${body.request_id}. Poll the existing task for the result.` }
  } catch {
    return { success: false, retryable: false, submissionUncertain: true,
      message: 'HappyWan did not return a queue receipt. Reconcile the original request before generating again.' }
  }
}

export async function getHappyWanVideoTask(taskId: string) {
  const requestId = taskId.slice(HAPPYWAN_TASK_PREFIX.length)
  if (!taskId.startsWith(HAPPYWAN_TASK_PREFIX) || !/^[\da-f-]{36}$/i.test(requestId)) throw new Error('Invalid HappyWan task ID.')
  const url = `${queue}/requests/${requestId}`
  const auth = headers()
  const read = (suffix: string) => fetch(url + suffix, { headers: auth, signal: AbortSignal.timeout(15_000), cache: 'no-store' })
  const status = await read('/status')
  if (status.status === 404 || status.status === 410) throw new VideoTaskLookupUnavailable('HappyWan task lookup is unavailable.')
  if (!status.ok) throw new Error(`HappyWan status HTTP ${status.status}`)
  const state = await status.json()
  if (state.status === 'IN_QUEUE') return { status: 'pending' as const }
  if (state.status === 'FAILED' || (state.status === 'COMPLETED' && typeof state.error_type === 'string' && state.error_type)) {
    return { status: 'failed' as const, error: 'HappyWan did not produce a video.' }
  }
  if (state.status !== 'COMPLETED') return { status: 'processing' as const }
  const response = await read('')
  const result = await response.json().catch(() => null)
  if (response.status === 499 && result?.detail === 'Request was cancelled') {
    return { status: 'failed' as const, error: 'HappyWan generation was cancelled.' }
  }
  if (response.status === 422 || (!response.ok && Array.isArray(result?.detail) && result.detail.some((item: { loc?: string[] }) => item.loc?.[0] === 'body'))) {
    return { status: 'failed' as const, error: 'HappyWan could not generate a video from this request.' }
  }
  if (!response.ok || typeof result?.video?.url !== 'string' || !/^https:\/\//.test(result.video.url)) {
    throw new Error(`HappyWan result unavailable (HTTP ${response.status}).`)
  }
  return { status: 'completed' as const, videoUrl: result.video.url as string }
}

