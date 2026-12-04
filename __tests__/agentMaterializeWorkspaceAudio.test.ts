// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { after, NextRequest } from 'next/server'
import { POST } from '@/app/api/remotion/export/route'
import { createTools, type AgentContext } from '@/lib/agent-tools'
import { projectAudioRef } from '@/lib/composition-audio'
import { createRemotionExportJob, type RemotionExportJob } from '@/lib/remotion-export'
import { renderDesignVideoLambdaToUrl } from '@/lib/remotion-lambda-renderer'
import { getSupabaseAdmin } from '@/lib/supabase/service'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'fixture-owner' } }) }))
vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: vi.fn(),
}))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/remotion-lambda-renderer', () => ({ renderDesignVideoLambdaToUrl: vi.fn() }))
vi.mock('@/lib/workspace', () => ({
  readFile: vi.fn(async (path: string) => files.has(path) ? { content: files.get(path) } : null),
  writeFile: vi.fn(async (path: string, content: string) => {
    files.set(path, content)
    return { success: true, storageUrl: 'https://storage.example.test/draft.json' }
  }),
}))

const origin = 'https://storage.example.test'
const userId = 'fixture-owner'
const projectId = 'fixture-project'
const root = `${origin}/storage/v1/object/public/images/${userId}/workspace/${projectId}/media/`
const missing = root + 'missing.wav'
const readable = root + 'readable.wav'
const code = 'function Design(props) { return <AbsoluteFill><Audio src={props.audioSrc} /></AbsoluteFill>; }'
const design = { code, width: 320, height: 180, props: { audioSrc: missing } }
const call = { toolCallId: 'fixture-tool', messages: [], context: {} }

function fixture(response: () => Response | Promise<Response> = () =>
  Response.json({ statusCode: '404', code: 'NoSuchKey' }, { status: 400 })) {
  const jobs: RemotionExportJob[] = []
  const publish = vi.fn()
  const db: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    switch (url.pathname) {
      case '/rest/v1/projects': return Response.json({ id: projectId, user_id: userId })
      case '/rest/v1/project_music': return Response.json([])
      case '/rest/v1/rpc/next_sort_order': return Response.json(1)
      case '/rest/v1/snapshots':
        if (!init?.method || init.method === 'GET') return Response.json([])
        publish(JSON.parse(String(init?.body)))
        return new Response(null, { status: 201 })
      case '/rest/v1/remotion_export_jobs': {
        if (init?.method === 'POST') {
          const job = { ...JSON.parse(String(init.body)), id: 'fixture-export', status: 'queued' }
          jobs.push(job)
          return Response.json(job)
        }
        return Response.json(jobs.filter(job =>
          url.searchParams.get('metadata->>fingerprint') === `eq.${job.metadata?.fingerprint}`))
      }
      default: throw new Error(`Unexpected fixture request ${url.pathname}`)
    }
  }
  const media = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url === readable) return new Response(new Uint8Array([0x52]), { status: 206 })
    return response()
  })
  vi.stubEnv('REMOTION_RENDERER', 'lambda')
  vi.stubGlobal('fetch', media)
  const supabase = createClient(origin, 'fixture-key', { global: { fetch: db }, auth: { persistSession: false } })
  vi.mocked(getSupabaseAdmin).mockReturnValue(supabase)
  const ctx: AgentContext = {
    userId, projectId, supabase, snapshotImages: [], currentSnapshotIndex: -1,
    currentImage: '', generatedImages: [], explicitMediaIndices: [],
    audioAttachments: [{ audioUrl: readable }],
  }
  const tools = createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never)
  return { ctx, jobs, media, publish, run: tools.run_code.execute!, materialize: tools.materialize_media.execute! }
}

afterEach(() => {
  files.clear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe('workspace audio at the shared export entry point', () => {
  it('rejects before queuing or publishing and lets the Agent patch and resubmit the same draft', async () => {
    const { run, materialize, jobs, media, publish, ctx } = fixture()
    const saved = await run({ runtime: 'composition', composition: design }, call)
    const design_path = (saved as { code_path: string }).code_path
    expect(design_path).toBeTruthy()
    expect(JSON.parse(files.get(design_path)!).props.audioSrc).toBe(missing)
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await materialize({ design_path, publish: true }, call)).toMatchObject({
        success: false, error: expect.stringMatching(/audioSrc.*run_code/),
      })
    }
    expect(jobs).toHaveLength(0)
    expect(ctx.pendingVideoSnapshot).toBeUndefined()
    expect(publish).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
    expect(renderDesignVideoLambdaToUrl).not.toHaveBeenCalled()
    expect(media).toHaveBeenCalledWith(missing, expect.objectContaining({
      headers: { Range: 'bytes=0-0' }, redirect: 'error',
    }))

    const patched = await run({
      runtime: 'composition', code_path: design_path,
      code: "return { type: 'patch', props: { audioSrc: '<<<audio_1>>>' } };",
    }, call)
    expect(patched).toMatchObject({ code_path: design_path })
    expect(JSON.parse(files.get(design_path)!).props.audioSrc).toBe(readable)
    expect(await materialize({ design_path, publish: true }, call)).toMatchObject({
      success: true, jobId: 'fixture-export', status: 'queued',
    })
    expect(jobs).toHaveLength(1)
    expect(media).toHaveBeenLastCalledWith(readable, expect.anything())
    expect(publish).toHaveBeenCalledTimes(1)
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('returns a client error through the HTTP entry point for a Storage 404', async () => {
    const { jobs } = fixture(() => Response.json({ code: 'NoSuchKey' }, { status: 404 }))
    const response = await POST(new NextRequest('http://localhost/api/remotion/export', {
      method: 'POST',
      body: JSON.stringify({ projectId, design, publish: true }),
    }))
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('audioSrc') })
    expect(jobs).toHaveLength(0)
    expect(after).not.toHaveBeenCalled()
  })

  it.each([
    ['auth', () => Response.json({ code: 'AccessDenied' }, { status: 403 })],
    ['auth with HTTP 404', () => Response.json({ code: 'AccessDenied', statusCode: 404, message: 'Object not found' }, { status: 404 })],
    ['throttle', () => new Response(null, { status: 429 })],
    ['unknown edge response', () => new Response('edge not found', { status: 404 })],
    ['timeout', () => Promise.reject(new DOMException('Timed out', 'TimeoutError'))],
  ])('does not mistake %s for a missing object', async (_name, response) => {
    const { jobs, media } = fixture(response)
    await expect(createRemotionExportJob({ userId, projectId, design })).resolves.toMatchObject({ status: 'queued' })
    expect(jobs).toHaveLength(1)
    expect(media).toHaveBeenCalledTimes(1)
  })

  it('checks the trusted CDN URL used by the composition', async () => {
    const cdnSource = missing.replace(origin, 'https://cdn.makaron.app')
    const { media, jobs } = fixture(() =>
      Response.json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, { status: 400 }))
    await expect(createRemotionExportJob({
      userId, projectId, design: { ...design, props: { audioSrc: cdnSource } },
    })).rejects.toThrow('Workspace audio is missing for props.audioSrc.')
    expect(media).toHaveBeenCalledExactlyOnceWith(cdnSource, expect.anything())
    expect(jobs).toHaveLength(0)
  })

  it.each([
    ['external', design.code, missing.replace(origin, 'https://external.example.test')],
    ['other owner', design.code, missing.replace(userId, 'other-owner')],
    ['other project', design.code, missing.replace(projectId, 'other-project')],
    ['query variant', design.code, missing + '?variant=a'],
    ['legacy project audio', design.code, `${origin}/storage/v1/object/public/images/${userId}/${projectId}/audio/voice.wav`],
    ['stable audio ID', design.code, projectAudioRef('132ac14c-6eda-4fca-9e5e-4f1c9093ee12')],
    ['unused prop', 'function Design() { return <AbsoluteFill />; }', missing],
    ['different component props', 'function Voice(props) { return <Audio src={props.audioSrc} />; } function Design(props) { return <Voice audioSrc={props.replacement} />; }', missing],
    ['overridden prop', 'function Design(props) { return <Audio src={props.audioSrc} {...{ src: props.other }} />; }', missing],
  ])('leaves %s to the existing export path', async (_name, code, audioSrc) => {
    const { media } = fixture()
    await expect(createRemotionExportJob({
      userId, projectId, design: { ...design, code, props: { audioSrc } },
    })).resolves.toMatchObject({ status: 'queued' })
    expect(media).not.toHaveBeenCalled()
  })

  it('reuses a finished export even after its source disappears', async () => {
    const { jobs, media } = fixture()
    const input = { userId, projectId, design }
    // Seed a completed row using a known-good video submission's fingerprint.
    media.mockImplementationOnce(async () => new Response(null, { status: 206 }))
    const videoJob = await createRemotionExportJob(input)
    Object.assign(jobs[0], { status: 'completed', storage_url: `${root}completed.mp4` })
    media.mockClear()
    await expect(createRemotionExportJob(input)).resolves.toMatchObject({
      id: videoJob.id, status: 'completed', storage_url: `${root}completed.mp4`,
    })
    expect(media).not.toHaveBeenCalled()
  })

  it('keeps still exports independent of audio availability', async () => {
    const { media } = fixture()
    await expect(createRemotionExportJob({ userId, projectId, design, outputType: 'image' }))
      .resolves.toMatchObject({ output_type: 'image', status: 'queued' })
    expect(media).not.toHaveBeenCalled()
  })
})
