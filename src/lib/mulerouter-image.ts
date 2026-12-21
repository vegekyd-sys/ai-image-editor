import { getImageModelCapability, validateImageModelRequest } from './image-model-capabilities'
import { MIO_QWEN_EDIT, MIO_Z_IMAGE, queryMioTask, submitMioTask } from './miorouter'

const DEFAULT_TIMEOUT_MS = 5 * 60_000
const DEFAULT_POLL_INTERVAL_MS = 2_000
const MAX_OUTPUT_BYTES = 30 * 1024 * 1024

function getPositiveEnvNumber(name: string, fallback: number): number {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function safeGetWithRetry(url: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<Response> {
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fetchWithTimeout(url, init, timeoutMs)
    } catch (error) {
      lastError = error
      if (attempt < 3) await sleep(250 * attempt)
    }
  }
  const parsed = new URL(url)
  const cause = lastError instanceof Error && 'cause' in lastError
    ? (lastError.cause as { code?: string } | undefined)
    : undefined
  throw new Error(`GET ${parsed.origin}${parsed.pathname} failed${cause?.code ? ` (${cause.code})` : ''}`)
}

async function downloadImageAsDataUrl(url: string): Promise<string> {
  // Retrying an output GET is safe and avoids losing a completed paid task to
  // a transient CDN/TLS failure. Generation POSTs are never retried here.
  const response = await safeGetWithRetry(url, { redirect: 'error' }, 60_000)
  if (!response.ok) throw new Error(`MioRouter output download failed: HTTP ${response.status}`)

  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (!contentType?.startsWith('image/')) {
    throw new Error(`MioRouter output is not an image: ${contentType || 'missing content-type'}`)
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_OUTPUT_BYTES) {
    throw new Error(`MioRouter output is too large: ${contentLength} bytes`)
  }

  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error('MioRouter output image is empty')
  if (bytes.length > MAX_OUTPUT_BYTES) throw new Error(`MioRouter output is too large: ${bytes.length} bytes`)
  return `data:${contentType};base64,${bytes.toString('base64')}`
}

async function runTask(model: typeof MIO_QWEN_EDIT | typeof MIO_Z_IMAGE, payload: Record<string, unknown>): Promise<string> {
  const timeoutMs = getPositiveEnvNumber('MULEROUTER_IMAGE_TIMEOUT_MS', DEFAULT_TIMEOUT_MS)
  const pollMs = getPositiveEnvNumber('MULEROUTER_IMAGE_POLL_INTERVAL_MS', DEFAULT_POLL_INTERVAL_MS)
  let task = await submitMioTask(model, payload)
  const deadline = Date.now() + timeoutMs
  console.log(`[miorouter-image] created ${model} task ${task.id}`)
  try {
    while (task.status === 'pending' || task.status === 'processing') {
      if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms`)
      await sleep(pollMs)
      task = await queryMioTask(model, task.id)
    }
    if (!task.url) throw new Error(task.error || 'No image returned')
    // MioRouter documents no DELETE endpoint. Keep the receipt for recovery.
    return await downloadImageAsDataUrl(task.url)
  } catch (error) {
    throw new Error(`MioRouter image task ${task.id} was preserved. Do not submit again automatically. ${error instanceof Error ? error.message : String(error)}`)
  }
}

function dimensionsForAspectRatio(aspectRatio?: string): { width: number; height: number } {
  validateImageModelRequest({ prompt: 'size', aspectRatio }, 'qwen-spicy')
  const match = aspectRatio?.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/)
  if (!match) return { width: 1024, height: 1024 }
  const ratio = Number(match[1]) / Number(match[2])
  if (!Number.isFinite(ratio) || ratio <= 0) return { width: 1024, height: 1024 }

  const { longSide, minShortSide } = getImageModelCapability('qwen-spicy').textToImageSize!
  const shortSide = Math.max(minShortSide, Math.round(longSide / Math.max(ratio, 1 / ratio)))
  return ratio >= 1
    ? { width: longSide, height: shortSide }
    : { width: shortSide, height: longSide }
}

export function isMuleRouterImageAvailable(): boolean {
  return Boolean(process.env.MIOROUTER_API_KEY?.trim())
}

export function muleRouterQwenInputs(input: { image?: string; references?: { url: string }[] }): string[] {
  return [
    ...(input.image ? [input.image] : []),
    ...(input.references?.map(reference => reference.url) ?? []),
  ]
}

export function supportsMuleRouterQwenRequest(input: { image?: string; references?: { url: string }[] }): boolean {
  const images = muleRouterQwenInputs(input)
  return images.length <= getImageModelCapability('qwen-spicy').maxInputImages!
}

export async function generateWithMuleRouterQwenEdit(images: string[], prompt: string): Promise<string> {
  if (images.length < 1 || images.length > getImageModelCapability('qwen-spicy').maxInputImages!) {
    throw new Error('Qwen Image Edit Spicy requires 1-3 input images')
  }
  // The edit service can fail fetching its own signed result URLs. Resolve
  // only that fixed host before a paid POST, leaving ordinary CDN URLs intact.
  const [image, image_2, image_3] = await Promise.all(images.map(source =>
    source.startsWith('https://files.miorouter.com/') ? downloadImageAsDataUrl(source) : source
  ))
  return runTask(MIO_QWEN_EDIT, { image, image_2, image_3, prompt })
}

export async function generateWithMuleRouterZImage(prompt: string, aspectRatio?: string): Promise<string> {
  return runTask(MIO_Z_IMAGE, { prompt, ...dimensionsForAspectRatio(aspectRatio) })
}
