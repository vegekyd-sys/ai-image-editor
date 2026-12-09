import { randomUUID } from 'node:crypto';
import { authenticateRequest } from '@/lib/api-auth';
import { MAX_EDITABLE_SVG_BYTES } from '@/lib/nano-banana-3-svg-design';
import { prepareNanoBananaSvg, publishNanoBananaSvg } from '@/lib/publish-nano-banana-3-svg';

/** Import a saved Nano Banana SVG without paying for a second model request. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await authenticateRequest(request);
  if ('error' in session) return session.error;
  const { userId, supabase } = session.auth;
  const { id: projectId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return Response.json({ error: 'Invalid project.' }, { status: 400 });
  const { data: project, error } = await supabase.from('projects').select('id')
    .eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (error || !project) return Response.json({ error: 'Project not found.' }, { status: 404 });
  if (Number(request.headers.get('content-length')) > MAX_EDITABLE_SVG_BYTES) {
    return Response.json({ error: 'The SVG is too large for the canvas.' }, { status: 413 });
  }
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: 'Supply the original SVG document.' }, { status: 400 });
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_EDITABLE_SVG_BYTES) {
        await reader.cancel();
        return Response.json({ error: 'The SVG is too large for the canvas.' }, { status: 413 });
      }
      chunks.push(value);
    }
  } catch {
    return Response.json({ error: 'The SVG upload was interrupted.' }, { status: 400 });
  }
  let prepared;
  try {
    prepared = await prepareNanoBananaSvg(Buffer.concat(chunks, bytes));
  } catch {
    return Response.json({ error: 'This SVG could not be converted into an editable canvas.', code: 'unsupported_svg_canvas' }, { status: 422 });
  }
  try {
    const result = await publishNanoBananaSvg({ supabase, userId, projectId, snapshotId: randomUUID(), prepared });
    return Response.json({ snapshotId: result.snapshotId, posterUrl: result.posterUrl, originalUrl: result.originalUrl });
  } catch {
    return Response.json({ error: 'The SVG canvas could not be saved.' }, { status: 503 });
  }
}
