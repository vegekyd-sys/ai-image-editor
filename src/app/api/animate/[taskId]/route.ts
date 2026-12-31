import { isEvolinkVideoSource } from '@/lib/evolink-video-source'
import { deferVideoOriginal, storedVideoStatus } from '@/lib/video-original-transfer.server'
import { downloadProviderVideo } from '@/lib/provider-video-download'
import { redberryTaskModel } from '@/lib/redberry-contract'
import { happyWanTaskProvider } from '@/lib/happywan-contract'
import { NextRequest, NextResponse } from 'next/server'
import { after } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { getKlingTask } from '@/lib/kling'
import { getKlingTask as getKlingTaskPiAPI } from '@/lib/piapi'
import { uploadVideo } from '@/lib/supabase/storage'

export const maxDuration = 300

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ taskId: string }> }
) {
  try {
    const { taskId } = await params

    // Allow anonymous access for public projects; require auth otherwise
    const authResult = await authenticateRequest(req)
    let publicOwnerUserId: string | undefined
    const evoTask = /^(task-unified-|sd26-|k45-evo-)/.test(taskId)
    const adminCheck = getSupabaseAdmin()
    const [linked, saved] = await Promise.all([
      'error' in authResult || evoTask ? adminCheck.from('project_animations')
        .select('id,project_id,status,video_url,projects(is_public,user_id)')
        .eq('piapi_task_id', taskId).maybeSingle() : null,
      evoTask && 'auth' in authResult ? storedVideoStatus(adminCheck, authResult.auth.userId, taskId) : undefined,
    ])
    if (linked?.error) throw linked.error
    const project = linked?.data?.projects
    const owner = Array.isArray(project) ? project[0] : project
    if ('error' in authResult && !owner?.is_public) return authResult.error
    if (linked?.data && (!owner?.user_id || (!owner.is_public && 'auth' in authResult && owner.user_id !== authResult.auth.userId)))
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    publicOwnerUserId = owner?.user_id
    if (evoTask && linked?.data?.status === 'completed' && linked.data.video_url) {
      const { id, project_id, video_url } = linked.data
      if (publicOwnerUserId) deferVideoOriginal(adminCheck, publicOwnerUserId, video_url, after, {
        target: 'animation', target_id: id, project_id, task_id: taskId,
      })
      return NextResponse.json({ taskId, status: 'completed', videoUrl: video_url })
    }
    if (!linked?.data && saved) return NextResponse.json(saved)

    // Poll task — route by taskId prefix or env var
    // task-unified-* = Evolink SeeDance, mr-wan30-* = MuleRouter Wan, cgt-* = SeeDance (Volcengine), mc-* = Motion Control, xai-* = Grok, google-omni-* = Gemini Omni, minimax-h3-* = MiniMax H3, else = Kling
    const isEvolink = taskId.startsWith('task-unified-')
    const isMuleRouter = taskId.startsWith('mr-wan30-')
    const isSeedance = taskId.startsWith('cgt-')
    const isMotionControl = taskId.startsWith('mc-')
    const isXai = taskId.startsWith('xai-')
    const isGoogleOmni = taskId.startsWith('google-omni-')
    const isMinimax = taskId.startsWith('minimax-h3-')
    const isFalH3Max = taskId.startsWith('fal-h3max-')
    const isSyncLipsync = taskId.startsWith('sync3-')
    const provider = process.env.ANIMATE_PROVIDER || 'kling'
    let result: { taskId: string; status: string; videoUrl?: string; error?: string }
    const realTaskId = isMotionControl ? taskId.slice(3) : taskId
    let grokOwnerUserId: string | undefined
    if (taskId.startsWith('xai-sub-')) {
      const admin = getSupabaseAdmin()
      const { data: ownerRow } = await admin
        .from('project_animations')
        .select('projects(user_id)')
        .eq('piapi_task_id', taskId)
        .maybeSingle()
      const projects = ownerRow?.projects as any
      grokOwnerUserId = Array.isArray(projects) ? projects[0]?.user_id : projects?.user_id
    }

    if (taskId.startsWith('video-retake-')) {
      const { advanceVideoRetake } = await import('@/lib/video-retake')
      result = { taskId, ...await advanceVideoRetake(taskId, 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId) }
      return NextResponse.json(result)
    } else if (taskId.startsWith('sd26-')) {
      const { pollSeedance26 } = await import('@/lib/evolink-seedance26')
      result = { taskId, ...await pollSeedance26(taskId, 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId) }
    } else if (taskId.startsWith('muse2-')) {
      const { pollMuse } = await import('@/lib/fal-muse')
      result = { taskId, ...await pollMuse(taskId, 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId) }
    } else if (taskId.startsWith('k45-')) {
      const { pollKling45 } = await import('@/lib/kling45')
      result = { taskId, ...await pollKling45(taskId, 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId) }
    } else if (taskId.startsWith('video-pipeline-')) {
      const { advanceVideoPipeline } = await import('@/lib/video-upscale-pipeline')
      result = { taskId, ...await advanceVideoPipeline(taskId, 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId) }
    } else if (isMuleRouter) {
      const { getMuleRouterVideoTask } = await import('@/lib/mulerouter-video')
      result = await getMuleRouterVideoTask(taskId)
    } else if (isEvolink) {
      const { getEvolinkTask } = await import('@/lib/evolink')
      const receipt = await getEvolinkTask(taskId)
      result = receipt
      const userId = publicOwnerUserId ?? ('auth' in authResult ? authResult.auth.userId : undefined)
      if (userId && receipt.model?.startsWith('magi-2.5-'))
        await (await import('@/lib/billing/mcp-video')).settleMcpVideoStatus(userId, taskId, receipt.status)
    } else if (isSeedance) {
      const { getSeedanceTask } = await import('@/lib/seedance')
      result = await getSeedanceTask(taskId)
    } else if (isMotionControl) {
      const { getKlingMotionControlTask } = await import('@/lib/kling')
      result = await getKlingMotionControlTask(realTaskId)
      result.taskId = taskId // preserve mc- prefix for frontend
    } else if (isXai) {
      const { getXaiVideoTask } = await import('@/lib/xai-video')
      result = await getXaiVideoTask(taskId, grokOwnerUserId)
    } else if (isGoogleOmni) {
      const admin = getSupabaseAdmin()
      const { data: anim } = await admin
        .from('project_animations')
        .select('video_url')
        .eq('piapi_task_id', taskId)
        .maybeSingle()
      const { getGoogleOmniVideoTask } = await import('@/lib/google-omni-video')
      result = await getGoogleOmniVideoTask(taskId, anim?.video_url || undefined)
    } else if (isMinimax) {
      const { getMinimaxVideoTask } = await import('@/lib/minimax-video')
      result = await getMinimaxVideoTask(taskId)
    } else if (redberryTaskModel(taskId)) {
      result = await (await import('@/lib/miorouter-redberry')).getRedberryTask(taskId)
      // CLI --wait polls this route directly, bypassing the MCP status hook.
      const owner = 'auth' in authResult ? authResult.auth.userId : publicOwnerUserId
      if (owner && (result.status === 'completed' || result.status === 'failed')) {
        await (await import('@/lib/billing/mcp-video')).settleMcpVideoStatus(owner, taskId, result.status)
      }
    } else if (happyWanTaskProvider(taskId)) {
      result = { taskId: taskId, ...await (await import('@/lib/modelstudio-happywan')).getHappyWanVideoTask(taskId) }
    } else if (isFalH3Max) {
      const { getFalH3MaxVideoTask } = await import('@/lib/fal-h3-max-video')
      result = await getFalH3MaxVideoTask(taskId)
    } else if (isSyncLipsync) {
      const { getSyncLipsyncTask } = await import('@/lib/sync-lipsync')
      result = await getSyncLipsyncTask(taskId)
    } else if (provider === 'piapi') {
      result = await getKlingTaskPiAPI(taskId)
    } else {
      result = await getKlingTask(taskId)
    }

    // If completed, update DB (use admin client to bypass RLS)
    if (result.status === 'completed' && result.videoUrl) {
      const admin = getSupabaseAdmin()

      const { data: anim, error: animError } = linked ?? await admin
        .from('project_animations')
        .select('id, project_id, projects(user_id)')
        .eq('piapi_task_id', taskId)
        .single()

      if (isEvolinkVideoSource(result.videoUrl)) {
        if (animError) throw animError
        const userId = publicOwnerUserId ?? ('auth' in authResult ? authResult.auth.userId : undefined)
        if (!userId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        if (anim) await admin.from('project_animations').update({ status: 'completed', video_url: result.videoUrl })
          .eq('id', anim.id).eq('piapi_task_id', taskId).eq('status', 'processing')
        deferVideoOriginal(admin, userId, result.videoUrl, after, anim ? {
          target: 'animation', target_id: anim.id, project_id: anim.project_id, task_id: taskId,
        } : taskId)
        return NextResponse.json(result)
      }

      await admin
        .from('project_animations')
        .update({ status: 'completed', video_url: result.videoUrl })
        .eq('piapi_task_id', taskId)

      // Persist video to Supabase Storage after response is sent

      const projects = anim?.projects as any
      const ownerUserId = Array.isArray(projects) ? projects[0]?.user_id : projects?.user_id
      if (anim?.project_id && ownerUserId) {
        const videoUrl = result.videoUrl
        const animId = anim.id
        const projectId = anim.project_id
        const ownerId = ownerUserId as string
        after(async () => {
          try {
            const buffer = videoUrl.startsWith('https://generativelanguage.googleapis.com/') || videoUrl.startsWith('data:')
              ? await (await import('@/lib/google-omni-video')).fetchGoogleOmniVideoBytes(videoUrl)
              : await downloadProviderVideo(videoUrl)
            const adminClient = getSupabaseAdmin()
            const permanentUrl = await uploadVideo(adminClient, ownerId, projectId, animId, buffer)
            if (permanentUrl) {
              await adminClient
                .from('project_animations')
                .update({ video_url: permanentUrl })
                .eq('id', animId)
              console.log(`Video ${animId} persisted to Storage`)
            }
          } catch (err) {
            console.error('Video persist error:', err)
          }
        })
      }
    } else if (result.status === 'failed') {
      const admin = getSupabaseAdmin()
      await admin
        .from('project_animations')
        .update({ status: 'failed' })
        .eq('piapi_task_id', taskId)
    }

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
