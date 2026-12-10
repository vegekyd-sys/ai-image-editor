// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '@/lib/agent-tools';
import { wrapDurableIdempotentTools } from '@/lib/agent-tool-guards';

function setup(prior: { data?: unknown; error?: unknown }) {
  const execute = vi.fn().mockResolvedValue({ success: true });
  const limit = vi.fn().mockResolvedValue(prior);
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(), limit };
  const db = { from: vi.fn().mockReturnValue(query), rpc: vi.fn().mockResolvedValue({
    data: { claimed: true, operation_id: 'op' }, error: null,
  }) };
  const context = {
    userId: 'user', execution: { runId: 'run', attemptId: 'second', attemptNo: 2, inputEpoch: 3 }, supabase: db,
  } as unknown as AgentContext;
  const tools = wrapDurableIdempotentTools({ generate_image: { execute } }, context);
  return { request: tools.generate_image.execute, execute, db, query };
}

describe('Nano Banana SVG recovery', () => {
  it.each([{ data: [{ id: 'prior' }] }, { error: new Error('ledger unavailable') }])(
    'does not send a rephrased SVG request when the previous outcome is unverified',
    async prior => {
      const { request, execute, db, query } = setup(prior);
      expect(await request({ outputFormat: 'svg', model: 'gemini-3', editPrompt: 'Rephrased request' }))
        .toMatchObject({ success: false, terminal: true, errorCode: 'nano_banana_svg_submission_unverified' });
      expect(query.eq).toHaveBeenCalledWith('work_unit_key', 'nano-banana-svg:3');
      expect(query.or).toHaveBeenCalledWith('status.eq.running,and(status.eq.failed,external_task_id.not.is.null)');
      expect(query.neq).toHaveBeenCalledWith('attempt_id', 'second');
      expect(db.rpc).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    },
  );
});
