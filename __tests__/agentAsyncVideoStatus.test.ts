import { describe, expect, it, vi } from 'vitest';
import { hasLiveVideoStatus, refreshAsyncVideoStatus } from '@/lib/agent-async-video-status';

const getVideoStatus = vi.fn();
vi.mock('@/lib/skills/get-video-status', () => ({ getVideoStatus: (...args: unknown[]) => getVideoStatus(...args) }));

const cached = {
  success: true,
  status: 'processing',
  taskId: 'video-retake-d5281035-3bb2-4085-a705-42c4ca166f25',
  snapshotId: 'd5281035-3bb2-4085-a705-42c4ca166f25',
  videoUrl: null,
  retryable: false,
  message: 'Retake submitted. Poll this task.',
};

describe('replayed async video submissions', () => {
  it('only refreshes unfinished root tasks that own delivery', () => {
    expect(hasLiveVideoStatus(cached)).toBe(true);
    expect(hasLiveVideoStatus({ ...cached, taskId: 'video-pipeline-abc' })).toBe(true);
    expect(hasLiveVideoStatus({ ...cached, status: 'completed' })).toBe(false);
    expect(hasLiveVideoStatus({ ...cached, status: 'failed' })).toBe(false);
    expect(hasLiveVideoStatus({ ...cached, taskId: 'task-unified-123' })).toBe(false);
    expect(hasLiveVideoStatus({ success: false, message: 'validation failed' })).toBe(false);
  });

  it('replaces a stale processing receipt with the completed task', async () => {
    const lookup = vi.fn(async () => ({ success: true, status: 'completed' as const, stage: 'completed', videoUrl: 'https://cdn.example/final.mp4', message: 'Retake completed.' }));
    const result = await refreshAsyncVideoStatus(cached, lookup);
    expect(lookup).toHaveBeenCalledWith(cached.taskId);
    expect(result).toMatchObject({ success: true, status: 'completed', videoUrl: 'https://cdn.example/final.mp4', snapshotId: cached.snapshotId, retryable: false });
    expect(result.message).toMatch(/on the timeline/);
  });

  it('keeps polling guidance while the task is still assembling', async () => {
    const result = await refreshAsyncVideoStatus(cached, async () => ({ success: true, status: 'processing', stage: 'assembling', message: 'Putting the new interval back.' }));
    expect(result).toMatchObject({ status: 'processing', stage: 'assembling', videoUrl: null });
    expect(result.message).toMatch(/Do not submit another generation/);
  });

  it('reports a failed lookup without claiming completion', async () => {
    const result = await refreshAsyncVideoStatus(cached, async () => { throw new Error('DB unavailable'); });
    expect(result).toMatchObject({ status: 'processing', statusRefreshFailed: true });
    expect(result.message).toMatch(/DB unavailable/);
  });

  it('reads live status when the durable ledger replays retake_video', async () => {
    getVideoStatus.mockResolvedValueOnce({ success: true, status: 'completed', stage: 'completed', videoUrl: 'https://cdn.example/final.mp4', message: 'Retake completed.' });
    const { wrapDurableIdempotentTools } = await import('@/lib/agent-tool-guards');
    const supabase = {
      rpc: vi.fn(async () => ({ data: [{ claimed: false, operation_status: 'completed', operation_result: cached }], error: null })),
    };
    const execute = vi.fn();
    const tools = wrapDurableIdempotentTools({ retake_video: { execute } }, {
      supabase, userId: 'u', projectId: 'p',
      execution: { runId: 'r', attemptId: 'a', attemptNo: 2, inputEpoch: 0 },
    } as any);
    const result = await tools.retake_video.execute({ media_index: 2, start: 3.05, end: 4.465 });
    expect(execute).not.toHaveBeenCalled();
    expect(getVideoStatus).toHaveBeenCalledWith({ taskId: cached.taskId, userId: 'u' });
    expect(result).toMatchObject({ reused: true, status: 'completed', videoUrl: 'https://cdn.example/final.mp4' });
  });
});
