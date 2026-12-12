// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/agent/route';

const db = vi.hoisted(() => ({
  eq: vi.fn().mockReturnThis(),
  single: vi.fn(),
  maybeSingle: vi.fn(),
  insertRun: vi.fn(),
  insertMessage: vi.fn(),
  active: vi.fn(),
  append: vi.fn(),
  credits: vi.fn(),
  attempt: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({
  authenticateRequest: () => ({
    auth: {
      userId: 'owner', apiKeyId: 'key',
      supabase: {
        from(table: string) {
          if (table === 'projects') return { select: () => db };
          if (table === 'agent_runs') return { insert: db.insertRun };
          if (table === 'messages') return { insert: db.insertMessage };
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    },
  }),
}));
vi.mock('@/lib/agent-run-admission', async original => ({
  ...await original<typeof import('@/lib/agent-run-admission')>(),
  findActiveAgentRun: db.active,
  appendAgentRunInput: db.append,
}));
vi.mock('@/lib/openai-direct', () => ({ refreshOpenAIDirectBudget: vi.fn() }));
vi.mock('@/lib/codex-subscription-allowlist', () => ({ isDynamicCodexSubscriptionUserAllowed: async () => false }));
vi.mock('@/lib/billing/credits', () => ({ requireCredits: db.credits }));
vi.mock('@/lib/agent', () => ({ runMakaronAgent: async function* () { yield { type: 'done' }; } }));
vi.mock('@/lib/agentDualWriter', () => ({}));
vi.mock('@/lib/agent-execution-runner', () => ({ runAgentExecutionAttempt: db.attempt }));

const projectId = '51209f41-ff32-49ff-92e8-02beb257d1bc';
const active = { id: 'existing', status: 'running', execution_policy: { durable: true } };
const projectFK = { code: '23503', message: 'violates foreign key constraint "agent_runs_project_id_fkey"' };

function post(body = {}) {
  return POST(new NextRequest('https://example.com/api/agent', {
    method: 'POST', body: JSON.stringify({ projectId, prompt: 'hello', headless: true, ...body }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  // The previous .single() query reported zero rows as PGRST116.
  db.single.mockResolvedValue({ data: null, error: { code: 'PGRST116', message: '0 rows' } });
  db.maybeSingle.mockResolvedValue({ data: { timeline_version: 2 }, error: null });
  db.active.mockResolvedValue(null);
  db.credits.mockResolvedValue({ ok: true });
  db.insertRun.mockResolvedValue({ error: null });
  db.attempt.mockResolvedValue({ claimed: true });
});

function expectNoWork() {
  expect(db.credits).not.toHaveBeenCalled();
  expect(db.insertRun).not.toHaveBeenCalled();
  expect(db.insertMessage).not.toHaveBeenCalled();
  expect(db.append).not.toHaveBeenCalled();
  expect(db.attempt).not.toHaveBeenCalled();
}

it.each([
  { headless: true, run: null },
  { headless: false, run: null },
  { headless: true, run: active },
])('rejects a missing or unowned project before creation or append (%j)', async ({ headless, run }) => {
  db.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
  db.active.mockResolvedValueOnce(run);
  db.insertRun.mockResolvedValue({ error: projectFK });
  const response = await post({ headless });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Project not found' });
  expect(db.eq).toHaveBeenCalledWith('id', projectId);
  expect(db.eq).toHaveBeenCalledWith('user_id', 'owner');
  expectNoWork();
});

it('keeps database failures distinct from absent projects', async () => {
  db.maybeSingle.mockResolvedValueOnce({ data: null, error: { code: '08006', message: 'connection failure' } });
  const response = await post();
  expect(response.status).toBe(500);
  expectNoWork();
});

it.each([
  [projectFK, 404],
  [{ code: '23503', message: '"agent_runs_user_id_fkey"' }, 500],
  [{ code: '08006', message: projectFK.message }, 500],
] as const)('classifies only the project deletion race as missing (%j)', async (error, status) => {
  db.insertRun.mockResolvedValueOnce({ error });
  const response = await post();
  expect(response.status).toBe(status);
  if (status === 404) expect(await response.json()).toEqual({ error: 'Project not found' });
  expect(db.insertRun).toHaveBeenCalledOnce();
  expect(db.attempt).not.toHaveBeenCalled();
});

it.each([[2, 2], [null, 1]])('starts an owned project inline with timeline_version %s', async (stored, expected) => {
  db.maybeSingle.mockResolvedValueOnce({ data: { timeline_version: stored }, error: null });
  const response = await post();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('"type":"status"');
  expect(db.credits).toHaveBeenCalledOnce();
  expect(db.maybeSingle).toHaveBeenCalledOnce();
  expect(db.attempt).toHaveBeenCalledWith(response.headers.get('X-Agent-Run-Id'), expect.objectContaining({
    timelineVersion: expected,
  }));
});

it('appends to an owned durable run without creating another run', async () => {
  db.active.mockResolvedValueOnce(active);
  const response = await post();
  expect(response.status).toBe(202);
  expect(response.headers.get('X-Agent-Run-Id')).toBe(active.id);
  expect(db.insertMessage).toHaveBeenCalledOnce();
  expect(db.append).toHaveBeenCalledOnce();
  expect(db.insertRun).not.toHaveBeenCalled();
});

it('keeps legacy conflicts before billing', async () => {
  db.active.mockResolvedValueOnce({ ...active, execution_policy: null });
  expect((await post()).status).toBe(409);
  expectNoWork();
});

it('still allows lightweight project naming before the project exists', async () => {
  db.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
  const response = await post({ nameProject: true, headless: false });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('"type":"done"');
  expect(db.active).not.toHaveBeenCalled();
  expect(db.insertRun).not.toHaveBeenCalled();
});
