import type { GetVideoStatusResult } from './skills/get-video-status'

type FalVideoStatus = Pick<GetVideoStatusResult, 'status' | 'videoUrl' | 'error'> & { taskId: string }
type FalVideoStatusAdapter = {
  prefix: `fal-${string}-`
  label: (taskId: string) => string
  query: (taskId: string, options?: { waitForTerminal?: boolean }) => Promise<FalVideoStatus>
}

export const FAL_VIDEO_TASK_PREFIX = 'fal-'

// Register a fal status adapter here so its namespace is both queryable and
// eligible for this deployment's Snapshot cron. Prefixes are literal slugs.
const adapters: readonly FalVideoStatusAdapter[] = [
  {
    prefix: 'fal-h3max-',
    label: taskId => taskId.startsWith('fal-h3max-reference-') ? 'FAL H3 Max' : 'fal H3 Turbo',
    async query(taskId, options) {
      const { getFalH3MaxVideoTask, waitForFalH3MaxVideoTask } = await import('./fal-h3-max-video')
      return options?.waitForTerminal ? waitForFalH3MaxVideoTask(taskId) : getFalH3MaxVideoTask(taskId)
    },
  },
]

export function getFalVideoStatusAdapter(taskId: string): FalVideoStatusAdapter | undefined {
  return adapters.find(({ prefix }) => taskId.startsWith(prefix))
}

const snapshotTaskId = 'video_meta->>taskId'
export const SNAPSHOT_VIDEO_TASK_FILTER = [
  `${snapshotTaskId}.not.like.${FAL_VIDEO_TASK_PREFIX}*`,
  ...adapters.map(({ prefix }) => `${snapshotTaskId}.like.${prefix}*`),
].join(',')
