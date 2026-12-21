import type { REDBERRY_MODELS, RedberryModel } from './redberry-contract'
/** MioRouter's async generation protocol. Never retry a paid POST. */
import type { MIO_WAN_MODELS } from './miorouter-models'

export class MioSubmissionRejected extends Error {}

export const MIO_QWEN_EDIT = 'mtree/Quenepa_image_edit_pro'
export const MIO_Z_IMAGE = 'mtree/Zimage1.0_pro'
type MioModel = typeof REDBERRY_MODELS[RedberryModel] | typeof MIO_WAN_MODELS[keyof typeof MIO_WAN_MODELS] | typeof MIO_QWEN_EDIT | typeof MIO_Z_IMAGE

interface MioResponse {
  code?: string | number
  output?: {
    task_id?: string
    task_status?: string
    code?: string
    message?: string
    image_url?: string | string[]
    video_url?: string | string[]
  }
}

interface MioTask {
  id: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  url?: string
  error?: string
}

function errorCode(value: unknown): string {
  return typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) ? value : 'unknown'
}

function parseTask(data: MioResponse, model: MioModel, expectedId?: string): MioTask {
  const output = data?.output
  const id = output?.task_id
  if (typeof id !== 'string' || !/^[\w-]{1,160}$/.test(id) || (expectedId && expectedId !== id)) {
    throw new Error('MioRouter returned a missing or mismatched task ID')
  }
  if (!output || (String(data.code) !== '200' && !['FAILED', 'CANCELED', 'CANCELLED'].includes(output.task_status ?? ''))) {
    throw new Error(`MioRouter returned an inconsistent task response for ${id}`)
  }
  switch (output.task_status) {
    case 'FAILED':
    case 'CANCELED':
    case 'CANCELLED': {
      // Report actionable constraints without echoing prompts, credentials or signed URLs.
      const detail = output.message === 'Failed to download input file'
        || /^reference_audio total duration [0-9.]+s exceeds max 15s$/.test(output.message ?? '')
        ? ': ' + output.message : ''
      return { id, status: 'failed', error: `MioRouter ${output.task_status} (${errorCode(output.code ?? data.code)})${detail}` }
    }
    case 'PENDING': return { id, status: 'pending' }
    case 'RUNNING': return { id, status: 'processing' }
    case 'SUCCEEDED': {
      const result = model === MIO_QWEN_EDIT || model === MIO_Z_IMAGE ? output.image_url : output.video_url
      const url = Array.isArray(result) ? result[0] : result
      if (typeof url !== 'string' || !url.startsWith('https://files.miorouter.com/')) {
        throw new Error(`MioRouter task ${id} completed without a valid output URL`)
      }
      return { id, status: 'completed', url }
    }
    default: throw new Error(`Unexpected MioRouter task status for ${id}`)
  }
}

async function request(model: MioModel, payload?: Record<string, unknown>, taskId?: string): Promise<MioTask> {
  const key = process.env.MIOROUTER_API_KEY?.trim()
  if (!key) throw new MioSubmissionRejected('MIOROUTER_API_KEY not configured')
  const endpoint = `https://api.miorouter.com/vendors/${model}/v1/generation`
  const url = taskId ? `${endpoint}/${encodeURIComponent(taskId)}` : endpoint
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: taskId ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: taskId ? undefined : JSON.stringify({ model, input: { payload } }),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null)
    const data: MioResponse | null = await response?.json().catch(() => null)
    if (taskId && attempt < 2 && (!response || response.status === 429 || response.status >= 500 || (response.ok && !data))) {
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)))
      continue
    }
    if (!taskId && response && [400, 401, 403, 404, 413, 422, 429].includes(response.status) && !data?.output?.task_id) {
      throw new MioSubmissionRejected(`MioRouter ${model} rejected submission: HTTP ${response.status} (${errorCode(data?.code)})`)
    }
    if (!response?.ok || !data) {
      const reason = response ? `HTTP ${response.status} (${errorCode(data?.code)})` : 'no response'
      throw new Error(`MioRouter ${model} ${taskId ? 'query' : 'submission'}: ${reason}.${taskId ? '' : ' Check provider history before resubmitting.'}`)
    }
    return parseTask(data, model, taskId)
  }
}

export function submitMioTask(model: MioModel, payload: Record<string, unknown>) {
  return request(model, payload)
}

export function queryMioTask(model: MioModel, id: string) {
  if (!/^[\w-]{1,160}$/.test(id)) throw new Error('Invalid MioRouter task ID')
  return request(model, undefined, id)
}
