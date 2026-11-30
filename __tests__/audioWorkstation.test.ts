import { describe, expect, it } from 'vitest'
import {
  LOCAL_MIX,
  VIDEO_SOUND,
  VIDEO_DUB,
  SEPARATE,
  seed15Request,
  seed15Payload,
} from '@/lib/seed-audio15-contract'
const source = 'https://example.com/source'
describe('project audio edit requests', () => {
  it('keeps editing parameters out of supplier submissions and validates the selected time span', () => {
    const input = {
      model: VIDEO_SOUND,
      prompt: 'Say “Ready.”',
      video_urls: [source],
      source_range: { start: 4, end: 10 },
    }
    const parsed = seed15Request.parse(input)
    expect(seed15Payload(parsed)).not.toHaveProperty('source_range')
    for (const extra of [
      { source_range: { start: 2, end: 2.1 } },
      { source_range: { start: 1, end: 362 } },
      { format: 'pcm' },
      { return_video: false },
    ])
      expect(seed15Request.safeParse({ ...input, ...extra }).success).toBe(false)
  })
  it('saves muted tracks while enforcing the gain of locked dialogue', () => {
    const input = {
      model: LOCAL_MIX,
      title: 'Piano mix',
      duration_seconds: 5,
      layers: [
        { url: source, gain: 1, locked: true },
        { url: source + '/noise', gain: 0 },
      ],
    }
    expect(seed15Request.parse(input)).toEqual(input)
    for (const layers of [[{ url: source, gain: 0 }], [{ url: source, gain: 0.7, locked: true }], []])
      expect(seed15Request.safeParse({ ...input, layers }).success).toBe(false)
    expect(() => seed15Payload(seed15Request.parse(input))).toThrow()
  })
  it('validates dubbing customization and separation input cardinality', () => {
    const dub = {
      model: VIDEO_DUB,
      target_language: 'ja',
      video_urls: [source],
      glossaries: [{ source: 'alpha', target: 'アルファ' }],
    }
    expect(seed15Request.safeParse(dub).success).toBe(true)
    expect(seed15Request.safeParse({ ...dub, custom_subtitle_url: source }).success).toBe(false)
    expect(
      seed15Request.safeParse({ model: SEPARATE, prompt: 'voices', audio_urls: [source, source] }).success,
    ).toBe(false)
  })
})
