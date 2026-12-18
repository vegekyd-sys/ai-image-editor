import { describe, expect, it } from 'vitest'
import {
  buildVideoProxyUrl,
  isPublishedRemotionLambdaVideo,
  requiresAuthenticatedVideoProxy,
  resolveNativeVideoPlaybackUrl,
} from '@/lib/video-playback-url'

describe('native video playback URLs', () => {
  it.each([
    'https://v3b.fal.media/files/video.mp4',
    'https://cdn.klingai.com/output/video.mp4?token=signed',
    'https://example.evolink.ai/video.mp4',
    'https://cdn.makaron.app/video.mp4',
    'https://project.supabase.co/storage/v1/object/public/images/video.mp4',
  ])('plays a public provider URL directly: %s', (url) => {
    expect(requiresAuthenticatedVideoProxy(url)).toBe(false)
    expect(resolveNativeVideoPlaybackUrl(url)).toBe(url)
  })

  it('keeps the server proxy for Google downloads that require an API-key header', () => {
    const url = 'https://generativelanguage.googleapis.com/v1beta/files/abc123:download'
    expect(requiresAuthenticatedVideoProxy(url)).toBe(true)
    expect(resolveNativeVideoPlaybackUrl(url)).toBe(buildVideoProxyUrl(url))
  })

  it('leaves local, blob, and data sources untouched', () => {
    for (const url of ['/local/video.mp4', 'blob:https://www.makaron.app/id', 'data:video/mp4;base64,AAAA']) {
      expect(resolveNativeVideoPlaybackUrl(url)).toBe(url)
    }
  })
})

describe('public Remotion Lambda video playback', () => {
  const path = 'remotionlambda-useast1-abcdefghij/renders/7-days-abcdefghij/out.mp4'
  const url = `https://s3.us-east-1.amazonaws.com/${path}`
  const videoPath = `s3://${path}`
  const taskId = 'remotion-export-12345678-1234-1234-1234-123456789abc'

  it('matches the persisted SDK output even with a playback range', () => {
    expect(isPublishedRemotionLambdaVideo(`${url}#t=8,15`, taskId, videoPath)).toBe(true)
  })

  it('requires both the export task and the exact persisted S3 object', () => {
    expect(isPublishedRemotionLambdaVideo(url, 'upload-1', videoPath)).toBe(false)
    expect(isPublishedRemotionLambdaVideo(url, taskId, undefined)).toBe(false)
    expect(isPublishedRemotionLambdaVideo(url, taskId, videoPath.replace('7-days-', ''))).toBe(false)
  })

  it.each([
    `https://s3.us-east-1.amazonaws.com.example.test/${path}`,
    `http://s3.us-east-1.amazonaws.com/${path}`,
    `${url}?X-Amz-Signature=signed`,
    `https://project.supabase.co/storage/v1/object/public/images/${path}`,
  ])('keeps the usual playback mode for %s', (source) => {
    expect(isPublishedRemotionLambdaVideo(source, taskId, videoPath)).toBe(false)
  })
})
