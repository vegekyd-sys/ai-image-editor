import { createClient } from '@/lib/supabase/server'
import type { DbMessage, DbSnapshot } from '@/types'

export interface ProjectEntryData {
  project: { user_id: string; is_public: boolean; title: string | null; timeline_version: number | null }
  snapshots: DbSnapshot[]
  messages: DbMessage[]
  agentMediaEvents: { type: string; data: unknown; run_id: string; seq: number }[]
  musicRows: { suno_task_id: string; track_index: number; audio_url: string | null; duration: number | null; title: string | null; tags: string | null; status: string }[]
  animations: Record<string, unknown>[]
}

type ProjectReadResult = { status: number; error: { code?: string; message: string } | null }

export class ProjectEntryReadError extends Error {
  constructor(readonly resource: string, readonly status: number, readonly code: string | undefined, cause: unknown) {
    super(`Project read failed (${resource}, HTTP ${status})${code ? `: ${code}` : ''}`, { cause })
  }
}

async function readProjectResource<T extends ProjectReadResult>(resource: string, query: () => PromiseLike<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let result = await query()
  if (result.error && !signal.aborted && (
    result.status >= 500 || result.status === 408 || result.error.code === '57014' ||
    (result.status === 0 && /fetch|network|load failed/i.test(result.error.message))
  )) {
    console.warn('[project-load] retrying read', { resource, status: result.status, code: result.error.code })
    await new Promise(resolve => setTimeout(resolve, 300))
    signal.throwIfAborted()
    result = await query()
  }
  if (result.error) throw new ProjectEntryReadError(resource, result.status, result.error.code, result.error)
  return result
}

/** Read with the viewer's cookie-scoped client so public and private project RLS both apply. */
export async function readProjectEntry(projectId: string, signal: AbortSignal): Promise<ProjectEntryData | null> {
  const db = await createClient(signal)
  // Entry controls its own retry budget. Optional reads keep their original best-effort behavior.
  const [project, snapshots, messages, agentEvents, music] = await Promise.all([
    readProjectResource('projects', () => db.from('projects').select('title, timeline_version, user_id, is_public')
      .eq('id', projectId).abortSignal(signal).maybeSingle().retry(false), signal),
    readProjectResource('snapshots', () => db.from('snapshots').select('*')
      .eq('project_id', projectId).order('sort_order', { ascending: true }).abortSignal(signal).retry(false), signal),
    readProjectResource('messages', () => db.from('messages').select('*')
      .eq('project_id', projectId).order('created_at', { ascending: true }).abortSignal(signal).retry(false), signal),
    db.from('agent_events').select('type, data, seq, run_id').eq('project_id', projectId)
      .in('type', ['preview_frame_captured', 'source', 'tool_call', 'image']).order('created_at', { ascending: true }).abortSignal(signal).retry(false),
    db.from('project_music').select('suno_task_id, track_index, audio_url, duration, title, tags, status')
      .eq('project_id', projectId).order('created_at', { ascending: true }).abortSignal(signal).retry(false),
  ])

  if (!project.data) return null
  // Only query recovery metadata for cards already visible through viewer RLS.
  const failed = (snapshots.data ?? []).filter(row => row.video_meta?.status === 'failed')
  if (failed.length) {
    const { pendingMediaRepairs } = await import('@/lib/agent-media-poll')
    const { getSupabaseAdmin } = await import('@/lib/supabase/service')
    const pending = await pendingMediaRepairs(getSupabaseAdmin(), projectId, failed.map(row => row.id))
    for (const row of failed) {
      if (pending.has(row.id)) row.video_meta = { ...row.video_meta, status: 'processing', error: undefined }
    }
  }
  const animations = (project.data.timeline_version ?? 1) < 2
    ? await db.from('project_animations').select('id, video_url, prompt, snapshot_urls, status, piapi_task_id, created_at')
        .eq('project_id', projectId).in('status', ['completed', 'processing'])
        .order('created_at', { ascending: false }).abortSignal(signal).retry(false)
    : { data: [] }

  return {
    project: project.data,
    snapshots: snapshots.data ?? [],
    messages: messages.data ?? [],
    agentMediaEvents: agentEvents.data ?? [],
    musicRows: music.data ?? [],
    animations: animations.data ?? [],
  }
}
