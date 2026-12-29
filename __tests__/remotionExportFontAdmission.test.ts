// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { after, NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/remotion/export/route'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { readFile } from '@/lib/workspace'

vi.mock('next/server', async importOriginal => ({ ...await importOriginal<typeof import('next/server')>(), after: vi.fn() }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: () => ({ auth: { userId: 'owner' } }) }))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/workspace', () => ({ readFile: vi.fn() }))

const design = {
  width: 1920, height: 1080, animation: { durationInFrames: 3385, fps: 30 },
  code: "function Design() { return <div style={{fontFamily:'Georgia, serif'}}>Title</div> }",
}
const designPath = 'project/code/design.json'

function fixture(options: { owner?: string, reuse?: boolean } = {}) {
  vi.stubEnv('REMOTION_EXPORT_INLINE_AFTER', 'true')
  vi.mocked(readFile).mockResolvedValue({ content: JSON.stringify(design), contentType: 'application/json' })
  const insert = vi.fn()
  const db = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    switch (pathname) {
      case '/rest/v1/projects':
        return Response.json([{ id: 'project', user_id: options.owner ?? 'owner' }])
      case '/rest/v1/snapshots':
        return Response.json([{ id: 'snapshot', project_id: 'project', design_path: designPath }])
      case '/rest/v1/remotion_export_jobs':
        if (init?.method === 'GET') {
          return Response.json(options.reuse ? [{ id: 'existing', status: 'completed' }] : [])
        }
        if (init?.method === 'POST') {
          const row = JSON.parse(String(init.body))
          insert(row)
          return Response.json({ ...row, id: 'new', status: 'queued' })
        }
    }
    throw new Error('Unexpected fixture request')
  }
  vi.mocked(getSupabaseAdmin).mockReturnValue(createClient('https://db.example.test', 'fixture-key', {
    global: { fetch: db }, auth: { persistSession: false },
  }))
  return insert
}

function submit(source: object) {
  return POST(new NextRequest('http://localhost/api/remotion/export', {
    method: 'POST', body: JSON.stringify({ projectId: 'project', ...source }),
  }))
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('Remotion export font admission', () => {
  it.each([
    ['inline', { design }],
    ['workspace', { designPath }],
    ['snapshot', { snapshotId: 'snapshot' }],
    ['image', { design, outputType: 'image' }],
    ['invalid substitution', { design: { ...design, fontSubstitutions: { Georgia: 'STKaiti' } } }],
    ['malformed substitution', { design: { ...design, fontSubstitutions: { Georgia: 42 } } }],
  ] as const)('rejects unsupported %s fonts without queuing or scheduling work', async (_, source) => {
    const insert = fixture()
    const response = await submit(source)
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      code: 'unsupported_remotion_font', error: expect.stringMatching(/Georgia.*fontSubstitutions/),
    })
    expect(insert).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
  })

  it('does not reflect arbitrary input in the error', async () => {
    fixture()
    const code = design.code.replace('Georgia', 'https://private.example.test/?token=secret')
    const response = await submit({ design: { ...design, code } })
    expect(response.status).toBe(422)
    expect(await response.text()).not.toMatch(/private|token|secret/)
  })

  it.each([
    ['catalog', { code: design.code.replace('Georgia', 'Noto Serif SC') }],
    ['unused fallback', { code: design.code.replace('Georgia', 'Inter, Georgia') }],
    ['on-demand Google Font', { code: design.code.replace('Georgia', 'Lobster Two') }],
    ['explicit substitution', { fontSubstitutions: { Georgia: 'Lobster Two' } }],
    ['legacy platform stack', { code: design.code.replace('Georgia', 'system-ui') }],
    ['server-normalized code', { code: design.code.replace('Georgia', 'Remotion.Inter') }],
    ['runtime warning', { code: "const KAI = 'STKaiti'; function Design() { return <div style={{fontFamily: KAI}}/> }" }],
  ] as const)('queues %s unchanged', async (_, changes) => {
    const insert = fixture()
    const authored = { ...design, ...changes }
    const response = await submit({ design: authored })
    expect(response.status).toBe(200)
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ design: authored }) }))
    expect(after).toHaveBeenCalledOnce()
  })

  it('checks ownership before reading the design', async () => {
    const insert = fixture({ owner: 'other' })
    expect((await submit({ designPath })).status).toBe(403)
    expect(readFile).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })

  it('preserves a reusable result', async () => {
    const insert = fixture({ reuse: true })
    const response = await submit({ design })
    expect(await response.json()).toMatchObject({ jobId: 'existing', status: 'completed' })
    expect(insert).not.toHaveBeenCalled()
  })
})
