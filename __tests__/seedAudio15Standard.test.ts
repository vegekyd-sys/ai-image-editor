import { describe, expect, it, vi } from 'vitest'
import { resolveAudioRoute, SEED_AUDIO_15_MODEL_ID as model } from '@/lib/audio-model-capabilities'
import { seed15Request, seed15Payload } from '@/lib/seed-audio15-contract'
import { createAudio } from '@/lib/skills/create-audio'

const mocks = vi.hoisted(() => ({ start: vi.fn(), wait: vi.fn(), legacy: vi.fn() }))
vi.mock('@/lib/seed-audio15-jobs', () => ({ startSeed15: mocks.start, waitSeed15: mocks.wait }))
vi.mock('@/lib/evolink-seed-audio', () => ({ generateWithEvolinkSeedAudio: mocks.legacy }))

describe('standard Seed Audio 1.5 through createAudio', () => {
  it('honors explicit choices and rejects other native modes on the normal generation entry', () => {
    expect(resolveAudioRoute({ model: 'seed-audio-1.5', kind: 'dialogue' })).toMatchObject({ modelId: model })
    expect(resolveAudioRoute({ model: 'evolink-seed-audio', kind: 'dialogue' })).toMatchObject({
      modelId: 'evolink-seed-audio',
    })
    for (const name of ['video-to-audio', 'video-dubbing', 'audio-separation'])
      expect(resolveAudioRoute({ model: model + '-' + name })).toHaveProperty('error')
    expect(resolveAudioRoute({ kind: 'sound_design', model })).toHaveProperty('error')
  })
  it('routes sung lyrics and audio translation to 1.5, keeping translation preparation out of supplier fields', async () => {
    const source = 'https://example.com/reference.wav'
    for (const translatedScript of [undefined, 'First light falls on the bench.']) {
      mocks.wait.mockResolvedValueOnce({ status: 'processing', model, taskId: 'task' })
      await createAudio({ kind: 'translation', userId: 'owner', targetLanguage: 'English', audioReferences: [source], translatedScript })
      const request = seed15Request.parse(mocks.start.mock.calls.at(-1)![2])
      if (request.model !== model) throw new Error('Expected standard speech request')
      expect(request.translate_to).toBe(translatedScript ? undefined : 'English')
      expect(seed15Payload(request)).not.toHaveProperty('translate_to')
      if (translatedScript) expect(request.prompt).toContain(translatedScript)
    }
    expect(resolveAudioRoute({ kind: 'music', instrumental: false })).toMatchObject({ modelId: model })
    expect(resolveAudioRoute({ kind: 'sound_design' })).toMatchObject({ modelId: 'evolink-seed-audio' })
  })
  it('passes ordered voices and converts existing controls, keeps the Audio Index contract and settles only once', async () => {
    const refs = Array.from({ length: 6 }, (_, i) => 'https://example.com/voice-' + i + '.wav')
    refs[0] = 'zh_female_vv_uranus_bigtts'
    const track = {
      audioUrl: 'https://example.com/master.wav',
      originalUrl: 'https://example.com/master.wav',
      duration: 4,
      sampleRate: 48000,
      format: 'wav',
    }
    mocks.wait.mockResolvedValueOnce({
      status: 'completed',
      model,
      tracks: [track],
      firstTrackIndex: 2,
      credits: 2,
      taskId: 't1',
    })
    const result = await createAudio({
      kind: 'dialogue',
      prompt: 'Read “Hello.”',
      audioReferences: refs,
      userId: 'owner',
      projectId: 'project',
      requestId: 'receipt',
      title: 'Dialogue',
      durationSeconds: 4,
      speechRate: 1.25,
      loudnessRate: 0.5,
    })
    const request = seed15Request.parse(mocks.start.mock.calls.at(-1)![2])
    expect(seed15Payload(request)).toMatchObject({
      model: 'seed-audio-1.5',
      speech_rate: 25,
      loudness_rate: -50,
      sample_rate: 48000,
      audio_urls: ['speaker://' + refs[0], ...refs.slice(1)],
    })
    expect(seed15Payload(request)).not.toHaveProperty('kind')
    expect(result).toMatchObject({
      success: true,
      requestId: 'receipt',
      chargedCredits: 2,
      trackIndex: 2,
      title: 'Dialogue',
      audioUrl: track.audioUrl,
    })
    expect(result.billing).toBeUndefined()
    expect(mocks.legacy).not.toHaveBeenCalled()
  })
  it('retains the request ID on an ambiguous outcome, without switching models', async () => {
    mocks.start.mockRejectedValueOnce(new Error('Receipt pending'))
    const result = await createAudio({
      model,
      kind: 'voiceover',
      prompt: 'Read “Hello.”',
      userId: 'owner',
      requestId: 'r1',
    })
    expect(result).toMatchObject({ success: false, requestId: 'r1' })
    expect(mocks.legacy).not.toHaveBeenCalled()
  })
  it('returns the accepted task ID when a status read fails after submission', async () => {
    mocks.start.mockResolvedValueOnce({ status: 'processing', taskId: 'supplier-1' })
    mocks.wait.mockRejectedValueOnce(new Error('Status temporarily unavailable'))
    const result = await createAudio({ model, prompt: 'Say “Hello.”', userId: 'owner', requestId: 'r2' })
    expect(result).toMatchObject({
      success: false,
      status: 'processing',
      requestId: 'r2',
      taskId: 'supplier-1',
    })
    expect(mocks.legacy).not.toHaveBeenCalled()
  })
  it('rejects incompatible references and Opus settings', () => {
    const base = { model, prompt: 'Speak', audio_urls: ['speaker://voice_1'] }
    for (const extra of [
      { image_urls: ['https://example.com/still.jpg'] },
      { format: 'ogg_opus', sample_rate: 24000 },
      { audio_urls: Array(7).fill('speaker://voice_1') },
      { duration_seconds: 361 },
    ]) {
      expect(seed15Request.safeParse({ ...base, ...extra }).success).toBe(false)
    }
  })
})
