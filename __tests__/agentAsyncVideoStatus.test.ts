import { describe, expect, it, vi } from 'vitest';
import { hasLiveVideoStatus, isSettledVideoStatus, locateSnapshotMediaIndex, refreshAsyncVideoStatus, withCurrentMediaIndex } from '@/lib/agent-async-video-status';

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
    // Upscale pipelines do not publish their snapshot on status reads.
    expect(hasLiveVideoStatus({ ...cached, taskId: 'video-pipeline-abc' })).toBe(false);
    expect(hasLiveVideoStatus({ ...cached, status: 'completed' })).toBe(false);
    expect(hasLiveVideoStatus({ ...cached, status: 'failed' })).toBe(false);
    expect(hasLiveVideoStatus({ ...cached, taskId: 'task-unified-123' })).toBe(false);
    expect(hasLiveVideoStatus({ success: false, message: 'validation failed' })).toBe(false);
  });

  it('replaces a stale processing receipt with the completed task', async () => {
    const lookup = vi.fn(async () => ({ success: true, status: 'completed' as const, stage: 'completed', videoUrl: 'https://cdn.example/final.mp4', message: 'Retake completed.' }));
    const result = await refreshAsyncVideoStatus(cached, lookup);
    expect(lookup).toHaveBeenCalledWith(cached.taskId);
    expect(result).toMatchObject({ success: true, status: 'completed', videoUrl: 'https://cdn.example/final.mp4', snapshotId: cached.snapshotId, retryable: false, message: 'Retake completed.' });
    expect(result.mediaIndex).toBeUndefined();
    expect(isSettledVideoStatus(result)).toBe(true);
  });

  it('points a completed Retake at its current Media Index without storing it', async () => {
    const completed = { ...cached, status: 'completed', message: 'Retake completed.' };
    expect(await withCurrentMediaIndex(completed, async () => 3)).toMatchObject({ mediaIndex: 3, message: 'Retake completed. The finished video is <<<media_3>>> (Media Index 3).' });
    const missing = await withCurrentMediaIndex(completed, async () => { throw new Error('DB unavailable'); });
    expect(missing.mediaIndex).toBeUndefined();
    expect(missing.message).toMatch(/on the timeline/);
    const locate = vi.fn();
    expect(await withCurrentMediaIndex(cached, locate)).toBe(cached);
    expect(await withCurrentMediaIndex({ ...completed, taskId: 'task-unified-1' }, locate)).toMatchObject({ taskId: 'task-unified-1' });
    expect(locate).not.toHaveBeenCalled();
  });

  it('keeps polling guidance while the task is still assembling', async () => {
    const result = await refreshAsyncVideoStatus(cached, async () => ({ success: true, status: 'processing', stage: 'assembling', message: 'Putting the new interval back.' }));
    expect(result).toMatchObject({ status: 'processing', stage: 'assembling', videoUrl: null });
    expect(isSettledVideoStatus(result)).toBe(false);
    expect(result.message).toMatch(/Do not submit another generation/);
  });

  it('reports a failed lookup without claiming completion', async () => {
    const result = await refreshAsyncVideoStatus(cached, async () => { throw new Error('DB unavailable'); });
    expect(result).toMatchObject({ status: 'processing', statusRefreshFailed: true });
    expect(result.message).toMatch(/DB unavailable/);
    expect(isSettledVideoStatus(result)).toBe(false);
  });

  it('does not settle a completed status whose delivery read failed', () => {
    expect(isSettledVideoStatus({ status: 'completed', queryFailed: true })).toBe(false);
    expect(isSettledVideoStatus({ status: 'failed' })).toBe(true);
  });

  it('locates the published snapshot and syncs the run Media Index', async () => {
    const rows = [
      { id: 'a', type: null, image_url: 'https://cdn.example/a.jpg', video_meta: null },
      { id: 'b', type: 'video', image_url: 'https://cdn.example/b.jpg', video_meta: { videoUrl: 'https://cdn.example/b.mp4' } },
      { id: cached.snapshotId, type: 'video', image_url: 'https://cdn.example/poster.jpg', video_meta: { videoUrl: 'https://cdn.example/final.mp4', status: 'completed' } },
    ];
    const query: any = { select: () => query, eq: () => query, order: async () => ({ data: rows, error: null }) };
    const ctx = { supabase: { from: () => query }, projectId: 'p', snapshotImages: ['https://cdn.example/a.jpg', 'https://cdn.example/b.mp4'] };
    expect(await locateSnapshotMediaIndex(ctx, cached.snapshotId)).toBe(3);
    expect(ctx.snapshotImages).toEqual(['https://cdn.example/a.jpg', 'https://cdn.example/b.mp4', 'https://cdn.example/final.mp4']);
  });

  it('reads live status when the durable ledger replays retake_video and persists the final state', async () => {
    getVideoStatus.mockReset().mockResolvedValueOnce({ success: true, status: 'completed', stage: 'completed', videoUrl: 'https://cdn.example/final.mp4', message: 'Retake completed.' });
    const { wrapDurableIdempotentTools } = await import('@/lib/agent-tool-guards');
    const updates: Array<{ value: any; filters: unknown[] }> = [];
    const rows = [{ id: 'a', image_url: 'https://cdn.example/a.jpg' }, { id: cached.snapshotId, type: 'video', image_url: 'x', video_meta: { videoUrl: 'https://cdn.example/final.mp4' } }];
    const supabase = {
      rpc: vi.fn(async () => ({ data: [{ claimed: false, operation_id: 'op-1', operation_status: 'completed', operation_result: cached }], error: null })),
      from: (table: string) => {
        if (table === 'snapshots') {
          const query: any = { select: () => query, eq: () => query, order: async () => ({ data: rows, error: null }) };
          return query;
        }
        const call = { value: undefined as any, filters: [] as unknown[] };
        const query: any = {
          update(value: unknown) { call.value = value; updates.push(call); return query; },
          eq(key: string, value: unknown) { call.filters.push([key, value]); return query; },
          select: async () => ({ data: [{ id: 'op-1' }], error: null }),
        };
        return query;
      },
    };
    const execute = vi.fn();
    const ctx: any = {
      supabase, userId: 'u', projectId: 'p', snapshotImages: ['https://cdn.example/a.jpg'],
      execution: { runId: 'r', attemptId: 'a', attemptNo: 2, inputEpoch: 0 },
    };
    const tools = wrapDurableIdempotentTools({ retake_video: { execute } }, ctx);
    const result = await tools.retake_video.execute({ media_index: 2, start: 3.05, end: 4.465 });
    expect(execute).not.toHaveBeenCalled();
    expect(getVideoStatus).toHaveBeenCalledWith({ taskId: cached.taskId, userId: 'u' });
    expect(result).toMatchObject({ reused: true, status: 'completed', videoUrl: 'https://cdn.example/final.mp4', mediaIndex: 2 });
    expect(ctx.snapshotImages).toEqual(['https://cdn.example/a.jpg', 'https://cdn.example/final.mp4']);
    expect(updates).toHaveLength(1);
    expect(updates[0].value.result).toMatchObject({ status: 'completed' });
    expect(updates[0].value.result.mediaIndex).toBeUndefined();
    expect(updates[0].value.result.reused).toBeUndefined();
    expect(updates[0].filters).toEqual([['id', 'op-1'], ['user_id', 'u']]);
  });

  it('returns a stored completed Retake without advancing it, at its current Media Index', async () => {
    getVideoStatus.mockReset();
    const { wrapDurableIdempotentTools } = await import('@/lib/agent-tool-guards');
    const stored = { ...cached, status: 'completed', stage: 'completed', videoUrl: 'https://cdn.example/final.mp4', message: 'Retake completed.', statusCheckedAt: '2026-12-14T16:33:11.329Z' };
    // The user removed the clip that used to precede the Retake.
    const rows = [{ id: cached.snapshotId, type: 'video', image_url: 'x', video_meta: { videoUrl: 'https://cdn.example/final.mp4' } }];
    const query: any = { select: () => query, eq: () => query, order: async () => ({ data: rows, error: null }) };
    const from = vi.fn((table: string) => { if (table !== 'snapshots') throw new Error(`unexpected ${table}`); return query; });
    const supabase = { rpc: vi.fn(async () => ({ data: [{ claimed: false, operation_id: 'op-1', operation_status: 'completed', operation_result: stored }], error: null })), from };
    const tools = wrapDurableIdempotentTools({ retake_video: { execute: vi.fn() } }, {
      supabase, userId: 'u', projectId: 'p', snapshotImages: [],
      execution: { runId: 'r', attemptId: 'a', attemptNo: 2, inputEpoch: 0 },
    } as any);
    const result = await tools.retake_video.execute({ media_index: 2 });
    expect(getVideoStatus).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reused: true, status: 'completed', mediaIndex: 1, statusCheckedAt: stored.statusCheckedAt });
    expect(result.message).toMatch(/<<<media_1>>>/);
  });

  it('does not persist a replay that is still processing', async () => {
    getVideoStatus.mockReset().mockResolvedValueOnce({ success: true, status: 'processing', stage: 'generating', message: 'Retaking.' });
    const { wrapDurableIdempotentTools } = await import('@/lib/agent-tool-guards');
    const from = vi.fn();
    const supabase = { rpc: vi.fn(async () => ({ data: [{ claimed: false, operation_id: 'op-1', operation_status: 'completed', operation_result: cached }], error: null })), from };
    const tools = wrapDurableIdempotentTools({ retake_video: { execute: vi.fn() } }, {
      supabase, userId: 'u', projectId: 'p', snapshotImages: [],
      execution: { runId: 'r', attemptId: 'a', attemptNo: 2, inputEpoch: 0 },
    } as any);
    expect(await tools.retake_video.execute({ media_index: 2 })).toMatchObject({ reused: true, status: 'processing', stage: 'generating' });
    expect(from).not.toHaveBeenCalled();
  });
});
