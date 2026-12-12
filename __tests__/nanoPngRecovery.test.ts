// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/mcp/nano-png/route';
import { imageSubmissionRoot } from '@/lib/models/image-submission-journal';

const storage = vi.hoisted(() => ({
  download: vi.fn(), exists: vi.fn(), getPublicUrl: vi.fn(),
}));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({ storage: { from: () => storage } }) }));
vi.mock('@/lib/billing/api-keys', () => ({ validateApiKey: async (key: string) => key === 'mk_live_test' && { userId: 'owner' } }));
const id = '22222222-2222-4222-8222-222222222222';
const taskId = '33333333-3333-4333-8333-333333333333';
const get = (key = 'mk_live_test', requestId = id) =>
  GET(new Request('https://example.com/api/mcp/nano-png?requestId=' + requestId, { headers: { authorization: 'Bearer ' + key } }));
beforeEach(() => {
  vi.resetAllMocks();
  storage.download.mockResolvedValue({ data: new Blob([JSON.stringify({ taskId, status: 'completed' })]) });
});
it('requires a user key and a valid ID before looking at storage', async () => {
  expect((await get('mk_live_bad')).status).toBe(401);
  expect((await get('mk_live_test','invalid')).status).toBe(400);
  expect(storage.download).not.toHaveBeenCalled();
});
it('does not invent a download when the receipt precedes publication', async () => {
  storage.exists.mockResolvedValue({ data: false });
  expect((await get()).status).toBe(404);
  expect(storage.getPublicUrl).not.toHaveBeenCalled();
});
it('only uses the authenticated user’s journal and existing original', async () => {
  storage.exists.mockResolvedValue({ data: true });
  storage.getPublicUrl.mockReturnValue({ data: { publicUrl: 'https://example.com/original.png' } });
  const response = await get();
  expect(storage.download).toHaveBeenCalledWith(imageSubmissionRoot('nano-banana-3', 'owner', id) + '/receipt.json');
  expect(storage.exists).toHaveBeenCalledWith('owner/mcp-nano-banana-3/' + taskId + '.png');
  expect(await response.json()).toEqual({ status: 'completed', requestId: id, taskId, url: 'https://example.com/original.png' });
});
