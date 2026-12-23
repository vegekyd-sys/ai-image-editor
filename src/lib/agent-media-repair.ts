import type { SupabaseClient } from '@supabase/supabase-js';

export type MediaRepair = {
  kind: 'export' | 'video';
  operationId: string;
  taskId: string;
  startedAt: string;
  diagnostic?: string;
  snapshotId?: string;
  reconcile?: boolean;
  recoveredUrl?: string;
  fingerprint?: string;
};

// A failed provider POST is never authorization for a second paid task.
// Return only bounded, known diagnoses. Never copy arbitrary provider output.
const CONTENT_REJECTION = /moderation|policy|unsafe|content.?filter|safety|审核/i;
const UNCONFIRMED_VIDEO = /timeout|timed out|polling failed|unconfirmed/i;
export function videoFailureDiagnostic(raw: unknown): string {
  const error = typeof raw === 'string' ? raw : '';
  if (CONTENT_REJECTION.test(error)) return 'The provider rejected this content. Respect the safety decision. Suggest an allowed revision.';
  if (UNCONFIRMED_VIDEO.test(error)) return 'The provider result could not be confirmed. Reconcile the original task before considering another submission.';
  if (/resolution|aspect.?ratio|duration|dimension|format|codec|invalid.*(image|video|reference)/i.test(error)) return 'The provider rejected the input format, dimensions or duration. Inspect the original references and suggest a compatible input.';
  if (/quota|balance|payment|credit/i.test(error)) return 'The provider reported a billing or capacity problem. Do not ask the user to pay a second time.';
  return 'The video provider reported a terminal failure. Explain the failure and the safest next step without claiming an output or refund.';
}

export async function loadMediaRepair(admin: SupabaseClient, run: {
  id: string; user_id: string; project_id: string; input_version?: number;
  started_at?: string; metadata?: Record<string, unknown> | null;
}): Promise<MediaRepair | undefined> {
  const { data, error } = await admin.from('agent_media_wakes')
    .select('operation_id,kind,task_id,snapshot_id,fingerprint')
    .eq('operation_id', run.metadata?.mediaWakeId).eq('run_id', run.id)
    .eq('input_epoch', run.input_version ?? 0).eq('user_id', run.user_id).eq('project_id', run.project_id)
    .not('woken_at', 'is', null).maybeSingle();
  if (error) throw new Error('Unverified media recovery');
  if (!data || !run.started_at) return;
  const repair: MediaRepair = { kind: data.kind, operationId: data.operation_id, taskId: data.task_id, startedAt: run.started_at,
    snapshotId: data.snapshot_id ?? undefined, fingerprint: data.fingerprint ?? undefined };
  if (repair.kind === 'video') {
    const { data: snap, error: lookup } = await admin.from('snapshots').select('video_meta')
      .eq('id', data.snapshot_id).eq('project_id', run.project_id)
      .eq('video_meta->>taskId', data.task_id).eq('video_meta->>status', 'failed').maybeSingle();
    if (lookup) throw new Error('Video failure lookup unavailable');
    if (!snap || snap.video_meta?.videoUrl) return;
    repair.diagnostic = videoFailureDiagnostic(snap.video_meta?.error);
    repair.reconcile = UNCONFIRMED_VIDEO.test(snap.video_meta?.error || '') && !CONTENT_REJECTION.test(snap.video_meta?.error || '');
  }
  return repair;
}

export function mediaRepairInstruction(repair: MediaRepair) {
  const common = '[Automatic recovery of a failed background task] The previous reply acknowledged submission only. Continue the original request. Never repeat paid generation or substitute an earlier result.';
  if (repair.recoveredUrl) return common + ' The original provider task completed late. Its verified MP4 was saved on the same timeline item. Report the recovered result. Do not speculate about settlement. ' + repair.recoveredUrl;
  return repair.kind === 'export'
    ? common + ' Follow the latest verified export result below. If failed and repairable, first call read_file on its designPath to inspect the actual composition code and props. The failed export card is an output placeholder, never a source. A partial workspace listing does not mean the original visuals are missing.'
      + ' Treat Node inputs as temporary copies. Save repaired media to the workspace and use the returned URL. Never guess a URL or edit an input file in place.'
      + ' Apply a minimal run_code composition patch with code_path set to the verified designPath. Preserve all unrelated content. Call materialize_media on the autosaved path and verify its completed URL. Report a blocker if this cannot be done safely.'
    : common + ' Only diagnose the failed video. Do not resubmit, charge, refund, or infer settlement. Report only the verified status below in the user’s language. A failed output placeholder says nothing about input quality. Do not request screenshots, blame the materials or ask for a re-upload without verified input errors. ' + repair.diagnostic;
}

export async function hasNewerAgentTurn(admin: SupabaseClient, projectId: string, userId: string, repair: MediaRepair) {
  const { data, error } = await admin.rpc('agent_media_superseded', {
    p_project: projectId, p_user: userId, p_started: repair.startedAt,
  });
  if (error) throw new Error('Cannot verify current media instruction');
  return data !== false;
}

// Query-only adapters. Generic status routes can advance pipelines, create
// an enhancement or settle billing and are deliberately not used here.
async function readOriginalVideo(task: string, owner: string) {
  if (/^sd26-(?:f-)?task-unified-[\w-]+$/.test(task)) {
    return (await import('./evolink-seedance26')).readSeedance26Status(task, owner);
  }
  if (/^task-unified-[\w-]+$/.test(task)) return (await import('./evolink')).getEvolinkTask(task);
  if (/^fal-h3max-[\w-]+$/.test(task)) return (await import('./fal-h3-max-video')).getFalH3MaxVideoTask(task);
  if (/^cgt-[\w-]+$/.test(task)) return (await import('./seedance')).getSeedanceTask(task);
}

export async function recoverLateVideo(admin: SupabaseClient, input: {
  repair: MediaRepair; userId: string; projectId: string; runId: string; leaseToken: string; inputEpoch: number;
}) {
  const { repair, userId, projectId, runId, leaseToken, inputEpoch } = input;
  const { taskId, snapshotId } = repair;
  if (repair.kind !== 'video' || !repair.reconcile || !snapshotId) return;
  // Keep the original task as the only source of truth. The local timeout
  // is provisional and a finished queue can still contain an inference error.
  repair.diagnostic = 'Local polling ended without a verified result for the original task. No new generation was submitted.';
  const original = await readOriginalVideo(taskId, userId);
  if (!original) return;
  if (original.status === 'failed') {
    const code = 'errorCode' in original ? original.errorCode : undefined;
    if (code === 'generation_timeout' || UNCONFIRMED_VIDEO.test(original.error || '')) {
      repair.diagnostic = 'The provider confirmed the original generation failed due to timeout. No video was returned. A new generation requires a fresh request.';
    } else if (/downstream service unavailable/i.test(original.error || '')) {
      repair.diagnostic = 'The provider confirmed a downstream service failure. No video was produced. A new generation requires a fresh request.';
    } else {
      repair.diagnostic = videoFailureDiagnostic(original.error);
    }
    return;
  }
  if (original.status !== 'completed') {
    repair.diagnostic = 'The original job is still pending at the provider. No video was recovered. Check the original job before considering a new submission.';
    return;
  }
  repair.diagnostic = 'The provider completed the original job, but its video could not be verified and saved. Reconcile the existing output without generating again.';
  if (!original.videoUrl?.startsWith('https://')) return;
  const { downloadUpscaleMedia } = await import('./video-upscale-media');
  const { probeMP4Dimensions } = await import('./mp4-probe');
  const bytes = await downloadUpscaleMedia(original.videoUrl);
  const dimensions = probeMP4Dimensions(bytes);
  if (!dimensions || await hasNewerAgentTurn(admin, projectId, userId, repair)) return;
  const { data: snap } = await admin.from('snapshots').select('video_meta')
    .eq('id', snapshotId).eq('project_id', projectId)
    .eq('video_meta->>taskId', taskId).eq('video_meta->>status', 'failed').maybeSingle();
  if (!snap || snap.video_meta.videoUrl) return;
  const { uploadVideo } = await import('./supabase/storage');
  const key = 'recovery-' + repair.operationId;
  const url = await uploadVideo(admin, userId, projectId, key, bytes);
  if (!url) return;
  const { data: current } = await admin.from('agent_runs').select('id')
    .eq('id', runId).eq('user_id', userId).eq('status', 'running')
    .eq('input_version', inputEpoch).eq('lease_token', leaseToken).maybeSingle();
  if (!current || await hasNewerAgentTurn(admin, projectId, userId, repair)) return;
  // Keep the original settlement flags. Never withdraw a refund or touch a
  // replacement snapshot if the customer has already retried the task.
  const { data } = await admin.from('snapshots').update({ video_meta: {
    ...snap.video_meta, ...dimensions, status: 'completed', error: null,
    videoUrl: url, videoPath: `${userId}/${projectId}/videos/${key}.mp4`,
  } }).eq('id', snapshotId).eq('project_id', projectId)
    .eq('video_meta->>taskId', taskId).eq('video_meta->>status', 'failed').select('id').maybeSingle();
  return data ? url : undefined;
}
