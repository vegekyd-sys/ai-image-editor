import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queryMioTask, submitMioTask, MIO_Z_IMAGE } from '@/lib/miorouter'
import { generateWithMuleRouterQwenEdit } from '@/lib/mulerouter-image'
import { createMuleRouterVideoTask } from '@/lib/mulerouter-video'

const request = vi.fn()
beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
  vi.stubEnv('MIOROUTER_API_KEY', 'mio-only')
  vi.stubEnv('MULEROUTER_API_KEY', 'legacy-only')
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('preserves signed Mio references inline before submitting once, without sharing credentials with storage', async () => {
  const image = () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })
  request.mockResolvedValueOnce(image()).mockResolvedValueOnce(Response.json({
    code: '200', output: { task_id: 'task_x', task_status: 'SUCCEEDED', image_url: 'https://files.miorouter.com/output' },
  })).mockResolvedValueOnce(image())
  await generateWithMuleRouterQwenEdit(['https://files.miorouter.com/x?signature=private', 'https://cdn.makaron.app/z.png'], 'edit')
  expect(request.mock.calls[0][1].headers).toBeUndefined()
  expect(JSON.parse(request.mock.calls[1][1].body).input.payload).toEqual({
    image: 'data:image/png;base64,AQ==', image_2: 'https://cdn.makaron.app/z.png', prompt: 'edit',
  })
  expect(request.mock.calls[2][1].headers).toBeUndefined()
})

it('never falls back to MuleRouter or repeats a rejected paid submission', async () => {
  request.mockResolvedValueOnce(Response.json({ code: 'monthly_budget_exceeded' }, { status: 429 }))
  await expect(createMuleRouterVideoTask({ model: 'prime', resolution: '480p', images: [], prompt: 'test' }))
    .rejects.toMatchObject({ code: 'PROVIDER_REJECTED' })
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer mio-only')
})

it('does not use the legacy key for new jobs when Mio is not configured', async () => {
  vi.stubEnv('MIOROUTER_API_KEY', '')
  await expect(submitMioTask(MIO_Z_IMAGE, {})).rejects.toThrow('MIOROUTER_API_KEY')
  expect(request).not.toHaveBeenCalled()
})

it('retries a transient read on the same task and recognizes cancellation', async () => {
  request.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json({
    code: 'upstream_error', output: { task_id: 'task_x', task_status: 'CANCELED' },
  }))
  await expect(queryMioTask(MIO_Z_IMAGE, 'task_x')).resolves.toMatchObject({ status: 'failed' })
  expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual(
    Array(2).fill(['https://api.miorouter.com/vendors/mtree/Zimage1.0_pro/v1/generation/task_x', 'GET']))
})

it.each([
  { task_id: 'task_other', task_status: 'RUNNING' },
  { task_id: 'task_x', task_status: 'SUCCEEDED' },
  { task_id: 'task_x', task_status: 'SUCCEEDED', image_url: 'https://wrong.example/x' },
  { task_id: 'task_x', task_status: 'UNKNOWN' },
])('rejects inconsistent task receipts %j', async output => {
  request.mockResolvedValueOnce(Response.json({ code: '200', output }))
  await expect(queryMioTask(MIO_Z_IMAGE, 'task_x')).rejects.toThrow()
})
