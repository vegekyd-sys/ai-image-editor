import { describe, expect, it, vi } from 'vitest';
import { materializeStatus, refreshMaterializeStatus } from '@/lib/agent-materialize-status';
import { materializeAgentExport } from '@/lib/agent-export';
import type { RemotionExportJob } from '@/lib/remotion-export';

const job: RemotionExportJob = { id: 'export-1', project_id: 'p1', user_id: 'u1', output_type: 'video', publish: true, metadata: { fingerprint: 'revision' }, status: 'completed', storage_url: 'https://cdn.example/finished.mp4', completed_at: '2026-10-17T13:30:00Z' };
const cached = { success: true, jobId: job.id, status: 'queued', queued: true, publishSnapshotId: 'original-snapshot', studioRunPending: true };
const staleCompleted = { ...cached, status: 'completed', url: job.storage_url, workspacePath: 'p1/old.mp4', completedAt: job.completed_at, statusVerified: true };
const owner = { userId: 'u1', projectId: 'p1' };
const lookup = vi.hoisted(() => vi.fn());
vi.mock('@/lib/remotion-export', () => ({ getRemotionExportJob: lookup, resolveRemotionExportDownloadUrl: async (value: RemotionExportJob) => value.storage_url }));

describe('materialize export status replay', () => {
  it('distinguishes a still bound as video from a missing source without echoing worker paths', () => {
    const result = materializeStatus({ ...job, status: 'failed', storage_url: null,
      error: 'Compositor error: No frame found at position 33 for source /tmp/private.png (original source = https://example.test/storage/404.png?token=secret)' });
    expect(result.error).toContain('still image');
    expect(result.error).not.toMatch(/private|secret|example|404/);
    expect(materializeStatus({ ...job, status: 'failed', storage_url: null,
      error: 'No frame found at position 33 for source /tmp/video.mp4' }).error).toContain('clip trims');
  });

  it('observes render completion without rerunning or republishing the tool', async () => {
    lookup.mockResolvedValue(job);
    const execute = vi.fn();
    const run = { status: 'running', input_version: 1 };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: run }), single: async () => ({ data: { id: 'op' } }), update: () => query };
    const ctx = {
      ...owner,
      execution: { runId: 'r1', attemptId: 'a1', inputEpoch: 1 },
      supabase: { from: () => query, rpc: vi.fn(async () => ({ data: [{ claimed: false, operation_id: 'op', operation_status: 'completed', operation_result: { ...cached, fingerprint: 'revision' } }] })) },
    } as never;
    expect(await materializeAgentExport(ctx, { fingerprint: 'revision', publishSnapshotId: 'new', enqueue: execute })).toMatchObject({
      success: true, reused: true, queued: false, status: 'completed', url: job.storage_url, publishSnapshotId: 'original-snapshot', statusVerified: true, studioRunPending: false,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith(job.id);
  });

  it('reports current rendering progress instead of replaying the queue state', async () => {
    const result = await refreshMaterializeStatus(cached, owner, async () => ({ ...job, status: 'rendering', progress: 0.7, storage_url: null }));
    expect(result).toMatchObject({ status: 'rendering', progress: 0.7, queued: true });
    expect(result).not.toHaveProperty('url');
  });

  it('surfaces an export failure after an initially successful queue submission', async () => {
    expect(await refreshMaterializeStatus(cached, owner, async () => ({ ...job, status: 'failed', storage_url: null, error: 'Source unavailable' }))).toMatchObject({ success: false, status: 'failed', queued: false, error: expect.stringContaining('Source unavailable') });
  });

  it.each([null, { ...job, user_id: 'other' }, { ...job, project_id: 'other' }])('does not expose an unverified job', async (value) => {
    expect(await refreshMaterializeStatus(staleCompleted, owner, async () => value)).toEqual({
      success: false,
      jobId: job.id,
      status: 'unknown',
      error: 'Could not verify this export job in the current project. Do not create a duplicate.',
    });
  });

  it('does not claim queue status when the read fails', async () => {
    expect(await refreshMaterializeStatus(staleCompleted, owner, async () => { throw new Error('DB unavailable'); })).toEqual({
      success: false,
      jobId: job.id,
      status: 'unknown',
      error: 'Export status could not be refreshed. Keep the existing job and retry the status check; do not create a duplicate.',
    });
  });

  it.each([undefined, null, 42])('leaves cached results without a string job ID untouched (%s)', async (jobId) => {
    const original = { ...cached, jobId };
    const readJob = vi.fn();
    expect(await refreshMaterializeStatus(original, owner, readJob)).toBe(original);
    expect(readJob).not.toHaveBeenCalled();
  });

  it('requires an exact missing audio marker as the object key leaf and preserves infrastructure blocks', () => {
    const marker = '&lt;&lt;&lt;audio_17&gt;&gt;&gt;';
    const missing = (key: string) => `HTTP 404 <Error><Code>NoSuchKey</Code><Key>${key}</Key></Error>`;
    const status = (error: string) => materializeStatus({ ...job, status: 'failed', storage_url: null, error });
    expect(status(missing(marker)).error).toContain('unresolved audio marker');
    expect(status('NoSuchBucket ' + missing(marker))).toMatchObject({ blocked: true, errorCode: 'export_infrastructure' });
    for (const error of [
      'HTTP 404 [video source #3]', missing('audio_17.mp3'), missing(`old-${marker}`),
      missing(`${marker}.wav`), missing(`${marker}/track.wav`), missing(marker.replace('audio', 'media')),
      missing(marker).replace('NoSuchKey', 'AccessDenied'), missing(marker).replace('404', '403'),
      missing('track.wav') + ' ' + missing(marker).replace('404', '403'),
      missing('track.wav') + ` <Key>${marker}</Key>`, `HTTP 404 https://example.test/${marker}`,
    ]) {
      expect(status(error).error).toMatch(/^Source unavailable/);
    }
    expect(status('HTTP 404 [video source #3]').error).toContain('Check video source #3');
  });

  it('returns the completed file from the initial tool response too', () => {
    expect(materializeStatus(job)).toMatchObject({ success: true, queued: false, status: 'completed', url: job.storage_url });
    expect(materializeStatus(job).message).not.toContain('processing');
  });

  it('clears old file claims when a refreshed job is not ready', async () => {
    const result = await refreshMaterializeStatus({ ...cached, url: job.storage_url, completedAt: job.completed_at }, owner, async () => ({ ...job, status: 'rendering', storage_url: null }));
    expect(result).not.toHaveProperty('url');
    expect(result).not.toHaveProperty('completedAt');
  });

  it('does not call a completed job without a file a queued success', () => {
    expect(materializeStatus({ ...job, storage_url: null })).toMatchObject({ success: false, queued: false, status: 'completed' });
  });
});
