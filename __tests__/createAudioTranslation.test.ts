import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ start: vi.fn(), wait: vi.fn() }))
vi.mock('@/lib/seed-audio15-jobs', () => ({ startSeed15: mocks.start, waitSeed15: mocks.wait }))

import { createAudio } from '@/lib/skills/create-audio'

describe('createAudio same-speaker translation', () => {
  beforeEach(() => {
    mocks.start.mockReset().mockResolvedValue({ status: 'processing', taskId: 'task' })
    mocks.wait.mockReset().mockResolvedValue({ status: 'processing', taskId: 'task', model: 'evolink-seed-audio-1.5' })
  })
  it.each([undefined, 'Of course. That is our core strength.'])('uses 1.5 with the existing unversioned ID and script %s', async (translatedScript) => {
    const source = 'https://example.com/source.mp3'
    const result = await createAudio({ userId: 'owner', model: 'evolink-seed-audio', kind: 'translation',
      targetLanguage: 'English', translatedScript, audioReferences: [source], durationSeconds: 14 })
    expect(result.status).toBe('processing')
    const request = mocks.start.mock.calls[0][2]
    expect(request).toMatchObject({ model: 'evolink-seed-audio-1.5', audio_urls: [source], duration_seconds: 14 })
    if (translatedScript) expect(request.prompt).toContain(translatedScript)
    else expect(request.translate_to).toBe('English')
  })

  it('requires one source reference and a target language', async () => {
    await expect(createAudio({ kind: 'translation', audioReferences: ['https://example.com/source.mp3'] }))
      .resolves.toMatchObject({ success: false, message: 'targetLanguage is required for speech translation.' })
    await expect(createAudio({ kind: 'translation', targetLanguage: 'English' }))
      .resolves.toMatchObject({ success: false, message: 'Speech translation requires exactly one source voice/audio reference.' })
  })
})
