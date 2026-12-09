// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/remotion/export/route'
import { POST as materializePOST } from '@/app/api/media/materialize/route'
import { createTools, type AgentContext } from '@/lib/agent-tools'
import type { RemotionExportJob } from '@/lib/remotion-export'
import { rootVideoPropDesign, shotTableDesign } from './fixtures/remotionMissingVideoSource'

const db = vi.hoisted(() => ({
  from: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
  after: vi.fn(),
}))
vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: db.after,
}))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ from: db.from }) }))
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'owner' } }) }))
vi.mock('@/lib/workspace', () => ({ readFile: db.read, writeFile: db.write }))

const design = shotTableDesign()
const path = 'project/code/composition.json'
const queued: RemotionExportJob = {
  id: 'export-job', project_id: 'project', user_id: 'owner',
  publish: false, status: 'queued', output_type: 'video',
}
let reusable: RemotionExportJob[]

const request = (options: Record<string, unknown>) => new NextRequest('http://localhost/api/remotion/export', {
  method: 'POST',
  body: JSON.stringify({ projectId: 'project', ...options }),
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('REMOTION_EXPORT_INLINE_AFTER', 'false')
  reusable = []
  db.read.mockResolvedValue({ content: JSON.stringify(design) })
  db.from.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      filter: () => query,
      in: () => query,
      order: () => query,
      limit: async () => ({ data: reusable }),
      maybeSingle: async () => ({
        data: table === 'projects' ? { id: 'project', user_id: 'owner' } : { id: 'snapshot', design_path: path, project_id: 'project' },
      }),
      insert: db.insert.mockReturnValue({
        select: () => ({ single: async () => ({ data: queued }) }),
      }),
      update: db.update,
      upsert: db.upsert,
    }
    if (!['projects', 'snapshots', 'remotion_export_jobs'].includes(table)) throw new Error(`Unexpected mock table: ${table}`)
    return query
  })
})
afterEach(() => vi.unstubAllEnvs())

describe('shared Remotion video admission', () => {
  it.each([
    ['embedded design', { design }],
    ['saved path', { designPath: path }],
    ['snapshot', { snapshotId: 'snapshot' }],
  ])('rejects the known failure from %s before writing to the queue', async (_name, source) => {
    const response = await POST(request({ ...source, publish: true }))
    expect(response.status).toBe(422)
    const body = await response.json()
    expect(body.code).toBe('missing_video_source')
    expect(body.error).toContain('edits[0].background')
    expect(body.error).toContain('edits[1].background')
    expect(db.insert).not.toHaveBeenCalled()
    expect(db.update).not.toHaveBeenCalled()
    expect(db.upsert).not.toHaveBeenCalled()
    expect(db.after).not.toHaveBeenCalled()
    expect(db.write).not.toHaveBeenCalled()
  })

  it('uses the same preflight for the media materialize HTTP alias', async () => {
    expect((await materializePOST(request({ design }))).status).toBe(422)
    expect(db.insert).not.toHaveBeenCalled()
  })

  it('rejects a missing root video prop before building the export job', async () => {
    const missing = await POST(request({ design: rootVideoPropDesign(), publish: true }))
    expect(missing.status).toBe(422)
    expect(await missing.json()).toMatchObject({
      code: 'missing_video_source',
      error: expect.stringContaining('cuts[1].src reads missing prop props["clipDemo"]'),
    })
    expect(db.insert).not.toHaveBeenCalled()
    expect(db.after).not.toHaveBeenCalled()

    const repaired = await POST(request({ design: rootVideoPropDesign(undefined, true) }))
    expect(repaired.status).toBe(200)
    expect(db.insert).toHaveBeenCalledOnce()
  })

  it('reports the missing root prop when loading the composition from a snapshot', async () => {
    db.read.mockResolvedValue({ content: JSON.stringify(rootVideoPropDesign()) })
    const response = await POST(request({ snapshotId: 'snapshot' }))
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      code: 'missing_video_source',
      error: expect.stringContaining('props["clipDemo"]'),
    })
    expect(db.insert).not.toHaveBeenCalled()
  })

  it('rejects reuse of a matching queued export before attaching another publish target', async () => {
    reusable = [queued]
    expect((await POST(request({ design, publish: true }))).status).toBe(422)
    expect(db.update).not.toHaveBeenCalled()
  })

  it('still reuses a completed file with the matching fingerprint', async () => {
    const url = 'http://127.0.0.1/already-rendered.mp4'
    reusable = [{ ...queued, status: 'completed', storage_url: url }]
    const response = await POST(request({ design }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'completed', url })
    expect(db.insert).not.toHaveBeenCalled()
  })

  it('still submits a fixed design, an unproven dynamic source, and a still export', async () => {
    const repaired = shotTableDesign(undefined, true)
    const dynamic = { ...design, code: design.code.replace('input={source}', 'input={lookupSource(source)}') }
    for (const source of [{ design: repaired }, { design: dynamic }, { design, outputType: 'image' }]) {
      const response = await POST(request(source))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'queued' })
    }
    expect(db.insert).toHaveBeenCalledTimes(3)
  })

  it('uses the rendered frame range for legacy embedded frame counts', async () => {
    const firstShotFixed = design.code.replace('footage.absentIntro', 'footage.primary')
    const embedded = { ...design, code: firstShotFixed, animation: { ...design.animation, durationInFrames: 24 } }
    const response = await POST(request({ design: embedded }))
    expect(response.status).toBe(200)
    expect(db.insert).toHaveBeenCalledOnce()
  })

  it.each([1, 2])('passes the HTTP field diagnostic to Agent with the original attempt limit (%s rejections)', async rejects => {
    const ctx = {
      userId: 'owner', projectId: 'project', snapshotImages: [], currentSnapshotIndex: -1,
      supabase: { from: db.from },
    } as unknown as AgentContext
    const runtime = { spec: { provider: 'test', supportsImageInput: true } } as never
    const tools = createTools(ctx, runtime)
    const execute = () => tools.materialize_media.execute!({ design_path: path, publish: false }, {
      toolCallId: 'materialize', messages: [], context: {},
    })
    const response = await POST(request({ designPath: path }))
    expect(response.status).toBe(422)
    const { error } = await response.json()
    expect(error).toContain('edits[0].background')
    expect(error).toContain('edits[1].background')
    for (let count = 0; count < rejects; count++) {
      expect(await execute()).toEqual({ success: false, error })
    }
    expect(db.insert).not.toHaveBeenCalled()
    expect(db.after).not.toHaveBeenCalled()
    db.read.mockResolvedValue({ content: JSON.stringify(shotTableDesign(undefined, true)) })
    if (rejects === 1) {
      expect(await execute()).toMatchObject({ success: true, status: 'queued', jobId: queued.id })
      expect(db.insert).toHaveBeenCalledOnce()
    } else {
      expect(await execute()).toMatchObject({ success: false, blocked: true })
      expect(db.insert).not.toHaveBeenCalled()
    }
  })
})
