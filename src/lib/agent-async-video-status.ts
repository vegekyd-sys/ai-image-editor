import type { GetVideoStatusResult } from './skills/get-video-status';
import { findSnapshotMediaIndex, rebuildAgentSnapshotUrls, type AgentSnapshotIndexRow } from './agent-media-index';

// Retake root tasks publish their timeline snapshot while their status is
// read, so a replayed submission can report the live state instead of the
// "processing" receipt stored when the task was first submitted.
const LIVE_TASK_PREFIX = 'video-retake-';

export function hasLiveVideoStatus(result: Record<string, unknown>): boolean {
  const taskId = result.taskId;
  return typeof taskId === 'string'
    && taskId.startsWith(LIVE_TASK_PREFIX)
    && result.status !== 'completed'
    && result.status !== 'failed';
}

/** A refreshed result that later replays may return as-is. */
export function isSettledVideoStatus(result: Record<string, unknown>): boolean {
  return (result.status === 'completed' || result.status === 'failed')
    && !result.queryFailed
    && !result.statusRefreshFailed;
}

export async function refreshAsyncVideoStatus(
  cached: Record<string, unknown>,
  lookup: (taskId: string) => Promise<GetVideoStatusResult>,
): Promise<Record<string, unknown>> {
  if (!hasLiveVideoStatus(cached)) return cached;
  const taskId = cached.taskId as string;
  let live: GetVideoStatusResult;
  try {
    live = await lookup(taskId);
  } catch (error) {
    return {
      ...cached,
      statusRefreshFailed: true,
      message: `Could not read the live status of ${taskId}: ${error instanceof Error ? error.message : String(error)}. Do not submit another generation.`,
    };
  }
  return {
    ...cached,
    success: live.success,
    status: live.status,
    videoUrl: live.videoUrl ?? null,
    error: live.error ?? null,
    ...(live.stage ? { stage: live.stage } : {}),
    ...(live.queryFailed ? { queryFailed: true } : {}),
    message: live.status === 'processing' || live.status === 'pending'
      ? `${live.message} Live status checked; still ${live.stage || live.status}. Do not submit another generation.`
      : live.message,
    statusCheckedAt: new Date().toISOString(),
  };
}

/**
 * Point a completed Retake at its current Media Index. The index is looked up
 * on every return and never stored: timeline edits can move the snapshot.
 */
export async function withCurrentMediaIndex(
  result: Record<string, unknown>,
  locate: (snapshotId: string) => Promise<number | undefined>,
): Promise<Record<string, unknown>> {
  const taskId = result.taskId;
  if (typeof taskId !== 'string' || !taskId.startsWith(LIVE_TASK_PREFIX)
    || result.status !== 'completed' || typeof result.snapshotId !== 'string') return result;
  const mediaIndex = await locate(result.snapshotId).catch(() => undefined);
  return {
    ...result,
    ...(mediaIndex ? { mediaIndex } : {}),
    message: `${result.message ?? 'Retake completed.'} ${mediaIndex
      ? `The finished video is <<<media_${mediaIndex}>>> (Media Index ${mediaIndex}).`
      : 'The finished video is on the timeline.'}`,
  };
}

interface SnapshotReader {
  supabase?: { from: (table: string) => any } | null;
  projectId?: string | null;
  snapshotImages: string[];
}

/** Re-read the timeline, sync the run's Media Index and locate one snapshot. */
export async function locateSnapshotMediaIndex(ctx: SnapshotReader, snapshotId: string): Promise<number | undefined> {
  if (!ctx.supabase || !ctx.projectId) return undefined;
  const { data, error } = await ctx.supabase
    .from('snapshots')
    .select('id, image_url, sort_order, type, video_meta')
    .eq('project_id', ctx.projectId)
    .order('sort_order');
  if (error || !data?.length) return undefined;
  const rows = data as AgentSnapshotIndexRow[];
  ctx.snapshotImages.splice(0, ctx.snapshotImages.length, ...rebuildAgentSnapshotUrls(rows, ctx.snapshotImages));
  return findSnapshotMediaIndex(rows, snapshotId);
}
