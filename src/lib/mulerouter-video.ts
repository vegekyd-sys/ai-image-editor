/** Wan tasks retain the existing Makaron prefixes for all polling and restore paths.
 * Only unmarked historical tasks still use the original MuleRouter credentials.
 */
import { MIO_WAN_MODELS } from './miorouter-models'
import { MioSubmissionRejected, queryMioTask, submitMioTask } from './miorouter'
import { VideoProviderRejection } from './video-provider-error'

const MIO_MARKER = 'mio-'
const BASE_URL = 'https://api.mulerouter.ai'
const STANDARD_PATH = '/vendors/carrothub/v1/w3.0-video/generation'
const PRIME_PATH = '/vendors/carrothub/v1/w3.0-video-prime/generation'
const PRO_PATH = '/vendors/carrothub/v1/w3.0-video-pro/generation'
const PRIME_PRO_PATH = '/vendors/carrothub/v1/w3.0-video-prime-pro/generation'
const STANDARD_TASK_PREFIX = 'mr-wan30-'
const PRIME_TASK_PREFIX = 'mr-wan30-prime-'
const PRO_TASK_PREFIX = 'mr-wan30-pro-'
const PRIME_PRO_TASK_PREFIX = 'mr-wan30-prime-pro-'

export type MuleRouterWanModel = keyof typeof MIO_WAN_MODELS

export interface MuleRouterVideoTaskInput {
  model: MuleRouterWanModel
  prompt: string
  images: string[]
  videoUrls?: string[]
  audioUrls?: string[]
  duration?: number
  aspectRatio?: string
  resolution: '480p' | '720p' | '1080p' | '2k' | '4k'
  generateAudio?: boolean
  promptExtend?: boolean
  seed?: number
}

export interface MuleRouterVideoTaskResult {
  taskId: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  videoUrl?: string
  error?: string
}

function legacyApiKey(): string {
  const key = process.env.MULEROUTER_API_KEY
  if (!key) throw new Error('MULEROUTER_API_KEY not configured')
  return key
}

function legacyPath(model: MuleRouterWanModel): string {
  if (model === 'prime') return PRIME_PATH
  if (model === 'pro') return PRO_PATH
  if (model === 'prime-pro') return PRIME_PRO_PATH
  return STANDARD_PATH
}

function wrapTaskId(model: MuleRouterWanModel, providerTaskId: string): string {
  const prefix = model === 'prime-pro'
    ? PRIME_PRO_TASK_PREFIX
    : model === 'prime'
      ? PRIME_TASK_PREFIX
      : model === 'pro'
        ? PRO_TASK_PREFIX
        : STANDARD_TASK_PREFIX
  return `${prefix}${providerTaskId}`
}

function parseTaskId(taskId: string): { model: MuleRouterWanModel; providerTaskId: string } {
  if (taskId.startsWith(PRIME_PRO_TASK_PREFIX)) {
    return { model: 'prime-pro', providerTaskId: taskId.slice(PRIME_PRO_TASK_PREFIX.length) }
  }
  if (taskId.startsWith(PRIME_TASK_PREFIX)) {
    return { model: 'prime', providerTaskId: taskId.slice(PRIME_TASK_PREFIX.length) }
  }
  if (taskId.startsWith(PRO_TASK_PREFIX)) {
    return { model: 'pro', providerTaskId: taskId.slice(PRO_TASK_PREFIX.length) }
  }
  if (taskId.startsWith(STANDARD_TASK_PREFIX)) {
    return { model: 'standard', providerTaskId: taskId.slice(STANDARD_TASK_PREFIX.length) }
  }
  throw new Error(`Unsupported MuleRouter task id: ${taskId}`)
}

function readError(data: any): string | undefined {
  const error = data?.task_info?.error || data?.error
  if (!error) return undefined
  return error.detail || error.message || error.title || (typeof error === 'string' ? error : JSON.stringify(error))
}

async function readResponseData(response: Response): Promise<any> {
  const raw = await response.text()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return { error: raw }
  }
}

export function isMuleRouterVideoTask(taskId?: string | null): boolean {
  return !!taskId && taskId.startsWith(STANDARD_TASK_PREFIX)
}

export async function createMuleRouterVideoTask(input: MuleRouterVideoTaskInput): Promise<string> {
  const { model, prompt, images, videoUrls = [], audioUrls = [] } = input
  if (images.length > 10) throw new Error('Wan 3.0 supports at most 10 reference images per request.')
  if (videoUrls.length > 5) throw new Error('Wan 3.0 supports at most 5 reference videos per request.')
  if (audioUrls.length > 5) throw new Error('Wan 3.0 supports at most 5 reference audio files per request.')
  if (images.length + videoUrls.length + audioUrls.length > 20) {
    throw new Error('Wan 3.0 supports at most 20 total reference assets per request.')
  }

  const payload: Record<string, unknown> = {
    prompt,
    resolution: input.resolution.toUpperCase(),
    ratio: input.aspectRatio || 'adaptive',
    audio: input.generateAudio ?? true,
    prompt_extend: input.promptExtend ?? true,
    // Fixed for all four Mio Wan routes, independent of the generic contentFilter input.
    disable_content_moderation: true,
  }
  if (input.duration != null) payload.duration = input.duration
  if (input.seed != null) payload.seed = input.seed

  // Makaron intentionally uses Wan's feature-reference path for every media
  // input, including a single image. Do not silently reinterpret one image as
  // an opening keyframe (`first_frame`).
  const media = [
    ...images.map(url => ({ type: 'reference_image', url })),
    ...videoUrls.map(url => ({ type: 'reference_video', url })),
    ...audioUrls.map(url => ({ type: 'reference_audio', url })),
  ]
  if (media.length) payload.media = media

  const task = await submitMioTask(MIO_WAN_MODELS[model], payload).catch(error => {
    if (error instanceof MioSubmissionRejected) throw new VideoProviderRejection(error.message)
    throw error
  })
  return wrapTaskId(model, MIO_MARKER + task.id)
}

export async function getMuleRouterVideoTask(taskId: string): Promise<MuleRouterVideoTaskResult> {
  const { model, providerTaskId } = parseTaskId(taskId)
  if (providerTaskId.startsWith(MIO_MARKER)) {
    const task = await queryMioTask(MIO_WAN_MODELS[model], providerTaskId.slice(MIO_MARKER.length))
    return { taskId, status: task.status, videoUrl: task.url, error: task.error }
  }
  const response = await fetch(`${BASE_URL}${legacyPath(model)}/${encodeURIComponent(providerTaskId)}`, {
    headers: { Authorization: `Bearer ${legacyApiKey()}` },
  })
  const data = await readResponseData(response)
  if (!response.ok) {
    throw new Error(`MuleRouter status query error ${response.status}: ${readError(data) || JSON.stringify(data)}`)
  }

  const providerStatus = data?.task_info?.status
  const status: MuleRouterVideoTaskResult['status'] =
    providerStatus === 'completed' ? 'completed'
      : providerStatus === 'failed' ? 'failed'
        : providerStatus === 'processing' ? 'processing'
          : 'pending'
  return {
    taskId,
    status,
    videoUrl: Array.isArray(data?.videos) ? data.videos[0] : undefined,
    error: readError(data),
  }
}
