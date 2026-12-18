// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { extractVideoFrame, extractVideoFrames, MAX_PREVIEW_SOURCE_BYTES } from '@/lib/video-frame'

const mocks = vi.hoisted(() => ({ exec: vi.fn(), local: vi.fn() }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: mocks.exec }) }
})
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open), mkdtemp: vi.fn(fs.mkdtemp), rm: vi.fn(fs.rm) }
})
vi.mock('@/lib/ffmpeg-runtime', () => ({ findFfmpeg: async () => '/ffmpeg' }))
vi.mock('@/lib/video-retake-media', () => ({ extractRetakeSourceFileFrames: mocks.local }))

const externalUrl = 'https://example.com/source.mp4'
const managedUrl = 'https://cdn.makaron.app/storage/v1/object/sign/images/user/video.mp4?token=test-signature'
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
const noSpace = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' })

function rangeResponse() {
  return new Response('i', { status: 206, headers: { 'Content-Range': 'bytes 1-1/5' } })
}

function failSourceWrite(error: Error = noSpace) {
  const close = vi.fn().mockResolvedValue(undefined)
  const writeFile = vi.fn().mockRejectedValue(error)
  vi.mocked(open).mockResolvedValueOnce({ writeFile, close } as never)
  return { writeFile, close }
}

describe('bounded video previews', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.exec.mockResolvedValue({ stdout: jpeg, stderr: Buffer.alloc(0) })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('streams a small source once and shares the measured tail across the entire batch', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('video', {
      status: 206, headers: { 'Content-Length': '5', 'Content-Range': 'bytes 0-4/5' },
    }))
    mocks.local.mockImplementation(async (sourcePath: string) => {
      expect(await readFile(sourcePath, 'utf8')).toBe('video')
      return [Buffer.from('a'), Buffer.from('b')]
    })
    const frames = await extractVideoFrames(externalUrl, [1, 4])
    expect(fetch).toHaveBeenCalledOnce()
    expect(mocks.local).toHaveBeenCalledOnce()
    const [sourcePath, times, quality] = mocks.local.mock.calls[0]
    expect([times, quality]).toEqual([[1, 4], 4])
    await expect(stat(dirname(sourcePath))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(frames.map(frame => frame.toString())).toEqual(['a', 'b'])
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('cancels a declared 1GB body without reading or staging it and performs serial remote seeks', async () => {
    const pull = vi.fn()
    const cancel = vi.fn()
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { headers: { 'Content-Length': '1006856019' } }))
    const frames = await extractVideoFrames(externalUrl, [103, 110])
    expect(pull).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
    expect(mkdtemp).not.toHaveBeenCalled()
    expect(mocks.local).not.toHaveBeenCalled()
    expect(frames).toEqual([jpeg, jpeg])
    expect(mocks.exec).toHaveBeenCalledTimes(2)
    expect(mocks.exec.mock.calls[0][1]).toContain('103')
    expect(mocks.exec.mock.calls[1][1]).toContain('110')
    expect(mocks.exec.mock.calls[0][2]).toMatchObject({ timeout: 45_000, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' })
  })

  it('bounds a chunked response and removes the partial copy before remote extraction', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
        controller.enqueue(new Uint8Array(MAX_PREVIEW_SOURCE_BYTES))
      },
      cancel,
    }, { highWaterMark: 0 })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream))
    mocks.exec.mockImplementationOnce(async () => {
      const [sourcePath] = vi.mocked(open).mock.calls[0]
      await expect(stat(dirname(String(sourcePath)))).rejects.toMatchObject({ code: 'ENOENT' })
      return { stdout: jpeg }
    })
    await expect(extractVideoFrame(externalUrl, { timestamp: 3 })).resolves.toEqual(jpeg)
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.local).not.toHaveBeenCalled()
    expect(mocks.exec).toHaveBeenCalledOnce()
  })

  it('recovers a write ENOSPC after closing, cancelling and removing its partial source', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let close = vi.fn()
    vi.mocked(open).mockImplementationOnce(async (path, flags, mode) => {
      const file = await actual.open(path, flags, mode)
      close = vi.spyOn(file, 'close')
      vi.spyOn(file, 'writeFile').mockRejectedValueOnce(noSpace)
      return file
    })
    const cancel = vi.fn()
    const body = new ReadableStream({ start: c => c.enqueue(new Uint8Array([1])), cancel }, { highWaterMark: 0 })
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(body))
      .mockImplementationOnce(async () => {
        const [sourcePath] = vi.mocked(open).mock.calls[0]
        expect(String(sourcePath)).toMatch(/\/source\.mp4$/)
        expect(close).toHaveBeenCalledOnce()
        expect(cancel).toHaveBeenCalledOnce()
        await expect(stat(dirname(String(sourcePath)))).rejects.toMatchObject({ code: 'ENOENT' })
        expect(rm).toHaveBeenCalledExactlyOnceWith(dirname(String(sourcePath)), { force: true, recursive: true })
        return rangeResponse()
      })
    await expect(extractVideoFrames(managedUrl, [0, 1, 2, 3, 4, 5])).resolves.toEqual(Array(6).fill(jpeg))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1]).toMatchObject([managedUrl, { redirect: 'error', headers: { Range: 'bytes=1-1' } }])
    expect(mocks.local).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledOnce()
    expect(mocks.exec).toHaveBeenCalledTimes(6)
    for (const [, args] of mocks.exec.mock.calls) {
      expect(args).toContain('http,https,tcp,tls,crypto')
      expect(args).toContain('mov,matroska,webm')
      expect(args.at(-1)).toBe('pipe:1')
    }
  })

  it.each(['mkdtemp', 'open', 'close'])('recovers a staging %s ENOSPC', async operation => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video')).mockResolvedValueOnce(rangeResponse())
    if (operation === 'mkdtemp') vi.mocked(mkdtemp).mockRejectedValueOnce(noSpace)
    if (operation === 'open') vi.mocked(open).mockRejectedValueOnce(noSpace)
    if (operation === 'close') {
      const close = vi.fn().mockRejectedValue(noSpace)
      vi.mocked(open).mockResolvedValueOnce({ writeFile: vi.fn(), close } as never)
    }
    await expect(extractVideoFrame(managedUrl, { timestamp: 0 })).resolves.toEqual(jpeg)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(mocks.local).not.toHaveBeenCalled()
    expect(mocks.exec).toHaveBeenCalledOnce()
    expect(rm).toHaveBeenCalledTimes(operation === 'mkdtemp' ? 0 : 1)
  })

  it('keeps the first write error if close, body cancellation and directory cleanup also fail', async () => {
    const { close } = failSourceWrite()
    close.mockRejectedValue(new Error('close failed'))
    const cancel = vi.fn().mockRejectedValue(new Error('cancel failed'))
    const body = new ReadableStream({ start: c => c.enqueue(new Uint8Array([1])), cancel }, { highWaterMark: 0 })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body))
    vi.mocked(rm).mockRejectedValueOnce(new Error('cleanup failed'))
    try {
      await expect(extractVideoFrame(externalUrl)).rejects.toBe(noSpace)
      expect(close).toHaveBeenCalledOnce()
      expect(cancel).toHaveBeenCalledOnce()
      expect(mocks.exec).not.toHaveBeenCalled()
    } finally {
      const [dir] = vi.mocked(rm).mock.calls[0] ?? []
      if (dir) await rm(dir, { force: true, recursive: true })
    }
  })

  it.each([
    externalUrl,
    'https://cdn.makaron.app.example.com/storage/v1/object/public/images/user/video.mp4',
    'https://cdn.makaron.app@external.example/storage/v1/object/public/images/user/video.mp4',
    'https://cdn.makaron.app/storage/v1/object/public/images/user/playlist.m3u8',
  ])('never passes an ineligible source to FFmpeg after ENOSPC (%s)', async url => {
    failSourceWrite()
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video'))
    await expect(extractVideoFrame(url)).rejects.toBe(noSpace)
    expect(fetch).toHaveBeenCalledOnce()
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('does not retry a managed URL whose original download redirected', async () => {
    failSourceWrite()
    const response = new Response('video')
    Object.defineProperty(response, 'redirected', { value: true })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response)
    await expect(extractVideoFrame(managedUrl)).rejects.toBe(noSpace)
    expect(fetch).toHaveBeenCalledOnce()
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it.each([
    [200, ''],
    [206, 'bytes 0-4/5'],
    [206, 'bytes 2-2/5'],
    [401, ''],
    [416, 'bytes */5'],
  ])('preserves ENOSPC if the Range probe gets HTTP %s and Content-Range %s', async (status, range) => {
    failSourceWrite()
    const cancel = vi.fn()
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video')).mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), { status, headers: { 'Content-Range': range } }),
    )
    await expect(extractVideoFrame(managedUrl)).rejects.toBe(noSpace)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('preserves ENOSPC and hides probe errors that contain signed URLs', async () => {
    failSourceWrite()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video')).mockRejectedValueOnce(new Error(managedUrl))
    await expect(extractVideoFrame(managedUrl)).rejects.toBe(noSpace)
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('does not retry other filesystem errors', async () => {
    const denied = Object.assign(new Error('write denied'), { code: 'EACCES' })
    failSourceWrite(denied)
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video'))
    await expect(extractVideoFrame(managedUrl)).rejects.toBe(denied)
    expect(fetch).toHaveBeenCalledOnce()
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('does not retry ENOSPC from the response stream or local decoder', async () => {
    const stream = new ReadableStream({ start: c => c.error(noSpace) })
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(stream))
      .mockResolvedValueOnce(new Response('video'))
    mocks.local.mockRejectedValueOnce(noSpace)
    await expect(extractVideoFrame(managedUrl)).rejects.toBe(noSpace)
    await expect(extractVideoFrame(managedUrl)).rejects.toBe(noSpace)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('redacts signed URLs and stops the batch at the first failed seek', async () => {
    failSourceWrite()
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video')).mockResolvedValueOnce(rangeResponse())
    mocks.exec.mockRejectedValueOnce(Object.assign(new Error('command ' + managedUrl), { stderr: managedUrl }))
    await expect(extractVideoFrames(managedUrl, [0, 1])).rejects.toMatchObject({
      message: 'Video preview scratch is full (ENOSPC). Remote video frame extraction failed; check source access and seek support',
      cause: noSpace,
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(mocks.exec).toHaveBeenCalledOnce()
  })

  it.each([Buffer.alloc(0), jpeg.subarray(0, 3)])('rejects missing or incomplete remote JPEG %j', async stdout => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x', { headers: { 'Content-Length': '1000000000' } }))
    mocks.exec.mockResolvedValueOnce({ stdout })
    await expect(extractVideoFrame(externalUrl)).rejects.toThrow('Remote video frame extraction failed')
  })

  it.each([[], [NaN], [-1], [0, 1, 2, 3, 4, 5, 6]].map(times => ({ times })))('validates timestamps before touching the source ($times)', async ({ times }) => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    await expect(extractVideoFrames(managedUrl, times)).rejects.toThrow('1–6 finite nonnegative timestamps')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('aborts before touching the source after the Agent is stopped', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const controller = new AbortController()
    controller.abort()
    await expect(extractVideoFrame(managedUrl, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not start recovery if the caller aborts during the staging write', async () => {
    const controller = new AbortController()
    failSourceWrite().writeFile.mockImplementationOnce(async () => {
      controller.abort()
      throw noSpace
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video'))
    await expect(extractVideoFrame(managedUrl, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(rm).toHaveBeenCalledOnce()
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('does not start FFmpeg if the caller aborts during the Range probe', async () => {
    const controller = new AbortController()
    failSourceWrite()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video')).mockImplementationOnce(async (_url, options) => {
      controller.abort()
      options?.signal?.throwIfAborted()
      return rangeResponse()
    })
    await expect(extractVideoFrame(managedUrl, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(mocks.exec).not.toHaveBeenCalled()
  })

  it('passes cancellation to the active process and stops later seeks', async () => {
    const controller = new AbortController()
    failSourceWrite()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('video')).mockResolvedValueOnce(rangeResponse())
    mocks.exec.mockImplementationOnce(async (_binary, _args, options) => {
      controller.abort()
      expect(options.signal.aborted).toBe(true)
      return { stdout: jpeg }
    })
    await expect(extractVideoFrames(managedUrl, [0, 1], { signal: controller.signal })).rejects.toThrow('cancelled or timed out')
    expect(mocks.exec).toHaveBeenCalledOnce()
  })
})
