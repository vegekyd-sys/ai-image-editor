import { tool } from 'ai';
import { z } from 'zod';
import type { AgentContext } from './agent-tools';
import { findSnapshotMediaIndex, type AgentSnapshotIndexRow } from './agent-media-index';
import { locateSnapshotMediaIndex } from './agent-async-video-status';
import { normalizeLocale } from './locales';
import type { VideoMeta } from '@/types';
import { isPermanentUrl } from './supabase/storage';
import type { DeferVideoWork, VideoSnapshotRow, VideoSnapshotStatusResult } from './video-snapshot-status';

export const VIDEO_STATUS_MAX_WAIT_SECONDS = 240;
export const VIDEO_STATUS_POLL_INTERVAL_MS = 10_000;

type SnapshotRow = AgentSnapshotIndexRow & { id: string; project_id?: string };

export interface VideoStatusDependencies {
  /** Advance one snapshot from its provider/job and save the outcome. */
  resolve: (snap: VideoSnapshotRow, defer: DeferVideoWork) => Promise<Pick<VideoSnapshotStatusResult, 'body' | 'httpStatus'>>;
  /** Fresh copy of one timeline snapshot. */
  readSnapshot: (snapshotId: string) => Promise<VideoSnapshotRow | null>;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
  /** True once the user has sent a new message to this run. */
  inputChanged?: () => Promise<boolean>;
}

const DESCRIPTION = 'Check a video that is rendering in the background on this project\'s timeline (from generate_animation, retake_video, upscale_video or an export). It never starts a new generation or retry; it only advances and saves the submitted task. '
  + 'Videos render asynchronously by default: after submitting, continue with other work or finish the turn, and do not call this only to watch progress. '
  + 'Call it when the current request needs the finished video before its next step (inspect, edit, combine, upscale or deliver it), or when the user asks whether a video is done. '
  + 'Set wait_seconds to keep checking on the server until the video finishes or the wait ends. Completed results give the current Media Index to use with later tools.';

function taskIdOf(row: AgentSnapshotIndexRow): string | undefined {
  const taskId = row.video_meta?.taskId;
  return typeof taskId === 'string' ? taskId : undefined;
}

const REMOTION_PENDING = 'remotion-export-pending-';

/** Task IDs that are rewritten after submission keep matching their snapshot. */
function taskIdsOf(row: AgentSnapshotIndexRow): string[] {
  const ids = [taskIdOf(row), row.video_meta?.submittedTaskId].filter((id): id is string => typeof id === 'string');
  return ids.flatMap(id => id.startsWith(REMOTION_PENDING) ? [id, `remotion-export-${id.slice(REMOTION_PENDING.length)}`] : [id]);
}

/** Match a task ID to its timeline snapshot. Retake jobs reuse the snapshot ID. */
export function findVideoSnapshot(rows: SnapshotRow[], input: { media_index?: number; task_id?: string }):
  { row?: SnapshotRow; error?: string } {
  if (input.media_index !== undefined) {
    const row = rows[input.media_index - 1];
    if (!row) return { error: `Invalid index ${input.media_index}. Available: 1-${rows.length}.` };
    if (row.type !== 'video' || !row.video_meta) return { error: `Media ${input.media_index} is not a video.` };
    if (input.task_id && !taskIdsOf(row).includes(normalizeTaskId(input.task_id))) {
      return { error: `Media ${input.media_index} belongs to task ${taskIdOf(row) ?? 'unknown'}, not ${input.task_id}. Pass only one of them.` };
    }
    return { row };
  }
  const taskId = normalizeTaskId(input.task_id!);
  const retakeSnapshotId = taskId.startsWith('video-retake-') ? taskId.slice('video-retake-'.length) : undefined;
  const row = rows.find(candidate => candidate.type === 'video'
    && (taskIdsOf(candidate).includes(taskId) || (retakeSnapshotId !== undefined && candidate.id === retakeSnapshotId)));
  return row ? { row } : { error: `No video on this project's timeline has task ${taskId}.` };
}

function normalizeTaskId(taskId: string): string {
  return taskId.startsWith(REMOTION_PENDING) ? `remotion-export-${taskId.slice(REMOTION_PENDING.length)}` : taskId;
}

function elapsedSeconds(meta: VideoMeta | undefined, now: number): number | undefined {
  const created = meta?.createdAt ? Date.parse(meta.createdAt) : NaN;
  return Number.isFinite(created) ? Math.max(0, Math.round((now - created) / 1000)) : undefined;
}

type CheckedVideo = { body: Record<string, unknown>; snapshotId: string; waitedSeconds: number; meta?: VideoMeta };

/**
 * Poll one timeline video, optionally waiting server-side. Storage persistence
 * is awaited so a reported completion is already the timeline's saved copy.
 * Poster repair runs once in the background; export queue draining is left to
 * the App poll and cron, which own that worker.
 */
export async function checkVideoStatus(
  row: SnapshotRow,
  waitSeconds: number,
  deps: VideoStatusDependencies,
  signal?: AbortSignal,
): Promise<CheckedVideo> {
  const started = deps.now();
  const deadline = started + waitSeconds * 1000;
  const waited = () => Math.round((deps.now() - started) / 1000);
  let snap: VideoSnapshotRow = { id: row.id, project_id: row.project_id ?? '', video_meta: row.video_meta, image_url: row.image_url };
  let posterStarted = false;
  for (;;) {
    const meta = snap.video_meta as VideoMeta | undefined;
    if (meta?.status === 'abandoned') return { body: { status: 'abandoned' }, snapshotId: snap.id, waitedSeconds: waited(), meta };
    const blocking: Promise<void>[] = [];
    const defer: DeferVideoWork = (kind, task) => {
      if (kind === 'remotion-drain' || (kind === 'poster' && posterStarted)) return;
      if (kind === 'poster') posterStarted = true;
      const work = task().catch(error => console.warn(`[get_video_status] ${kind} failed for ${snap.id}:`, error));
      if (kind === 'persist') blocking.push(work);
    };
    let body: Record<string, unknown>;
    try {
      body = (await deps.resolve(snap, defer)).body;
    } catch (error) {
      // A transient provider or claim error is not a video failure: keep waiting.
      body = { status: 'processing', queryFailed: true, error: error instanceof Error ? error.message : String(error) };
    }
    await Promise.all(blocking);
    const status = body.status;
    if (status === 'completed') {
      // Report the saved timeline copy, not the provider's temporary URL. If
      // another caller is still copying it, give that copy a little time.
      let saved = await deps.readSnapshot(snap.id).catch(() => null);
      const copyDeadline = Math.min(deadline, deps.now() + SAVED_COPY_WAIT_MS);
      while (saved && isProviderCopy((saved.video_meta as VideoMeta | undefined)?.videoUrl) && deps.now() < copyDeadline && !signal?.aborted) {
        await deps.sleep(Math.min(2_000, copyDeadline - deps.now()), signal);
        saved = await deps.readSnapshot(snap.id).catch(() => saved);
      }
      return { body, snapshotId: snap.id, waitedSeconds: waited(), meta: (saved?.video_meta as VideoMeta | undefined) ?? meta };
    }
    // A lookup error without a status (for example a missing task ID) ends the wait.
    if (status === 'failed' || (body.error && !status)) return { body, snapshotId: snap.id, waitedSeconds: waited(), meta };
    const remaining = deadline - deps.now();
    if (remaining <= 0 || signal?.aborted) return { body, snapshotId: snap.id, waitedSeconds: waited(), meta };
    if (await deps.inputChanged?.().catch(() => false)) {
      return { body: { ...body, interrupted: true }, snapshotId: snap.id, waitedSeconds: waited(), meta };
    }
    const hint = typeof body.nextPollAfterMs === 'number' ? body.nextPollAfterMs : VIDEO_STATUS_POLL_INTERVAL_MS;
    await deps.sleep(Math.min(Math.max(hint, 500), VIDEO_STATUS_POLL_INTERVAL_MS, remaining), signal);
    if (signal?.aborted) return { body, snapshotId: snap.id, waitedSeconds: waited(), meta };
    const fresh = await deps.readSnapshot(snap.id).catch(() => snap);
    if (!fresh) return { body: { status: 'missing' }, snapshotId: snap.id, waitedSeconds: waited(), meta };
    snap = fresh;
  }
}

/** URLs the Agent can pass to later tools; inline or keyed provider URLs are not. */
const SAVED_COPY_WAIT_MS = 30_000;

/** A provider URL that the storage copy is about to replace. */
function isProviderCopy(url: unknown): boolean {
  return typeof url === 'string' && /^https?:\/\//.test(url) && !isPermanentUrl(url);
}

function agentUsableVideoUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return undefined;
  return url.startsWith('https://generativelanguage.googleapis.com/') ? undefined : url;
}

export function formatVideoStatus(input: {
  body: Record<string, unknown>;
  snapshotId: string;
  waitedSeconds: number;
  meta?: VideoMeta;
  mediaIndex?: number;
  now: number;
}): Record<string, unknown> {
  const { body, snapshotId, waitedSeconds, meta, mediaIndex } = input;
  const status = typeof body.status === 'string' ? body.status : undefined;
  const taskId = typeof body.taskId === 'string' ? body.taskId : meta?.taskId;
  const base = {
    taskId,
    snapshotId,
    ...(mediaIndex ? { mediaIndex } : {}),
    elapsedSeconds: elapsedSeconds(meta, input.now),
    waitedSeconds,
    ...(typeof body.stage === 'string' ? { stage: body.stage } : {}),
  };
  if (status === 'completed') {
    const ref = mediaIndex ? `<<<media_${mediaIndex}>>> (Media Index ${mediaIndex})` : 'on the timeline';
    const videoUrl = agentUsableVideoUrl(meta?.videoUrl) ?? agentUsableVideoUrl(body.videoUrl);
    return { success: true, status, ...base, ...(videoUrl ? { videoUrl } : {}),
      message: `The video is ready: ${ref}. Use this Media Index for the next step.` };
  }
  if (status === 'failed') {
    return { success: true, status, ...base, error: body.error,
      ...(Array.isArray(body.completionActions) ? { completionActions: body.completionActions } : {}),
      message: `The video failed: ${String(body.error ?? 'unknown error')}. Tell the user and offer the next steps; do not resubmit unless they ask.` };
  }
  if (status === 'missing') {
    return { success: false, status, ...base, message: 'This video was removed from the timeline. Do not wait for it.' };
  }
  if (status === 'abandoned') {
    return { success: true, status, ...base, message: 'The user discarded this video. Do not wait for it.' };
  }
  if (body.error && (!status || status === 'error')) {
    return { success: false, status: 'unknown', ...base, message: `Could not check the video: ${String(body.error)}` };
  }
  const note = body.interrupted
    ? 'Stopped waiting because the user sent a new message; respond to it first. '
    : body.queryFailed ? `The last status check could not reach the provider (${String(body.error ?? 'unknown error')}); the video may still be rendering. ` : '';
  return { success: true, status: 'processing', ...base,
    ...(body.queryFailed ? { queryFailed: true } : {}),
    message: `${note}Still rendering${base.elapsedSeconds !== undefined ? ` (${base.elapsedSeconds}s since submission)` : ''}. It keeps rendering in the background and appears on the timeline when done. `
      + 'If the next step still needs it, call get_video_status again with wait_seconds; otherwise tell the user it is still rendering. Do not submit another generation.' };
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function createGetVideoStatusTool({ ctx, locale }: { ctx: AgentContext; locale?: string }) {
  return tool({
    description: DESCRIPTION,
    inputSchema: z.object({
      media_index: z.number().int().positive().optional().describe('Media Index of the rendering video. Provide this or task_id.'),
      task_id: z.string().min(1).optional().describe('taskId returned when the video was submitted. Provide this or media_index.'),
      wait_seconds: z.number().int().min(0).max(VIDEO_STATUS_MAX_WAIT_SECONDS).default(0)
        .describe(`0 checks once. Up to ${VIDEO_STATUS_MAX_WAIT_SECONDS} keeps checking until the video finishes. Wait only when this request needs the finished video.`),
    }),
    execute: async ({ media_index, task_id, wait_seconds }, { abortSignal }) => {
      if (media_index === undefined && !task_id) return { success: false, message: 'Provide media_index or task_id.' };
      if (!ctx.supabase || !ctx.projectId || !ctx.userId) return { success: false, message: 'An authenticated project is required.' };
      const { data, error } = await ctx.supabase.from('snapshots')
        .select('id, project_id, image_url, sort_order, type, video_meta')
        .eq('project_id', ctx.projectId)
        .order('sort_order');
      if (error) return { success: false, message: `Could not read the timeline: ${error.message}` };
      const rows = (data ?? []) as SnapshotRow[];
      const found = findVideoSnapshot(rows, { media_index, task_id });
      if (!found.row) return { success: false, message: found.error };

      const { getSupabaseAdmin } = await import('./supabase/service');
      const { resolveVideoSnapshotStatus } = await import('./video-snapshot-status');
      const admin = getSupabaseAdmin();
      const { data: project } = await admin.from('projects').select('user_id').eq('id', ctx.projectId).maybeSingle();
      if (project?.user_id !== ctx.userId) return { success: false, message: 'Only the project owner can check its videos.' };
      const ownerUserId = ctx.userId;
      const resolvedLocale = normalizeLocale(locale);
      const signal = abortSignal ?? ctx.abortSignal;

      const checked = await checkVideoStatus(found.row, wait_seconds, {
        resolve: (snap, defer) => resolveVideoSnapshotStatus({ admin, snap, ownerUserId, locale: resolvedLocale, defer }),
        readSnapshot: async snapshotId => {
          const { data: fresh } = await admin.from('snapshots')
            .select('id, project_id, image_url, video_meta')
            .eq('id', snapshotId).eq('project_id', ctx.projectId).maybeSingle();
          return fresh as VideoSnapshotRow | null;
        },
        sleep: abortableSleep,
        now: Date.now,
        inputChanged: ctx.execution ? async () => {
          const { data: run } = await admin.from('agent_runs').select('input_version').eq('id', ctx.execution!.runId).maybeSingle();
          return (run?.input_version ?? 0) > ctx.execution!.inputEpoch;
        } : undefined,
      }, signal);

      // Completion may have moved the video into permanent storage; re-read the
      // timeline so the run's Media Index points at the saved copy.
      const mediaIndex = checked.body.status === 'completed'
        ? await locateSnapshotMediaIndex(ctx, checked.snapshotId).catch(() => undefined)
        : findSnapshotMediaIndex(rows, checked.snapshotId);
      return formatVideoStatus({ ...checked, mediaIndex, now: Date.now() });
    },
  });
}
