export const REDBERRY = 'redberry-1.0'
export const REDBERRY_TURBO = 'redberry-1.0-turbo'
export const REDBERRY_MODELS = {
  [REDBERRY]: 'mtree/Redberry1.0',
  [REDBERRY_TURBO]: 'mtree/Redberry1.0_Turbo',
} as const
export type RedberryModel = keyof typeof REDBERRY_MODELS

export function isRedberry(id?: string | null): id is RedberryModel {
  return id === REDBERRY || id === REDBERRY_TURBO
}

// Mio catalog USD/second. Only the Turbo input tariff differs from output.
export const REDBERRY_RATES = { '480p': .053, '720p': .106, '1080p': .212 } as const
export const TURBO_INPUT = { '480p': .043, '720p': .089, '1080p': .178, '4k': .328, '4k-hdr': .328 } as const
export const TURBO_OUTPUT = { '480p': .072, '720p': .148, '1080p': .296, '4k': .54, '4k-hdr': .625 } as const

export function isRedberry4k(model?: string | null, resolution?: string | null) {
  return model === REDBERRY_TURBO && (resolution === '4k' || resolution === '4k-hdr')
}

export function redberryTaskModel(taskId?: string | null) {
  if (taskId?.startsWith(redberryTaskPrefix(REDBERRY_TURBO))) return REDBERRY_TURBO
  if (taskId?.startsWith(redberryTaskPrefix(REDBERRY))) return REDBERRY
}

export function redberryTaskPrefix(model: RedberryModel) {
  return model === REDBERRY ? 'mio-rb1-' : 'mio-rb1-turbo-'
}
