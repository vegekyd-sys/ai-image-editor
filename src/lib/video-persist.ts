import type { SupabaseClient } from '@supabase/supabase-js'
import { uploadVideo, videoObjectPath } from '@/lib/supabase/storage'

export interface SavedProviderVideo {
  url: string
  path: string
  width?: number
  height?: number
  duration?: number
  buffer: Uint8Array
}

/** Gemini returns its output as an API file reference or inline data, not a public URL. */
function isGoogleOmniOutput(url: string): boolean {
  return url.startsWith('https://generativelanguage.googleapis.com/') || url.startsWith('data:')
}

/**
 * Copy a provider's finished video into the project's permanent storage.
 * Returns null when the provider no longer serves it or storage refuses it;
 * transport errors propagate so the caller decides whether to retry.
 */
export async function saveProviderVideo(options: {
  admin: SupabaseClient
  ownerUserId: string
  projectId: string
  /** Snapshot or legacy animation id the stored file is named after. */
  videoId: string
  providerUrl: string
  /** Refuse output whose MP4 header cannot be read. */
  requireMp4?: boolean
  timeoutMs?: number
}): Promise<SavedProviderVideo | null> {
  let buffer: Uint8Array
  if (isGoogleOmniOutput(options.providerUrl)) {
    const { fetchGoogleOmniVideoBytes } = await import('@/lib/google-omni-video')
    buffer = await fetchGoogleOmniVideoBytes(options.providerUrl)
  } else {
    const response = await fetch(options.providerUrl, options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : undefined)
    if (!response.ok) return null
    buffer = new Uint8Array(await response.arrayBuffer())
  }

  const { probeMP4Dimensions, probeMP4Duration } = await import('@/lib/mp4-probe')
  const dimensions = probeMP4Dimensions(buffer)
  if (options.requireMp4 && !dimensions) return null

  const url = await uploadVideo(options.admin, options.ownerUserId, options.projectId, options.videoId, buffer)
  if (!url) return null
  return {
    url,
    path: videoObjectPath(options.ownerUserId, options.projectId, options.videoId),
    ...(dimensions ?? {}),
    duration: probeMP4Duration(buffer) ?? undefined,
    buffer,
  }
}
