// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as exportDesign } from '@/app/api/remotion/export/route';
import { POST as materializeDesign } from '@/app/api/media/materialize/route';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import { runNextRemotionExportJob } from '@/lib/remotion-export';
import { imageProps, legacyImageDesign } from './fixtures/remotionRequiredImageProps';

const mocks = vi.hoisted(() => ({
  files: new Map<string, string>(),
  from: vi.fn(),
  insert: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
  resolveVideoUrls: vi.fn(),
  rpc: vi.fn(),
  auth: vi.fn(),
}));

vi.mock('@/lib/video-url-resolver', () => ({ resolveVideoUrlsInCode: mocks.resolveVideoUrls }));
vi.mock('@/lib/api-auth', () => ({ authenticateRequest: mocks.auth }));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock('@/lib/workspace', () => ({
  readFile: vi.fn(async (path: string) => mocks.files.has(path) ? { content: mocks.files.get(path) } : null),
  writeFile: vi.fn(async (path: string, content: string) => {
    mocks.files.set(path, content);
    return { success: true, storageUrl: `https://workspace.test/${path}` };
  }),
}));

const designPath = 'project/drafts/legacy-design.json';
const options = { toolCallId: 'test', messages: [], context: {} };

function makeTools() {
  const ctx = {
    userId: 'owner', projectId: 'project', snapshotImages: [imageProps.cover, imageProps.schema],
    supabase: { from: mocks.from, rpc: mocks.rpc },
  } as unknown as AgentContext;
  return createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never);
}

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/remotion/export', {
    method: 'POST', body: JSON.stringify({ projectId: 'project', ...body }),
  });
}

describe('Remotion image binding admission', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('REMOTION_EXPORT_INLINE_AFTER', 'false');
    mocks.files.clear();
    mocks.files.set(designPath, JSON.stringify(legacyImageDesign));
    mocks.auth.mockResolvedValue({ auth: { userId: 'owner' } });
    mocks.rpc.mockResolvedValue({ data: 0 });
    mocks.upsert.mockResolvedValue({ error: null });
    mocks.insert.mockImplementation((row: Record<string, unknown>) => ({
      select: () => ({ single: async () => ({ data: { ...row, id: 'job', status: 'rendering' } }) }),
    }));
    mocks.from.mockImplementation((table: string) => {
      const query = {
        select: () => query, eq: () => query, order: () => query,
        filter: () => query, in: () => query,
        update: (value: unknown) => { mocks.update(value); return query; },
        limit: async () => ({ data: [] }),
        maybeSingle: async () => ({
          data: table === 'projects' ? { id: 'project', user_id: 'owner' } : { design_path: designPath },
        }),
        insert: mocks.insert, upsert: mocks.upsert,
      };
      return query;
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('run_code rejects the missing binding and autosaves after resolving the original timeline images', async () => {
    const run = makeTools().run_code.execute!;
    const { code, width, height } = legacyImageDesign;
    expect(await run({ runtime: 'composition', code, composition: { width, height } }, options))
      .toMatchObject({ content: expect.stringContaining('"cover", "schema"') });
    expect([...mocks.files.keys()]).toEqual([designPath]);

    const result = await run({
      runtime: 'composition', code,
      composition: { width, height, props: { cover: '<<<media_1>>>', schema: '<<<media_2>>>' } },
    }, options) as { code_path: string };
    expect(JSON.parse(mocks.files.get(result.code_path)!)).toMatchObject({ props: imageProps });
  });

  it('publish_draft checks an already saved design and admits the repaired design', async () => {
    const publish = makeTools().publish_draft.execute!;
    expect(await publish({ design_path: designPath }, options)).toMatchObject({
      success: false, error: expect.stringContaining('"cover", "schema"'),
    });
    mocks.files.set(designPath, JSON.stringify({ ...legacyImageDesign, props: imageProps }));
    expect(await publish({ design_path: designPath }, options)).toMatchObject({ success: true, published: true });
  });

  it('materialize_media publish+design_path rejects before queuing and can retry after a binding repair', async () => {
    const materialize = makeTools().materialize_media.execute!;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await materialize({ design_path: designPath, publish: true }, options)).toMatchObject({
        success: false, error: expect.stringContaining('"cover", "schema"'),
      });
    }
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();

    mocks.files.set(designPath, JSON.stringify({ ...legacyImageDesign, props: imageProps }));
    expect(await materialize({ design_path: designPath, publish: true }, options)).toMatchObject({
      success: true, jobId: 'job',
    });
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it.each([
    [exportDesign, { designPath }],
    [exportDesign, { snapshotId: 'legacy-snapshot' }],
    [materializeDesign, { design_path: designPath, publish: true }],
  ])('returns 422 before creating an export job for a persisted design', async (post, body) => {
    const response = await post(request(body));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: expect.stringContaining('"cover", "schema"') });
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('rejects a job queued by an older app before resolving or preparing media', async () => {
    mocks.rpc.mockReturnValue({ maybeSingle: async () => ({
      data: { id: 'legacy-job', project_id: 'project', user_id: 'owner', design_path: designPath },
    }) });
    await expect(runNextRemotionExportJob()).rejects.toThrow('"cover", "schema"');
    expect(mocks.resolveVideoUrls).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed', error: expect.stringContaining('"cover", "schema"'),
    }));
  });

  it('admits a persisted design that guards its optional images', async () => {
    const code = legacyImageDesign.code.replace(
      '<Cover src={props.cover} />', '{props.cover && <Cover src={props.cover} />}',
    ).replace('<Still src={props.schema} />', '{props.schema && <Still src={props.schema} />}');
    mocks.files.set(designPath, JSON.stringify({ ...legacyImageDesign, code }));
    expect((await exportDesign(request({ designPath }))).status).toBe(200);
    expect(mocks.insert).toHaveBeenCalledOnce();
  });
});
