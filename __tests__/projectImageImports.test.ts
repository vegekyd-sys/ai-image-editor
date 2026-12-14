// @vitest-environment node
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/projects/create/route';
import { prepareAgentImageTransport } from '@/lib/agent-image-transport';

const db = vi.hoisted(() => ({
  owned: vi.fn(async () => ({ data: { id: 'owned' } as { id: string } | null })),
  insertProject: vi.fn(async () => ({ error: null })),
  insertSnapshot: vi.fn(async (_row: { image_url: string; sort_order: number }) => ({ error: null })),
  updateCover: vi.fn(() => ({ eq: vi.fn() })),
  rpc: vi.fn(async () => ({ data: 7 })),
  upload: vi.fn(async () => ({ error: null })),
}));
vi.mock('@/lib/api-auth', () => ({
  authenticateRequest: async () => ({ auth: { userId: 'user', supabase: {
    from: (table: string) => table === 'snapshots' ? { insert: db.insertSnapshot } : {
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: db.owned }) }) }),
      insert: db.insertProject, update: db.updateCover,
    },
    rpc: db.rpc,
    storage: { from: () => ({
      upload: db.upload, getPublicUrl: () => ({ data: { publicUrl: 'https://cdn.makaron.app/uploaded.png' } }),
    }) },
  } } }),
}));

const project = '44444444-4444-4444-8444-444444444444';
const root = 'https://cdn.makaron.app/storage/v1/object/public/images/user/other-project/';
const missing = root + 'absent.png?version=private';
const others = Array.from({ length: 5 }, (_, i) => root + i + '.jpg');
const post = (body: object) => POST(new NextRequest('http://localhost/api/projects/create', {
  method: 'POST', body: JSON.stringify(body),
}));

function expectNoWrites() {
  for (const call of [db.insertProject, db.rpc, db.upload, db.insertSnapshot, db.updateCover]) {
    expect(call).not.toHaveBeenCalled();
  }
}

describe('project image imports', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === missing
      ? Response.json({ code: 'NoSuchKey', statusCode: '404' }, { status: 400 })
      : new Response(new Uint8Array([255]), { status: 206 })));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each([true, false])('rejects the whole batch before any writes (append: %s)', async append => {
    const res = await post(append
      ? { _addToProject: project, imageUrls: [missing, ...others] }
      : { imageUrls: [...others, missing] });
    const pos = append ? 1 : 6;
    expect({ status: res.status, projects: db.insertProject.mock.calls.length, snapshots: db.insertSnapshot.mock.calls.length })
      .toEqual({ status: 400, projects: 0, snapshots: 0 });
    const body = await res.json();
    expect(body).toMatchObject({ code: 'IMAGE_NOT_FOUND', error: expect.stringContaining('Image ' + pos) });
    expect(body.error).toMatch(/re-upload/i);
    expect(JSON.stringify(body)).not.toContain('absent.png');
    expectNoWrites();
  });

  it('checks later batches even if the server ignores Range on successful reads', async () => {
    const urls = Array.from({ length: 10 }, (_, i) => root + i + '.png');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === missing
      ? new Response(null, { status: 404 })
      : new Response(new Uint8Array([255]), { status: 200 })));
    const res = await post({ imageUrls: [...urls, missing] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Image 11');
    expectNoWrites();
  });

  it('checks ownership before contacting storage', async () => {
    db.owned.mockResolvedValueOnce({ data: null });
    expect((await post({ _addToProject: project, imageUrl: missing })).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('checks a mixed batch before uploading earlier inline or external images', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    const res = await post({
      imageUrls: [null, 'https://assets.example.test/image.jpg', missing],
      imageBase64s: ['data:image/jpeg;base64,YQ=='],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Image 3');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(missing, {
      redirect: 'error', cache: 'no-store', headers: { Range: 'bytes=0-0' }, signal: expect.any(AbortSignal),
    });
    expectNoWrites();
  });

  it.each([400, 403, 429, 503, 'timeout'])('keeps %s distinct from a missing key', async status => {
    if (typeof status === 'string') vi.mocked(fetch).mockRejectedValueOnce(new Error('timeout'));
    else vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: 'unavailable' }, { status }));
    const res = await post({ imageUrl: missing });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'IMAGE_CHECK_FAILED', error: expect.stringMatching(/try again/i) });
    expectNoWrites();
  });

  it('only probes exact managed public image objects', async () => {
    const configured = root.replace('cdn.makaron.app', 'storage.example.test') + 'image.png';
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example.test');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ statusCode: 404, message: 'Object not found' }, { status: 400 }));
    const res = await post({ imageUrls: [
      'https://untrusted.example.test/?next=' + missing,
      missing.replace('cdn.', 'fakecdn.'),
      missing.replace('https://', 'https://user@'),
      missing.replace('https:', 'http:'),
      missing.replace('public/images/', 'sign/images/'),
      missing.replace('public/images/', 'public/other/'),
      configured,
    ] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Image 7');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(configured, expect.any(Object));
    expectNoWrites();
  });

  it.each([true, false])('preserves order and decodable cross-project originals (append: %s)', async append => {
    const original = await sharp({ create: { width: 720, height: 1280, channels: 3, background: '#13579b' } })
      .jpeg().toBuffer();
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => init.headers
      ? new Response(new Uint8Array(original.subarray(0, 1)), { status: 206 })
      : new Response(new Uint8Array(original), { headers: { 'content-type': 'image/jpeg' } })));
    const imageUrls = [...others, others[0]];
    const res = await post({ imageUrls, ...(append ? { _addToProject: project } : {}) });
    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(db.upload).not.toHaveBeenCalled();
    expect(db.insertSnapshot.mock.calls.map(([row]) => [row.image_url, row.sort_order]))
      .toEqual(imageUrls.map((url, index) => [url, (append ? 7 : 0) + index]));
    const { snapshots } = await res.json();
    const [prepared] = await prepareAgentImageTransport([{ source: snapshots[0].imageUrl }]);
    const decoded = Buffer.from(prepared.source.split(',')[1], 'base64');
    expect(decoded.equals(original)).toBe(true);
    const { info } = await sharp(decoded).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([720, 1280]);
  });

  it('still normalizes ordinary external images and accepts inline uploads', async () => {
    const url = 'https://assets.example.test/image.png';
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
    const res = await post({ imageUrls: [url], imageBase64s: [null, 'data:image/png;base64,' + bytes.toString('base64')] });
    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url);
    expect(db.upload).toHaveBeenCalledTimes(2);
    expect(db.insertSnapshot).toHaveBeenCalledTimes(2);
  });
});
