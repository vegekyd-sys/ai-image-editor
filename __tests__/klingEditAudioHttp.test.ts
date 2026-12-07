import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as animate } from '@/app/api/animate/route'
import { POST as snapshot } from '@/app/api/video-snapshot/route'

const mocks = vi.hoisted(() => ({ create: vi.fn(), reserve: vi.fn(), quote: vi.fn(), db: {} as object }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'owner', supabase: mocks.db } }) }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => mocks.db }))
vi.mock('@/lib/skills/create-video', () => ({ createVideo: mocks.create }))
vi.mock('@/lib/billing/credits', () => ({ reserveFixedCredits: mocks.reserve, deductFixedCredits: mocks.reserve }))
vi.mock('@/lib/billing/media-pricing', () => ({ quoteVideo: mocks.quote }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.db = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'owner' } } } }) },
    from(table: string) {
      const result = { data: table === 'projects' ? { id: 'project', user_id: 'owner' } : [], error: null }
      const query = { select: () => query, eq: () => query, single: async () => result, maybeSingle: async () => result, order: async () => result }
      return query
    },
  }
})

describe.each([['animate', animate], ['snapshot', snapshot]] as const)('%s Kling edit audio', (_name, post) => {
  it('returns a validation error before quoting or reserving credits', async () => {
    const response = await post(new NextRequest('http://localhost/api/fixture', {
      method: 'POST',
      body: JSON.stringify({ projectId: 'project', prompt: 'A paper planet turns.', imageUrls: [], videoModel: 'kling-4', videoOperation: 'edit', generateAudio: true }),
    }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('generated replacement audio is not supported') })
    expect(mocks.quote).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })
})
