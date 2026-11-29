// @vitest-environment node
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/agent/run/route';

const { single, from } = vi.hoisted(() => {
  const single = vi.fn();
  const from = vi.fn(() => ({ insert: () => ({ select: () => ({ single }) }) }));
  return { single, from };
});
vi.mock('@/lib/api-auth', () => ({
  authenticateRequest: () => ({ auth: { userId: 'owner', supabase: { from } } }),
}));
vi.mock('@/lib/openai-direct', () => ({ refreshOpenAIDirectBudget: vi.fn() }));
vi.mock('@/lib/codex-subscription-allowlist', () => ({ isDynamicCodexSubscriptionUserAllowed: () => false }));
vi.mock('@/lib/billing/credits', () => ({ requireCredits: () => ({ ok: true }) }));
vi.mock('@/lib/agent-run-admission', async original => ({
  ...await original<typeof import('@/lib/agent-run-admission')>(),
  findActiveAgentRun: () => null,
}));

it.each([
  ['23503', 'agent_runs_project_id_fkey', 404],
  ['23503', 'agent_runs_user_id_fkey', 500],
  ['08006', 'connection failure', 500],
])('classifies run creation failure %s %s', async (code, reason, status) => {
  from.mockClear();
  single.mockResolvedValueOnce({ data: null, error: { code, message: `insert failed: "${reason}"` } });
  const response = await POST(new NextRequest('https://example.com/api/agent/run', {
    method: 'POST', body: JSON.stringify({ projectId: 'missing', prompt: 'hello' }),
  }));
  expect(from.mock.calls).toEqual([['agent_runs']]);
  expect(response.status).toBe(status);
  if (status === 404) expect(await response.json()).toEqual({ error: 'Project not found' });
});
