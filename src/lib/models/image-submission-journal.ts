import { createHash } from 'node:crypto';
import { getSupabaseAdmin } from '../supabase/service';

type Receipt = { taskId: string; status: string };

export function imageSubmissionRoot(folder: string, userId: string, requestId: string) {
  const id = createHash('sha256').update(`${userId}\0${requestId}`).digest('hex');
  return `workspace/${userId}/${folder}/${id}`;
}

/** Atomically claim a stable server-side request. Keep hashes and provider receipts only. */
export function createImageSubmissionJournal<T extends Receipt>(
  folder: 'kling-image4' | 'flux31-image' | 'nano-banana-3',
  userId: string,
  requestId: string,
  makeError: (message: string, taskId?: string) => Error,
) {
  if (!userId || !requestId || requestId.length > 200) throw makeError('A stable authenticated request ID is required; nothing was submitted.');
  const root = imageSubmissionRoot(folder, userId, requestId);
  const bucket = getSupabaseAdmin().storage.from('images');
  return {
    claim: async (request: { endpoint: string; body: unknown }) => {
      const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const { error } = await bucket.upload(`${root}/intent.json`, JSON.stringify({ fingerprint, endpoint: request.endpoint, createdAt: new Date().toISOString() }), { contentType: 'application/json', upsert: false });
      if (!error) return;
      const existing = await bucket.download(`${root}/receipt.json`);
      let receipt: T | undefined;
      try { if (existing.data) receipt = JSON.parse(await existing.data.text()); } catch { /* retain uncertain state */ }
      throw makeError(receipt
        ? `This request already has a ${receipt.status} receipt; no new generation or debit was started.`
        : 'Request claim exists or could not be confirmed; do not submit again. Inspect the durable intent before recovery.', receipt?.taskId);
    },
    save: async (receipt: T) => {
      const { error } = await bucket.upload(`${root}/receipt.json`, JSON.stringify({ ...receipt, updatedAt: new Date().toISOString() }), { contentType: 'application/json', upsert: true });
      if (error) throw makeError('Could not save the accepted task receipt.', receipt.taskId);
    },
  };
}
