import { afterEach, expect, it, vi } from 'vitest'
import type { DesignPayload } from '@/types'
import { POST } from '@/app/api/projects/[id]/composition-audio/route'
import { createClient } from '@/lib/supabase/server'
import { resolveBrowserCompositionAudio } from '@/lib/composition-audio-client'
import { resolveCompositionAudioForRender } from '@/lib/composition-audio.server'
import { projectAudioRef } from '@/lib/composition-audio'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))

const projectId = '3fe5c086-07a3-4aa0-8a5b-2d56fd44c19a'
const trackId = '132ac14c-6eda-4fca-9e5e-4f1c9093ee12'
const root = 'https://storage.test/storage/v1/object/public/images/'
const audioUrl = root + `owner/${projectId}/audio/current.wav`
const design: DesignPayload = {
  code: `function Design({ lead }) { return <Audio src={lead.src} volume={lead.volume} />; }`,
  width: 320, height: 240,
  props: { lead: { src: projectAudioRef(trackId), volume: 0.35 } },
}

function viewer({ projectVisible = true, trackOwned = true } = {}) {
  const from = vi.fn((table: string) => {
    const filters = new Map<string, string>()
    const query = {
      select: () => query,
      eq: (key: string, value: string) => { filters.set(key, value); return query },
      maybeSingle: async () => ({
        data: projectVisible && table === 'projects' && filters.get('id') === projectId ? { user_id: 'owner' } : null,
      }),
      in: async (field: string, ids: string[]) => ({
        data: table === 'project_music' && trackOwned && field === 'id' && ids.includes(trackId)
          && filters.get('project_id') === projectId && filters.get('user_id') === 'owner'
          && filters.get('status') === 'completed' ? [{ id: trackId, audio_url: audioUrl }] : [],
      }),
    }
    return query
  })
  const db = { from, storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: root } }) }) } }
  const supabase = db as unknown as Awaited<ReturnType<typeof createClient>>
  vi.mocked(createClient).mockResolvedValue(supabase)
  const request = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe(`/api/projects/${projectId}/composition-audio`)
    return POST(new Request('https://app.test' + path, init), { params: Promise.resolve({ id: projectId }) })
  })
  vi.stubGlobal('fetch', request)
  return { from, request, supabase }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('resolves the same track for viewer and server render without changing the stored mix', async () => {
  const { request, supabase } = viewer()
  const [preview, poster] = await Promise.all([
    resolveBrowserCompositionAudio(design, projectId), resolveBrowserCompositionAudio(design, projectId),
  ])
  const exported = await resolveCompositionAudioForRender(design, { projectId, userId: 'owner', supabase })
  expect(request).toHaveBeenCalledTimes(1)
  expect(preview).toEqual(exported)
  expect(poster).toEqual(exported)
  expect(exported.props?.lead).toEqual({ src: audioUrl, volume: 0.35 })
  expect(design.props?.lead).toEqual({ src: projectAudioRef(trackId), volume: 0.35 })
})

it('checks viewer access before reading tracks and keeps external drafts on the old path', async () => {
  const { from, request } = viewer({ projectVisible: false })
  const legacy = { ...design, props: { lead: { src: 'https://external.test/voice.wav?token=fixture' } } }
  expect(await resolveBrowserCompositionAudio(legacy, projectId)).toBe(legacy)
  expect(request).not.toHaveBeenCalled()
  await expect(resolveBrowserCompositionAudio(design, projectId)).rejects.toMatchObject({ audioIds: [trackId] })
  expect(from.mock.calls).toEqual([['projects']])
})

it('fails closed if an authorized viewer requests an ID from a different project', async () => {
  const { supabase } = viewer({ trackOwned: false })
  await expect(resolveBrowserCompositionAudio(design, projectId)).rejects.toMatchObject({ audioIds: [trackId] })
  await expect(resolveCompositionAudioForRender(design, { projectId, userId: 'owner', supabase }))
    .rejects.toMatchObject({ audioIds: [trackId] })
})
