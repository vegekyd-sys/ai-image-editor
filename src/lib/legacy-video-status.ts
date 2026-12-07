import type { KlingTaskResult } from './kling'
import { FAL_VIDEO_TASK_PREFIX } from './fal-video-status'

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
  // Deployments share task records. A fal model can be registered in the
  // submitting deployment but absent here. Reserve opaque IDs for legacy routing.
  if (taskId.startsWith(FAL_VIDEO_TASK_PREFIX)) {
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
