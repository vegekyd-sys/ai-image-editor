import { NextRequest, NextResponse } from 'next/server'
import { after } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import type { VideoMeta } from '@/types'
import { resolveVideoSnapshotStatus } from '@/lib/video-snapshot-status'
import { getRequestLocale } from '@/lib/server-locale'

export const maxDuration = 1800

type SnapshotProject = { user_id?: string; is_public?: boolean } | Array<{ user_id?: string; is_public?: boolean }>

function getProjectInfo(projects: SnapshotProject | null | undefined) {
  return Array.isArray(projects) ? projects[0] : projects
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ snapshotId: string }> }
) {
  try {
    const { snapshotId } = await params
    const locale = getRequestLocale(req)
    const admin = getSupabaseAdmin()
    const authResult = await authenticateRequest(req)
    const authUserId = 'auth' in authResult ? authResult.auth.userId : null
    const hasBearerAuth = req.headers.get('authorization')?.startsWith('Bearer ') ?? false

    // Load snapshot with video_meta
    const { data: snap } = await admin
      .from('snapshots')
      .select('id, project_id, video_meta, image_url, projects(user_id, is_public)')
      .eq('id', snapshotId)
      .maybeSingle()

    if (!snap?.video_meta) {
      return NextResponse.json({ error: 'Not a video snapshot' }, { status: 404 })
    }

    const project = getProjectInfo(snap.projects as SnapshotProject)
    const ownerUserId = project?.user_id
    const isPublic = project?.is_public === true
    if (!isPublic && (!authUserId || authUserId !== ownerUserId)) {
      return 'error' in authResult ? authResult.error : NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (hasBearerAuth && 'error' in authResult) return authResult.error
    if (!ownerUserId) return NextResponse.json({ error: 'Project owner not found' }, { status: 404 })

    const { body, httpStatus } = await resolveVideoSnapshotStatus({
      admin,
      snap,
      ownerUserId,
      locale,
      defer: (_kind, task) => after(task),
    })
    return NextResponse.json(body, httpStatus ? { status: httpStatus } : undefined)
  } catch (err) {
    console.error('video-snapshot GET error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ snapshotId: string }> }
) {
  try {
    const authResult = await authenticateRequest(req)
    if ('error' in authResult) return authResult.error
    const { userId } = authResult.auth
    const admin = getSupabaseAdmin()

    const { snapshotId } = await params

    const { data: snap } = await admin
      .from('snapshots')
      .select('video_meta, projects(user_id)')
      .eq('id', snapshotId)
      .maybeSingle()

    const project = getProjectInfo(snap?.projects as SnapshotProject)
    if (!snap) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (project?.user_id !== userId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (snap?.video_meta) {
      const videoMeta = snap.video_meta as VideoMeta
      const updatedMeta: VideoMeta = { ...videoMeta, status: 'abandoned' }
      await admin
        .from('snapshots')
        .update({ video_meta: updatedMeta })
        .eq('id', snapshotId)
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('video-snapshot DELETE error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
