// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/remotion/export/route';
import { fixedSpringTailCard, springTailCard } from './fixtures/remotionSpringTailCard';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  insert: vi.fn(),
  readFile: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: async () => ({ auth: { userId: 'owner' } }) }));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ from: mocks.from }) }));
vi.mock('@/lib/workspace', () => ({ readFile: mocks.readFile }));

const path = 'project/code/tail-card.json';
const exportRequest = (outputType = 'video') => new NextRequest('http://localhost/api/remotion/export', {
  method: 'POST',
  body: JSON.stringify({ projectId: 'project', designPath: path, outputType }),
});

function mockJobQuery(status?: 'completed' | 'queued') {
  const job = { id: 'export', project_id: 'project', user_id: 'owner', status: status || 'queued' };
  const jobQuery = {
    select: () => jobQuery,
    eq: () => jobQuery,
    filter: () => jobQuery,
    in: () => jobQuery,
    order: () => jobQuery,
    limit: async () => ({ data: status ? [job] : [] }),
    insert: mocks.insert.mockReturnValue({ select: () => ({ single: async () => ({ data: job }) }) }),
  };
  const projectQuery = {
    select: () => projectQuery,
    eq: () => projectQuery,
    maybeSingle: async () => ({ data: { id: 'project', user_id: 'owner' } }),
  };
  mocks.from.mockImplementation(table => {
    if (table === 'projects') return projectQuery;
    if (table === 'remotion_export_jobs') return jobQuery;
    throw new Error(`Unexpected table ${table}`);
  });
}

describe('Remotion spring export admission', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('REMOTION_EXPORT_INLINE_AFTER', 'false');
    mocks.readFile.mockResolvedValue({ content: JSON.stringify(springTailCard) });
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, 'queued'] as const)('rejects a full video before queue mutation when the reusable status is %s', async status => {
    mockJobQuery(status);
    const response = await POST(exportRequest());
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: expect.stringContaining('Remotion spring() at line 3') });
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('queues the same draft after it has been corrected', async () => {
    mockJobQuery();
    mocks.readFile.mockResolvedValue({ content: JSON.stringify(fixedSpringTailCard) });
    const response = await POST(exportRequest());
    expect(response.status).toBe(200);
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it('reuses a completed export and admits an early still', async () => {
    mockJobQuery('completed');
    expect(await (await POST(exportRequest())).json()).toMatchObject({ status: 'completed' });
    expect(mocks.insert).not.toHaveBeenCalled();

    mockJobQuery();
    expect((await POST(exportRequest('image'))).status).toBe(200);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ output_type: 'image' }));
  });
});
