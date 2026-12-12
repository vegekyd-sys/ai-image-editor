import { validateApiKey } from '@/lib/billing/api-keys';
import { getSupabaseAdmin } from '@/lib/supabase/service';
import { imageSubmissionRoot } from '@/lib/models/image-submission-journal';
import { z } from 'zod';

const uuid = z.string().uuid();
const reply = (data: object, status: number) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

// A completed provider receipt can precede publication. Only return a real,
// single PNG from the caller's own hosted MCP directory. Never submit or bill.
export async function GET(req: Request) {
  const token = req.headers.get('authorization')?.match(/^Bearer (mk_live_\S+)$/)?.[1];
  const auth = token && await validateApiKey(token, { recordUsage: false });
  if (!auth) return reply({ error: 'User API key required.' }, 401);
  const id = uuid.safeParse(new URL(req.url).searchParams.get('requestId'));
  if (!id.success) return reply({ error: 'Invalid image request ID.' }, 400);
  const storage = getSupabaseAdmin().storage.from('images');
  const root = imageSubmissionRoot('nano-banana-3', auth.userId, id.data);
  const { data } = await storage.download(root + '/receipt.json');
  const unavailable = () => reply({ status: 'unverified', requestId: id.data }, 404);
  if (!data) return unavailable();
  const receipt = await data.text().then(JSON.parse).catch(() => null);
  if (receipt?.status !== 'completed' || !uuid.safeParse(receipt.taskId).success) return unavailable();
  const path = auth.userId + '/mcp-nano-banana-3/' + receipt.taskId + '.png';
  const found = await storage.exists(path);
  if (!found.data || found.error) return unavailable();
  return reply({ status: 'completed', requestId: id.data, taskId: receipt.taskId,
    url: storage.getPublicUrl(path).data.publicUrl }, 200);
}
