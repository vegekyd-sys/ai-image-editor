export const HAPPYWAN_MODEL = 'happywan'
export const HAPPYWAN_PROMO_END = '2026-12-14T00:00:00Z'
export const HAPPYWAN_RATES = { '480p': 0.05, '720p': 0.10, '1080p': 0.20 } as const

export const HAPPYWAN_ENDPOINTS = {
  text: 'alibaba/happy-wan/text-to-video',
  reference: 'alibaba/happy-wan/reference-to-video',
  edit: 'alibaba/happy-wan/edit-video',
  extend: 'alibaba/happy-wan/extend-video',
} as const

export function happyWanRateFactor(now = Date.now()): number {
  return now < Date.parse(HAPPYWAN_PROMO_END) ? 0.5 : 1
}
