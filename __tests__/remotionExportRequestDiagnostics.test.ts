// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/remotion/export/route'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import * as workspace from '@/lib/workspace'
import { createClient } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  create: vi.fn(),
  download: vi.fn(),
}))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/workspace', () => ({ readFile: vi.fn() }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: mocks.authenticate }))
vi.mock('@/lib/remotion-export', () => ({
  DEFAULT_REMOTION_RENDER_PROFILE: 'source',
  createRemotionExportJob: mocks.create,
  resolveRemotionExportDownloadUrl: mocks.download,
  shouldRunRemotionExportInline: () => false,
}))

function request(source: { designPath: string } | { snapshotId: string } = { designPath: 'private/design.json' }) {
  return new NextRequest('http://localhost/api/remotion/export', {
    method: 'POST',
    body: JSON.stringify({ projectId: 'project', ...source }),
  })
}

describe('Remotion export POST diagnostics', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.authenticate.mockResolvedValue({ auth: { userId: 'user' } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('identifies submission failures without logging private errors or request fields', async () => {
    mocks.create.mockRejectedValue(new Error('Design file not found: private/design.json'))
    expect((await POST(request())).status).toBe(500)
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ['[remotion/export] request failed', { stage: 'create_or_reuse_job', jobId: undefined }],
    ])
  })

  it('links a download resolution failure to the job that was created or reused', async () => {
    mocks.create.mockResolvedValue({ id: 'job' })
    mocks.download.mockRejectedValue(new Error('private download URL'))
    expect((await POST(request())).status).toBe(500)
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ['[remotion/export] request failed', { stage: 'resolve_download', jobId: 'job' }],
    ])
  })

  it('rejects a missing subtitle array in a published snapshot before consulting the export queue', async () => {
    const actual = await vi.importActual<typeof import('@/lib/remotion-export')>('@/lib/remotion-export')
    mocks.create.mockImplementation(actual.createRemotionExportJob)
    const db = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input)).pathname
      if (pathname.endsWith('/projects')) return Response.json({ id: 'project', user_id: 'user' })
      if (pathname.endsWith('/snapshots')) return Response.json({ id: 'snapshot', design_path: 'project/legacy.json' })
      throw new Error(`Unexpected queue access ${pathname}`)
    })
    vi.mocked(getSupabaseAdmin).mockReturnValue(createClient('https://example.test', 'synthetic-key', {
      global: { fetch: db },
      auth: { persistSession: false },
    }))
    vi.mocked(workspace.readFile).mockResolvedValue({ content: JSON.stringify({
      code: 'function Design(props) { return <>{props.captions.map(String)}</>; }',
      width: 480, height: 270, props: {},
    }) } as Awaited<ReturnType<typeof workspace.readFile>>)

    const response = await POST(request({ snapshotId: 'snapshot' }))
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('missing required array data for "captions"') })
    expect(db).toHaveBeenCalledTimes(2)
    expect(mocks.download).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
  })

  it('keeps access denials out of the service error log', async () => {
    mocks.create.mockRejectedValue(new Error('Forbidden'))
    expect((await POST(request())).status).toBe(403)
    expect(console.error).not.toHaveBeenCalled()
  })
})
