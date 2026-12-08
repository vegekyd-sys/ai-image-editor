import type { GetVideoStatusResult } from './skills/get-video-status'

// These prefixes identify tasks owned by explicit providers, including when the
// submitting deployment has an adapter that the current deployment lacks.
const reservedTaskPrefixes = ['fal-', 'modelstudio-happywan-'] as const

type VideoStatus = Pick<GetVideoStatusResult, 'status' | 'videoUrl' | 'error'> & { taskId: string }
type VideoStatusAdapter = {
  prefix: `${typeof reservedTaskPrefixes[number]}${string}`
  label: (taskId: string) => string
  query: (taskId: string, options?: { waitForTerminal?: boolean }) => Promise<VideoStatus>
}

// Register a status adapter here so its namespace is both queryable and
// eligible for this deployment's Snapshot cron. Prefixes are literal slugs.
const adapters: readonly VideoStatusAdapter[] = [
  {
    prefix: 'fal-h3max-',
    label: taskId => taskId.startsWith('fal-h3max-reference-') ? 'FAL H3 Max' : 'fal H3 Turbo',
    async query(taskId, options) {
      const { getFalH3MaxVideoTask, waitForFalH3MaxVideoTask } = await import('./fal-h3-max-video')
      // The Snapshot API can wait briefly for H3 Turbo to avoid extra round trips.
      return options?.waitForTerminal ? waitForFalH3MaxVideoTask(taskId) : getFalH3MaxVideoTask(taskId)
    },
  },
]

export function getVideoStatusAdapter(taskId: string): VideoStatusAdapter | undefined {
  return adapters.find(({ prefix }) => taskId.startsWith(prefix))
}

export function hasReservedVideoTaskPrefix(taskId: string): boolean {
  return reservedTaskPrefixes.some(prefix => taskId.startsWith(prefix))
}

const snapshotTaskId = 'video_meta->>taskId'
const legacyTaskFilter = reservedTaskPrefixes.map(prefix => `${snapshotTaskId}.not.like.${prefix}*`).join(',')
export const SNAPSHOT_VIDEO_TASK_FILTER = [
  `and(${legacyTaskFilter})`,
  ...adapters.map(({ prefix }) => `${snapshotTaskId}.like.${prefix}*`),
].join(',')
