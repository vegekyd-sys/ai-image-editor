import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/animate/[taskId]/route'

const { query, settle } = vi.hoisted(() => ({ query: vi.fn(), settle: vi.fn() }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'caller' } }) }))
vi.mock('@/lib/miorouter-redberry', () => ({ getRedberryTask: query }))
vi.mock('@/lib/billing/mcp-video', () => ({ settleMcpVideoStatus: settle }))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => {
  const row = { select: () => row, update: () => row, eq: () => row, single: async () => ({ data: null }) }
  return { from: () => row }
} }))
beforeEach(() => vi.clearAllMocks())

it.each(['completed', 'failed', 'processing'])('settles CLI --wait on confirmed Redberry outcomes only (%s)', async status => {
  const taskId = 'mio-rb1-turbo-task_1'
  query.mockResolvedValue({ taskId, status, videoUrl: status === 'completed' ? 'https://files.miorouter.com/test.mp4' : undefined })
  const response = await GET(new NextRequest('https://example.com/api/animate/' + taskId), { params: Promise.resolve({ taskId }) })
  expect(await response.json()).toMatchObject({ taskId, status })
  if (status === 'processing') expect(settle).not.toHaveBeenCalled()
  else expect(settle).toHaveBeenCalledWith('caller', taskId, status)
})
