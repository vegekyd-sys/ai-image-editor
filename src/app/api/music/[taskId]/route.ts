import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { getMusicStatus } from '@/lib/skills/get-music-status'

/** Re-read a music task; same lookup as makaron_get_music_status. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const auth = await authenticateRequest(req)
  if ('error' in auth) return auth.error
  const { taskId } = await params
  const result = await getMusicStatus({ taskId })
  const first = result.tracks[0]
  return NextResponse.json({
    ...result,
    ...(first?.audioUrl ? { audioUrl: first.audioUrl } : {}),
    ...(first?.streamAudioUrl ? { streamAudioUrl: first.streamAudioUrl } : {}),
  }, { status: result.success ? 200 : 502 })
}
