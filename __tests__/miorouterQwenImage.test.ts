// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createMioQwenImageBackend } from '@/lib/models/miorouter-qwen-image';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('recognizes a failed MioRouter task with HTTP 200 and a provider error code', async () => {
  const taskId = 'task_mio_failed';
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: '200', output: { task_id: taskId, task_status: 'PENDING' } }))
    .mockResolvedValueOnce(Response.json({
      code: 'upstream_error',
      output: { task_id: taskId, task_status: 'FAILED', code: 'upstream_error' },
    }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MIOROUTER_API_KEY', 'fixture-key');
  const saveReceipt = vi.fn();
  const backend = createMioQwenImageBackend('qwen-image-3.0');

  await expect(backend.generate({ prompt: 'A drawing.', onMioQwenImageReceipt: saveReceipt })).rejects.toMatchObject({
    taskId,
    message: expect.stringContaining('FAILED (upstream_error)'),
  });
  expect(saveReceipt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId }));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[0][1].method).toBe('POST');
  expect(fetchMock.mock.calls[1][0]).toMatch(/\/generation\/task_mio_failed$/);
});
