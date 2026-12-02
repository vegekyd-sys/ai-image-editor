import { renderHook, act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const projectId = '11111111-1111-4111-8111-111111111111'
const entryUrl = `/api/projects/${projectId}/entry`

const state = vi.hoisted(() => ({
  rows: {} as Record<string, unknown>,
  failures: {} as Record<string, { status: number; error: { code: string; message: string } }[]>,
  reads: [] as string[],
  uploads: vi.fn(),
  cache: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  from: (table: string) => {
    const query: Record<string, unknown> = {}
    for (const name of ['select', 'eq', 'order', 'in', 'single', 'maybeSingle', 'abortSignal', 'retry']) query[name] = () => query
    query.then = (resolve: (value: unknown) => void) => {
      state.reads.push(table)
      return Promise.resolve(state.failures[table]?.shift() ?? { data: state.rows[table] ?? (table === 'projects' ? null : []), status: 200, error: null }).then(resolve)
    }
    return query
  },
}) }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({
  storage: { from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://storage.example/${path}` } }), upload: state.uploads }) },
}) }))
vi.mock('@/lib/supabase/storage', () => ({ uploadImage: vi.fn() }))
vi.mock('@/lib/imageCache', () => ({ cacheProjectData: state.cache, getCachedProjectData: vi.fn() }))
vi.mock('@/lib/editor/loaded-design-manifest', () => ({ normalizeLoadedDesignManifest: (design: unknown) => design }))
import { useProject } from '@/hooks/useProject'
import { GET as getEntry } from '@/app/api/projects/[id]/entry/route'

function requestEntry(init?: RequestInit) {
  return getEntry(new NextRequest(`https://makaron.example${entryUrl}`, { signal: init?.signal ?? undefined }), { params: Promise.resolve({ id: projectId }) })
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((_url: RequestInfo | URL, init?: RequestInit) => requestEntry(init)))
  state.reads = []; state.failures = {}; state.uploads.mockReset(); state.cache.mockReset()
  state.rows = {
    projects: { user_id: 'owner', is_public: true, title: 'Demo', timeline_version: 2 },
    snapshots: [{ id: 'snap', type: 'design', image_url: 'https://poster.example/image.jpg', design_path: 'project/code/snap.json', message_id: 'message', tips: [] }],
    messages: [{ id: 'message', role: 'assistant', content: 'Design', has_image: true, created_at: '2026-10-01', project_id: 'project' }],
    project_music: [{ status: 'completed', audio_url: 'https://audio.example/song.mp3' }],
  }
})

describe('project entry loading', () => {
  it('returns posters, history, access and music before slow designs, then hydrates linked history', async () => {
    let finish!: (value: Response) => void
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => input === entryUrl
      ? requestEntry(init)
      : new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetchMock)
    const hydrated = vi.fn()
    const { result } = renderHook(() => useProject(projectId, 'viewer'))
    let project!: Awaited<ReturnType<typeof result.current.loadProject>>
    await act(async () => { project = await result.current.loadProject(hydrated) })
    expect(project.ownerId).toBe('owner'); expect(project.isPublic).toBe(true)
    expect(project.musicRows).toHaveLength(1)
    expect(project.snapshots[0].image).toContain('poster.example')
    expect(project.snapshots[0].design).toBeUndefined(); expect(hydrated).not.toHaveBeenCalled()
    expect(state.reads).toEqual(['projects', 'snapshots', 'messages', 'agent_events', 'project_music'])
    expect(fetchMock.mock.calls[0][0]).toBe(entryUrl)
    expect(fetchMock.mock.calls[1][0]).toContain('/owner/workspace/')
    await act(async () => { finish(new Response(JSON.stringify({ code: 'return null', props: { title: 'Restored' } }), { status: 200 })); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(hydrated).toHaveBeenCalledOnce()
    expect(hydrated.mock.calls[0][0][0].design.props.title).toBe('Restored')
    expect(hydrated.mock.calls[0][1][0].design.props.title).toBe('Restored')
    expect(state.uploads).not.toHaveBeenCalled(); expect(state.cache).not.toHaveBeenCalled()
  })

  it('keeps an inaccessible project distinguishable from an empty public project', async () => {
    state.rows.projects = null
    const response = await requestEntry()
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ error: 'project_not_found' })
    const { result } = renderHook(() => useProject(projectId, ''))
    const project = await result.current.loadProject()
    expect(project.ownerId).toBeNull(); expect(project.isPublic).toBe(false)
    expect(project.messages).toEqual([])

    state.rows.projects = { user_id: 'owner', is_public: true, timeline_version: 2 }
    state.rows.snapshots = []; state.rows.messages = []
    const empty = await result.current.loadProject()
    expect(empty.ownerId).toBe('owner'); expect(empty.isPublic).toBe(true)
  })

  it('restores legacy animations while loading music in the initial read wave', async () => {
    state.rows.projects = { user_id: 'owner', is_public: true, timeline_version: 1 }
    state.rows.snapshots = []
    state.rows.project_animations = [{ id: 'anim', video_url: 'https://video.example/movie.mp4', status: 'completed' }]
    const { result } = renderHook(() => useProject(projectId, ''))
    const project = await result.current.loadProject()
    expect(project.animations[0].videoUrl).toContain('movie.mp4')
    expect(state.reads.indexOf('project_music')).toBeLessThan(state.reads.indexOf('project_animations'))
  })

  it('retries just the failed required read and restores the editor with its history', async () => {
    state.rows.snapshots = []
    state.failures.messages = [{ status: 503, error: { code: 'PGRST002', message: 'Service unavailable' } }]
    const { result } = renderHook(() => useProject(projectId, 'viewer'))
    const project = await result.current.loadProject()
    expect(project.messages[0].content).toBe('Design')
    expect(project.musicRows).toHaveLength(1)
    expect(state.reads).toEqual(['projects', 'snapshots', 'messages', 'agent_events', 'project_music', 'messages'])
  })

  it('keeps a persistent error attributable to its resource after one retry', async () => {
    const error = { status: 500, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
    state.failures.snapshots = [error, error]
    const { result } = renderHook(() => useProject(projectId, 'viewer'))
    await expect(result.current.loadProject()).rejects.toThrow('HTTP 503): snapshots')
    expect(state.reads.filter(table => table === 'snapshots')).toHaveLength(2)
  })

  it('does not retry a permission error', async () => {
    state.failures.projects = [{ status: 403, error: { code: '42501', message: 'Permission denied' } }]
    const { result } = renderHook(() => useProject(projectId, 'viewer'))
    await expect(result.current.loadProject()).rejects.toThrow('HTTP 503): projects')
    expect(state.reads.filter(table => table === 'projects')).toHaveLength(1)
  })
})
