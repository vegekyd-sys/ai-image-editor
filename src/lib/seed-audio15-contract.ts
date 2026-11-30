import { z } from 'zod'

export const SEED15 = 'evolink-seed-audio-1.5'
export const VIDEO_SOUND = 'evolink-seed-audio-1.5-video-to-audio'
export const VIDEO_DUB = 'evolink-seed-audio-1.5-video-dubbing'
export const SEPARATE = 'evolink-seed-audio-1.5-audio-separation'
export const seed15Models = [SEED15, VIDEO_SOUND, VIDEO_DUB, SEPARATE] as const
export type Seed15Model = (typeof seed15Models)[number]
export const isSeed15 = (model: string): model is Seed15Model => seed15Models.some((id) => id === model)
const httpsUrl = z
  .string()
  .url()
  .regex(/^https:\/\//i)
const voice = z.union([httpsUrl, z.string().regex(/^speaker:\/\/[a-z0-9_]+$/i)])
export const languages = [
  'zh',
  'en',
  'ja',
  'ko',
  'de',
  'fr',
  'pt-BR',
  'pt-PT',
  'es-ES',
  'es-MX',
  'th',
  'id',
  'vi',
  'ms',
  'fil',
  'it',
  'ru',
  'nl',
  'pl',
  'tr',
  'sv',
  'ar',
  'fi',
  'da',
  'no',
  'cs',
  'hu',
  'el',
  'ro',
  'hi',
] as const
export const LOCAL_MIX = 'makaron-audio-mix'
const audioOutput = {
  title: z.string().trim().max(250).optional(),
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
    .describe(
      'Quote exact lines and assign ordered voice references to speakers. Text and video sound require speech.',
    ),
  audio_urls: z.array(voice).max(6).optional(),
  speech_rate: z.number().int().min(-50).max(100).optional(),
  loudness_rate: z.number().int().min(-50).max(100).optional(),
  pitch_rate: z.number().int().min(-12).max(12).optional(),
  subtitles: z.boolean().optional(),
}
const video = { video_urls: z.array(httpsUrl).length(1), return_video: z.boolean().optional() }
export const seed15Request = z
  .discriminatedUnion('model', [
    z
      .object({
        model: z.literal(SEED15),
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
      .strict(),
    z
      .object({
        model: z.literal(LOCAL_MIX),
        title: z.string().trim().min(1).max(250),
        duration_seconds: z.number().positive().max(360),
        layers: z
          .array(
            z.object({
              url: httpsUrl,
              gain: z.number().min(0).max(2),
              locked: z.boolean().optional(),
              title: z.string().max(250).optional(),
            }),
          )
          .min(1)
          .max(8),
      })
      .strict(),
    z
      .object({
        model: z.literal(VIDEO_SOUND),
        ...audioOutput,
        ...speech,
        ...video,
        source_range: z
          .object({ start: z.number().finite().nonnegative(), end: z.number().finite().positive() })
          .optional(),
      })
      .strict(),
    z
      .object({
        model: z.literal(VIDEO_DUB),
        ...audioOutput,
        ...video,
        target_language: z.enum(languages),
        dialogue_enhancement: z.enum(['off', 'low', 'medium', 'high']).optional(),
        subtitles: z.boolean().optional(),
        source_subtitles: z.boolean().optional(),
        glossaries: z
          .array(z.object({ source: z.string().trim().min(1), target: z.string().trim().min(1) }))
          .max(1000)
          .optional(),
        custom_subtitle_url: httpsUrl.optional(),
      })
      .strict(),
    z
      .object({
        model: z.literal(SEPARATE),
        ...audioOutput,
        prompt: z.string().trim().min(1),
        audio_urls: z.array(httpsUrl).length(1),
      })
      .strict(),
  ])
  .superRefine((v, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (v.model === LOCAL_MIX) {
      if (!v.layers.some((l) => l.gain > 0)) error('At least one layer must be audible.')
      if (v.layers.some((l) => l.locked && l.gain !== 1)) error('Locked dialogue must have unity gain.')
      return
    }
    if (
      v.model === VIDEO_SOUND &&
      v.source_range &&
      ((v.format && v.format !== 'wav') ||
        (v.sample_rate && v.sample_rate !== 48000) ||
        v.return_video === false)
    )
      error('Range editing returns the full video and a 48 kHz WAV patch.')
    if (
      v.model === VIDEO_SOUND &&
      v.source_range &&
      (v.source_range.end - v.source_range.start < 4 || v.source_range.end - v.source_range.start > 360)
    )
      error('Select 4–360 seconds of video.')
    if (
      v.model === SEED15 &&
      v.translate_to &&
      (v.kind !== 'translation' || v.audio_urls?.length !== 1 || !v.audio_urls[0].startsWith('https://'))
    )
      error('Translation requires one source recording.')
    if (v.format === 'ogg_opus' && v.sample_rate && v.sample_rate !== 48000)
      error('Ogg Opus requires 48000 Hz.')
    if (v.model === SEED15 && v.image_urls?.length && v.audio_urls?.length)
      error('Choose either voice samples or an image.')
    if (v.model === VIDEO_DUB && v.custom_subtitle_url && v.glossaries?.length)
      error('Custom subtitles and glossaries are mutually exclusive.')
  })
export type Seed15Request = z.infer<typeof seed15Request>
export type StandardSeedRequest = Extract<Seed15Request, { model: typeof SEED15 }>
export function seed15Payload(request: Seed15Request) {
  if (request.model === LOCAL_MIX) throw new Error('A local mix has no supplier payload.')
  if (request.model === SEED15) {
    const { duration_seconds, prompt, model, title, kind, translate_to, ...params } = request
    return {
      ...params,
      model: model.slice(8),
      prompt: duration_seconds ? `Target duration: ${duration_seconds} seconds.\n${prompt}` : prompt,
    }
  }
  if (request.model === VIDEO_SOUND) {
    const { source_range, title, model, ...params } = request
    return { ...params, model: model.slice(8) }
  }
  const { title, model, ...params } = request
  return { ...params, model: model.slice(8) }
}
