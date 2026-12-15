import { NextRequest, NextResponse } from 'next/server'
import { after } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { recordLegacyAnimationResult } from '@/lib/video-snapshot-status'
import { queryVideoTask, videoProviderFor } from '@/lib/video-providers'

export const maxDuration = 300

/** Grok subscription jobs are billed to the project owner. */
async function grokSubscriptionOwner(taskId: string): Promise<string | undefined> {
  if (!taskId.startsWith('xai-sub-')) return undefined
  const { data } = await getSupabaseAdmin()
    .from('project_animations')
    .select('projects(user_id)')
    .eq('piapi_task_id', taskId)
    .maybeSingle()
  const projects = data?.projects as any
  return Array.isArray(projects) ? projects[0]?.user_id : projects?.user_id
}

async function savedAnimationUrl(taskId: string): Promise<string | undefined> {
  const { data } = await getSupabaseAdmin()
    .from('project_animations')
    .select('video_url')
    .eq('piapi_task_id', taskId)
    .maybeSingle()
  return data?.video_url || undefined
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ taskId: string }> }
) {
  try {
    const { taskId } = await params

    // Allow anonymous access for public projects; require auth otherwise
    const authResult = await authenticateRequest(req)
    let publicOwnerUserId: string | undefined
    if ('error' in authResult) {
      const adminCheck = getSupabaseAdmin()
      const { data: animCheck } = await adminCheck
        .from('project_animations')
        .select('project_id, projects(is_public, user_id)')
        .eq('piapi_task_id', taskId)
        .single()

      const proj = animCheck?.projects as any
      const isPublic = Array.isArray(proj) ? proj[0]?.is_public : proj?.is_public
      if (!isPublic) return authResult.error
      publicOwnerUserId = Array.isArray(proj) ? proj[0]?.user_id : proj?.user_id
    }

    const provider = videoProviderFor(taskId)
    const result = await queryVideoTask(taskId, {
      userId: provider.id === 'xai'
        ? await grokSubscriptionOwner(taskId)
        : 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId,
      storedVideoUrl: provider.id === 'google-omni' ? await savedAnimationUrl(taskId) : undefined,
    })
    if (provider.ownsSnapshot) return NextResponse.json(result)

    await recordLegacyAnimationResult({ admin: getSupabaseAdmin(), taskId, result, defer: (_kind, task) => after(task) })

    return NextResponse.json(result)
  } catch (err) {
    console.error('animate GET error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ taskId: string }> }
) {
  try {
    const authResult = await authenticateRequest(req)
    if ('error' in authResult) return authResult.error

    const { taskId } = await params
    const admin = getSupabaseAdmin()
    await admin
      .from('project_animations')
      .update({ status: 'abandoned' })
      .eq('piapi_task_id', taskId)

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('animate DELETE error:', err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
