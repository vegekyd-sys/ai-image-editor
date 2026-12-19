import { pollFalQueue } from './fal-h3-max-video'
import { getSupabaseAdmin } from './supabase/service'
export { orderedVideoReferences as falVideoReferences } from './ordered-video-references'
import type { GetVideoStatusResult } from './skills/get-video-status'

export const idPattern = /^[a-zA-Z0-9_-]{1,128}$/

export async function pollReservedVideo(taskId: string, owner: string | undefined, model: string, prefix: string, queue: string, label: string): Promise<GetVideoStatusResult> {
  const id = taskId.slice(prefix.length)
  if (!owner || !taskId.startsWith(prefix) || !idPattern.test(id)) throw new Error('Invalid ' + label + ' task.')
  const { data, error } = await getSupabaseAdmin().from('mcp_video_reservations')
    .select('id').eq('user_id', owner).eq('model_id', model).eq('task_id', taskId).single()
  if (error || !data) throw new Error(label + ' task unavailable for this account.')
  const result = await pollFalQueue(taskId, queue, id, label, async () => {})
  if (result.status === 'completed' && !result.videoUrl?.startsWith('https://')) throw new Error('Missing ' + label + ' video. Retry status.')
  await (await import('./billing/mcp-video')).settleMcpVideoStatus(owner, taskId, result.status)
  return { ...result, success: result.status !== 'failed', message: result.error || label + ' ' + result.status }
}
