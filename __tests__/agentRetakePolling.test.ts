// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({ advance: vi.fn(), kling: vi.fn(), after: vi.fn(), budgetStopped: false, taskId: 'video-retake-job' }));
vi.mock('next/server', async importOriginal => ({ ...await importOriginal<typeof import('next/server')>(), after: mocks.after }));
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'owner' } }) }));
vi.mock('@/lib/video-retake', () => ({ advanceVideoRetake: mocks.advance }));
vi.mock('@/lib/kling', () => ({ getKlingTask: mocks.kling }));
vi.mock('@/lib/agent-execution-dispatch', () => ({ dispatchAgentExecutionAttempt: vi.fn() }));
vi.mock('@/lib/workspace', () => ({ resolveWorkspaceFile: vi.fn() }));
vi.mock('@/lib/billing/run-usage', () => ({ getRunUsage: vi.fn(async () => ({})) }));
vi.mock('@/lib/billing/credits', () => ({ getBalance: vi.fn(async () => ({ balance: 0 })) }));
vi.mock('@/lib/supabase/storage', () => ({ isPermanentUrl: (url: string) => url.startsWith('https://cdn.makaron.app/') }));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({
  from(table: string) {
    const data = table === 'agent_runs' ? { id: 'run', status: mocks.budgetStopped ? 'failed' : 'completed', user_id: 'owner', project_id: 'project', metadata: mocks.budgetStopped ? { locale: 'zh', terminal: { code: 'execution_token_budget_exhausted', recoverable: true } } : {}, started_at: new Date().toISOString() }
      : table === 'snapshots' ? { id: 'snapshot', video_meta: { status: mocks.budgetStopped ? 'completed' : 'processing', taskId: mocks.taskId, videoUrl: 'https://cdn.makaron.app/saved.mp4' } }
      : [{ type: 'video_snapshot', seq: 1, data: { taskId: mocks.taskId, snapshotId: 'snapshot' } }];
    const result = { data, error: null, count: 1 };
    const query: any = { then: (resolve: any) => Promise.resolve(result).then(resolve) };
    for (const method of ['select','eq','in','order','limit','gte','gt','single','maybeSingle','update']) query[method] = () => query;
    return query;
  },
}) }));
import { GET } from '@/app/api/agent/run/[id]/route';

it('completes a CLI response through the owned Retake job without browser polling or republishing its final file', async () => {
  const url = 'https://cdn.makaron.app/retake-job-final-contenthash.mp4';
  mocks.advance.mockResolvedValue({ status: 'completed', videoUrl: url });
  const response = await GET(new NextRequest('https://makaron.app/api/agent/run/run'), { params: Promise.resolve({ id: 'run' }) });
  const body = await response.json();
  expect(response.status).toBe(200);
  expect(mocks.advance).toHaveBeenCalledWith('video-retake-job', 'owner');
  expect(mocks.kling).not.toHaveBeenCalled();
  expect(mocks.after).not.toHaveBeenCalled();
  expect(body).toMatchObject({ status: 'completed', incomplete: false, output: [{ type: 'video', status: 'completed', url }] });
});

it.each([
  'fal-future-video-task',
  'modelstudio-happywan-01999999-0000-7000-8000-000000000001',
])('keeps the artifact %s in progress without polling Kling when its adapter is absent', async taskId => {
  mocks.taskId = taskId;
  try {
    const response = await GET(new NextRequest('https://example.com/api/agent/run/run'), { params: Promise.resolve({ id: 'run' }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ output: [{ type: 'video', status: 'rendering' }] });
    expect(mocks.kling).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  } finally {
    mocks.taskId = 'video-retake-job';
  }
});

it.each(['', '?events=true&view=stream'])('explains a saved budget stop in the polling response %s', async query => {
  mocks.budgetStopped = true;
  try {
    const response = await GET(new NextRequest('https://example.com/api/agent/run/run' + query), {
      params: Promise.resolve({ id: 'run' }),
    });
    const body = await response.json();
    expect(body).toMatchObject({ agent_status: 'failed', error: { message: expect.stringContaining('累计输入量上限') } });
    if (!query) expect(body.output).toContainEqual(expect.objectContaining({ status: 'completed', url: 'https://cdn.makaron.app/saved.mp4' }));
  } finally {
    mocks.budgetStopped = false;
  }
});
