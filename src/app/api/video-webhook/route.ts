import { after, NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { resolveVideoSnapshotStatus, type VideoSnapshotRow } from '@/lib/video-snapshot-status'
import { verifyVideoWebhook, webhookProviderTaskId } from '@/lib/video-webhook'

export const maxDuration = 300

/**
 * A provider says a task changed. Answer at once (EvoLink retries within
 * seconds), then advance the snapshot exactly as a status poll would.
 */
export async function POST(req: NextRequest) {
  const prefix = req.nextUrl.searchParams.get('prefix') ?? ''
  if (!verifyVideoWebhook(prefix, req.nextUrl.searchParams.get('sig') ?? '')) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  const providerTaskId = webhookProviderTaskId(await req.json().catch(() => null))
  if (!providerTaskId) return NextResponse.json({ error: 'No task id' }, { status: 400 })
  const taskId = `${prefix}${providerTaskId}`

  after(async () => {
    try {
      const admin = getSupabaseAdmin()
      const { data: snap } = await admin.from('snapshots')
        .select('id, project_id, image_url, video_meta, projects(user_id)')
        .eq('type', 'video')
        .eq('video_meta->>taskId', taskId)
        .limit(1)
        .maybeSingle()
      const projects = snap?.projects as { user_id?: string } | Array<{ user_id?: string }> | null | undefined
      const ownerUserId = Array.isArray(projects) ? projects[0]?.user_id : projects?.user_id
      // Tasks without a timeline card (MCP) settle through the stale-video sweep.
      if (!snap || !ownerUserId) return
      const work: Array<() => Promise<void>> = []
      await resolveVideoSnapshotStatus({
        admin, snap: snap as VideoSnapshotRow, ownerUserId, locale: 'en', waitBriefly: false, force: true,
        defer: (kind, task) => { if (kind !== 'remotion-drain') work.push(task) },
      })
      for (const task of work) await task()
    } catch (error) {
      console.error(`[video-webhook] ${taskId} failed:`, error)
    }
  })
  return NextResponse.json({ ok: true })
}
