import { getSupabaseAdmin } from './supabase/service'
import { toPublicStorageUrl } from './supabase/storage'
import type { VideoMeta } from '@/types'

export async function readAudioWorkspace(userId: string, projectId: string) {
  const db = getSupabaseAdmin()
  const project = await db
    .from('projects')
    .select('id,title,timeline_version')
    .eq('id', projectId)
    .eq('user_id', userId)
    .maybeSingle()
  if (project.error || !project.data) throw new Error('Project is not accessible.')
  const [music, video, legacy, jobs] = await Promise.all([
    db
      .from('project_music')
      .select('track_index,audio_url,title,tags,duration,suno_task_id')
      .eq('project_id', projectId)
      .eq('status', 'completed')
      .order('track_index', { ascending: false }),
    db
      .from('snapshots')
      .select('id,description,video_meta')
      .eq('project_id', projectId)
      .eq('type', 'video')
      .order('sort_order', { ascending: false }),
    project.data.timeline_version < 2
      ? db
          .from('project_animations')
          .select('id,video_url,prompt')
          .eq('project_id', projectId)
          .eq('status', 'completed')
      : { data: [], error: null },
    db
      .from('seed_audio_jobs')
      .select('request_id,request,status,result')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(60),
  ])
  for (const result of [music, video, legacy, jobs])
    if (result.error) throw new Error('Could not read project media.')
  return {
    title: project.data.title,
    audio: (music.data || [])
      .filter((m) => m.audio_url)
      .map((m) => ({
        id: String(m.track_index),
        url: toPublicStorageUrl(m.audio_url),
        title: m.title,
        group: m.suno_task_id,
        tags: m.tags || '',
        duration: m.duration || 0,
      })),
    videos: [
      ...(video.data || []).flatMap((v) => {
        const m = v.video_meta as VideoMeta | null
        if (!m?.videoUrl || m.status !== 'completed') return []
        return [
          {
            id: v.id,
            url: toPublicStorageUrl(m.videoUrl),
            title: v.description || m.prompt,
            duration: m.duration || 0,
            range: m.sourceRange,
          },
        ]
      }),
      ...(legacy.data || [])
        .filter((v) => v.video_url)
        .map((v) => ({ id: v.id, url: toPublicStorageUrl(v.video_url), title: v.prompt, duration: 0 })),
    ],
    jobs: jobs.data || [],
  }
}
