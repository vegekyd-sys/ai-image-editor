import { LEGACY_HAPPYWAN_TASK_PREFIX } from './happywan-contract'
import { VideoTaskLookupUnavailable } from './video-provider-error'

const queue = 'https://queue.fal.run/alibaba/happy-wan'

function headers() {
  const key = process.env.FAL_KEY?.trim()
  if (!key) throw new Error('HappyWan requires FAL_KEY.')
  return { Authorization: `Key ${key}`, 'Content-Type': 'application/json' }
}

export async function getLegacyHappyWanVideoTask(taskId: string) {
  const requestId = taskId.slice(LEGACY_HAPPYWAN_TASK_PREFIX.length)
  if (!taskId.startsWith(LEGACY_HAPPYWAN_TASK_PREFIX) || !/^[\da-f-]{36}$/i.test(requestId)) throw new Error('Invalid HappyWan task ID.')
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
