import sharp from 'sharp'
import { readProviderImage } from './provider-image-preflight'
import { inspectReferenceStreams } from './video-audio-reference-preflight'
import { probeMP4Duration } from './mp4-probe'
import type { VideoReferenceMeta } from './video-model-capabilities'

// Process large files sequentially. No partial measurement may reach billing.
export async function measureMagi25Videos(urls: string[]): Promise<VideoReferenceMeta[]> {
  const measured: VideoReferenceMeta[] = []
  for (const url of urls) {
    try {
      const bytes = await readProviderImage(url, 200_000_000, { mediaType: 'video', evolinkAsset: true })
      const durationSec = probeMP4Duration(bytes)
      if (!durationSec || durationSec < 2 || durationSec > 30) return []
      const streams = await inspectReferenceStreams(bytes)
      if (!/Input #0, mov,mp4/.test(streams) || !/Video: (h264|hevc)\b/.test(streams)) return []
      measured.push({ durationSec, fileSizeBytes: bytes.length })
    } catch { return [] }
  }
  return measured
}

export async function validateMagi25Images(urls: string[]) {
  for (const url of urls) {
    const bytes = await readProviderImage(url, 29_999_999, { evolinkAsset: true })
    const bmp = bytes.toString('ascii', 0, 2) === 'BM' && bytes.length >= 54 && bytes.readUInt32LE(14) >= 40
    const { width, height, format } = bmp
      ? { width: bytes.readInt32LE(18), height: Math.abs(bytes.readInt32LE(22)), format: 'bmp' }
      : await sharp(bytes, { limitInputPixels: 16_000_000 }).metadata()
    if (!['jpeg', 'png', 'webp', 'bmp', 'tiff', 'gif', 'heif'].includes(format ?? '') ||
      !width || !height || Math.min(width, height) < 16 || Math.max(width, height) > 10_000 ||
      width * height > 16_000_000 || width / height < .01 || width / height > 100)
      throw new Error('MAGI-2.5 requires supported images under 30 MB, 16–10000 px per side, ≤16 MP and aspect ratio 0.01–100.')
  }
}
