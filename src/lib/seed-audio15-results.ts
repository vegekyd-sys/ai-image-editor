import { z } from 'zod'
import { readProviderImage } from './provider-image-preflight'
import { getSupabaseAdmin } from './supabase/service'
import type { Seed15Request } from './seed-audio15-contract'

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
  description: z.string().optional(),
  channels: z.number().int().min(1).max(8).optional(),
  subtitles,
})
const completed = z.object({
  model: z.string(),
  result_data: z.array(item).length(1),
  usage: z.object({ billed_seconds: z.number().int().positive(), credits_used: z.number().nonnegative() }),
})
const mediaTypes = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  pcm: 'application/octet-stream',
  ogg_opus: 'audio/ogg',
  srt: 'text/plain',
  jsonl: 'application/x-ndjson',
} as const

export async function saveSeed15Result(raw: unknown, request: Seed15Request, root: string) {
  const data = completed.parse(raw)
  if (data.model !== request.model.slice(8))
    throw new Error('Unexpected provider model. Reconcile this task.')
  const billedSeconds = data.usage.billed_seconds
  if (billedSeconds > 360) throw new Error('Provider returned an out-of-contract duration.')
  const bucket = getSupabaseAdmin().storage.from('images')
  async function persist(url: string, name: string, type: keyof typeof mediaTypes, bytes?: Buffer) {
    const buf =
      bytes ??
      (await readProviderImage(url, 100_000_000, {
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
    if (request.subtitles && !['srt', 'jsonl'].every((f) => t.subtitles?.some((s) => s.format === f)))
      throw new Error('Missing requested subtitles.')
    const files = []
    for (const sub of t.subtitles ?? [])
      files.push({ format: sub.format, url: await persist(sub.url, 'subtitles-' + index, sub.format) })
    tracks.push({
      audioUrl,
      originalUrl,
      subtitles: files,
      duration: t.duration,
      format,
      sampleRate,
      title: request.title || t.description || request.model,
    })
  }
  return { tracks, billedSeconds, providerCredits: data.usage.credits_used }
}
