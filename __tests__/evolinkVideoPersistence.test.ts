// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { findFfmpeg } from '@/lib/ffmpeg-runtime'
import { isEvolinkVideoSource } from '@/lib/evolink-video-source'
import { storeEvolinkVideo } from '@/lib/evolink-video-storage.server'
import { resolveVideoUrlsInCode } from '@/lib/video-url-resolver'
import { prepareRemotionExportMedia, type ExportMediaManifest } from '@/lib/remotion-export-media'
import { deferVideoOriginal, deliverEvolinkSnapshot, reconcileVideoOriginals, queueVideoOriginal, storedVideoForTask, watchStandaloneTask } from '@/lib/video-original-transfer.server'
const poll = vi.hoisted(() => vi.fn())
vi.mock('@/lib/evolink', () => ({ getEvolinkTask: poll }))
vi.mock('@/lib/video-poster-repair', () => ({ ensureVideoPosterForSnapshot: async () => {} }))
import type { DesignPayload, VideoMeta } from '@/types'

const source = 'https://files.evolink.ai/abc/videos/2026/12/29/clip.mp4'
const cdn = 'https://cdn.makaron.app/storage/v1/object/public/images/user/project/videos/first.mp4'
let bytes: Buffer
beforeAll(async () => {
  bytes = execFileSync(await findFfmpeg(), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=96x64:duration=0.4',
    '-f', 'lavfi', '-i', 'sine=duration=0.4', '-c:v', 'libx264', '-c:a', 'aac',
    '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

// Use the installed Supabase client with a local transport. No service credentials or outbound requests.
function storage() {
  const objects = new Map<string, Buffer>()
  const writes: unknown[] = []
  let task = 'task-unified-test'
  let receipt: Record<string, unknown> | undefined
  let old: string | undefined
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/rest/v1/mcp_video_reservations') return Response.json([])
    if (url.pathname === '/rest/v1/project_animations') {
      if (init?.method === 'GET') return Response.json([{ status: 'processing' }])
      return Response.json([])
    }
    if (url.pathname.startsWith('/rest/v1/video_original_transfers')) {
      if (url.searchParams.has('target_id') && init?.method === 'GET') return Response.json(receipt ? [receipt] : [])
      if (url.searchParams.has('task_id')) {
        return Response.json(receipt?.stored_url && url.searchParams.get('user_id') === 'eq.' + receipt.user_id
          && url.searchParams.get('task_id') === 'eq.' + receipt.task_id ? [receipt] : [])
      }
      if (init?.method === 'POST') {
        if (receipt) return Response.json([])
        receipt = { ...JSON.parse(String(init.body)), id: 'receipt', attempts: 0 }
      }
      if (init?.method === 'PATCH') {
        if (url.searchParams.has('attempts') && url.searchParams.get('attempts') !== 'eq.' + receipt?.attempts) return Response.json([])
        Object.assign(receipt!, JSON.parse(String(init.body)))
      }
      return Response.json(receipt && !receipt.stored_at ? [receipt] : [])
    }
    if (url.pathname.endsWith('/rpc/bind_video_original')) {
      const body = JSON.parse(String(init?.body))
      expect(url.search).toBe('')
      expect(body.p_user).toBe('user')
      writes.push({ task: 'eq.' + body.p_task, status: 'eq.completed', row: { video_meta: {
        providerUrl: body.p_source, videoUrl: body.p_url, width: body.p_width, height: body.p_height,
      } } })
      return Response.json(body.p_task === task)
    }
    if (url.pathname.startsWith('/rest/v1/snapshots')) {
      if (init?.method === 'GET') {
        if (url.searchParams.get('projects.user_id') === 'eq.other') return Response.json([])
        if (url.searchParams.has('projects.user_id')) expect(url.searchParams.get('projects.user_id')).toBe('eq.user')
        if (url.searchParams.has('video_meta->>providerUrl')) {
          expect(url.searchParams.get('order')).toBe('created_at.asc,id.asc')
          expect(url.searchParams.get('video_meta->>providerUrl')).toBe('eq.' + source)
          return Response.json(old ? [{ video_meta: { videoUrl: old } }] : [])
        }
        return Response.json([{ video_meta: { taskId: task, status: 'completed', videoUrl: source } }])
      }
      writes.push({ task: url.searchParams.get('video_meta->>taskId'), status: url.searchParams.get('video_meta->>status'),
        row: JSON.parse(String(init?.body)) })
      return Response.json(url.searchParams.get('video_meta->>taskId') === 'eq.' + task ? [{ id: 'snap' }] : [])
    }
    if (init?.method === 'HEAD') return new Response(null, { status: objects.has(url.pathname) ? 200 : 404 })
    if (init?.method !== 'POST' || !(init.body instanceof FormData)) throw new Error('Unexpected storage request')
    expect(new Headers(init.headers).get('x-upsert')).toBe('false')
    const file = init.body.get('') as Blob
    expect(file.type).toBe('video/mp4')
    objects.set(url.pathname, Buffer.from(await file.arrayBuffer()))
    return Response.json({ Key: url.pathname })
  }
  const admin = createClient('https://cdn.makaron.app', 'offline', { global: { fetch: transport } })
  return { admin, objects, writes, makeStale: () => { task = 'new-task' }, getReceipt: () => receipt,
    setOld: (url: string) => { old = url; objects.set(new URL(url).pathname.replace('/public/', '/'), bytes) } }
}

describe('EvoLink original delivery', () => {
  it('keeps identical bytes across concurrent polls, render-cache eviction, changed FPS and expired origins', async () => {
    const { admin, objects } = storage()
    const origin = vi.fn(async () => new Response(new Uint8Array(bytes)))
    vi.stubGlobal('fetch', origin)
    vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', 'local')
    vi.stubEnv('REMOTION_EXPORT_PREPARE_MEDIA', 'true')
    const storeOriginal = (url: string) => storeEvolinkVideo(admin, 'user', url)
    const [url, second] = await Promise.all([storeOriginal(source), storeOriginal(source)])
    expect(url).toBe(second)
    expect(url).toContain('/images/user/originals/videos/evolink-')
    expect([...objects.values()]).toEqual([bytes])
    origin.mockImplementation(async () => new Response(null, { status: 404 }))
    const input = { code: '', props: { clips: [{ src: source, trim: 9 }, { src: source }] }, animation: { fps: 24 } } as unknown as DesignPayload
    const prepare = vi.fn(async () => ({ prepared: false } as ExportMediaManifest))
    const opts = { userId: 'user', storeOriginal,
      store: { read: async () => null, uploadUrl: vi.fn(), commit: vi.fn(), renderUrl: vi.fn() },
      createRunner: async () => ({ prepare, upload: vi.fn(), stop: async () => {} }) }
    for (const fps of [24, 60]) {
      const out = await prepareRemotionExportMedia({ ...input, animation: { ...input.animation!, fps } }, opts)
      expect(prepare).toHaveBeenCalledWith(url, fps, false)
      expect(out.design.props).toEqual({ clips: [{ src: url, trim: 9 }, { src: url }] })
      expect(out.originals).toEqual([{ url: source, path: url }])
    }
    expect(JSON.stringify(input)).toContain(source)
    expect(origin).toHaveBeenCalledTimes(1)
    await expect(storeEvolinkVideo(admin, 'other', source)).rejects.toThrow('404')
    await expect(prepareRemotionExportMedia(input, { ...opts, storeOriginal: async () => { throw new Error('404') } })).rejects.toThrow('404')
    const old = await prepareRemotionExportMedia(input, { ...opts, storeOriginal: async () => { throw new Error('404') },
      store: { ...opts.store, read: async () => ({ prepared: true } as ExportMediaManifest), renderUrl: async () => 'legacy' } })
    expect(old.originals).toBeUndefined()
    expect(JSON.stringify(old.design.props)).toContain('legacy')
  })

  it('returns provider playback before any video I/O, then cron recovers a lost after callback once', async () => {
    const { admin, writes, getReceipt } = storage()
    const origin = vi.fn(async () => new Response(new Uint8Array(bytes)))
    vi.stubGlobal('fetch', origin)
    const previous = { status: 'processing', taskId: 'task-unified-test' } as VideoMeta
    const defer = vi.fn()
    await deliverEvolinkSnapshot(admin, 'user', 'project', 'snap', previous, source, defer)
    expect(defer).toHaveBeenCalledTimes(1)
    expect(origin).not.toHaveBeenCalled()
    expect(getReceipt()).toBeUndefined()
    // Simulate the cron sweep recovering the durable card when after() never ran.
    await queueVideoOriginal(admin, 'user', source, vi.fn(), {
      target: 'snapshot', target_id: 'snap', project_id: 'project', task_id: previous.taskId,
    })
    expect(writes[0]).toMatchObject({ task: 'eq.task-unified-test', status: 'eq.processing',
      row: { video_meta: { videoUrl: source, status: 'completed' } } })
    expect(await reconcileVideoOriginals(admin)).toBe(1)
    expect(writes[1]).toMatchObject({ task: 'eq.task-unified-test', status: 'eq.completed',
      row: { video_meta: { providerUrl: source, videoUrl: expect.stringContaining('/videos/evolink-'), width: 96, height: 64 } } })
    expect(getReceipt()?.stored_at).toBeTruthy()
    expect(await reconcileVideoOriginals(admin)).toBe(0)
    expect(writes).toHaveLength(2)
  })

  it('retries a failed transfer without replacing a newer task', async () => {
    const { admin, writes, makeStale, getReceipt } = storage()
    const defer = vi.fn()
    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
    await deliverEvolinkSnapshot(admin, 'user', 'project', 'snap', { taskId: 'task-unified-test' } as VideoMeta, source, defer)
    await defer.mock.calls[0][0]()
    expect(getReceipt()?.stored_at).toBeFalsy()
    expect(getReceipt()?.attempts).toBe(1)
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)))
    makeStale()
    expect(await reconcileVideoOriginals(admin)).toBe(1)
    expect(writes).toHaveLength(1)
  })

  it('uses a verified same-owner copy across projects and ignores missing or unrelated objects', async () => {
    const { admin, setOld, objects } = storage()
    const origin = vi.fn(async () => new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', origin)
    setOld(cdn)
    expect(await storeEvolinkVideo(admin, 'user', source)).toBe(cdn)
    expect(origin).not.toHaveBeenCalled()
    objects.clear()
    await expect(storeEvolinkVideo(admin, 'user', source)).rejects.toThrow('404')
    setOld(cdn.replace('/user/', '/other/'))
    await expect(storeEvolinkVideo(admin, 'user', source)).rejects.toThrow('404')
  })

  it('never returns a stale provider result when another task replaced the card', async () => {
    const { admin, makeStale } = storage()
    makeStale()
    const meta = { taskId: 'task-unified-test' } as VideoMeta
    expect(await deliverEvolinkSnapshot(admin, 'user', 'project', 'snap', meta, source, vi.fn())).toBeNull()
  })

  it('recovers a CLI or MCP task by owner and task ID without a project or a second provider fetch', async () => {
    const { admin } = storage()
    const origin = vi.fn(async () => new Response(new Uint8Array(bytes)))
    vi.stubGlobal('fetch', origin)
    const defer = vi.fn()
    const task = 'task-unified-standalone'
    await queueVideoOriginal(admin, 'user', source, defer, task)
    expect(origin).not.toHaveBeenCalled()
    await defer.mock.calls[0][0]()
    expect(await storedVideoForTask(admin, 'user', task)).toContain('/user/originals/videos/')
    expect(await storedVideoForTask(admin, 'other', task)).toBeUndefined()
    expect(await storedVideoForTask(admin, 'user', task + '-other')).toBeUndefined()
    expect(origin).toHaveBeenCalledTimes(1)
  })

  it('does not create permanent copies for an unowned poll and performs no synchronous storage work', async () => {
    const { admin, getReceipt } = storage()
    const defer = vi.fn()
    const db = vi.spyOn(admin, 'from')
    deferVideoOriginal(admin, 'other', source, defer, 'task-unified-unknown')
    expect(db).not.toHaveBeenCalled()
    await defer.mock.calls[0][0]()
    expect(getReceipt()).toBeUndefined()
  })

  it('rebinds a stale snapshot after late metadata without downloading again', async () => {
    const { admin, writes } = storage()
    const origin = vi.fn(async () => new Response(new Uint8Array(bytes)))
    vi.stubGlobal('fetch', origin)
    const defer = vi.fn()
    const target = { target: 'snapshot' as const, target_id: 'snap', project_id: 'project', task_id: 'task-unified-test' }
    for (let i = 0; i < 2; i++) {
      deferVideoOriginal(admin, 'user', source, defer, target)
      await defer.mock.calls[i][0]()
    }
    expect(writes).toHaveLength(2)
    expect(origin.mock.calls.filter(args => String((args as unknown[])[0]) === source)).toHaveLength(1)
  })

  it('keeps an unfinished animation retryable when no row was bound', async () => {
    const { admin, getReceipt } = storage()
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)))
    const defer = vi.fn()
    deferVideoOriginal(admin, 'user', source, defer, {
      target: 'animation', target_id: 'anim', project_id: 'project', task_id: 'task-unified-test',
    })
    await defer.mock.calls[0][0]()
    expect(getReceipt()?.attempts).toBe(1)
    expect(getReceipt()?.stored_at).toBeUndefined()
  })

  it('retains an unpolled standalone submission using only its original provider task', async () => {
    const { admin, getReceipt } = storage()
    const task = 'task-unified-closed'
    poll.mockResolvedValue({ status: 'completed', videoUrl: source })
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)))
    await watchStandaloneTask(admin, 'user', task)
    expect(getReceipt()?.source_url).toBeNull()
    expect(await reconcileVideoOriginals(admin)).toBe(1)
    expect(poll).toHaveBeenCalledExactlyOnceWith(task)
    expect(await storedVideoForTask(admin, 'user', task)).toContain('/user/originals/videos/')
  })

  it('recovers a closed Kling client with the original unwrapped task and no settlement', async () => {
    const { admin } = storage()
    poll.mockClear().mockResolvedValue({ status: 'completed', videoUrl: source })
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)))
    await watchStandaloneTask(admin, 'user', 'k45-evo-task-unified-draft')
    expect(await reconcileVideoOriginals(admin)).toBe(1)
    expect(poll).toHaveBeenCalledExactlyOnceWith('task-unified-draft', 'kling-v4.5-preview-')
  })

  it('rejects redirects, partial files, malformed input, signed links and lookalike domains', async () => {
    const { admin, objects } = storage()
    for (const bad of [source + '?token=secret', source + '#fragment', source.replace('.ai/', '.ai.example/'), source.replace('https:', 'http:')]) {
      expect(isEvolinkVideoSource(bad)).toBe(false)
      await expect(storeEvolinkVideo(admin, 'user', bad)).rejects.toThrow('Unsupported')
    }
    for (const status of [302, 206, 200]) {
      vi.stubGlobal('fetch', async () => new Response('invalid mp4', { status }))
      await expect(storeEvolinkVideo(admin, 'user', source)).rejects.toThrow()
    }
    expect(objects.size).toBe(0)
  })

  it('resolves exact references in nested props and code without substituting unrelated exports by position', async () => {
    const { admin } = storage()
    const signed = source + '?token=test'
    const other = source.replace('clip', 'missing')
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: async () => ({ data: [
      { video_meta: { videoUrl: cdn + 'wrong' } },
      { video_meta: { videoUrl: cdn, providerUrl: source } },
      { video_meta: { taskId: 'remotion-export-1', videoUrl: cdn, providerUrl: other } },
    ] }) }
    vi.spyOn(admin, 'from').mockReturnValue(query as never)
    const props = { nested: [{ src: source }, { src: other }] }
    const resolved = await resolveVideoUrlsInCode(JSON.stringify([source, signed]), 'project', admin, props)
    expect(resolved.props).toEqual({ nested: [{ src: cdn }, { src: other }] })
    expect(resolved.code).toBe(JSON.stringify([cdn, signed]))
    expect(props.nested[0].src).toBe(source)
    expect((await resolveVideoUrlsInCode(JSON.stringify(other), 'project', admin)).changed).toBe(false)
  })
})
