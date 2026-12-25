import { isRemotionExportTaskId } from './remotion-export-flags'

const GOOGLE_GENERATIVE_VIDEO_HOST = 'generativelanguage.googleapis.com'

/** Match the public default Lambda output and its persisted export storage path. */
export function isPublishedRemotionLambdaVideo(
  videoUrl: string | null | undefined,
  taskId: string | null | undefined,
  videoPath: string | null | undefined,
): boolean {
  if (!videoUrl || !isRemotionExportTaskId(taskId) || !videoPath?.startsWith('s3://')) return false
  try {
    const { protocol, hostname, port, username, password, pathname, search } = new URL(videoUrl)
    return protocol === 'https:' && !port && !username && !password && !search
      && /^s3\.[a-z0-9-]+\.amazonaws\.com$/.test(hostname)
      && /^\/[a-z0-9-]+\/renders\/[a-z0-9-]+\/out\.mp4$/.test(pathname)
      && videoPath === `s3://${pathname.slice(1)}`
  } catch {
    return false
  }
}

export function requiresAuthenticatedVideoProxy(videoUrl: string): boolean {
  try {
    const parsed = new URL(videoUrl)
    return parsed.hostname === GOOGLE_GENERATIVE_VIDEO_HOST
      && parsed.pathname.startsWith('/v1beta/files/')
      && parsed.pathname.endsWith(':download')
  } catch {
    return false
  }
}

export function buildVideoProxyUrl(videoUrl: string): string {
  return `/api/proxy-video?url=${encodeURIComponent(videoUrl)}`
}

/**
 * Native App playback should use public provider CDNs directly. The proxy is
 * reserved for private downloads that require a server-only authorization
 * header, and as a runtime fallback when a provider CDN rejects direct media.
 */
export function resolveNativeVideoPlaybackUrl(videoUrl: string): string {
  return requiresAuthenticatedVideoProxy(videoUrl)
    ? buildVideoProxyUrl(videoUrl)
    : videoUrl
}
