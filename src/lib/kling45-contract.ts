export const kling45TaskPattern = /^k45-(root|preview|evo)-([a-zA-Z0-9_-]+)$/

export function kling45Provider(taskId?: string | null) {
  if (!taskId) return undefined
  const queue = kling45TaskPattern.exec(taskId)?.[1]
  if (!queue) return undefined
  return (queue === 'evo' ? 'evolink-kling45' : 'fal-kling45')
}

export function kling45PriceModel(draftTaskId?: string) {
  if (!draftTaskId) return 'kling-4.5-evolink'
  const provider = kling45Provider(draftTaskId)
  if (!provider) throw new Error('Invalid Kling draft task.')
  return provider === 'fal-kling45' ? 'kling-4.5' : 'kling-4.5-evolink'
}
