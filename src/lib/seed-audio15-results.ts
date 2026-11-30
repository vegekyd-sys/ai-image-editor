import { z } from 'zod'
import { readProviderImage } from './provider-image-preflight'
import { getSupabaseAdmin } from './supabase/service'
import { LOCAL_MIX, SEPARATE, VIDEO_DUB, VIDEO_SOUND, type Seed15Request } from './seed-audio15-contract'

const https = z
  .string()
  .url()
  .regex(/^https:\/\//)
const subtitles = z.array(z.object({ format: z.enum(['srt', 'jsonl']), url: https })).optional()
const item = z.object({
  audio_url: https,
  duration: z.number().positive(),
  format: z.enum(['wav', 'mp3', 'pcm', 'ogg_opus']).optional(),
  sample_rate: z.number().int().positive().optional(),
  track_type: z.string().optional(),
  description: z.string().optional(),
  channels: z.number().int().min(1).max(8).optional(),
  video_url: https.optional(),
  subtitles,
  source_subtitles: subtitles,
})
const completed = z.object({
  model: z.string(),
  result_data: z.array(item).min(1).max(6),
  usage: z.object({ billed_seconds: z.number().int().positive(), credits_used: z.number().nonnegative() }),
})
const mediaTypes = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  pcm: 'application/octet-stream',
  ogg_opus: 'audio/ogg',
  mp4: 'video/mp4',
  srt: 'text/plain',
  jsonl: 'application/x-ndjson',
} as const

export async function saveSeed15Result(raw: unknown, request: Seed15Request, root: string) {
  if (request.model === LOCAL_MIX) throw new Error('Unexpected supplier result for a local mix.')
  const data = completed.parse(raw)
  if (data.model !== request.model.slice(8))
    throw new Error('Unexpected provider model. Reconcile this task.')
  if (request.model !== SEPARATE && data.result_data.length !== 1) throw new Error('Unexpected output count.')
  const trackSeconds = data.result_data.reduce((sum, track) => sum + track.duration, 0)
  // EvoLink's text receipt can include padding beyond result_data.duration. Keep both values.
  const providerBilledSeconds = data.usage.billed_seconds
  const billedSeconds = request.model === SEPARATE ? Math.ceil(trackSeconds - 1e-6) : providerBilledSeconds
  if (billedSeconds > 360 * data.result_data.length)
    throw new Error('Provider returned an out-of-contract duration.')
  const bucket = getSupabaseAdmin().storage.from('images')
  async function persist(url: string, name: string, type: keyof typeof mediaTypes, bytes?: Buffer) {
    const buf =
      bytes ??
      (await readProviderImage(url, type === 'mp4' ? 300_000_000 : 100_000_000, {
        evolinkAsset: true,
        mediaType: 'video',
      }))
    const path = root + '/' + name + '.' + (type === 'ogg_opus' ? 'ogg' : type)
    const { error } = await bucket.upload(path, buf, { contentType: mediaTypes[type], upsert: true })
    if (error) throw new Error('Failed to persist ' + name + ': ' + error.message)
    return bucket.getPublicUrl(path).data.publicUrl
  }
  const tracks = []
  for (const [index, t] of data.result_data.entries()) {
    const format = t.format ?? request.format ?? 'wav'
    const sampleRate = t.sample_rate ?? request.sample_rate ?? (format === 'ogg_opus' ? 48000 : 44100)
    const raw =
      format === 'pcm' ? await readProviderImage(t.audio_url, 100_000_000, { evolinkAsset: true }) : undefined
    const originalUrl = await persist(t.audio_url, 'track-' + index, format, raw)
    let audioUrl = originalUrl
    if (raw) {
      const channels = t.channels ?? Math.round(raw.byteLength / (2 * sampleRate * t.duration))
      if (channels < 1 || channels > 8 || raw.length % (channels * 2))
        throw new Error('PCM channel layout could not be verified.')
      const header = Buffer.alloc(44)
      header.write('RIFF')
      header.writeUInt32LE(raw.length + 36, 4)
      header.write('WAVEfmt ', 8)
      header.writeUInt32LE(16, 16)
      header.writeUInt16LE(1, 20)
      header.writeUInt16LE(channels, 22)
      header.writeUInt32LE(sampleRate, 24)
      header.writeUInt32LE(sampleRate * channels * 2, 28)
      header.writeUInt16LE(channels * 2, 32)
      header.writeUInt16LE(16, 34)
      header.write('data', 36)
      header.writeUInt32LE(raw.length, 40)
      audioUrl = await persist(
        t.audio_url,
        'track-' + index + '-preview',
        'wav',
        Buffer.concat([header, raw]),
      )
    }
    const selection = request.model === VIDEO_SOUND ? request.source_range : undefined
    const videoExpected =
      !selection && 'video_urls' in request && (request.return_video ?? request.model === VIDEO_DUB)
    if (videoExpected && !t.video_url) throw new Error('Missing requested video.')
    let videoUrl = t.video_url ? await persist(t.video_url, 'video', 'mp4') : undefined
    let videoDuration = t.duration
    if (request.model === VIDEO_SOUND && selection) {
      const { replaceAudioRange } = await import('./audio-edit-media')
      const result = await replaceAudioRange(request.video_urls[0], t.audio_url, selection)
      videoUrl = await persist('', 'video', 'mp4', result.bytes)
      videoDuration = result.duration
    }
    const files: { language: 'target' | 'source'; format: 'srt' | 'jsonl'; url: string }[] = []
    for (const [language, list, required] of [
      ['target', t.subtitles, 'subtitles' in request && request.subtitles],
      ['source', t.source_subtitles, request.model === VIDEO_DUB && request.source_subtitles],
    ] as const) {
      if (required && !['srt', 'jsonl'].every((f) => list?.some((s) => s.format === f)))
        throw new Error('Missing requested ' + language + ' subtitles.')
      for (const s of list ?? [])
        files.push({
          language,
          format: s.format,
          url: await persist(s.url, language + '-' + index, s.format),
        })
    }
    tracks.push({
      audioUrl,
      originalUrl,
      videoUrl,
      videoDuration,
      subtitles: files,
      duration: t.duration,
      format,
      sampleRate,
      trackType: t.track_type,
      title:
        request.model === SEPARATE
          ? t.description || t.track_type || request.model
          : request.title || t.description || request.model,
    })
  }
  return {
    tracks,
    billedSeconds,
    providerBilledSeconds,
    trackSeconds,
    providerCredits: data.usage.credits_used,
  }
}
