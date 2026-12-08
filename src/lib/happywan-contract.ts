export const HAPPYWAN_MODEL = 'happywan'
export const HAPPYWAN_PROVIDER = 'modelstudio-happywan'
export const LEGACY_HAPPYWAN_PROVIDER = 'fal-happywan'
export const HAPPYWAN_TASK_PREFIX = `${HAPPYWAN_PROVIDER}-`
export const LEGACY_HAPPYWAN_TASK_PREFIX = `${LEGACY_HAPPYWAN_PROVIDER}-`
export const HAPPYWAN_RATES = { '480p': 0.05, '720p': 0.10, '1080p': 0.20 } as const

export function happyWanTaskProvider(taskId?: string | null) {
  if (taskId?.startsWith(HAPPYWAN_TASK_PREFIX)) return HAPPYWAN_PROVIDER
  if (taskId?.startsWith(LEGACY_HAPPYWAN_TASK_PREFIX)) return LEGACY_HAPPYWAN_PROVIDER
  return undefined
}
