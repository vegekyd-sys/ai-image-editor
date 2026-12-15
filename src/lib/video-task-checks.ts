import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Several callers watch one task at once (App, CLI, Agent, cron). Each asks
 * here before querying the provider; only one per interval does, the others
 * answer from the snapshot. Without the table (migration not yet applied)
 * every caller queries, exactly as before.
 */

/** Minimum time between two provider queries for one task. */
export const VIDEO_TASK_CHECK_INTERVAL_MS = 3_000

let tableUnavailable = false

function isMissingTable(error: { code?: string; message?: string }): boolean {
  const message = error.message ?? ''
  return error.code === '42P01' || error.code === 'PGRST205'
    || (message.includes('video_task_checks') && /does not exist|schema cache/.test(message))
}

/** True when this caller should query the provider now. */
export async function claimVideoTaskCheck(admin: SupabaseClient, taskId: string, intervalMs = VIDEO_TASK_CHECK_INTERVAL_MS): Promise<boolean> {
  if (tableUnavailable) return true
  const now = new Date()
  try {
    const { data: advanced, error } = await admin.from('video_task_checks')
      .update({ checked_at: now.toISOString() })
      .eq('task_id', taskId)
      .lt('checked_at', new Date(now.getTime() - intervalMs).toISOString())
      .select('task_id')
      .maybeSingle()
    if (error) {
      if (isMissingTable(error)) tableUnavailable = true
      return true
    }
    if (advanced) return true
    // First check of this task, or another caller checked it moments ago.
    const { error: insertError } = await admin.from('video_task_checks').insert({ task_id: taskId, checked_at: now.toISOString() })
    if (!insertError) return true
    if (insertError.code === '23505') return false
    if (isMissingTable(insertError)) tableUnavailable = true
    return true
  } catch {
    // Never let the throttle stop a status check.
    return true
  }
}

/** Drop rows no caller will consult again. */
export async function pruneVideoTaskChecks(admin: SupabaseClient, olderThanMs = 24 * 60 * 60 * 1000): Promise<void> {
  if (tableUnavailable) return
  try {
    const { error } = await admin.from('video_task_checks').delete().lt('checked_at', new Date(Date.now() - olderThanMs).toISOString())
    if (error && isMissingTable(error)) tableUnavailable = true
  } catch {
    // Housekeeping only.
  }
}
