// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { after, NextRequest } from 'next/server'
import { POST } from '@/app/api/remotion/export/route'
import { createTools, type AgentContext } from '@/lib/agent-tools'
import { projectAudioRef } from '@/lib/composition-audio'
import { createRemotionExportJob, runRemotionExportJob, type RemotionExportJob } from '@/lib/remotion-export'
import { renderDesignVideoLambdaToUrl } from '@/lib/remotion-lambda-renderer'
import { renderedAudioSources } from '@/lib/remotion-workspace-audio'
import { pickRemotionServerComponentName } from '@/lib/remotion-server'
import { getSupabaseAdmin } from '@/lib/supabase/service'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'fixture-owner' } }) }))
vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: vi.fn(),
}))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/ffmpeg-runtime', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ffmpeg-runtime')>(), measureAudioLoudness: vi.fn(),
}))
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
const workspace = `${origin}/storage/v1/object/public/images/${userId}/workspace/${projectId}/`
const root = workspace + 'media/'
const missingAudio = workspace + 'audio/missing.mp3'
const nestedWav = root + 'audio/foo.wav'
const missing = root + 'missing.wav'
const readable = root + 'readable.wav'
const readableMp3 = root + 'readable.mp3'
const code = 'function Design(props) { return <AbsoluteFill><Audio src={props.audioSrc} /></AbsoluteFill>; }'
const design = { code, width: 320, height: 180, props: { audioSrc: missing } }
const mappedDesign = {
  ...design,
  code: `const FPS = 24;
  const LABEL = 'Audio preflight fixture';
  const CUTS = [{ start: 0.25, titleKey: 'title' }, { start: 0.5, titleKey: 'title' }];
  const MARKERS = [4, 12];
  const COLORS = ['#182638', 'white'];
  function Caption({ title }) { return <div>{title}</div>; }
  function Composition(props) {
    const cuts = CUTS.map(function (cut, index) {
      const title = props[cut.titleKey];
      const from = cut.start * FPS;
      return { title, from, index };
    });
    return <AbsoluteFill style={{ backgroundColor: COLORS[0], color: COLORS[1] }}>
      {cuts.map(cut => <Caption key={cut.index} title={cut.title} />)}
      {props.cues.map(function (cue) {
        const visual = cuts[cue.index % cuts.length];
        if (!visual) return null;
        return <div key={cue.index}>{LABEL} {visual.title} {MARKERS[0]}</div>;
      })}
      <Sequence from={4} durationInFrames={12}><div>Sequence</div></Sequence>
      <Audio src={props.mixAudio} volume={0.8} />
    </AbsoluteFill>;
  }`,
  props: {
    cuts: [{ start: 0.25, title: 'Synthetic cut' }], title: 'Synthetic cut',
    cues: [{ index: 0 }, { index: -1 }], mixAudio: missing,
  },
  animation: { fps: 24, durationInSeconds: 2 },
}
const call = { toolCallId: 'fixture-tool', messages: [], context: {} }

const trackId = '132ac14c-6eda-4fca-9e5e-4f1c9093ee12'

function fixture(response: () => Response | Promise<Response> = () =>
  Response.json({ statusCode: '404', code: 'NoSuchKey' }, { status: 400 }), tracks: { id: string; audio_url: string }[] = []) {
  const jobs: RemotionExportJob[] = []
  const publish = vi.fn()
  const db: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    switch (url.pathname) {
      case '/rest/v1/projects': return Response.json({ id: projectId, user_id: userId })
      case '/rest/v1/project_music': return Response.json(tracks.filter(track =>
        ['id', 'audio_url'].some(field => url.searchParams.get(field)?.includes(track[field as keyof typeof track]))))
      case '/rest/v1/rpc/claim_remotion_export_job_with_capacity': return Response.json([{ ...jobs[0], status: 'rendering' }])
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
        if (init?.method === 'PATCH') return Response.json(Object.assign(jobs[0], JSON.parse(String(init.body))))
        return Response.json(jobs.filter(job =>
          url.searchParams.get('metadata->>fingerprint') === `eq.${job.metadata?.fingerprint}`))
      }
      default: throw new Error(`Unexpected fixture request ${url.pathname}`)
    }
  }
  const media = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url === readable || url === readableMp3) return new Response(new Uint8Array([0x52]), { status: 206 })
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
  it('finds the direct mix audio after mapping a top-level array literal', () => {
    expect(renderedAudioSources(mappedDesign, pickRemotionServerComponentName)).toEqual(new Map([
      [missing, 'props.mixAudio'],
    ]))
  })

  it.each([
    ['callback assignment', 'props.cuts.map(cut => (props.mixAudio = cut.title))'],
    ['callback update through an alias', 'props.cuts.map((_cut, i, cuts) => cuts[i].start++)'],
    ['callback reference escape', 'props.cuts.map(cut => unknown(cut, props))'],
    ['opaque callback', 'props.cuts.map(toCut)'],
    ['unproven receiver', 'props.collection.map(cut => cut.start)'],
    ['shadowed Math', 'props.cuts.map((cut, Math) => Math.round(cut.start))'],
    ['shadowed Math in a local declaration', 'props.cuts.map(cut => { const Math = props.math; return Math.round(cut.start); })'],
    ['assignment in a computed key', 'CUTS.map(cut => props[(props.mixAudio = cut.titleKey)])'],
    ['unknown call in a computed key', 'CUTS.map(cut => props[selectKey(cut, props)])'],
    ['unknown call in a modulo key', 'CUTS.map((cut, i) => props[i % selectLength(props)])'],
    ['computed read on an unproven receiver', 'CUTS.map(cut => cut[cut.titleKey])'],
    ['computed call', 'CUTS.map(cut => props[cut.titleKey](props))'],
    ['side effect in an early-return test', 'CUTS.map(cut => { if (changeProps(props)) return cut; return null; })'],
    ['side effect before an early return', 'CUTS.map(cut => { if (cut.start) { props.mixAudio = cut.titleKey; return cut; } return null; })'],
    ['if with else', 'CUTS.map(cut => { if (cut.start) return cut; else return null; })'],
  ])('leaves %s to the existing renderer', async (_case, initializer) => {
    const { jobs, media } = fixture()
    await expect(createRemotionExportJob({
      userId, projectId, design: {
        ...mappedDesign,
        code: `const CUTS = [{ start: 0.25, titleKey: 'title' }];
        function Composition(props) {
          const cuts = ${initializer};
          return <AbsoluteFill><Audio src={props.mixAudio} /></AbsoluteFill>;
        }`,
      },
    })).resolves.toMatchObject({ status: 'queued' })
    expect(jobs).toHaveLength(1)
    expect(media).not.toHaveBeenCalled()
  })

  it.each([
    ['assignment in an eager sibling', '{props.mixAudio = "https://external.example.test/audio.wav"} <Audio src={props.mixAudio} />'],
    ['reference escape in an eager sibling', '{replaceAudio(props)} <Audio src={props.mixAudio} />'],
    ['source in an opaque branch', '{props.unknown && <Audio src={props.mixAudio} />}'],
    ['muted audio', '<Audio src={props.mixAudio} muted />'],
    ['zero volume', '<Audio src={props.mixAudio} volume={0} />'],
    ['out of range Sequence', '<Sequence from={96}><Audio src={props.mixAudio} /></Sequence>'],
    ['unresolved source', '<Audio src={cuts[0].title} />'],
    ['dynamic audio source', '{props.cues.map(cue => <div key={cue.index} />)} <Audio src={props[props.cues[0].index]} />'],
    ['reference escape in an early return', '{props.cues.map(cue => { if (cue.index) return changeProps(props); return null; })} <Audio src={props.mixAudio} />'],
  ])('keeps %s out of the preflight after a read-only map', async (_case, children) => {
    const { jobs, media } = fixture()
    await expect(createRemotionExportJob({
      userId, projectId, design: {
        ...mappedDesign,
        code: `function Composition(props) {
          const cuts = props.cuts.map(cut => ({ ...cut, from: Math.round(cut.start * 24) }));
          return <AbsoluteFill>${children}</AbsoluteFill>;
        }`,
      },
    })).resolves.toMatchObject({ status: 'queued' })
    expect(jobs).toHaveLength(1)
    expect(media).not.toHaveBeenCalled()
  })

  it.each([
    ['origin NoSuchKey', missing, () => Response.json({ statusCode: '404', code: 'NoSuchKey' }, { status: 400 })],
    ['CDN object not found', missing.replace(origin, 'https://cdn.makaron.app'), () =>
      Response.json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, { status: 400 })],
  ])('rejects mapped composition audio missing at %s, then accepts readable audio', async (_case, mixAudio, missingResponse) => {
    const { jobs, media } = fixture(missingResponse)
    const submit = (src: string) => POST(new NextRequest('http://localhost/api/remotion/export', {
      method: 'POST',
      body: JSON.stringify({ projectId, design: { ...mappedDesign, props: { ...mappedDesign.props, mixAudio: src } } }),
    }))

    const response = await submit(mixAudio)
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('props.mixAudio') })
    expect(media).toHaveBeenCalledExactlyOnceWith(mixAudio, expect.anything())
    expect(jobs).toHaveLength(0)
    expect(after).not.toHaveBeenCalled()

    const corrected = await submit(readableMp3)
    expect(corrected.ok).toBe(true)
    expect(jobs).toHaveLength(1)
    expect(jobs[0].metadata?.design).toMatchObject({ props: { mixAudio: readableMp3 } })
    expect(media).toHaveBeenLastCalledWith(readableMp3, expect.anything())
    expect(after).toHaveBeenCalledTimes(1)
  })

  describe('workspace audio directories', () => {
    function submit(mixAudio: string) {
      return POST(new NextRequest('http://localhost/api/remotion/export', {
        method: 'POST',
        body: JSON.stringify({
          projectId, publish: true,
          design: { ...mappedDesign, props: { ...mappedDesign.props, mixAudio } },
        }),
      }))
    }

    it.each([
      ['CDN 400 with Storage 404', missingAudio.replace(origin, 'https://cdn.makaron.app'), 400],
      ['origin Storage 404', missingAudio, 404],
      ['nested media/audio CDN 400 with Storage 404', nestedWav.replace(origin, 'https://cdn.makaron.app'), 400],
    ])('rejects confirmed missing audio at %s before publishing or enqueueing', async (_name, source, status) => {
      const { jobs, media, publish } = fixture(() => Response.json({ statusCode: '404', code: 'NoSuchKey' }, { status }))
      const response = await submit(source)

      expect.soft(response.status).toBe(422)
      expect.soft(jobs).toHaveLength(0)
      expect.soft(media).toHaveBeenCalledExactlyOnceWith(source, expect.objectContaining({
        headers: { Range: 'bytes=0-0' }, redirect: 'error',
      }))
      expect(await response.json()).toMatchObject({
        error: expect.stringMatching(/props\.mixAudio.*run_code.*persist it first.*Resubmit/),
      })
      expect(publish).not.toHaveBeenCalled()
      expect(after).not.toHaveBeenCalled()
    })

    it.each([
      ['readable file in audio', workspace + 'audio/readable.mp3', () => new Response(new Uint8Array([0x52]), { status: 206 })],
      ['readable file in media', readableMp3, () => new Response(new Uint8Array([0x52]), { status: 206 })],
      ['readable nested WAV', nestedWav, () => new Response(new Uint8Array([0x52]), { status: 206 })],
      ['readable file in nested audio', workspace + 'audio/voice/takes/readable.wav', () => new Response(new Uint8Array([0x52]), { status: 206 })],
      ['generic 404 in audio', missingAudio, () => new Response('edge not found', { status: 404 })],
      ['unknown 404 in nested media', nestedWav, () => new Response('edge not found', { status: 404 })],
      ['auth rejection in nested media', nestedWav, () =>
        Response.json({ code: 'AccessDenied', statusCode: '404', message: 'Object not found' }, { status: 404 })],
    ])('queues %s after probing exactly the requested URL', async (_name, source, storageResponse) => {
      const { jobs, media } = fixture(storageResponse)
      const response = await submit(source)

      expect(response.status).toBe(200)
      expect(media).toHaveBeenCalledExactlyOnceWith(source, expect.anything())
      expect(jobs).toHaveLength(1)
      expect(jobs[0].metadata?.design).toMatchObject({ props: { mixAudio: source } })
    })

    it.each([
      ['an adjacent project', nestedWav.replace(projectId, `${projectId}-other`)],
      ['another owner', missingAudio.replace(userId, 'other-owner')],
      ['a different workspace folder', workspace + 'exports/missing.mp3'],
      ['an empty path segment', root + 'audio//foo.wav'],
      ['literal parent traversal', root + 'audio/../foo.wav'],
      ['encoded parent traversal', root + 'audio/%2e%2e/foo.wav'],
      ['an encoded separator', root + 'audio%2ffoo.wav'],
      ['an encoded file name', workspace + 'audio/missing%20track.mp3'],
      ['a non-audio extension', workspace + 'audio/missing.mp4'],
      ['a query variant', missingAudio + '?v=1'],
      ['an external origin', nestedWav.replace(origin, 'https://external.example.test')],
    ])('leaves %s to the existing export path', async (_name, source) => {
      const { jobs, media } = fixture()
      expect((await submit(source)).status).toBe(200)
      expect(media).not.toHaveBeenCalled()
      expect(jobs).toHaveLength(1)
    })
  })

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

  it.each([
    ['literal from the chat music action', `function Design(){return <Audio src="${missing}" />}`, {}],
    ['nested destructured prop', 'function Design({soundtrack}){const src=soundtrack[0].src; return <Audio src={src}/>}', { soundtrack: [{ src: missing }] }],
    ['forwarded component prop', 'function Voice({src}){return <Html5Audio src={src}/>} function Design({audioSrc}){return <AbsoluteFill><Voice src={audioSrc}/></AbsoluteFill>}', { audioSrc: missing }],
    ['standard Remotion module', "import React from 'react'; import {AbsoluteFill, Audio} from 'remotion'; export default ({audioSrc}) => <AbsoluteFill><Audio src={audioSrc}/></AbsoluteFill>", { audioSrc: missing }],
    ['known enabled narration', 'function Design({audioSrc}){return <>{audioSrc && <Audio src={audioSrc}/>}</>}', { audioSrc: missing }],
    ['React factory', 'const h=React.createElement; function Design({audioSrc:src}){return h(Audio,{src, startFrom:2})}', { audioSrc: missing }],
  ])('rejects a confirmed missing %s through HTTP', async (_case, code, props) => {
    const { jobs, media } = fixture()
    const response = await POST(new NextRequest('http://localhost/api/remotion/export', {
      method: 'POST', body: JSON.stringify({ projectId, design: { ...design, code, props } }),
    }))
    expect(response.status).toBe(422)
    expect(media).toHaveBeenCalledExactlyOnceWith(missing, expect.anything())
    expect(jobs).toHaveLength(0)
  })

  it.each([
    "function Design(props){const track=Object.assign(props,{audioSrc:'https://example.test/good.wav'}); return <Audio src={props.audioSrc}/>}",
    'function Design(props){return <Audio src={props.audioSrc} muted/>}',
    'function Design(props){return <Audio src={props.audioSrc} volume={0}/>}',
    'function Design(props){ return false && <Audio src={props.audioSrc}/> }',
    'function Design(props){ const unused=<Audio src={props.audioSrc}/>; return <AbsoluteFill/> }',
    'function Design(props){ return <Sequence from={9000}><Audio src={props.audioSrc}/></Sequence> }',
    'function Ignore(){return null} function Design(props){return <Ignore><Audio src={props.audioSrc}/></Ignore>}',
    'function Audio(){return null} function Design(props){return <Audio src={props.audioSrc}/>}',
    'function Design(props){return props.enabled ? <Audio src={props.audioSrc}/> : null}',
  ])('keeps unreachable or unproven audio out of the preflight (%s)', async code => {
    const { media } = fixture()
    await expect(createRemotionExportJob({ userId, projectId, design: { ...design, code } })).resolves.toMatchObject({ status: 'queued' })
    expect(media).not.toHaveBeenCalled()
  })

  it.each([['media', missing], ['audio', missingAudio], ['media/audio', nestedWav]])('checks a saved stable ID resolved to workspace/%s', async (_folder, audioSrc) => {
    const { run, materialize, jobs, media } = fixture(undefined, [{ id: trackId, audio_url: audioSrc }])
    const saved = await run({
      runtime: 'composition', composition: { ...design, props: { audioSrc } },
    }, call) as { code_path: string }
    expect(JSON.parse(files.get(saved.code_path)!).props.audioSrc).toBe(projectAudioRef(trackId))
    expect(await materialize({ design_path: saved.code_path }, call)).toMatchObject({
      success: false, error: expect.stringMatching(/audioSrc.*run_code.*persist it first.*Resubmit/),
    })
    expect(media).toHaveBeenCalledExactlyOnceWith(audioSrc, expect.anything())
    expect(jobs).toHaveLength(0)
  })

  it('retains the checked video composition when the same draft path is edited after admission', async () => {
    const { run, materialize, jobs } = fixture()
    const saved = await run({ runtime: 'composition', composition: { ...design, props: { audioSrc: readable } } }, call) as { code_path: string }
    await materialize({ design_path: saved.code_path, publish: false }, call)
    await run({ runtime: 'composition', code_path: saved.code_path,
      code: `return { type: 'patch', props: { audioSrc: '${missing}' } };` }, call)
    expect(JSON.parse(files.get(saved.code_path)!).props.audioSrc).toEqual(missing)
    vi.mocked(renderDesignVideoLambdaToUrl).mockResolvedValue({
      url: 'https://fixture.test/render/video.mp4', bucketName: 'fixture-bucket', renderId: 'fixture-render',
    } as Awaited<ReturnType<typeof renderDesignVideoLambdaToUrl>>)
    const result = await runRemotionExportJob(jobs[0].id)
    expect(result.job).toMatchObject({ design_path: saved.code_path, status: 'completed' })
    expect(renderDesignVideoLambdaToUrl).toHaveBeenCalledWith(
      expect.objectContaining({ props: { audioSrc: readable } }), expect.anything())
  })

  it('checks a queued export before re-attaching to it', async () => {
    const { jobs, media } = fixture()
    media.mockImplementationOnce(async () => new Response(null, { status: 206 }))
    const input = { userId, projectId, design }
    await createRemotionExportJob(input)
    await expect(createRemotionExportJob(input)).rejects.toThrow('Workspace audio is missing')
    expect(jobs).toHaveLength(1)
    media.mockImplementationOnce(async () => new Response(null, { status: 206 }))
    await expect(createRemotionExportJob(input)).resolves.toMatchObject({ id: jobs[0].id })
    expect(jobs).toHaveLength(1)
  })

  it('deduplicates URLs and bounds concurrent Storage reads across a multi-track composition', async () => {
    let active = 0
    let peak = 0
    const { media } = fixture(async () => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
      return new Response(null, { status: 206 })
    })
    const props = Object.fromEntries(Array.from({length: 12}, (_, i) => ['track' + i, root + (i % 10) + '.wav']))
    const code = 'function Design(props){return <>' + Object.keys(props).map(key => '<Audio src={props.' + key + '}/>').join('') + '</>}'
    await createRemotionExportJob({ userId, projectId, design: { ...design, props, code } })
    expect(media).toHaveBeenCalledTimes(10)
    expect(peak).toBeLessThanOrEqual(4)
  })

  it('stops reading an oversized gateway error body', async () => {
    let chunks = 0
    const { jobs } = fixture(() => new Response(new ReadableStream({
      pull(controller) {
        if (++chunks > 50) controller.close()
        else controller.enqueue(new Uint8Array(4096))
      },
    }), { status: 404 }))
    await createRemotionExportJob({ userId, projectId, design })
    expect(jobs).toHaveLength(1)
    expect(chunks).toBeLessThan(10)
  })

  it('renders standalone Html5Audio again when a pre-fix completed MP4 was encoded muted', async () => {
    const { jobs } = fixture()
    vi.stubEnv('REMOTION_RENDERER', 'local')
    vi.stubEnv('REMOTION_EXPORT_PREPARE_MEDIA', 'false')
    const input = { userId, projectId, design: { ...design,
      code: 'function Design(props){return <Html5Audio src={props.audioSrc}/>}', props: { audioSrc: readable },
    } }
    // Produced by 04e0ca0b for these exact settings and design.
    jobs.push({ id: 'old-silent-job', user_id: userId, project_id: projectId, output_type: 'video',
      publish: false, status: 'completed', storage_url: root + 'silent.mp4',
      metadata: { fingerprint: 'ad1073d6da26ec7fab0a2b275ee1ab4e2a0b465b371eaa458ec7a490c546a37d' },
    })
    await expect(createRemotionExportJob(input)).resolves.toMatchObject({ status: 'queued' })
    expect(jobs).toHaveLength(2)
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
