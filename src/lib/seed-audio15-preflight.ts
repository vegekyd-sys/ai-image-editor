import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { probeVideoFile } from './ffmpeg-runtime'
import { readProviderImage } from './provider-image-preflight'
import type { Seed15Request } from './seed-audio15-contract'

async function checkVoiceReference(url: string) {
  const bytes = await readProviderImage(url, 15_000_000, { mediaType: 'video' })
  const wav = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  const mp3 = bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224)
  if (!wav && !mp3) throw new Error('Input audio must be WAV or MP3.')
  const dir = await mkdtemp(path.join(tmpdir(), 'seed-audio-'))
  try {
    const file = path.join(dir, wav ? 'input.wav' : 'input.mp3')
    await writeFile(file, bytes)
    const meta = await probeVideoFile(file, true)
    const duration = meta.duration ?? 0
    if (duration < 2 || duration > 30 || !meta.audioCodec)
      throw new Error('Voice references must contain 2–30 seconds of audio.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function validateSeed15References(r: Seed15Request) {
  for (const url of r.audio_urls ?? []) if (!url.startsWith('speaker://')) await checkVoiceReference(url)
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
}
