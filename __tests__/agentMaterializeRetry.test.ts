// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import { wrapDurableIdempotentTools } from '@/lib/agent-tool-guards';
import { createRemotionExportJob, type RemotionExportJob } from '@/lib/remotion-export';
import type { DesignPayload } from '@/types';

const seams = vi.hoisted(() => ({
  getAdmin: vi.fn(),
  readFile: vi.fn(),
  after: vi.fn(),
}));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: seams.getAdmin }));
vi.mock('@/lib/workspace', () => ({ readFile: seams.readFile }));
vi.mock('next/server', async (importOriginal) => ({
  ...await importOriginal<typeof import('next/server')>(), after: seams.after,
}));

const draftPath = 'project/drafts/latest.json';
const design: DesignPayload = {
  code: 'function Design({ source }) { return <Video src={source} />; }',
  width: 320,
  height: 180,
  props: { source: 'https://media.test/unavailable.mp4' },
  animation: { fps: 30, durationInSeconds: 1 },
};

type MaterializeResult = {
  jobId?: string;
  operationKey?: string;
  reused?: boolean;
  publishSnapshotId?: string;
};

function localQueue({ durable = false, projectOwner = 'owner' } = {}) {
  const jobs: RemotionExportJob[] = [];
  const operations = new Map<string, { status: string; result?: unknown }>();
  const pendingSnapshots = vi.fn(async () => ({ error: null }));
  const insert = vi.fn((fields: Omit<RemotionExportJob, 'id' | 'status'>) => ({
    select: () => ({
      single: async () => {
        if (jobs.some(job => job.status === 'queued' && job.metadata?.fingerprint === fields.metadata?.fingerprint)) {
          return { error: { code: '23505' } };
        }
        const job = { ...structuredClone(fields), id: `job-${jobs.length + 1}`, status: 'queued' as const };
        jobs.push(job);
        return { data: job };
      },
    }),
  }));
  const db = {
    rpc: vi.fn(async (name: string, args: { p_operation_key: string }) => {
      if (name === 'next_sort_order') return { data: 1 };
      if (name !== 'claim_agent_operation') throw new Error(`Unexpected RPC: ${name}`);
      const key = args.p_operation_key;
      const existing = operations.get(key);
      if (existing && existing.status !== 'failed') {
        return { data: [{ claimed: false, operation_status: existing.status, operation_result: existing.result }] };
      }
      operations.set(key, { status: 'running' });
      return { data: [{ claimed: true, operation_id: key }] };
    }),
    from(table: string) {
      if (table === 'projects') return { select: () => ({ eq: () => ({
        maybeSingle: async () => ({ data: { user_id: projectOwner } }),
      }) }) };
      if (table === 'agent_operations') return {
        update: (row: { status: string; result: unknown }) => ({ eq: async (_field: string, key: string) => {
          operations.set(key, row);
          return { error: null };
        } }),
      };
      if (table === 'snapshots') return { upsert: pendingSnapshots };
      if (table !== 'remotion_export_jobs') throw new Error(`Unexpected table: ${table}`);
      return {
        insert,
        select() {
          let fingerprint: string;
          let statuses: string[];
          let id: string;
          const query = {
            eq: (field: string, value: string) => { if (field === 'id') id = value; return query; },
            filter: (_field: string, _op: string, value: string) => { fingerprint = value; return query; },
            in: (_field: string, values: string[]) => { statuses = values; return query; },
            order: () => query,
            maybeSingle: async () => ({ data: jobs.find(job => job.id === id) }),
            limit: async (max: number) => ({ data: jobs.filter(job =>
              job.metadata?.fingerprint === fingerprint && statuses.includes(job.status),
            ).slice(0, max) }),
          };
          return query;
        },
      };
    },
  };
  seams.getAdmin.mockReturnValue(db);
  const ctx = {
    supabase: db, projectId: 'project', userId: 'owner', snapshotImages: [],
    __lastDesignPayload: design,
    ...(durable ? { execution: { runId: 'run', attemptId: 'attempt', inputEpoch: 1 } } : {}),
  } as unknown as AgentContext;
  const tools = createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never);
  const execute = wrapDurableIdempotentTools(tools, ctx).materialize_media.execute as NonNullable<typeof tools.materialize_media.execute>;
  const materialize = async (input: Parameters<typeof execute>[0] = { design_path: draftPath, publish: false }) =>
    await execute(input, { toolCallId: 'export', messages: [], context: {} }) as MaterializeResult;
  return { jobs, ctx, db, insert, materialize, operations, pendingSnapshots };
}

function saveDraft(value: DesignPayload) {
  seams.readFile.mockResolvedValue({ content: JSON.stringify(value) });
}

describe('materialize_media export retry budget', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    saveDraft(design);
  });

  it('admits a source revision at the same path after blocking a third unchanged attempt', async () => {
    const { materialize, jobs, insert } = localQueue();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await materialize()).toMatchObject({ success: true, queued: true });
      jobs[attempt].status = 'failed';
    }
    expect(await materialize()).toMatchObject({ success: false, blocked: true });
    expect(insert).toHaveBeenCalledTimes(2);
    expect(seams.after).toHaveBeenCalledTimes(2);

    const revision = { ...design, props: { source: 'https://media.test/replacement.mp4' } };
    saveDraft(revision);
    expect(await materialize()).toMatchObject({ success: true, queued: true, jobId: jobs[2]?.id });
    expect(jobs[2]).toMatchObject({ design_path: draftPath, metadata: { design: revision } });
    expect(jobs[2].metadata?.fingerprint).not.toBe(jobs[0].metadata?.fingerprint);
    expect(seams.readFile.mock.calls.map(([path]) => path)).toEqual(Array(4).fill(draftPath));
    expect(seams.readFile.mock.calls.every(([, , , options]) => options?.fresh === true)).toBe(true);
    expect(seams.after).toHaveBeenCalledTimes(3);
  });

  it('gives distinct failed revisions independent budgets on the same path', async () => {
    const { materialize, jobs } = localQueue();
    await materialize();
    jobs[0].status = 'failed';
    saveDraft({ ...design, code: `${design.code}\n// revision` });
    await materialize();
    jobs[1].status = 'failed';
    saveDraft(design);
    expect(await materialize()).toMatchObject({ success: true, queued: true });
    jobs[2].status = 'failed';
    expect(await materialize()).toMatchObject({ success: false, blocked: true });
    expect(jobs[2].metadata?.fingerprint).toBe(jobs[0].metadata?.fingerprint);
    expect(jobs[2].metadata?.fingerprint).not.toBe(jobs[1].metadata?.fingerprint);
  });

  it('shares the budget across direct and persisted copies and admits changed animation', async () => {
    const { materialize, jobs, ctx } = localQueue();
    await materialize({ publish: false });
    jobs[0].status = 'failed';
    await materialize();
    jobs[1].status = 'failed';
    expect(await materialize({ publish: false })).toMatchObject({ success: false, blocked: true });

    Object.assign(ctx, { __lastDesignPayload: { ...design, animation: { fps: 30, durationInSeconds: 2 } } });
    expect(await materialize({ publish: false })).toMatchObject({ success: true, queued: true });
    expect(seams.readFile).toHaveBeenCalledTimes(1);
  });

  it('reuses queued, rendering and completed jobs even when the turn budget is exhausted', async () => {
    const { materialize, jobs, insert } = localQueue();
    await materialize();
    jobs[0].status = 'failed';
    await materialize();
    const job = jobs[1];
    expect(await materialize()).toMatchObject({ success: true, queued: true, jobId: job.id });
    job.status = 'rendering';
    expect(await materialize()).toMatchObject({ success: true, status: 'rendering', jobId: job.id });
    Object.assign(job, { status: 'completed', storage_url: 'https://media.test/finished.mp4' });
    expect(await materialize()).toMatchObject({ success: true, queued: false, jobId: job.id, url: job.storage_url });
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('reuses the queued row when concurrent changes race to insert an identical fingerprint', async () => {
    const { materialize, jobs } = localQueue();
    const [first, second] = await Promise.all([materialize(), materialize()]);
    expect(jobs).toHaveLength(1);
    for (const result of [first, second]) {
      expect(result).toMatchObject({ success: true, queued: true, jobId: jobs[0].id });
    }
  });

  it('keeps ordinary HTTP-style export callers on their existing path contract', async () => {
    localQueue();
    const job = await createRemotionExportJob({ userId: 'owner', projectId: 'project', designPath: draftPath });
    expect(job).toMatchObject({ status: 'queued', design_path: draftPath });
    expect(job.metadata).not.toHaveProperty('design');
  });

  it('gives the same durable tool arguments a fresh operation after editing the bound draft', async () => {
    const { materialize, jobs, operations, insert } = localQueue({ durable: true });
    const args = { design_path: draftPath, name: 'first', publish: false };
    const first = await materialize(args);
    jobs[0].status = 'failed';
    const same = await materialize(args);
    expect(same).toMatchObject({ reused: true, status: 'failed', jobId: jobs[0].id, operationKey: first.operationKey });

    await materialize({ ...args, name: 'second' });
    jobs[1].status = 'failed';
    expect(await materialize({ ...args, name: 'third' })).toMatchObject({ success: false, blocked: true });
    expect(insert).toHaveBeenCalledTimes(2);

    const revision = { ...design, props: { source: 'https://media.test/replacement.mp4' } };
    saveDraft(revision);
    const updated = await materialize(args);
    expect(updated).toMatchObject({ success: true, status: 'queued', jobId: jobs[2]?.id });
    expect(updated.operationKey).not.toBe(first.operationKey);
    expect(operations.get(updated.operationKey ?? '')).toMatchObject({ status: 'completed' });
    expect(jobs[2].metadata?.design).toMatchObject(revision);
    expect(await materialize(args)).toMatchObject({ reused: true, jobId: jobs[2].id, operationKey: updated.operationKey });
    expect(seams.readFile).toHaveBeenCalledTimes(6);
    expect(insert).toHaveBeenCalledTimes(3);
    expect(seams.after).toHaveBeenCalledTimes(3);
  });

  it.each(['queued', 'rendering', 'completed'] as const)('does not let a %s old revision mask the current one', async (status) => {
    const { materialize, jobs } = localQueue({ durable: true });
    const first = await materialize();
    Object.assign(jobs[0], { status, storage_url: status === 'completed' ? 'https://media.test/finished.mp4' : null });
    saveDraft({ ...design, props: { source: 'https://media.test/replacement.mp4' } });
    const updated = await materialize();
    expect(updated).toMatchObject({ success: true, status: 'queued', jobId: jobs[1]?.id });
    expect(updated.operationKey).not.toBe(first.operationKey);
    expect(jobs[0].status).toBe(status);
  });

  it('claims a concurrent identical durable operation once and replays its original publication', async () => {
    const { materialize, jobs, pendingSnapshots, insert } = localQueue({ durable: true });
    const args = { design_path: draftPath, name: 'publish' };
    const results = await Promise.all([materialize(args), materialize(args)]);
    const original = results.find(result => !result.reused);
    expect(original).toMatchObject({ success: true, jobId: jobs[0]?.id, publishSnapshotId: expect.any(String) });
    expect(results.filter(result => result.reused)).toHaveLength(1);
    expect(await materialize(args)).toMatchObject({
      reused: true, jobId: jobs[0].id, publishSnapshotId: original?.publishSnapshotId,
    });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(pendingSnapshots).toHaveBeenCalledTimes(1);
    expect(seams.after).toHaveBeenCalledTimes(1);
  });

  it('verifies project ownership before reading a draft or claiming a durable operation', async () => {
    const { materialize, db, insert } = localQueue({ durable: true, projectOwner: 'other' });
    expect(await materialize()).toEqual({ success: false, error: 'Forbidden' });
    expect(seams.readFile).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });
});
