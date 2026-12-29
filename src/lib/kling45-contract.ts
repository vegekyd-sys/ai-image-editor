export const kling45TaskPattern = /^k45-(root|preview|evo)-([a-zA-Z0-9_-]+)$/

export function kling45Provider(taskId?: string | null) {
  if (!taskId) return undefined
  const queue = kling45TaskPattern.exec(taskId)?.[1]
  if (!queue) return undefined
  return (queue === 'evo' ? 'evolink-kling45' : 'fal-kling45')
}

export function kling45PriceModel(draftTaskId?: string, workflow?: string) {
  if (!draftTaskId) return workflow === 'reference-to-video' ? 'kling-4.5' : 'kling-4.5-evolink'
  const provider = kling45Provider(draftTaskId)
  if (!provider) throw new Error('Invalid Kling draft task.')
  return provider === 'fal-kling45' ? 'kling-4.5' : 'kling-4.5-evolink'
}

export const kling45ReferenceEndpoint = 'kling/v4.5-preview/reference-to-video'

export function kling45ImageError(workflow: unknown, count: number) {
  if (workflow === 'reference-to-video')
    return count >= 1 && count <= 9 ? null : 'Kling 4.5 requires 1–9 ordered reference images.'
  if (workflow != null && workflow !== 'image-to-video') return 'Invalid Kling image workflow.'
  return count > 2 || (workflow === 'image-to-video' && !count)
    ? 'Use one start frame or a start/end pair. For references select reference-to-video.' : null
}

// Timeline markers have already been compacted in timeline order. Never reorder
// the URL array by the order in which the prompt mentions its subjects.
export function kling45ReferencePrompt(prompt: string, count: number) {
  return prompt.replace(/<<<(?:media|image)_(\d+)>>>|@image_?(\d+)/gi, (_, marker, tag) => {
    const n = marker ?? tag
    if (!/^[1-9]$/.test(n) || Number(n) > count) throw new Error('Invalid Kling @ImageN reference.')
    return '@Image' + n
  })
}
