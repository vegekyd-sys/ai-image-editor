import { describe, expect, it, vi } from 'vitest'
import {
  formatAudioCapabilitiesForAgent,
  getAudioModelCapability,
  normalizeAudioModelId,
  validateAudioRequest,
} from '@/lib/audio-model-capabilities'

describe('audio model capabilities', () => {
  it('defaults generic audio generation to EvoLink Seed Audio', () => {
    expect(normalizeAudioModelId()).toBe('evolink-seed-audio-1.5')
    expect(normalizeAudioModelId('auto')).toBe('evolink-seed-audio-1.5')
    expect(normalizeAudioModelId('doubao-seed-audio-1-0')).toBe('evolink-seed-audio')
    expect(normalizeAudioModelId('suno')).toBe('suno-v6')
    expect(normalizeAudioModelId('tts')).toBe('evolink-seed-audio-1.5')
    expect(normalizeAudioModelId('voiceover')).toBe('evolink-seed-audio-1.5')

    expect(getAudioModelCapability()).toMatchObject({
      id: 'evolink-seed-audio-1.5',
      provider: 'evolink',
      providerModel: 'seed-audio-1.5',
      maxDurationSeconds: 360,
      defaultFormat: 'wav',
      defaultSampleRate: 48000,
    })
  })

  it('keeps audio capability notes prompt-first instead of hard category flags', () => {
    const capability = getAudioModelCapability('evolink-seed-audio')
    expect(Object.keys(capability).some(key => key.startsWith('supports'))).toBe(false)
    expect(capability.notes.join(' ')).toContain('Legacy model for direct speech translation')
    expect(capability.notes.join(' ')).toContain('20+ languages')
  })

  it('validates only hard duration limits', () => {
    expect(validateAudioRequest({ model: 'evolink-seed-audio', durationSeconds: 120 })).toBeNull()
    expect(validateAudioRequest({ model: 'evolink-seed-audio', durationSeconds: 121 })).toContain('120 seconds or less')
  })

  it('formats a compact capability card for the agent', () => {
    vi.stubEnv('SUNOAPI_KEY', 'test-key')
    vi.stubEnv('SUNO_BGM_ENABLED', '')
    const text = formatAudioCapabilitiesForAgent()
    vi.unstubAllEnvs()
    expect(text).toContain('evolink-seed-audio')
    expect(text).not.toContain('volcengine-seed-tts')
    expect(text).toContain('default=wav/48000Hz')
    expect(text).toContain('suno-v6 (Suno V6)')
    expect(text).toContain('2 takes per generation')
  })
})
