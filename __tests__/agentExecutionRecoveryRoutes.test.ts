// @vitest-environment node
import { createClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/cron/agent-executions/route';
import { GET as getRun } from '@/app/api/agent/run/[id]/route';
import { getSupabaseAdmin } from '@/lib/supabase/service';
import { dispatchAgentExecutionAttempt } from '@/lib/agent-execution-dispatch';
import { runAgentExecutionAttempt } from '@/lib/agent-execution-runner';

const callbacks = vi.hoisted(() => [] as Array<() => Promise<void>>);
vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: (callback: () => Promise<void>) => callbacks.push(callback),
}));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: () => ({ auth: { userId: 'owner' } }) }));
vi.mock('@/lib/agent-execution-dispatch', () => ({ dispatchAgentExecutionAttempt: vi.fn() }));
vi.mock('@/lib/agent-execution-runner', () => ({ runAgentExecutionAttempt: vi.fn() }));

afterEach(() => {
  callbacks.length = 0;
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('wakes a due outage retry on a status poll and skips a future retry or active lease', async () => {
  vi.useFakeTimers();
  const now = Date.parse('2026-12-11T04:30:00Z');
  const run = {
    id: 'run', status: 'running', user_id: 'owner',
    started_at: '2026-12-11T04:29:59Z',
    execution_policy: { durable: true },
    next_attempt_at: new Date(now + 1000).toISOString(),
    lease_expires_at: null as string | null,
    metadata: { lastHandoff: { providerOutageRetry: true } },
  };
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return Response.json(url.pathname.endsWith('/agent_runs') ? run : []);
  });
  vi.mocked(getSupabaseAdmin).mockReturnValue(createClient('https://db.test.example', 'synthetic-key', {
    global: { fetch }, auth: { persistSession: false },
  }));
  const request = new NextRequest('https://poll.test.example/api/agent/run/run?events=true&view=stream');
  const params = { params: Promise.resolve({ id: run.id }) };

  vi.setSystemTime(now);
  expect((await getRun(request, params)).status).toBe(200);
  expect(callbacks).toHaveLength(0);
  vi.setSystemTime(now + 1000);
  run.lease_expires_at = new Date(now + 10_000).toISOString();
  expect((await getRun(request, params)).status).toBe(200);
  expect(callbacks).toHaveLength(0);
  run.lease_expires_at = null;
  expect((await getRun(request, params)).status).toBe(200);
  expect(callbacks).toHaveLength(1);
  await callbacks[0]();
  expect(dispatchAgentExecutionAttempt).toHaveBeenCalledWith('run', 'https://poll.test.example');
});

it('drains an outage batch with a separate quota while both ordinary recovery slots stay available', async () => {
  vi.stubEnv('CRON_SECRET', 'cron-test');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-11T04:30:00Z'));
  const dueOutages = Array.from({ length: 8 }, (_, index) => ({ id: `outage-${index + 1}` }));
  const regularRuns = [{ id: 'regular-due' }, { id: 'regular-expired-lease' }, { id: 'regular-later' }];
  const requestedLimits: number[] = [];
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const limit = Number(url.searchParams.get('limit'));
    const filter = url.searchParams.get('or')!;
    expect(url.searchParams.get('status')).toBe('eq.running');
    expect(url.searchParams.get('order')).toBe('next_attempt_at.asc.nullslast');
    expect(filter).toContain(`next_attempt_at.lte.${new Date().toISOString()}`);
    requestedLimits.push(limit);
    const isOutage = filter.includes('providerOutageRetry.eq.true');
    expect(filter).toContain(isOutage ? 'lease_expires_at.is.null' : 'providerOutageRetry.is.null');
    return Response.json((isOutage ? dueOutages : regularRuns).splice(0, limit));
  });
  vi.mocked(getSupabaseAdmin).mockReturnValue(createClient('https://db.test.example', 'synthetic-key', {
    global: { fetch }, auth: { persistSession: false },
  }));
  const request = new NextRequest('https://cron.test.example/api/cron/agent-executions', {
    headers: { authorization: 'Bearer cron-test' },
  });
  const first = await GET(request);
  expect(await first.json()).toEqual({ scheduled: 6, runIds: [
    'regular-due', 'regular-expired-lease', 'outage-1', 'outage-2', 'outage-3', 'outage-4',
  ] });
  vi.setSystemTime(new Date('2026-12-11T04:31:00Z'));
  const second = await GET(request);
  expect(await second.json()).toEqual({ scheduled: 5, runIds: [
    'regular-later', 'outage-5', 'outage-6', 'outage-7', 'outage-8',
  ] });
  expect(requestedLimits).toEqual([2, 4, 2, 4]);
  await Promise.all(callbacks.map(callback => callback()));
  expect(vi.mocked(runAgentExecutionAttempt).mock.calls.map(([runId]) => runId)).toEqual([
    'regular-due', 'regular-expired-lease', 'outage-1', 'outage-2', 'outage-3', 'outage-4',
    'regular-later', 'outage-5', 'outage-6', 'outage-7', 'outage-8',
  ]);
});
