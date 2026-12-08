import type { CreateVideoInput, CreateVideoResult } from './skills/create-video'
import { HAPPYWAN_MODEL, HAPPYWAN_PROVIDER, HAPPYWAN_TASK_PREFIX, LEGACY_HAPPYWAN_TASK_PREFIX } from './happywan-contract'
import { modelStudioSingaporeOrigin } from './modelstudio-endpoint'
import { validateVideoModelRequest } from './video-model-capabilities'
import { VideoTaskLookupUnavailable } from './video-provider-error'

const taskIdPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

function workspace() {
  const key = process.env.DASHSCOPE_API_KEY?.trim()
  if (!key) throw new Error('HappyWan requires DASHSCOPE_API_KEY.')
  return {
    origin: modelStudioSingaporeOrigin(),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  }
}

const submissionRejections: Readonly<Record<string, string>> = {
  InvalidApiKey: 'Alibaba rejected the workspace credential.',
  AccessDenied: 'The Alibaba workspace does not have access to HappyWan.',
  ModelNotFound: 'HappyWan is not available to this Alibaba workspace.',
  Arrearage: 'The Alibaba account cannot submit paid tasks. Check the billing status.',
  InsufficientBalance: 'The Alibaba account cannot submit paid tasks. Check the billing status.',
  DataInspectionFailed: 'HappyWan rejected this content under the Alibaba content policy.',
  InvalidParameter: 'Alibaba rejected a HappyWan input parameter.',
  Throttling: 'The Alibaba workspace hit the HappyWan rate limit.',
}

function providerRejection(code?: string) {
  return code && Object.hasOwn(submissionRejections, code) ? submissionRejections[code] : undefined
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
  const media = [
    ...images.map(url => ({ type: 'reference_image' as const, url })),
    ...videos.map(url => ({ type: 'reference_video' as const, url })),
    ...audio.map(url => ({ type: 'reference_audio' as const, url })),
  ]
  const taskType = operation === 'generate' ? (media.length ? 'reference' : 'auto') : operation
  const ratio = operation === 'generate' && input.aspectRatio && input.aspectRatio !== 'auto'
    ? input.aspectRatio
    : 'adaptive'
  return {
    operation, duration, resolution, images, videos, audio,
    payload: {
      model: HAPPYWAN_MODEL,
      input: {
        prompt: operation === 'extend' ? `Extend Video 1 after its end. ${prompt}` : prompt,
        ...(media.length ? { media } : {}),
      },
      parameters: {
        reference_task_type: taskType, ratio, duration: duration ?? -1,
        resolution: resolution.toUpperCase(), audio: input.generateAudio ?? true,
        output_format: 'mp4', watermark: false,
      },
    },
  }
}

async function inspectReferences({ images, videos, audio }: ReturnType<typeof prepareHappyWanRequest>) {
  if (!images.length && !videos.length && !audio.length) return []
  const [{ default: sharp }, { readProviderImage }, { inspectProviderMedia }] = await Promise.all([
    import('sharp'), import('./provider-image-preflight'), import('./provider-media-inspection'),
  ])
  for (const [i, url] of images.entries()) {
    try {
      const meta = await sharp(await readProviderImage(url, 30_000_000), { limitInputPixels: 64_000_000 }).metadata()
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
  let config: ReturnType<typeof workspace>
  try {
    request = prepareHappyWanRequest(input)
    config = workspace()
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
    const response = await fetch(`${config.origin}/api/v1/services/aigc/video-generation/video-synthesis`, {
      method: 'POST', redirect: 'error',
      headers: { ...config.headers, 'X-DashScope-Async': 'enable' },
      body: JSON.stringify(request.payload), signal: AbortSignal.timeout(45_000),
    })
    const body = await response.json().catch(() => null)
    const taskId = body?.output?.task_id
    if (response.ok && typeof taskId === 'string' && taskIdPattern.test(taskId)) {
      const id = HAPPYWAN_TASK_PREFIX + taskId
      return {
        success: true, status: 'pending', taskId: id,
        videoModel: HAPPYWAN_MODEL, provider: HAPPYWAN_PROVIDER, providerModel: HAPPYWAN_MODEL,
        outputDuration, message: `Alibaba Model Studio accepted the video. Task ID: ${id}. Poll the existing task for the result.`,
      }
    }
    if (!taskId && [400, 401, 402, 403, 404, 413, 415, 422, 429].includes(response.status)) {
      return {
        success: false, retryable: false, errorCode: 'HAPPYWAN_REJECTED',
        message: providerRejection(body?.code) ?? `Alibaba rejected the HappyWan submission (HTTP ${response.status}).`,
      }
    }
    throw new Error('No queue receipt')
  } catch {
    return {
      success: false, retryable: false, submissionUncertain: true,
      message: 'Alibaba Model Studio did not return a HappyWan task ID. Reconcile the original request before generating again.',
    }
  }
}

export async function getHappyWanVideoTask(taskId: string) {
  if (taskId.startsWith(LEGACY_HAPPYWAN_TASK_PREFIX)) {
    const { getLegacyHappyWanVideoTask } = await import('./fal-happywan')
    return getLegacyHappyWanVideoTask(taskId)
  }
  const id = taskId.slice(HAPPYWAN_TASK_PREFIX.length)
  if (!taskId.startsWith(HAPPYWAN_TASK_PREFIX) || !taskIdPattern.test(id)) {
    throw new Error('Invalid Alibaba HappyWan task ID.')
  }

  const { origin, headers } = workspace()
  const response = await fetch(`${origin}/api/v1/tasks/${id}`, {
    headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
  })
  const body = await response.json().catch(() => null)
  const output = body?.output
  if (response.status === 404 || response.status === 410 || output?.task_status === 'UNKNOWN') {
    throw new VideoTaskLookupUnavailable('Alibaba HappyWan task lookup is unavailable.')
  }
  if (!response.ok || output?.task_id !== id) throw new Error(`Alibaba HappyWan status unavailable (HTTP ${response.status}).`)
  switch (output.task_status) {
    case 'PENDING':
      return { status: 'pending' as const }
    case 'RUNNING':
      return { status: 'processing' as const }
    case 'FAILED':
      return { status: 'failed' as const, error: providerRejection(output.code) ?? 'Alibaba HappyWan did not produce a video.' }
    case 'CANCELED':
      return { status: 'failed' as const, error: 'Alibaba HappyWan generation was cancelled.' }
    case 'SUCCEEDED': {
      if (typeof output.video_url !== 'string') break
      const url = new URL(output.video_url)
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !url.hostname.endsWith('.aliyuncs.com')) break
      return { status: 'completed' as const, videoUrl: output.video_url as string }
    }
  }
  throw new Error('Alibaba HappyWan returned an incomplete or unexpected result.')
}
