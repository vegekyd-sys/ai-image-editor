// @vitest-environment node
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/agent/run/route';

const { single, from, findActiveAgentRun } = vi.hoisted(() => {
  const single = vi.fn();
  const from = vi.fn(() => ({ insert: () => ({ select: () => ({ single }) }) }));
  return { single, from, findActiveAgentRun: vi.fn(() => null) };
});
vi.mock('@/lib/api-auth', () => ({
  authenticateRequest: () => ({ auth: { userId: 'owner', supabase: { from } } }),
}));
vi.mock('@/lib/openai-direct', () => ({ refreshOpenAIDirectBudget: vi.fn() }));
vi.mock('@/lib/codex-subscription-allowlist', () => ({ isDynamicCodexSubscriptionUserAllowed: () => false }));
vi.mock('@/lib/billing/credits', () => ({ requireCredits: () => ({ ok: true }) }));
vi.mock('@/lib/agent-run-admission', async original => ({
  ...await original<typeof import('@/lib/agent-run-admission')>(),
  findActiveAgentRun,
}));

it.each([
  ['23503', 'agent_runs_project_id_fkey', 404],
  ['23503', 'agent_runs_user_id_fkey', 500],
  ['08006', 'connection failure', 500],
])('classifies run creation failure %s %s', async (code, reason, status) => {
  from.mockClear();
  single.mockResolvedValueOnce({ data: null, error: { code, message: `insert failed: "${reason}"` } });
  const response = await POST(new NextRequest('https://example.com/api/agent/run', {
    method: 'POST', body: JSON.stringify({ projectId: '612effa0-7e4f-4f70-be60-a8f7619f29aa', prompt: 'hello' }),
  }));
  expect(from.mock.calls).toEqual([['agent_runs']]);
  expect(response.status).toBe(status);
  if (status === 404) expect(await response.json()).toEqual({ error: 'Project not found' });
});

it.each([
  ['not-a-project-id'],
  [123],
  [{}],
  [['612effa0-7e4f-4f70-be60-a8f7619f29aa']],
  ['{612effa0-7e4f-4f70-be60-a8f7619f29aa'],
])(
  'rejects invalid project input %j before admission or media lookup',
  async projectId => {
    from.mockClear();
    findActiveAgentRun.mockClear();
    const response = await POST(new NextRequest('https://example.com/api/agent/run', {
      method: 'POST',
      body: JSON.stringify({ projectId, turnMediaSnapshotIds: ['attached-snapshot'] }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid project ID' });
    expect(from).not.toHaveBeenCalled();
    expect(findActiveAgentRun).not.toHaveBeenCalled();
  },
);

it.each([
  '612EFFA0-7E4F-4F70-BE60-A8F7619F29AA',
  '{612effa07e4f4f70be60a8f7619f29aa}',
  '612e-ffa0-7e4f-4f70-be60-a8f7-619f-29aa',
])('preserves PostgreSQL UUID spelling %s', async projectId => {
  single.mockResolvedValueOnce({
    data: null,
    error: { code: '23503', message: 'insert failed: "agent_runs_project_id_fkey"' },
  });
  const response = await POST(new NextRequest('https://example.com/api/agent/run', {
    method: 'POST', body: JSON.stringify({ projectId, prompt: 'hello' }),
  }));
  expect(response.status).toBe(404);
});
