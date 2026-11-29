// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { runAgentExecutionAttempt } from '@/lib/agent-execution-runner';

it.each([true, false])('only closes an exhausted run when its lease permits it (closed=%s)', async closed => {
  const query = {
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: closed ? { id: 'run' } : null, error: null }),
  };
  const admin = { from: vi.fn(() => query), rpc: vi.fn() };
  const result = await runAgentExecutionAttempt('run', {
    admin: admin as never,
    origin: 'https://example.com',
    preloadedRun: {
      id: 'run', project_id: 'project', user_id: 'owner', status: 'running',
      metadata: { executionOwnerOrigin: 'https://example.com' }, total_input_tokens: 12_000_000,
    },
  });
  expect(query.or).toHaveBeenCalledWith(expect.stringMatching(/^lease_token\.is\.null,lease_expires_at\.lt\./));
  expect(result.status).toBe(closed ? 'failed' : undefined);
  expect(admin.rpc).not.toHaveBeenCalled();
});
