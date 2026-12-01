import { z } from 'zod'

import { SEED_AUDIO_15_MODEL_ID as SEED15 } from './audio-model-capabilities'
const httpsUrl = z
  .string()
  .url()
  .regex(/^https:\/\//i)
const voice = z.union([httpsUrl, z.string().regex(/^speaker:\/\/[a-z0-9_]+$/i)])
const audioOutput = {
  callback_url: httpsUrl.max(2048).optional().describe('Optional public HTTPS provider completion webhook.'),
  format: z.enum(['wav', 'mp3', 'ogg_opus', 'pcm']).optional(),
  sample_rate: z
    .union([
      z.literal(8000),
      z.literal(16000),
      z.literal(24000),
      z.literal(32000),
      z.literal(44100),
      z.literal(48000),
    ])
    .optional(),
}
const speech = {
  prompt: z
    .string()
    .trim()
    .min(1)
    .describe('Quote exact lines and assign ordered voice references to speakers. Include spoken content.'),
  audio_urls: z.array(voice).max(6).optional(),
  speech_rate: z.number().int().min(-50).max(100).optional(),
  loudness_rate: z.number().int().min(-50).max(100).optional(),
  pitch_rate: z.number().int().min(-12).max(12).optional(),
  subtitles: z.boolean().optional(),
}
export const seed15Request = z
  .object({
    model: z.literal(SEED15),
    title: z.string().optional(),
    translate_to: z.string().trim().min(1).optional(),
    kind: z.enum(['voiceover', 'dialogue', 'mixed', 'music', 'translation']).optional(),
    ...audioOutput,
    ...speech,
    image_urls: z.array(httpsUrl).max(1).optional(),
    duration_seconds: z
      .number()
      .positive()
      .max(360)
      .optional()
      .describe('Target in seconds, conveyed in the prompt. Actual output may differ.'),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.translate_to && (v.kind !== 'translation' || v.audio_urls?.length !== 1 || !v.audio_urls[0].startsWith('https://')))
      ctx.addIssue({ code: 'custom', message: 'Translation requires one source recording.' })
    if (v.format === 'ogg_opus' && v.sample_rate && v.sample_rate !== 48000)
      ctx.addIssue({ code: 'custom', message: 'Ogg Opus requires 48000 Hz.' })
    if (v.image_urls?.length && v.audio_urls?.length)
      ctx.addIssue({ code: 'custom', message: 'Choose either voice samples or an image.' })
  })
export type Seed15Request = z.infer<typeof seed15Request>
export function seed15Payload(request: Seed15Request) {
  const { duration_seconds, prompt, model, title: _title, kind: _kind, translate_to: _translation, ...params } = request
  return {
    ...params,
    model: model.slice(8),
    prompt: duration_seconds ? `Target duration: ${duration_seconds} seconds.\n${prompt}` : prompt,
  }
}
