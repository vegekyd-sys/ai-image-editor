import type { GetVideoStatusResult } from './skills/get-video-status';

// Root tasks whose status lookup advances delivery and publishes the timeline
// snapshot. A replayed submission must report their live state, not the
// "processing" receipt stored when the task was first submitted.
const LIVE_TASK_PREFIXES = ['video-retake-', 'video-pipeline-'];

export function hasLiveVideoStatus(result: Record<string, unknown>): boolean {
  const taskId = result.taskId;
  return typeof taskId === 'string'
    && LIVE_TASK_PREFIXES.some(prefix => taskId.startsWith(prefix))
    && result.status !== 'completed'
    && result.status !== 'failed';
}

export async function refreshAsyncVideoStatus(
  cached: Record<string, unknown>,
  lookup: (taskId: string) => Promise<GetVideoStatusResult>,
): Promise<Record<string, unknown>> {
  if (!hasLiveVideoStatus(cached)) return cached;
  const taskId = cached.taskId as string;
  try {
    const live = await lookup(taskId);
    return {
      ...cached,
      success: live.success,
      status: live.status,
      videoUrl: live.videoUrl ?? null,
      error: live.error ?? null,
      ...(live.stage ? { stage: live.stage } : {}),
      ...(live.queryFailed ? { queryFailed: true } : {}),
      message: live.status === 'completed'
        ? `${live.message} The finished video is on the timeline; use its Media Index to preview or deliver it.`
        : live.status === 'failed'
          ? live.message
          : `${live.message} Live status checked; still ${live.stage || live.status}. Do not submit another generation.`,
      statusCheckedAt: new Date().toISOString(),
    };
  } catch (error) {
    return {
      ...cached,
      statusRefreshFailed: true,
      message: `Could not read the live status of ${taskId}: ${error instanceof Error ? error.message : String(error)}. Do not submit another generation.`,
    };
  }
}
