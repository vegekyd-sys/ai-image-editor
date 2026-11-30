import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { probeVideoFile } from './ffmpeg-runtime'
import { readProviderImage } from './provider-image-preflight'
import {
  LOCAL_MIX,
  VIDEO_SOUND,
  SEED15,
  SEPARATE,
  VIDEO_DUB,
  type Seed15Request,
} from './seed-audio15-contract'

async function probe(url: string, video: boolean, separation = false, selection = false) {
  const bytes = await readProviderImage(url, (video ? 200 : separation ? 90 : 15) * 1_000_000, {
    mediaType: 'video',
  })
  const wav = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  const mp3 = bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224)
  if (
    video ? !['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(bytes.toString('ascii', 4, 8)) : !wav && !mp3
  ) {
    throw new Error(video ? 'Video must be MP4 or MOV.' : 'Input audio must be WAV or MP3.')
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'seed-audio-'))
  try {
    const file = path.join(dir, video ? 'input.mp4' : wav ? 'input.wav' : 'input.mp3')
    await writeFile(file, bytes)
    const meta = await probeVideoFile(file, true)
    const duration = meta.duration ?? 0
    if (duration < (video ? 4 : 2) || (!selection && duration > (video || separation ? 360 : 30)))
      throw new Error('Source media duration is outside the supported range.')
    if (!video && !meta.audioCodec) throw new Error('Source has no readable audio stream.')
    if (video) {
      const w = meta.width ?? 0,
        h = meta.height ?? 0,
        fps = meta.fps ?? 0
      if (
        fps < 12 ||
        fps > 60 ||
        Math.min(w, h) < 300 ||
        Math.max(w, h) > 6000 ||
        w / h < 0.4 ||
        w / h > 2.5 ||
        w * h < 407696 ||
        w * h > 2086876
      )
        throw new Error('Video dimensions, aspect ratio or frame rate are unsupported.')
    }
    return { duration, hasAudio: Boolean(meta.audioCodec) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function validateSrt(bytes: Buffer) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
  const time = (s: string) => {
    const [h, m, sec, ms] = s.split(/[:,]/).map(Number)
    return h * 3600 + m * 60 + sec + ms / 1000
  }
  for (const cue of source.split(/\r?\n\s*\r?\n/)) {
    const lines = cue.trim().split(/\r?\n/)
    const m = /^(\d{2}:[0-5]\d:[0-5]\d,\d{3})\s+-->\s+(\d{2}:[0-5]\d:[0-5]\d,\d{3})$/.exec(lines[1] ?? '')
    if (
      !/^\d+$/.test(lines[0]) ||
      !m ||
      !lines.slice(2).join('').trim() ||
      time(m[2]) <= time(m[1]) ||
      time(m[2]) - time(m[1]) > 15
    )
      throw new Error('Custom subtitles require UTF-8 SRT with nonempty cues lasting at most 15 seconds.')
  }
}

/** Maximum admitted seconds based on verified source media, including up to six stems. */
export async function seed15AdmissionSeconds(r: Seed15Request) {
  if (r.model === LOCAL_MIX) return 0
  if (r.model === SEPARATE) return Math.ceil((await probe(r.audio_urls[0], false, true)).duration) * 6
  if ('audio_urls' in r) {
    for (const url of r.audio_urls ?? []) if (!url.startsWith('speaker://')) await probe(url, false)
  }
  if (r.model === SEED15) {
    if (r.image_urls?.length) {
      const bytes = await readProviderImage(r.image_urls[0], 9_999_999)
      const { width: w = 0, height: h = 0, format } = await sharp(bytes).metadata()
      if (
        !['jpeg', 'png', 'webp', 'bmp', 'tiff', 'gif', 'heif', 'heic'].includes(format ?? '') ||
        Math.min(w, h) < 300 ||
        Math.max(w, h) > 6000 ||
        w / h < 0.4 ||
        w / h > 2.5
      )
        throw new Error('Unsupported image format or dimensions.')
    }
    return Math.ceil(r.duration_seconds ?? 20)
  }
  const source = await probe(r.video_urls[0], true, false, r.model === VIDEO_SOUND && Boolean(r.source_range))
  if (r.model === VIDEO_SOUND && r.source_range) {
    if (r.source_range.end > source.duration + 0.025) throw new Error('Selection exceeds the source video.')
    return Math.ceil(r.source_range.end - r.source_range.start)
  }
  if (r.model === VIDEO_DUB) {
    if (!source.hasAudio) throw new Error('Dubbing requires Chinese or English source dialogue.')
    if (r.custom_subtitle_url) validateSrt(await readProviderImage(r.custom_subtitle_url, 8_000_000))
  }
  return Math.ceil(source.duration)
}
