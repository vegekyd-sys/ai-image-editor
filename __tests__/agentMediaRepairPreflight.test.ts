// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { runAgentExecutionAttempt } from '@/lib/agent-execution-runner';

const mocks = vi.hoisted(() => ({
  image: vi.fn(async () => 'Verified still'),
  video: vi.fn(async () => 'Verified video'),
  agent: vi.fn(async function* (_prompt: string, _image: string, _project: string, _options: unknown) {
    yield { type: 'done' };
  }),
}));
vi.mock('@/lib/gemini', () => ({ analyzeImageContent: mocks.image, analyzeVideoContent: mocks.video }));
vi.mock('@/lib/agent', () => ({ prefetchAgentPrompt: vi.fn(), runMakaronAgent: mocks.agent }));
vi.mock('@/lib/openai-direct', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/openai-direct')>(), refreshOpenAIDirectBudget: vi.fn(),
}));
vi.mock('@/lib/agentDualWriter', () => ({
  AgentDualWriter: class {
    async initializeSequence() {}
    async beginContinuationTurn() {}
    async persistHeartbeat() {}
    async processAndEnqueue() {}
    async flush() {}
  },
}));

beforeEach(() => vi.clearAllMocks());

async function attempt(kind: 'video' | 'export' | undefined, upload: {
  turnMediaCount?: number; turnMediaSnapshotIds?: readonly string[]; referenceImageCount?: number; uploadedVideoCount?: number;
}, attemptNo = 2) {
  const freshUpload = !kind || upload.turnMediaSnapshotIds;
  const clips = Array.from({ length: 9 }, (_, i) => ({
    id: 'clip-' + i, type: 'video', image_url: 'poster.jpg', video_meta: { videoUrl: 'clip-' + i + '.mp4' },
    description: i === 0 && freshUpload ? 'video snapshot' : 'A city skyline at dawn',
  }));
  const snapshots = [
    ...clips,
    { id: 'photo', type: 'image', image_url: 'photo.jpg', description: freshUpload ? 'Original upload' : 'A red bicycle' },
  ];
  const outputs = [
    { id: 'new', type: 'video', image_url: 'new.jpg', video_meta: { videoUrl: 'generated.mp4' }, description: 'video snapshot' },
    { id: 'design', type: 'image', image_url: 'design.jpg', design_path: 'scene.tsx', description: 'Draft composition' },
    { id: 'card', type: 'video', image_url: 'card.jpg', description: 'Failed output' },
  ];
  const timeline = kind ? [...snapshots, ...outputs] : snapshots;
  const origin = 'https://example.com';
  const metadata = {
    executionOwnerOrigin: origin, mediaWakeId: kind ? 'op' : undefined,
    executionRequest: { requestedAgentModel: upload.turnMediaSnapshotIds ? 'deepseek-v4-pro' : 'deepseek-flash', codexSubscriptionAllowed: false, ...upload },
  };
  const writes: unknown[] = [];
  const usage: unknown[] = [];
  class Query {
    constructor(private table: string) {}
    select() { return this; } eq() { return this; } not() { return this; } neq() { return this; } lt() { return this; }
    in() { return this; } order() { return this; } limit() { return this; } range() { return this; }
    insert(row: unknown) { if (this.table === 'usage_logs') usage.push(row); return this; }
    update(row: unknown) { if (this.table === 'snapshots') writes.push(row); return this; }
    single() { return { data: { id: 'attempt' } }; }
    maybeSingle() {
      if (this.table === 'agent_media_wakes') return { data: { operation_id: 'op', kind, task_id: 'task', snapshot_id: 'card' } };
      if (this.table === 'snapshots') return { data: { video_meta: { status: 'failed', taskId: 'task' } } };
      if (this.table === 'agent_runs') return { data: { id: 'run', status: 'running', lease_token: 'lease' } };
      return { data: null };
    }
    then(resolve: (result: { data: unknown[] }) => void) {
      resolve({ data: this.table === 'snapshots' ? timeline : [] });
    }
  }
  const admin = {
    from: (table: string) => new Query(table),
    rpc: (name: string) => {
      if (name === 'agent_media_superseded') return { data: false };
      expect(name).toBe('claim_agent_execution_for_origin');
      return { data: { attempt_no: attemptNo, lease_token: 'lease', metadata } };
    },
  };
  const result = await runAgentExecutionAttempt('run', {
    admin: admin as never, origin, timelineVersion: 1,
    preloadedRun: {
      id: 'run', user_id: 'owner', project_id: 'project', status: 'running', started_at: '2026-01-01',
      current_work_unit: kind ? 'media_repair' : 'agent', objective: 'Include <<<media_2>>>', metadata,
    },
  });
  expect(result.status).toBe('completed');
  expect(mocks.agent).toHaveBeenCalledOnce();
  const [prompt, , , options] = mocks.agent.mock.calls[0];
  return { writes, usage, prompt, options };
}

it.each([
  ['export', { turnMediaCount: 10 }],
  ['video', { turnMediaCount: 10 }],
  ['export', { turnMediaSnapshotIds: ['photo', 'clip-0'] }],
  ['video', { turnMediaSnapshotIds: ['photo', 'clip-0'] }],
  ['export', { referenceImageCount: 1, uploadedVideoCount: 9 }],
] as const)('does not replay uploads during %s repair with %j', async (kind, upload) => {
  const { writes, usage, prompt, options } = await attempt(kind, upload);
  expect(mocks.video).not.toHaveBeenCalled();
  expect(mocks.image).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
  expect(usage).toEqual([expect.objectContaining({ tool_name: 'agent_media_repair', credits_charged: 0 })]);
  expect(prompt).not.toMatch(/Current upload batch|Verified current upload|User uploaded|用户上传了/);
  expect(prompt).toContain('Recover only the failed ' + kind);
  expect(prompt).toContain('generated.mp4');
  expect(prompt).toContain('scene.tsx');
  expect(options).toMatchObject({ mediaRepair: { kind }, explicitMediaIndices: [2] });
});

it.each([1, 2])('still inspects explicit inputs on normal attempt %i', async attemptNo => {
  const { writes, prompt } = await attempt(undefined, { turnMediaSnapshotIds: ['photo', 'clip-0'] }, attemptNo);
  expect(mocks.video).toHaveBeenCalledExactlyOnceWith('clip-0.mp4', expect.any(String), 'owner');
  expect(mocks.image).toHaveBeenCalledExactlyOnceWith('photo.jpg', expect.any(String), 'owner');
  expect(writes).toHaveLength(2);
  expect(prompt).toContain('Verified current upload');
});

it('still inspects a count-only video batch on the first user attempt', async () => {
  const { writes, prompt } = await attempt(undefined, { turnMediaCount: 10 }, 1);
  expect(mocks.video).toHaveBeenCalledExactlyOnceWith('clip-0.mp4', expect.any(String), 'owner');
  expect(mocks.image).not.toHaveBeenCalled();
  expect(writes).toHaveLength(1);
  expect(prompt).toContain('Verified current upload video evidence');
});
