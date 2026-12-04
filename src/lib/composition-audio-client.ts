import type { DesignPayload } from '@/types'
import { applyCompositionAudioSources, compositionAudioIds, CompositionAudioUnavailable } from './composition-audio'

const pending = new Map<string, Promise<Record<string, string>>>()

/** Share the in-flight lookup between the Player and its poster capture. */
export function fetchCompositionAudioSources(projectId: string | undefined, ids: readonly string[]): Promise<Record<string, string>> {
  if (!projectId) return Promise.reject(new CompositionAudioUnavailable(ids))
  const key = JSON.stringify([projectId, ids])
  const existing = pending.get(key)
  if (existing) return existing
  const request = fetch(`/api/projects/${encodeURIComponent(projectId)}/composition-audio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
    signal: AbortSignal.timeout(9000),
  }).then(async response => {
    if (!response.ok) throw new CompositionAudioUnavailable(ids)
    const data = await response.json()
    return data.sources as Record<string, string>
  }).finally(() => pending.delete(key))
  pending.set(key, request)
  return request
}

export async function resolveBrowserCompositionAudio(design: DesignPayload, projectId?: string): Promise<DesignPayload> {
  const ids = compositionAudioIds(design)
  if (!ids.length) return design
  return applyCompositionAudioSources(design, ids, await fetchCompositionAudioSources(projectId, ids))
}
