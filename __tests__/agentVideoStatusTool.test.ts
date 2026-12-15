import { describe, expect, it, vi } from 'vitest';
import {
  VIDEO_STATUS_POLL_INTERVAL_MS,
  checkVideoStatus,
  findVideoSnapshot,
  formatVideoStatus,
  type VideoStatusDependencies,
} from '@/lib/agent-video-status-tool';

const image = { id: 'img', type: 'image', image_url: 'https://cdn.example/a.jpg', video_meta: null };
const video = (id: string, taskId: string, status = 'processing') => ({
  id, project_id: 'p', type: 'video', image_url: 'poster.jpg',
  video_meta: { taskId, status, createdAt: '2026-12-15T00:00:00.000Z' },
});

function fakeClock(statuses: Array<Record<string, unknown>>, persist?: () => Promise<void>) {
  let now = Date.parse('2026-12-15T00:01:00.000Z');
  const resolve = vi.fn<VideoStatusDependencies['resolve']>(async (_snap, defer) => {
    const body = statuses.shift() ?? { status: 'processing' };
    if (body.status === 'completed' && persist) defer('persist', persist);
    defer('poster', async () => { throw new Error('poster repair failed'); });
    return { body };
  });
  const deps: VideoStatusDependencies = {
    resolve,
    readSnapshot: vi.fn(async id => ({ ...video(id, 'task-unified-1'), project_id: 'p' })),
    sleep: vi.fn(async (ms: number) => { now += ms; }),
    now: () => now,
  };
  return { deps, resolve };
}

describe('get_video_status lookup', () => {
  const rows = [image, video('s2', 'task-unified-1'), video('s3', 'video-pipeline-9'), video('d528', 'video-retake-d528')];

  it('finds a video by Media Index or by the task ID returned at submission', () => {
    expect(findVideoSnapshot(rows, { media_index: 2 }).row?.id).toBe('s2');
    expect(findVideoSnapshot(rows, { task_id: 'video-pipeline-9' }).row?.id).toBe('s3');
    // Retake jobs reuse the snapshot id in their task id.
    expect(findVideoSnapshot([image, { ...video('d528', 'other') }], { task_id: 'video-retake-d528' }).row?.id).toBe('d528');
  });

  it('keeps matching task IDs that are rewritten after submission', () => {
    const omni = { ...video('o1', 'google-omni-interaction-7'), video_meta: { taskId: 'google-omni-interaction-7', submittedTaskId: 'google-omni-job-abc', status: 'completed' } };
    expect(findVideoSnapshot([omni], { task_id: 'google-omni-job-abc' }).row?.id).toBe('o1');
    expect(findVideoSnapshot([video('e1', 'remotion-export-job9')], { task_id: 'remotion-export-pending-job9' }).row?.id).toBe('e1');
    expect(findVideoSnapshot([video('e1', 'remotion-export-pending-job9')], { task_id: 'remotion-export-job9' }).row?.id).toBe('e1');
  });

  it('rejects images, unknown indexes, unknown tasks and mismatched pairs', () => {
    expect(findVideoSnapshot(rows, { media_index: 1 }).error).toBe('Media 1 is not a video.');
    expect(findVideoSnapshot(rows, { media_index: 9 }).error).toBe('Invalid index 9. Available: 1-4.');
    expect(findVideoSnapshot(rows, { task_id: 'cgt-missing' }).error).toContain('No video');
    expect(findVideoSnapshot(rows, { media_index: 2, task_id: 'video-pipeline-9' }).error).toContain('not video-pipeline-9');
  });
});

describe('get_video_status waiting', () => {
  it('checks once and returns by default (asynchronous mode)', async () => {
    const { deps, resolve } = fakeClock([{ status: 'processing', taskId: 'task-unified-1' }]);
    const result = await checkVideoStatus(video('s2', 'task-unified-1'), 0, deps);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(deps.sleep).not.toHaveBeenCalled();
    expect(result.body.status).toBe('processing');
  });

  it('gives another caller a moment to finish the storage copy before reporting', async () => {
    const { deps } = fakeClock([{ status: 'completed', videoUrl: 'https://provider.example/v.mp4' }]);
    const saved = [
      { ...video('s2', 'task-unified-1', 'completed'), video_meta: { taskId: 'task-unified-1', status: 'completed', videoUrl: 'https://provider.example/v.mp4' } },
      { ...video('s2', 'task-unified-1', 'completed'), video_meta: { taskId: 'task-unified-1', status: 'completed', videoUrl: 'https://cdn.makaron.app/storage/v1/object/public/images/o/p/videos/s2.mp4' } },
    ];
    deps.readSnapshot = vi.fn(async () => saved.shift() ?? saved[0]) as never;
    const result = await checkVideoStatus(video('s2', 'task-unified-1'), 60, deps);
    expect(deps.sleep).toHaveBeenCalledWith(2_000, undefined);
    expect(result.meta?.videoUrl).toContain('/storage/');
  });

  it('checks again at the cadence the status engine suggests', async () => {
    const { deps } = fakeClock([
      { status: 'processing', nextPollAfterMs: 500 },
      { status: 'completed', videoUrl: 'https://provider.example/v.mp4' },
    ]);
    await checkVideoStatus(video('s2', 'fal-h3max-1'), 60, deps);
    expect(deps.sleep).toHaveBeenCalledWith(500, undefined);
  });

  it('keeps checking on the server until the video completes, awaiting storage persistence', async () => {
    const persisted = vi.fn(async () => {});
    const { deps, resolve } = fakeClock([
      { status: 'processing' },
      { status: 'processing' },
      { status: 'completed', videoUrl: 'https://provider.example/v.mp4' },
    ], persisted);
    const result = await checkVideoStatus(video('s2', 'task-unified-1'), 120, deps);
    expect(resolve).toHaveBeenCalledTimes(3);
    expect(deps.sleep).toHaveBeenCalledWith(VIDEO_STATUS_POLL_INTERVAL_MS, undefined);
    // Two re-reads between polls, one for the saved copy after completion.
    expect(deps.readSnapshot).toHaveBeenCalledTimes(3);
    expect(persisted).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ body: { status: 'completed' }, waitedSeconds: 20 });
  });

  it('stops at the wait limit and reports the video still rendering', async () => {
    const { deps, resolve } = fakeClock([]);
    const result = await checkVideoStatus(video('s2', 'task-unified-1'), 25, deps);
    expect(resolve).toHaveBeenCalledTimes(4); // t=0, 10, 20, 25
    expect(result.waitedSeconds).toBe(25);
    expect(result.body.status).toBe('processing');
  });

  it('stops on failure, abandonment and cancellation without further provider calls', async () => {
    const failed = fakeClock([{ status: 'failed', error: 'moderation' }]);
    expect((await checkVideoStatus(video('s2', 'x'), 120, failed.deps)).body.status).toBe('failed');
    expect(failed.resolve).toHaveBeenCalledTimes(1);

    const abandoned = fakeClock([]);
    expect((await checkVideoStatus(video('s2', 'x', 'abandoned'), 120, abandoned.deps)).body.status).toBe('abandoned');
    expect(abandoned.resolve).not.toHaveBeenCalled();

    const controller = new AbortController();
    const cancelled = fakeClock([]);
    cancelled.deps.sleep = vi.fn(async () => { controller.abort(); });
    await checkVideoStatus(video('s2', 'x'), 120, cancelled.deps, controller.signal);
    expect(cancelled.resolve).toHaveBeenCalledTimes(1);
  });
});

describe('get_video_status resilience', () => {
  it('keeps waiting through a transient status error', async () => {
    const { deps, resolve } = fakeClock([{ status: 'completed', videoUrl: 'https://cdn/v.mp4' }]);
    resolve.mockImplementationOnce(async () => { throw new Error('Could not claim retake'); });
    const result = await checkVideoStatus(video('s2', 'video-retake-s2'), 60, deps);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(result.body.status).toBe('completed');
  });

  it('reports a transient error as processing when the wait ends', async () => {
    const { deps, resolve } = fakeClock([]);
    resolve.mockImplementation(async () => { throw new Error('provider timeout'); });
    const result = await checkVideoStatus(video('s2', 'x'), 0, deps);
    expect(formatVideoStatus({ ...result, now: 0 })).toMatchObject({ success: true, status: 'processing', queryFailed: true,
      message: expect.stringContaining('provider timeout') });
  });

  it('stops when the snapshot disappears or the user sends a new message', async () => {
    const gone = fakeClock([]);
    gone.deps.readSnapshot = vi.fn(async () => null);
    expect((await checkVideoStatus(video('s2', 'x'), 60, gone.deps)).body.status).toBe('missing');
    expect(gone.resolve).toHaveBeenCalledTimes(1);

    const interrupted = fakeClock([]);
    interrupted.deps.inputChanged = vi.fn(async () => true);
    const result = await checkVideoStatus(video('s2', 'x'), 60, interrupted.deps);
    expect(interrupted.deps.sleep).not.toHaveBeenCalled();
    expect(formatVideoStatus({ ...result, now: 0 }).message).toContain('user sent a new message');
  });

  it('never drains the export queue and repairs the poster at most once', async () => {
    const drain = vi.fn(async () => {});
    const poster = vi.fn(async () => {});
    const deps: VideoStatusDependencies = {
      resolve: vi.fn(async (_snap, defer) => { defer('remotion-drain', drain); defer('poster', poster); return { body: { status: 'processing' } }; }),
      readSnapshot: vi.fn(async id => video(id, 'remotion-export-j')),
      sleep: vi.fn(async () => {}),
      now: (() => { let t = 0; return () => (t += 5_000); })(),
    };
    await checkVideoStatus(video('s2', 'remotion-export-j'), 60, deps);
    expect(drain).not.toHaveBeenCalled();
    expect(poster).toHaveBeenCalledTimes(1);
  });
});

describe('get_video_status result', () => {
  const now = Date.parse('2026-12-15T00:02:00.000Z');
  const meta = { taskId: 'task-unified-1', status: 'processing', createdAt: '2026-12-15T00:00:00.000Z' } as never;

  it('points a completed video at its Media Index', () => {
    expect(formatVideoStatus({ body: { status: 'completed', videoUrl: 'https://cdn/v.mp4' }, snapshotId: 's2', waitedSeconds: 40, meta, mediaIndex: 5, now }))
      .toMatchObject({ success: true, status: 'completed', mediaIndex: 5, videoUrl: 'https://cdn/v.mp4', taskId: 'task-unified-1', elapsedSeconds: 120,
        message: expect.stringContaining('<<<media_5>>>') });
  });

  it('reports the saved copy and never an inline or keyed provider URL', () => {
    const saved = { ...meta as object, videoUrl: 'https://cdn.makaron.app/v.mp4' } as never;
    expect(formatVideoStatus({ body: { status: 'completed', videoUrl: 'https://fal.media/tmp.mp4' }, snapshotId: 's', waitedSeconds: 0, meta: saved, now }).videoUrl)
      .toBe('https://cdn.makaron.app/v.mp4');
    const inline = formatVideoStatus({ body: { status: 'completed', videoUrl: 'data:video/mp4;base64,AAAA' }, snapshotId: 's', waitedSeconds: 0, meta, mediaIndex: 2, now });
    expect(inline.videoUrl).toBeUndefined();
    expect(inline.mediaIndex).toBe(2);
    expect(formatVideoStatus({ body: { status: 'completed', videoUrl: 'https://generativelanguage.googleapis.com/v1/files/x' }, snapshotId: 's', waitedSeconds: 0, meta, now }).videoUrl)
      .toBeUndefined();
  });

  it('tells the Agent not to resubmit while processing or after failure', () => {
    const processing = formatVideoStatus({ body: { status: 'processing', stage: 'enhancing' }, snapshotId: 's2', waitedSeconds: 0, meta, now });
    expect(processing).toMatchObject({ status: 'processing', stage: 'enhancing', message: expect.stringContaining('Do not submit another generation') });
    const failed = formatVideoStatus({ body: { status: 'failed', error: 'moderation', completionActions: [{ id: 'retry' }] }, snapshotId: 's2', waitedSeconds: 0, meta, now });
    expect(failed).toMatchObject({ success: true, status: 'failed', error: 'moderation', completionActions: [{ id: 'retry' }],
      message: expect.stringContaining('do not resubmit') });
  });

  it('reports a lookup error as unknown rather than processing', () => {
    expect(formatVideoStatus({ body: { error: 'No task ID' }, snapshotId: 's2', waitedSeconds: 0, meta, now }))
      .toMatchObject({ success: false, status: 'unknown' });
  });
});

const resolveVideoSnapshotStatus = vi.fn();
const adminTables: Record<string, unknown> = {};
vi.mock('@/lib/video-snapshot-status', () => ({ resolveVideoSnapshotStatus: (...args: unknown[]) => resolveVideoSnapshotStatus(...args) }));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ from: (table: string) => chain(adminTables[table]) }) }));

/** Minimal chainable query: every filter returns itself, awaiting yields the rows. */
function chain(result: unknown) {
  const query: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'order']) query[name] = () => query;
  query.maybeSingle = async () => ({ data: Array.isArray(result) ? result[0] : result, error: null });
  query.then = (resolve: (value: unknown) => void) => resolve({ data: result, error: null });
  return query;
}

describe('get_video_status tool', () => {
  async function run(ownerId: string, timeline: unknown[]) {
    const { createGetVideoStatusTool } = await import('@/lib/agent-video-status-tool');
    adminTables.projects = { user_id: ownerId };
    adminTables.snapshots = timeline[2];
    const ctx = { userId: 'u1', projectId: 'p', snapshotImages: ['a.jpg', 'poster.jpg', 'poster.jpg'],
      supabase: { from: () => chain(timeline) } };
    const tool = createGetVideoStatusTool({ ctx: ctx as never, locale: 'zh' });
    const output = await tool.execute!({ task_id: 'task-unified-9', wait_seconds: 0 }, { toolCallId: 't', messages: [] } as never);
    return { output: output as Record<string, unknown>, ctx };
  }

  it('refuses projects the Agent user does not own', async () => {
    resolveVideoSnapshotStatus.mockReset();
    const { output } = await run('someone-else', [image, video('s2', 'x'), video('s3', 'task-unified-9')]);
    expect(output).toMatchObject({ success: false });
    expect(resolveVideoSnapshotStatus).not.toHaveBeenCalled();
  });

  it('syncs the run Media Index to the completed video', async () => {
    resolveVideoSnapshotStatus.mockReset().mockResolvedValue({ body: { status: 'completed', videoUrl: 'https://fal.media/tmp.mp4' } });
    const done = { ...video('s3', 'task-unified-9', 'completed'), video_meta: { taskId: 'task-unified-9', status: 'completed', videoUrl: 'https://cdn.makaron.app/s3.mp4' } };
    const { output, ctx } = await run('u1', [image, video('s2', 'x'), done]);
    expect(resolveVideoSnapshotStatus).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: 'u1', locale: 'zh' }));
    expect(output).toMatchObject({ success: true, status: 'completed', mediaIndex: 3, videoUrl: 'https://cdn.makaron.app/s3.mp4' });
    expect(ctx.snapshotImages[2]).toBe('https://cdn.makaron.app/s3.mp4');
  });
});
