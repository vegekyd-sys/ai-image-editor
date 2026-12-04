import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { projectAudioIdPattern } from '@/lib/composition-audio'
import { readCompositionAudioSources } from '@/lib/composition-audio.server'

const headers = { 'Cache-Control': 'private, no-store' }

/** Project visibility and track visibility use the viewer's existing RLS. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await context.params
  const body = await request.json().catch(() => null)
  const ids = body?.ids
  if (!projectAudioIdPattern.test(projectId) || !Array.isArray(ids) || !ids.length || ids.length > 1000
    || ids.some(id => typeof id !== 'string' || !projectAudioIdPattern.test(id))) {
    return NextResponse.json({ error: 'invalid_audio_references' }, { status: 400, headers })
  }
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)])
    const supabase = await createClient(signal)
    const { data: project, error } = await supabase.from('projects').select('user_id')
      .eq('id', projectId).maybeSingle()
    if (error) throw error
    if (!project?.user_id) {
      return NextResponse.json({ error: 'project_not_found' }, { status: 404, headers })
    }
    const sources = await readCompositionAudioSources({ supabase, projectId, userId: project.user_id }, [...new Set<string>(ids)])
    return NextResponse.json({ sources }, { headers })
  } catch {
    return NextResponse.json({ error: 'audio_lookup_failed' }, { status: 503, headers })
  }
}
