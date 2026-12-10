import { createClient } from '@supabase/supabase-js'
import { transform } from 'sucrase'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveExportProjectAudioProps } from '@/lib/audio-url-resolver'
import { projectAudioRef } from '@/lib/composition-audio'
import { runRemotionExportJob, type RemotionExportJob } from '@/lib/remotion-export'
import { repairWorkspaceAudioForExport } from '@/lib/remotion-export-workspace-audio'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { renderDesignVideo } from '@/lib/remotion-server'
import * as workspace from '@/lib/workspace'

vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/remotion-server', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/remotion-server')>(),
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
const projectBase = `${root}owner/project/`
const workspaceVoice = `${root}owner/workspace/project/media/narration.wav`
const malformedVoice = `${projectBase}media/narration.wav`
const indexedVoice = { user_id: 'owner', path: 'project/media/narration.wav', storage_url: workspaceVoice, content_type: 'audio/wav' }
const wavPrefix = (header = 'RIFF0000WAVE') => new Response(header, { status: 206,
  headers: { 'content-type': 'audio/wav', 'content-range': 'bytes 0-11/1024' } })
const legacyCode = `
  const AUDIO_BASE = '${projectBase}';
  const COPY = {
    bgmUrl: AUDIO_BASE + 'audio/music.mp3',
    voUrl: AUDIO_BASE + 'media/narration.wav',
    sfxUrl: AUDIO_BASE + 'audio/effect.wav',
  };
  function Design(incoming) {
    const props = Object.assign({}, COPY, incoming || {});
    return <><Audio src={props.bgmUrl}/><Audio src={props.voUrl}/><Audio src={props.sfxUrl}/></>;
  }
`

function fixture(options: {
  tracks?: (ReturnType<typeof track> & { id?: string })[]
  owner?: string
  media?: Record<string, () => Response>
  workspaceRows?: { user_id: string; path: string; storage_url: string; content_type: string }[]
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
      case '/rest/v1/workspace_files':
        expect(init?.method).toBe('GET')
        return Response.json((options.workspaceRows ?? []).filter(row =>
          searchParams.get('user_id') === `eq.${row.user_id}` && searchParams.get('path') === `eq.${row.path}`))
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
  it.each([
    ['source default', legacyCode, {}],
    ['explicit merged prop', legacyCode.replace('media/narration.wav', 'media/default.wav'), { voUrl: malformedVoice }],
    ['explicit direct prop', `
      function Design(input) {
        return <><Audio src={input.music}/><Audio src={input.audioMaster}/><Audio src={input.effect}/>
          <span data-original={input.audioMaster}/></>;
      }
    `, { audioMaster: malformedVoice, unused: malformedVoice,
      music: `${projectBase}audio/music.mp3`, effect: `${projectBase}audio/effect.wav` }],
    ['explicit destructured prop', `
      function Design({ music, narration: voiceover, effect }) {
        return <><Audio src={music}/><Audio src={voiceover}/><Audio src={effect}/></>;
      }
    `, { narration: malformedVoice, music: `${projectBase}audio/music.mp3`, effect: `${projectBase}audio/effect.wav` }],
  ])('recovers the exact JSX track from %s on the render copy only', async (_kind, sourceCode, props) => {
    const design = { code: sourceCode, props, width: 320, height: 240, animation: { fps: 24, durationInSeconds: 1 } }
    const job: RemotionExportJob = {
      id: 'fixture-workspace-audio', project_id: 'project', user_id: 'owner', status: 'rendering',
      output_type: 'video', publish: true, metadata: { design },
    }
    const audible = () => new Response('synthetic audio', { status: 206 })
    const { db, media, published } = fixture({ job,
      workspaceRows: [indexedVoice],
      media: {
        [malformedVoice]: sourceCode === legacyCode
          ? () => Response.json({ code: 'NoSuchKey' }, { status: 404 }) : missing,
        [workspaceVoice]: () => wavPrefix(),
        [`${projectBase}audio/music.mp3`]: audible,
        [`${projectBase}audio/effect.wav`]: audible,
      },
    })
    vi.stubEnv('REMOTION_RENDERER', 'local')
    vi.mocked(workspace.writeFile).mockResolvedValue({ success: true, storageUrl: `${root}owner/output.mp4` })
    const downloaded: string[] = []
    const originalDraft = JSON.stringify(design)
    vi.mocked(renderDesignVideo).mockImplementation(async renderCopy => {
      if (sourceCode === legacyCode) expect(renderCopy.code).toContain(legacyCode.split('function Design')[0])
      expect(renderCopy.props).toEqual(props)
      // Compile and execute only this test's synthetic composition to inspect the actual src values.
      const { code } = transform(renderCopy.code, { transforms: ['jsx'], jsxRuntime: 'classic' })
      const audioSources: string[] = []
      const Audio = Symbol('Audio')
      const React = { createElement: (type: unknown, props: { src: string; 'data-original': string }) => {
        if (type === Audio) audioSources.push(props.src)
        if (type === 'span') expect(props['data-original']).toBe(malformedVoice)
      } }
      new Function('React', 'Audio', 'incoming', `${code}\nDesign(incoming);`)(React, Audio, renderCopy.props)
      for (const url of audioSources) {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`Storage ${response.status} ${(await response.json()).code}`)
        downloaded.push(url)
      }
      return Buffer.from('fixture output')
    })

    const result = await runRemotionExportJob(job.id)

    expect(result.job.status).toBe('completed')
    expect(downloaded).toEqual([`${projectBase}audio/music.mp3`, workspaceVoice, `${projectBase}audio/effect.wav`])
    expect(media.mock.calls.map(([url]) => url)).toEqual([malformedVoice, workspaceVoice, ...downloaded])
    expect(db.mock.calls.map(([url]) => new URL(String(url)).pathname)
      .filter(path => ['/rest/v1/projects', '/rest/v1/workspace_files'].includes(path)))
      .toEqual(['/rest/v1/projects', '/rest/v1/workspace_files'])
    expect(result.design).toMatchObject(design)
    expect(result.job.metadata?.design).toEqual(design)
    expect(JSON.stringify(design)).toBe(originalDraft)
    expect(published).toHaveBeenCalledTimes(1)
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
    expect(workspace.writeFile).toHaveBeenCalledWith(expect.stringMatching(/\.mp4$/), expect.any(Buffer), expect.anything(), 'owner', 'video/mp4')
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

  it('keeps the stable track resolution when its URL resembles a workspace WAV candidate', async () => {
    const design = { code: 'function Design(input) { return <Audio src={input.audio}/>; }', width: 320, height: 240,
      props: { audio: projectAudioRef(voiceId), unused: malformedVoice } }
    const job: RemotionExportJob = {
      id: 'fixture-stable-workspace-shaped', project_id: 'project', user_id: 'owner', status: 'rendering',
      output_type: 'video', publish: false, metadata: { design },
    }
    const { db, media } = fixture({ job, tracks: [{ ...track(malformedVoice), id: voiceId }], workspaceRows: [indexedVoice] })
    vi.stubEnv('REMOTION_RENDERER', 'local')
    vi.mocked(workspace.writeFile).mockResolvedValue({ success: true, storageUrl: `${root}owner/output.mp4` })
    vi.mocked(renderDesignVideo).mockResolvedValue(Buffer.from('fixture output'))

    await runRemotionExportJob(job.id)

    expect(renderDesignVideo).toHaveBeenCalledWith(expect.objectContaining({ code: design.code,
      props: { audio: malformedVoice, unused: malformedVoice } }), expect.anything())
    expect(db.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/rest/v1/workspace_files')
    expect(media).not.toHaveBeenCalled()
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

describe('workspace WAV recovery guards', () => {
  const design = { code: legacyCode, props: {}, width: 320, height: 240 }
  const repair = (client: ReturnType<typeof fixture>['client'], input = design) =>
    repairWorkspaceAudioForExport(input, { projectId: 'project', userId: 'owner', supabase: client })

  it.each([
    ['readable', () => new Response(null, { status: 206 })],
    ['unauthorized', () => new Response(null, { status: 401 })],
    ['forbidden', () => new Response(null, { status: 403 })],
    ['concealed access denial', () => Response.json({ code: 'AccessDenied', statusCode: '404', error: 'not_found', message: 'Object not found' }, { status: 404 })],
    ['generic edge 404', () => new Response('not found', { status: 404 })],
    ['redirect', () => { throw new TypeError('redirect') }],
  ] as const)('keeps a %s source without checking its workspace counterpart', async (_kind, response) => {
    const { client, db, media } = fixture({ workspaceRows: [indexedVoice], media: { [malformedVoice]: response } })
    expect(await repair(client)).toBe(design)
    expect(db).toHaveBeenCalledTimes(1)
    expect(media).toHaveBeenCalledExactlyOnceWith(malformedVoice, expect.objectContaining({
      headers: { Range: 'bytes=0-0' }, credentials: 'omit', redirect: 'error',
    }))
  })

  it.each([
    ['no row', []],
    ['duplicate rows', [indexedVoice, indexedVoice]],
    ['another owner', [{ ...indexedVoice, user_id: 'other' }]],
    ['another project', [{ ...indexedVoice, path: 'different/media/narration.wav' }]],
    ['a similar filename', [{ ...indexedVoice, path: 'project/media/narration-1.wav' }]],
    ['another directory', [{ ...indexedVoice, storage_url: workspaceVoice.replace('/media/', '/audio/') }]],
    ['an external URL', [{ ...indexedVoice, storage_url: workspaceVoice.replace(origin, 'https://external.example.test') }]],
  ] as const)('requires the exact workspace row and URL (%s)', async (_kind, workspaceRows) => {
    const { client, media } = fixture({ workspaceRows: [...workspaceRows] })
    expect(await repair(client)).toBe(design)
    expect(media.mock.calls.map(([url]) => url)).toEqual([malformedVoice])
  })

  it.each([
    ['missing', missing],
    ['forbidden', () => new Response(null, { status: 403 })],
    ['non-audio MIME', () => new Response('RIFF0000WAVE', { status: 206, headers: {
      'content-type': 'image/png', 'content-range': 'bytes 0-11/1024',
    } })],
    ['non-WAV bytes', () => wavPrefix('RIFF0000WEBP')],
  ] as const)('keeps the source when the indexed object is %s', async (_kind, response) => {
    const { client, media } = fixture({ workspaceRows: [indexedVoice], media: { [workspaceVoice]: response } })
    expect(await repair(client)).toBe(design)
    expect(media).toHaveBeenLastCalledWith(workspaceVoice, expect.objectContaining({
      headers: { Range: 'bytes=0-11' }, credentials: 'omit', redirect: 'error',
    }))
  })

  it('accepts the legacy structured 404 inside a Storage 400', async () => {
    const { client } = fixture({ workspaceRows: [indexedVoice], media: {
      [malformedVoice]: () => Response.json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, { status: 400 }),
      [workspaceVoice]: () => wavPrefix(),
    } })
    expect((await repair(client)).code).toContain(workspaceVoice)
  })

  it('skips all probe calls if the project owner has changed', async () => {
    const { client, media } = fixture({ owner: 'new-owner', workspaceRows: [indexedVoice] })
    expect(await repair(client)).toBe(design)
    expect(media).not.toHaveBeenCalled()
  })

  it.each([
    ['other owner', legacyCode.replace('/owner/project/', '/other/project/')],
    ['other project', legacyCode.replace('/owner/project/', '/owner/other/')],
    ['already a workspace URL', legacyCode.replace('/owner/project/', '/owner/workspace/project/')],
    ['external base', legacyCode.replace(origin, 'https://external.example.test')],
    ['signed URL', legacyCode.replace('narration.wav', 'narration.wav?token=fixture')],
    ['non-WAV', legacyCode.replace('narration.wav', 'narration.mp4')],
    ['dynamic default', legacyCode.replace("'media/narration.wav'", "incomingFile('media/narration.wav')")],
    ['unused default', legacyCode.replace('<Audio src={props.voUrl}/>', '<div>{props.voUrl}</div>')],
    ['ambiguous site', legacyCode.replace('<Audio src={props.voUrl}/>', '<Audio src={props.voUrl}/><Audio src={props.voUrl}/>')],
    ['src overridden by JSX spread', legacyCode.replace('<Audio src={props.voUrl}/>', '<Audio src={props.voUrl} {...incoming}/>')],
    ['shadowed Audio', `const Audio = () => null; ${legacyCode}`],
  ])('does not probe a %s', async (_kind, code) => {
    const { client, db, media } = fixture({ workspaceRows: [indexedVoice] })
    const input = { ...design, code }
    expect(await repair(client, input)).toBe(input)
    expect(db).not.toHaveBeenCalled()
    expect(media).not.toHaveBeenCalled()
  })

  it('preserves an explicitly supplied track', async () => {
    const { client, media } = fixture({ workspaceRows: [indexedVoice] })
    const input = { ...design, props: { voUrl: voiceUrl } }
    expect(await repair(client, input)).toBe(input)
    expect(media).not.toHaveBeenCalled()
  })

  it('keeps a live explicit workspace-shaped source after only probing the original', async () => {
    const { client, db, media } = fixture({ workspaceRows: [indexedVoice], media: { [malformedVoice]: () => wavPrefix() } })
    const input = { ...design, code: 'function Design(props) { return <Audio src={props["audioMaster"]}/>; }',
      props: { audioMaster: malformedVoice } }
    expect(await repair(client, input)).toBe(input)
    expect(db).toHaveBeenCalledTimes(1)
    expect(media.mock.calls.map(([url]) => url)).toEqual([malformedVoice])
  })

  it.each([
    ['not read by Audio', 'function Design(props) { return <div>{props.audioMaster}</div>; }', malformedVoice],
    ['read on child props', 'function Child(props) { return <Audio src={props.audioMaster}/>; }\n'
      + 'function Design(props) { return <Child audioMaster={props.other}/>; }', malformedVoice],
    ['read on shadowed props', 'function Design(props) { const child = props => <Audio src={props.audioMaster}/>; return child({}); }', malformedVoice],
    ['external URL', 'function Design(props) { return <Audio src={props.audioMaster}/>; }', malformedVoice.replace(origin, 'https://external.example.test')],
    ['ambiguous sites', 'function Design(props) { return <><Audio src={props.audioMaster}/><Audio src={props.audioMaster}/></>; }', malformedVoice],
  ])('does not probe an explicit prop %s', async (_kind, code, audioMaster) => {
    const { client, db, media } = fixture({ workspaceRows: [indexedVoice] })
    const input = { ...design, code, props: { audioMaster } }
    expect(await repair(client, input)).toBe(input)
    expect(db).not.toHaveBeenCalled()
    expect(media).not.toHaveBeenCalled()
  })
})
