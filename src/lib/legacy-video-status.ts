import type { KlingTaskResult } from './kling'
import { hasReservedVideoTaskPrefix } from './video-status-adapters'

type UnsupportedVideoLookup = {
  taskId: string
  status: 'processing'
  queryFailed: true
  message: string
}

/** Call only after the deployment's explicit video adapters have been checked. */
export async function getLegacyVideoTaskStatus(
  taskId: string,
  provider = process.env.ANIMATE_PROVIDER || 'kling',
): Promise<KlingTaskResult | UnsupportedVideoLookup> {
  if (hasReservedVideoTaskPrefix(taskId)) {
    return {
      taskId,
      status: 'processing',
      queryFailed: true,
      message: 'This deployment cannot query this video task. Check its status through the deployment that submitted it.',
    }
  }

  const { getKlingTask } = provider === 'piapi' ? await import('./piapi') : await import('./kling')
  return getKlingTask(taskId)
}
