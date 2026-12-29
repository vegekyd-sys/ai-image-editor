import { getSupabaseAdmin } from './supabase/service';
import type { StepResult, ToolSet } from 'ai';
import { after } from 'next/server';
import { setTimeout as delay } from 'node:timers/promises';
import { hasExplicitCompositionAudio } from './composition-audio-markers';
import type { AgentContext } from './agent-tools';
import { exportBlockedMessage, refreshMaterializeStatus } from './agent-materialize-status';
import {
  getRemotionExportJob, prepareRemotionExportJob, resolveRemotionExportDownloadUrl, runRemotionExportJob,
  shouldRunRemotionExportInline, type RemotionExportJob,
} from './remotion-export';
import { hasNewerAgentTurn } from './agent-media-repair';
import { VIDEO_PLACEHOLDER_IMAGE } from './editor/timeline-derivations';

// Two failures on one revision, at most four across all revisions of the
// same user instruction. A new input epoch has a separate operation ledger.
const MAX_EXPORT_FAILURES = 4;

type Receipt = {
  fingerprint: string;
  jobId: string;
  designPath?: string;
  publishSnapshotId?: string;
  studioRunPending: boolean;
  status: string;
  infrastructureBlocked?: boolean;
  requiresRevision?: boolean;
  asyncEpoch?: number;
};
type Result = Record<string, unknown>;
type Submission = {
  pinnedCode?: string;
  fingerprint: string;
  designPath?: string;
  publishSnapshotId?: string;
  studioRunId?: string;
  name?: string;
  enqueue: (operationId?: string) => Promise<RemotionExportJob>;
};

export interface AgentExportState {
  submitted?: WeakSet<object>;
  deadline?: number;
  streamWaitMs?: number;
  handoff?: boolean;
  repairing?: boolean;
  repairSnapshotId?: string;
  validateRepairAudio?: (code?: string) => string | undefined;
  blocked?: Result;
  requiresRevision?: Set<string>;
  failures: Map<string, number>;
  inFlight: Map<string, Promise<Result>>;
}

function state(ctx: AgentContext): AgentExportState {
  return ctx.exportState ??= { failures: new Map(), inFlight: new Map() };
}

function validateRepairAudio(code?: string) {
  try {
    if (code && hasExplicitCompositionAudio(code)) return;
  } catch {
    // An unparseable revision cannot prove it retained the original audio.
  }
  return 'Preserve the original Audio tracks and timing. Patch only the failed source in the verified composition. Do not regenerate audio or deliver a silent replacement.';
}

function countFailures(current: AgentExportState) {
  return [...current.failures.values()].reduce((sum, count) => sum + count, 0);
}

function rememberFailure(current: AgentExportState, fingerprint: string, infrastructure: boolean) {
  current.failures.set(fingerprint, (current.failures.get(fingerprint) || 0) + 1);
  if (infrastructure || countFailures(current) >= MAX_EXPORT_FAILURES) {
    current.blocked = {
      success: false, blocked: true,
      message: infrastructure ? exportBlockedMessage : `Reached the limit of ${MAX_EXPORT_FAILURES} failed exports across revisions. ${exportBlockedMessage}`,
      errorCode: infrastructure ? 'export_infrastructure' : 'export_repair_limit',
      error: infrastructure ? 'Export service configuration requires operator intervention.'
        : 'Export repair limit reached across revisions of this instruction.',
    };
  }
}

function workUnit(ctx: AgentContext) {
  return `materialize_media:${ctx.execution!.inputEpoch}`;
}

function defer(ctx: AgentContext, jobId?: string, ambiguous = false) {
  const current = state(ctx);
  current.repairing = true;
  if (ambiguous) {
    current.blocked = { success: false, status: 'unknown', blocked: true, errorCode: 'export_unverified',
      error: 'Could not verify the existing export submission.', message: exportBlockedMessage };
    return current.blocked;
  }
  if (ctx.execution) current.handoff = true;
  return { success: false, status: 'unknown', jobId,
    error: 'Export is not verified. Do not re-submit, regenerate assets, or claim delivery. Reconcile the existing operation.' };
}

async function stillCurrent(ctx: AgentContext) {
  if (ctx.abortSignal?.aborted) return false;
  if (!ctx.execution) return true;
  if (ctx.mediaRepair && await hasNewerAgentTurn(ctx.supabase!, ctx.projectId, ctx.userId!, ctx.mediaRepair)) return false;
  const { runId, leaseToken, inputEpoch } = ctx.execution;
  const { data, error } = await ctx.supabase!.from('agent_runs').select('status,input_version,lease_token')
    .eq('id', runId).eq('user_id', ctx.userId!).maybeSingle();
  return !error && data?.status === 'running' && Number(data.input_version || 0) === inputEpoch
    && (leaseToken === undefined || data.lease_token === leaseToken) && !ctx.abortSignal?.aborted;
}

// Complete the enqueue operation immediately. Its immutable job ID survives a lost
// model stream. Failed renders are receipts too: the RPC reclaims 'failed' rows.
async function saveReceipt(ctx: AgentContext, operationId: string | undefined, receipt: Receipt) {
  if (!operationId) return;
  const now = new Date().toISOString();
  const ledger = receipt.asyncEpoch === undefined ? ctx.supabase! : getSupabaseAdmin();
  const { data, error } = await ledger.from('agent_operations').update({
    status: 'completed', external_task_id: `remotion-export-${receipt.jobId}`,
    completed_at: now, updated_at: now, result: receipt,
  }).eq('id', operationId).eq('run_id', ctx.execution!.runId).eq('user_id', ctx.userId!).select('id').single();
  if (error || !data) throw new Error('Could not persist export receipt');
}

// Start now, not in the after() callback: the model is waiting for this job.
// The worker's atomic capacity claim arbitrates with cron and other consumers.
function startWorker(jobId: string) {
  if (!shouldRunRemotionExportInline()) return;
  const running = runRemotionExportJob(jobId).then(() => undefined, () => undefined);
  after(() => running);
}

async function observe(ctx: AgentContext, receipt: Receipt, operationId?: string, initial?: RemotionExportJob): Promise<Result> {
  const { jobId, fingerprint, publishSnapshotId } = receipt;
  const current = state(ctx);
  const streamDeadline = Date.now() + (current.streamWaitMs ?? 1_500_000);
  const remaining = () => Math.min(current.deadline ?? Infinity, streamDeadline) - Date.now();
  let failures = 0;
  let job = initial;
  let nextKick = 0;
  while (remaining() > 0 && !ctx.abortSignal?.aborted) {
    const verified = await stillCurrent(ctx);
    if (!verified) break;
    const result = await refreshMaterializeStatus(receipt, { userId: ctx.userId!, projectId: ctx.projectId }, async id => {
      job ??= await getRemotionExportJob(id) ?? undefined;
      if (!job || job.user_id !== ctx.userId || job.project_id !== ctx.projectId
        || job.id !== id || job.output_type !== 'video' || job.metadata?.fingerprint !== fingerprint) return null;
      return job.status === 'completed' ? { ...job, storage_url: await resolveRemotionExportDownloadUrl(job) } : job;
    }) as Result;
    if (ctx.abortSignal?.aborted) break;
    if (result.status === 'unknown' || !job) {
      if (++failures >= 3) return defer(ctx, jobId, !initial);
    } else if (result.queued) {
      if (!ctx.mediaRepair) {
        // Keep the chat fast path independent of render duration. The receipt
        // commits before after() starts work, even for a very fast failure.
        if (initial && publishSnapshotId) {
          (ctx.pendingVideoSnapshots ??= []).push({
            snapshotId: publishSnapshotId, taskId: `remotion-export-${jobId}`,
            videoMeta: {
              taskId: `remotion-export-pending-${jobId}`, status: 'processing', model: 'upload',
              videoUrl: '', providerUrl: '', videoPath: '', sourceUrls: [], sourceSnapshotIds: job.snapshot_id ? [job.snapshot_id] : [],
              duration: job.duration_seconds || null,
              prompt: typeof job.metadata?.name === 'string' ? job.metadata.name : 'Materialized Remotion composition',
              createdAt: job.created_at || new Date().toISOString(),
            },
          });
        }
        if (job.status === 'queued' && shouldRunRemotionExportInline()) {
          after(async () => {
            // Capacity and claim races are reconciled by the durable queue.
            await runRemotionExportJob(jobId).catch(() => undefined);
          });
        }
        return { ...result, taskId: `remotion-export-${jobId}`, renderProfile: 'source', reused: !initial };
      }
      failures = 0;
      if (job.status === 'queued' && Date.now() >= nextKick) {
        startWorker(jobId);
        nextKick = Date.now() + 15_000;
      }
    } else {
      if (job.status === 'failed' && ctx.mediaRepair?.kind === 'export' && ctx.mediaRepair.fingerprint
        && operationId === ctx.mediaRepair.operationId) {
        // This exact job passed owner, project, type and fingerprint checks above.
        // Re-establish the invariant from its immutable input, never a draft path
        // that another repair step may have overwritten.
        const original = job.metadata?.design as { code?: string } | undefined;
        if (typeof original?.code !== 'string') return defer(ctx, jobId, true);
        try {
          if (hasExplicitCompositionAudio(original.code)) current.validateRepairAudio = validateRepairAudio;
        } catch {
          return defer(ctx, jobId, true);
        }
        if (current.validateRepairAudio) {
          // The user's selected composition may predate the export. After a
          // handoff require an explicit saved path instead of undoing later edits.
          Object.assign(ctx, {
            __lastDesignPayload: receipt.status === 'failed' ? undefined : original,
            currentDesignPath: receipt.designPath,
          });
        }
      }
      const taskId = `remotion-export-${jobId}`;
      const infrastructureBlocked = result.errorCode === 'export_infrastructure';
      // A successful probe with no video stream is deterministic. Do not
      // spend another job if a workspace edit did not reach the saved design.
      const requiresRevision = job.status === 'failed' && /Video metadata unavailable: audio stream only/i.test(job.error || '');
      if (requiresRevision) (current.requiresRevision ??= new Set()).add(fingerprint);
      if (receipt.status !== job.status) {
        await saveReceipt(ctx, operationId, { ...receipt, status: job.status, studioRunPending: false, infrastructureBlocked, requiresRevision });
      }
      current.repairing = !result.success;
      if (job.status === 'failed') {
        if (receipt.status !== 'failed' || initial) rememberFailure(current, fingerprint, infrastructureBlocked);
        if (current.blocked) {
          return { ...result, ...current.blocked, error: result.error, taskId, reused: !initial };
        }
      }
      if (publishSnapshotId && result.success && typeof result.url === 'string' && (initial || receipt.status !== 'completed')) {
        (ctx.pendingVideoSnapshots ??= []).push({
          snapshotId: publishSnapshotId, taskId,
          videoMeta: {
            taskId, videoUrl: result.url, providerUrl: result.url, videoPath: job.workspace_path || '',
            prompt: typeof job.metadata?.name === 'string' ? job.metadata.name : 'Materialized Remotion composition',
            status: 'completed', model: 'upload', createdAt: job.completed_at || new Date().toISOString(),
            sourceSnapshotIds: job.snapshot_id ? [job.snapshot_id] : [], sourceUrls: [],
            duration: job.duration_seconds || null, width: job.width || undefined, height: job.height || undefined,
          },
        });
      }
      return { ...result, taskId, renderProfile: 'source', reused: !initial };
    }
    job = undefined;
    await delay(Math.min(2000, Math.max(0, remaining())), undefined, { signal: ctx.abortSignal }).catch(() => undefined);
  }
  return defer(ctx, jobId);
}

async function submit(ctx: AgentContext, input: Submission): Promise<Result> {
  const { fingerprint, publishSnapshotId, designPath } = input;
  const current = state(ctx);
  if (current.requiresRevision?.has(fingerprint)) {
    return { success: false, blocked: true, errorCode: 'unchanged_export_source',
      error: 'No new job was started. The saved composition still binds the same audio-only MP4. Verify the saved JSON, replace the source with the remuxed audio, then submit the changed revision. Do not regenerate media.' };
  }
  const attemptCount = current.failures.get(fingerprint) || 0;
  if (attemptCount >= 2) {
    return { success: false, blocked: true, error: 'MP4 export failed twice for this unchanged composition. Do not call materialize_media again on this revision. Repair the source first or report the blocker.' };
  }
  let operationId: string | undefined;
  if (ctx.execution) {
    const { runId, attemptId } = ctx.execution;
    const operationKey = [workUnit(ctx), fingerprint, publishSnapshotId ? 'publish' : 'file', attemptCount].join(':');
    const { data, error } = await ctx.supabase!.rpc('claim_agent_operation', {
      p_run_id: runId, p_attempt_id: attemptId, p_user_id: ctx.userId!,
      p_work_unit_key: workUnit(ctx), p_operation_key: operationKey, p_tool_name: 'materialize_media',
    });
    const claim = Array.isArray(data) ? data[0] : data;
    if (error || !claim?.operation_id) return defer(ctx);
    operationId = claim.operation_id;
    if (!claim.claimed) {
      const receipt = claim.operation_result as Receipt | null;
      if (!receipt?.jobId || receipt.fingerprint !== fingerprint) return defer(ctx);
      return observe(ctx, receipt, operationId);
    }
  }
  if (!await stillCurrent(ctx)) return defer(ctx);
  const job = await input.enqueue(operationId);
  const receipt = {
    jobId: job.id, fingerprint, designPath, publishSnapshotId, status: job.status,
    ...(!ctx.mediaRepair && ctx.execution && ['queued','rendering'].includes(job.status) ? { asyncEpoch: ctx.execution.inputEpoch } : {}),
    studioRunPending: Boolean(input.studioRunId) && job.status !== 'completed' && job.status !== 'failed',
  };
  await saveReceipt(ctx, operationId, receipt);
  if (publishSnapshotId && (job.status === 'queued' || job.status === 'rendering')) {
    // A concurrent worker may already have published. Never regress that row.
    const { data: sortData } = await ctx.supabase!.rpc('next_sort_order', { p_project_id: ctx.projectId });
    const { error } = await ctx.supabase!.from('snapshots').upsert({
      id: publishSnapshotId, project_id: ctx.projectId, image_url: VIDEO_PLACEHOLDER_IMAGE,
      tips: [], message_id: '', sort_order: sortData ?? 0, type: 'video',
      video_meta: {
        taskId: `remotion-export-pending-${job.id}`, status: 'processing', model: 'upload',
        videoUrl: '', providerUrl: '', videoPath: '', sourceUrls: [], sourceSnapshotIds: job.snapshot_id ? [job.snapshot_id] : [],
        prompt: input.name || 'Materialized Remotion composition', createdAt: new Date().toISOString(),
      },
      description: input.name || 'Materialized Remotion composition',
    }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) console.warn('[agent] Pending export snapshot insert failed', job.id);
  }
  const result = await observe(ctx, receipt, operationId, job);
  // Only the actual result object of a new, saved operation can close the
  // foreground turn. Replays, resumed receipts and model-authored JSON cannot.
  if (operationId && receipt.asyncEpoch !== undefined && receipt.asyncEpoch === ctx.execution?.inputEpoch
    && result.statusVerified && result.success && result.queued) {
    (current.submitted ??= new WeakSet()).add(result);
  }
  return result;
}

export function shouldAcknowledgeExport(ctx: AgentContext, step?: StepResult<ToolSet>): boolean {
  const submitted = ctx.exportState?.submitted;
  if (!submitted || !step || ctx.mediaRepair) return false;
  // An export receipt proves only that one job was queued. End tool use
  // only for an explicitly final, standalone submission. Other tools may
  // need follow-up even when they return ordinary text instead of errors.
  if (step.toolCalls.length !== 1 || step.toolResults.length !== 1) return false;
  const [call] = step.toolCalls;
  const [result] = step.toolResults;
  return call.toolName === 'materialize_media' && result.toolCallId === call.toolCallId
    && (call.input as { final_delivery?: unknown } | undefined)?.final_delivery === true
    && !!result.output && typeof result.output === 'object' && submitted.has(result.output);
}

export async function materializeAgentExport(ctx: AgentContext, input: Submission): Promise<Result> {
  const current = state(ctx);
  const { inFlight } = current;
  const key = input.fingerprint + (input.publishSnapshotId ? ':publish' : ':file');
  const active = inFlight.get(key);
  if (active) return active;
  if (current.blocked) return current.blocked;
  if (ctx.mediaRepair && inFlight.size) {
    return { success: false, blocked: true, error: 'A corrected revision is already being exported.' };
  }
  if (current.repairing && countFailures(current) + inFlight.size >= MAX_EXPORT_FAILURES) {
    return { success: false, blocked: true, error: 'Other exports are pending. Wait for their results before another repair.' };
  }
  const audioError = current.validateRepairAudio?.(input.pinnedCode);
  if (audioError) return { success: false, blocked: true, errorCode: 'export_repair_audio_removed', error: audioError };
  const task = submit(ctx, input).catch(() => {
    console.warn('[agent] Could not verify MP4 export operation', ctx.execution?.runId);
    return defer(ctx);
  }).finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}

/** Restore this instruction's receipts before invoking another model. Never
 * search for a project-level success or fall back to an older revision. */
export async function resumeAgentExport(ctx: AgentContext): Promise<Result | undefined> {
  if (!ctx.execution || ctx.execution.attemptNo <= 1 || !ctx.supabase || !ctx.userId) return;
  try {
    const { data, error } = await ctx.supabase.from('agent_operations').select('id,result,operation_key')
      .eq('run_id', ctx.execution.runId).eq('user_id', ctx.userId)
      .eq('work_unit_key', workUnit(ctx)).eq('tool_name', 'materialize_media')
      .order('started_at', { ascending: true });
    if (error) return defer(ctx);
    if (!data?.length) return ctx.mediaRepair ? defer(ctx, undefined, true) : undefined;
    if (ctx.mediaRepair) {
      const target = data.findIndex((row: {id: string}) => row.id === ctx.mediaRepair!.operationId);
      if (target < 0 || `remotion-export-${data[target].result?.jobId}` !== ctx.mediaRepair.taskId) {
        return defer(ctx, undefined, true);
      }
      // Earlier work cannot fulfill this repair. Keep its failure counts only.
      for (const row of data.slice(0, target)) {
        if (row.result?.status === 'failed') rememberFailure(state(ctx), row.result.fingerprint, Boolean(row.result.infrastructureBlocked));
      }
      const watched = data[target].result as Receipt;
      if (ctx.mediaRepair.fingerprint && (ctx.mediaRepair.fingerprint !== watched.fingerprint
        || ctx.mediaRepair.snapshotId !== watched.publishSnapshotId)) return defer(ctx, watched.jobId, true);
      // A GUI save can change a path without starting another Agent run.
      // Only compare before the first repair. A handoff may have written a
      // corrected draft already, so subsequent attempts use the job ledger.
      if (ctx.mediaRepair.fingerprint && watched.status !== 'failed' && watched.designPath) {
        const saved = await prepareRemotionExportJob({ userId: ctx.userId, projectId: ctx.projectId,
          designPath: watched.designPath, outputType: 'video', renderProfile: 'source' }, { pinDesign: true });
        if (saved.fingerprint !== watched.fingerprint) return defer(ctx, watched.jobId, true);
      }
      state(ctx).repairSnapshotId = watched.publishSnapshotId;
      data.splice(0, target);
    }
    const current = state(ctx);
    let latest: Result | undefined;
    for (const row of data) {
      let receipt = row.result as Receipt | null;
      if (!receipt?.jobId || !receipt.fingerprint) {
        // A crash between insertion and receipt persistence leaves a running
        // claim. Recover only its exact insert, never search by path or recency.
        const job = await getRemotionExportJob(row.id);
        const fingerprint = job?.metadata?.fingerprint;
        if (!job || job.id !== row.id || job.user_id !== ctx.userId || job.project_id !== ctx.projectId
          || job.output_type !== 'video' || typeof fingerprint !== 'string'
          || !row.operation_key.startsWith(workUnit(ctx) + ':' + fingerprint + ':')) {
          return defer(ctx, undefined, true);
        }
        receipt = {
          fingerprint, jobId: job.id, status: 'queued', designPath: job.design_path ?? undefined,
          ...(!ctx.mediaRepair ? { asyncEpoch: ctx.execution.inputEpoch } : {}),
          studioRunPending: Boolean(job.metadata?.studioRunId),
          publishSnapshotId: typeof job.metadata?.publishSnapshotId === 'string' ? job.metadata.publishSnapshotId : undefined,
        };
        await saveReceipt(ctx, row.id, receipt);
      }
      if (receipt.status === 'failed') {
        if (receipt.requiresRevision) (current.requiresRevision ??= new Set()).add(receipt.fingerprint);
        rememberFailure(current, receipt.fingerprint, Boolean(receipt.infrastructureBlocked));
      }
      if (row === data.at(-1) || receipt.status === 'queued' || receipt.status === 'rendering'
        || row.id === ctx.mediaRepair?.operationId) {
        latest = await observe(ctx, receipt, row.id);
        if (current.handoff || latest.errorCode === 'export_unverified') break;
      }
    }
    return latest;
  } catch {
    return defer(ctx);
  }
}
