import type { SupabaseClient } from '@supabase/supabase-js';

/** A projection for timeline polling only. Do not turn a stored failure back
 * into processing, which would let the normal video poller refund it twice. */
export async function pendingMediaRepairs(admin: SupabaseClient, projectId: string, snapshotIds: string[]) {
  const pending = new Set<string>();
  try {
    const { data, error } = await admin.rpc('pending_agent_media_repairs', {
      p_project: projectId, p_snapshots: snapshotIds,
    });
    if (!error) for (const row of data ?? []) pending.add(row.snapshot_id);
  } catch {
    // An old database or unavailable status endpoint must not block the editor.
  }
  return pending;
}
