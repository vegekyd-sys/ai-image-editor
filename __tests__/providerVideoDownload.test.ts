import { afterEach, expect, it, vi } from 'vitest'
import { downloadProviderVideo } from '@/lib/provider-video-download'

afterEach(() => { vi.unstubAllGlobals() })

it.each([
  [403, 'application/octet-stream', '<Error>Expired</Error>'],
  [404, 'application/xml', '<Error>Not found</Error>'],
  [200, 'application/xml', '<Error>Expired</Error>'],
  [200, 'video/mp4', ''],
] as const)('rejects provider error bodies before storage (%d %s)', async (status, type, body) => {
  const fetcher = vi.fn().mockResolvedValue(new Response(body, { status, headers: { 'Content-Type': type } }))
  vi.stubGlobal('fetch', fetcher)
  await expect(downloadProviderVideo('https://files.miorouter.com/video')).rejects.toThrow()
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('preserves binary video bytes', async () => {
  const bytes = new Uint8Array([0, 0, 0, 32, 102, 116, 121, 112])
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(bytes)))
  await expect(downloadProviderVideo('https://files.miorouter.com/video')).resolves.toEqual(bytes)
})
