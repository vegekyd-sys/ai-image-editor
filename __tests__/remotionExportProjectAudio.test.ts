import { createClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveExportProjectAudioProps } from '@/lib/audio-url-resolver'
import { projectAudioRef } from '@/lib/composition-audio'
import { runRemotionExportJob, type RemotionExportJob } from '@/lib/remotion-export'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { renderDesignVideo } from '@/lib/remotion-server'
import * as workspace from '@/lib/workspace'

vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/remotion-server', () => ({
  prepareRemotionCodeForSandbox: (code: string) => code,
  renderDesignVideo: vi.fn(),
  renderDesignFrame: vi.fn(),
}))
vi.mock('@/lib/ffmpeg-runtime', () => ({ measureAudioLoudness: vi.fn() }))
vi.mock('@/lib/workspace', () => ({ readFile: vi.fn(), writeFile: vi.fn() }))

const origin = 'https://storage.example.test'
const root = `${origin}/storage/v1/object/public/images/`
const voice = 'audio/voice.wav'
const music = 'seed-audio/job/soundtrack.mp3'
const oldVoice = `${root}old-owner/project/${voice}`
const oldMusic = `${root}old-owner/project/${music}`
const voiceUrl = `${root}owner/project/${voice}`
const musicUrl = `${root}owner/project/${music}`
const voiceId = '132ac14c-6eda-4fca-9e5e-4f1c9093ee12'
const props = { narrationSrc: oldVoice, soundtrack: [{ src: oldMusic, volume: 0.35 }] }

const track = (audio_url: string) => ({ project_id: 'project', user_id: 'owner', status: 'completed', audio_url })
const missing = () => Response.json({ statusCode: '404', code: 'NoSuchKey' }, { status: 400 })

function fixture(options: {
  tracks?: (ReturnType<typeof track> & { id?: string })[]
  owner?: string
  media?: Record<string, () => Response>
  job?: RemotionExportJob
} = {}) {
  const patchJob = vi.fn()
  const published = vi.fn()
  const db = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input))
    switch (pathname) {
      case '/rest/v1/projects':
        return Response.json(searchParams.get('id') === 'eq.project'
          && searchParams.get('user_id') === `eq.${options.owner ?? 'owner'}` ? [{ id: 'project' }] : [])
      case '/rest/v1/project_music': {
        const tracks = options.tracks ?? [track(voiceUrl), track(musicUrl)]
        const filtered = tracks.filter(row => [...searchParams].every(([key, filter]) => {
          const value = row[key as keyof typeof row]
          if (filter.startsWith('eq.')) return filter === `eq.${value}`
          if (filter.startsWith('in.(')) return filter.slice(4, -1).split(',').includes(String(value))
          return true
        }))
        return Response.json(filtered.slice(0, Number(searchParams.get('limit') ?? filtered.length)))
      }
      case '/rest/v1/rpc/claim_remotion_export_job_with_capacity':
        return Response.json([options.job])
      case '/rest/v1/rpc/next_sort_order':
        return Response.json(1)
      case '/rest/v1/snapshots':
        if (init?.method === 'GET') {
          return Response.json([{ id: 'fixture-snapshot', project_id: 'project', design_path: 'project/code/fixture.json' }])
        }
        if (init?.method === 'POST') {
          published(JSON.parse(String(init.body)))
          return new Response(null, { status: 201 })
        }
        break
      case '/rest/v1/remotion_export_jobs': {
        const update = JSON.parse(String(init?.body))
        patchJob(update)
        return Response.json({ ...options.job, ...update })
      }
    }
    throw new Error(`Unexpected fixture request ${pathname}`)
  })

  const media = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const custom = options.media?.[url]
    if (custom) return custom()
    if ([voiceUrl, musicUrl].includes(url)) {
      return new Response(init?.method === 'HEAD' ? null : 'synthetic audio', {
        headers: { 'content-type': url === voiceUrl ? 'audio/wav' : 'audio/mpeg' },
      })
    }
    return missing()
  })
  vi.stubGlobal('fetch', media)
  const client = createClient(origin, 'fixture-key', {
    global: { fetch: db },
    auth: { storageKey: `export-audio-fixture-${crypto.randomUUID()}`, persistSession: false },
  })
  vi.mocked(getSupabaseAdmin).mockReturnValue(client)
  return { db, media, client, patchJob, published }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe('project audio recovery at the export worker', () => {
  it('rechecks a draft overwritten after admission before starting the renderer', async () => {
    const job: RemotionExportJob = {
      id: 'changed', project_id: 'project', user_id: 'owner', status: 'rendering',
      output_type: 'video', publish: false, design_path: 'project/drafts/current.json',
    }
    const { patchJob, media } = fixture({ job })
    const content = JSON.stringify({
      code: 'function Design(props) { return <Audio src={props.voice}/> }',
      width: 320, height: 240, animation: { fps: 24, durationInSeconds: 2 },
    })
    vi.mocked(workspace.readFile).mockResolvedValue({ content } as Awaited<ReturnType<typeof workspace.readFile>>)
    await expect(runRemotionExportJob(job.id)).rejects.toThrow('composition.props: voice')
    expect(patchJob).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }))
    expect(renderDesignVideo).not.toHaveBeenCalled()
    expect(media).not.toHaveBeenCalled()
  })

  it.each(['embedded', 'workspace', 'snapshot'])('renders both tracks from the %s design', async source => {
    const design = {
      code: 'function Design({ narrationSrc, soundtrack }) { return <><Audio src={narrationSrc}/><Audio src={soundtrack[0].src}/></>; }',
      width: 320, height: 240, props, animation: { fps: 24, durationInSeconds: 1 },
    }
    const job: RemotionExportJob = {
      id: 'fixture-export', project_id: 'project', user_id: 'owner', status: 'rendering',
      output_type: 'video', publish: source !== 'embedded',
      ...(source === 'embedded' ? { metadata: { design } } : source === 'snapshot'
        ? { snapshot_id: 'fixture-snapshot' } : { design_path: 'project/code/fixture.json' }),
    }
    const { media, patchJob, published } = fixture({ job })
    const originalDraft = JSON.stringify(design)
    vi.stubEnv('REMOTION_RENDERER', 'local')
    vi.mocked(workspace.readFile).mockResolvedValue({ content: originalDraft } as Awaited<ReturnType<typeof workspace.readFile>>)
    vi.mocked(workspace.writeFile).mockResolvedValue({ success: true, storageUrl: `${root}owner/output.mp4` })
    const downloaded: string[] = []
    vi.mocked(renderDesignVideo).mockImplementation(async ({ props: renderProps }) => {
      const tracks = renderProps?.soundtrack as typeof props.soundtrack
      const errors: string[] = []
      for (const url of [String(renderProps?.narrationSrc), tracks[0].src]) {
        const response = await fetch(url)
        if (response.ok) {
          await response.arrayBuffer()
          downloaded.push(url)
        } else {
          errors.push(`${response.status} ${(await response.json()).code}`)
        }
      }
      if (errors.length) throw new Error(`Storage downloads failed: ${errors.join(', ')}`)
      return Buffer.from('fixture output')
    })

    const result = await runRemotionExportJob(job.id)

    expect(result.job.status).toBe('completed')
    expect(patchJob).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }))
    expect(downloaded).toEqual([voiceUrl, musicUrl])
    expect(result.design.props).toEqual({ narrationSrc: voiceUrl, soundtrack: [{ src: musicUrl, volume: 0.35 }] })
    expect(media).toHaveBeenCalledWith(oldVoice, expect.objectContaining({ headers: { Range: 'bytes=0-0' }, redirect: 'error' }))
    expect(media).toHaveBeenCalledWith(musicUrl, expect.objectContaining({ method: 'HEAD', redirect: 'error' }))
    expect(published).toHaveBeenCalledTimes(job.publish ? 1 : 0)
    expect(JSON.stringify(design)).toBe(originalDraft)
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
    expect(workspace.writeFile).toHaveBeenCalledWith(expect.stringMatching(/^project\/media\/.+\.mp4$/), expect.any(Buffer), expect.anything(), 'owner', 'video/mp4')
  })

  it('resolves a stable ID and a stale legacy URL in the same export', async () => {
    const design = {
      code: 'function Design({ audio, soundtrack }) { return <><Audio src={audio}/><Audio src={soundtrack}/></>; }',
      width: 320, height: 240, props: { audio: projectAudioRef(voiceId), soundtrack: oldMusic },
      animation: { fps: 24, durationInSeconds: 1 },
    }
    const job: RemotionExportJob = {
      id: 'fixture-mixed', project_id: 'project', user_id: 'owner', status: 'rendering',
      output_type: 'video', publish: false, metadata: { design },
    }
    const { media } = fixture({ job, tracks: [{ ...track(voiceUrl), id: voiceId }, track(musicUrl)] })
    vi.stubEnv('REMOTION_RENDERER', 'local')
    vi.mocked(workspace.writeFile).mockResolvedValue({ success: true, storageUrl: `${root}owner/output.mp4` })
    vi.mocked(renderDesignVideo).mockResolvedValue(Buffer.from('fixture output'))
    const result = await runRemotionExportJob(job.id)
    expect(result.job.status).toBe('completed')
    expect(renderDesignVideo).toHaveBeenCalledWith(expect.objectContaining({
      props: { audio: voiceUrl, soundtrack: musicUrl },
    }), expect.anything())
    expect(media.mock.calls.map(([url]) => url)).toEqual([oldMusic, musicUrl])
    expect(design.props.audio).toBe(projectAudioRef(voiceId))
  })
  it('keeps good, external and cross-project references without probing them', async () => {
    const { client, db, media } = fixture()
    const input = { voice: voiceUrl, outside: 'https://external.example.test/old-owner/project/audio/voice.wav',
      other: `${root}old-owner/another-project/${voice}`, signed: `${oldVoice}?token=example`,
      encoded: `${root}old-owner/project/audio/encoded%2Fvoice.wav`,
      normalized: `${root}old-owner/project/wrong/../${voice}`, video: `${root}old-owner/project/video.mp4` }
    expect(await resolveExportProjectAudioProps(input, 'project', 'owner', client)).toBe(input)
    expect(db).not.toHaveBeenCalled()
    expect(media).not.toHaveBeenCalled()
  })

  it.each([
    ['no exact path', [track(`${root}owner/project/other/voice.wav`)]],
    ['ambiguous tracks', [track(voiceUrl), track(voiceUrl)]],
    ['cross-project record', [{ ...track(voiceUrl), project_id: 'another-project' }]],
    ['other owner record', [{ ...track(voiceUrl), user_id: 'other' }]],
    ['incomplete track', [{ ...track(voiceUrl), status: 'streaming' }]],
  ] as const)('requires a unique completed project track (%s)', async (_case, tracks) => {
    const { client, media } = fixture({ tracks: [...tracks] })
    const input = { narrationSrc: oldVoice }
    expect(await resolveExportProjectAudioProps(input, 'project', 'owner', client)).toBe(input)
    expect(media).not.toHaveBeenCalled()
  })

  it('checks current project ownership before reading project audio', async () => {
    const { db, client, media } = fixture({ owner: 'different-owner' })
    const input = { narrationSrc: oldVoice }
    expect(await resolveExportProjectAudioProps(input, 'project', 'owner', client)).toBe(input)
    expect(db).toHaveBeenCalledTimes(1)
    expect(media).not.toHaveBeenCalled()
  })

  it.each([
    ['live original', oldVoice, () => new Response(null, { status: 206 })],
    ['original access error', oldVoice, () => new Response(null, { status: 403 })],
    ['unrelated bad request', oldVoice, () => Response.json({ code: 'BadRequest' }, { status: 400 })],
    ['missing replacement', voiceUrl, missing],
    ['non-audio replacement', voiceUrl, () => new Response(null, { headers: { 'content-type': 'image/png' } })],
  ] as const)('keeps the original URL with a %s', async (_case, url, response) => {
    const { client } = fixture({ media: { [url]: response } })
    const input = { narrationSrc: oldVoice }
    expect(await resolveExportProjectAudioProps(input, 'project', 'owner', client)).toBe(input)
  })
})
