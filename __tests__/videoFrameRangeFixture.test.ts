// @vitest-environment node
import { execFile } from 'node:child_process'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createContactSheet } from '@/lib/contact-sheet'
import { findFfmpeg } from '@/lib/ffmpeg-runtime'
import { extractVideoFrames } from '@/lib/video-frame'

vi.mock('node:child_process', async importOriginal => {
  const childProcess = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  const execFile = Object.assign(vi.fn(childProcess.execFile), {
    [promisify.custom]: vi.fn(promisify(childProcess.execFile)),
  })
  return { ...childProcess, execFile }
})

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open) }
})

const exec = promisify(execFile)
const times = [0, 1.5, 6, 13.5, 22, 27.45]
const managedPath = '/storage/v1/object/public/images/fixture/source.mp4'
const noSpace = Object.assign(new Error('ENOSPC: no space left on device, write'), {
  code: 'ENOSPC', syscall: 'write',
})
let fixtureDir: string
let fixturePath: string
let video: Buffer<ArrayBuffer>

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'makaron-video-range-fixture-'))
  fixturePath = join(fixtureDir, 'fixture.mp4')
  // Keep moov at the end to exercise byte seeks. Audio outlasts the video.
  await exec(await findFfmpeg(), [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=20:duration=27.5',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=29',
    '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-g', '20',
    '-crf', '24', '-c:a', 'aac', fixturePath,
  ], { timeout: 60_000 })
  video = await readFile(fixturePath)
}, 65_000)

afterAll(async () => {
  if (fixtureDir) await rm(fixtureDir, { force: true, recursive: true })
})

function fullResponse() {
  return new Response(video, {
    status: 206,
    headers: { 'Content-Length': String(video.length), 'Content-Range': `bytes 0-${video.length - 1}/${video.length}` },
  })
}

async function decode(jpeg: Buffer) {
  return sharp(jpeg, { failOn: 'warning' }).raw().toBuffer({ resolveWithObject: true })
}

async function verifyContactSheet(frames: Buffer[], moments: number[]) {
  const sheet = await createContactSheet(
    frames.map((image, index) => ({ image, label: `#${index + 1} ${moments[index].toFixed(1)}s` })),
    720, 1280,
  )
  const result = await decode(sheet)
  expect(result.info.width).toBe(Math.round(360 * 720 / 1280) * moments.length)
  expect(result.info.height).toBe(394)
}

it('decodes a real small-source preview and clamps audio padding to the visual tail', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(fullResponse())
  try {
    const frames = await extractVideoFrames(`https://cdn.makaron.app${managedPath}`, [0, 27.45, 29])
    const [first, last, padded] = await Promise.all(frames.map(decode))
    expect([first.info.width, first.info.height]).toEqual([720, 1280])
    expect(first.data.equals(last.data)).toBe(false)
    expect(padded.data.equals(last.data)).toBe(true)
    expect(fetch).toHaveBeenCalledOnce()
  } finally {
    fetch.mockRestore()
  }
}, 25_000)

it('fully decodes the recovered FFmpeg stdout JPEGs and contact sheet with mocked HTTP', async () => {
  const url = `https://cdn.makaron.app${managedPath}`
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    if (options?.redirect === 'error') {
      return new Response(video.subarray(1, 2), {
        status: 206, headers: { 'Content-Range': `bytes 1-1/${video.length}` },
      })
    }
    return fullResponse()
  })
  const childProcess = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  const nativeExec = promisify(childProcess.execFile)
  try {
    const moments = times
    const normal = await extractVideoFrames(url, moments)
    vi.mocked(open).mockResolvedValueOnce({
      writeFile: vi.fn().mockRejectedValue(noSpace), close: vi.fn(),
    } as never)
    // Keep the real demuxer, decode, filter and stdout options. Substitute
    // only the input transport because this test also runs without loopback.
    vi.mocked(exec).mockImplementation((binary, args, options) => {
      if (!args?.includes(url)) return nativeExec(binary, args, options)
      const localArgs = [...args]
      for (const flag of ['-rw_timeout', '-user_agent', '-seekable']) {
        const index = localArgs.indexOf(flag)
        if (index >= 0) localArgs.splice(index, 2)
      }
      localArgs[localArgs.indexOf('http,https,tcp,tls,crypto')] = 'file'
      localArgs[localArgs.indexOf(url)] = fixturePath
      return nativeExec(binary, localArgs, options)
    })
    const recovered = await extractVideoFrames(url, moments)
    expect(recovered).toHaveLength(moments.length)
    for (const [index, jpeg] of recovered.entries()) {
      const [actual, expected] = await Promise.all([decode(jpeg), decode(normal[index])])
      expect(actual.info).toEqual(expected.info)
      expect(actual.data.equals(expected.data)).toBe(true)
    }
    await verifyContactSheet(recovered, moments)
  } finally {
    vi.mocked(exec).mockReset()
    fetch.mockRestore()
  }
}, 25_000)

async function startRangeServer() {
  const requests: Array<{ start: number; range?: string }> = []
  const server = createServer((request, response) => {
    const range = request.headers.range
    const match = range && /^bytes=(\d+)-(\d*)$/.exec(range)
    const start = match ? Number(match[1]) : 0
    const end = match?.[2] ? Math.min(Number(match[2]), video.length - 1) : video.length - 1
    if (request.url?.split('?')[0] !== managedPath) {
      response.writeHead(404).end()
      return
    }
    if ((range && !match) || start > end) {
      response.writeHead(416, { 'Content-Range': `bytes */${video.length}` }).end()
      return
    }
    requests.push({ start, range })
    response.writeHead(206, {
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${video.length}`,
      'Content-Length': end - start + 1,
      'Content-Type': 'video/mp4',
    }).end(video.subarray(start, end + 1))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing Range fixture port')
  return { server, origin: `http://127.0.0.1:${address.port}`, requests }
}

function closeServer(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

it.skipIf(process.env.VIDEO_FRAME_RANGE_FIXTURE !== '1').each([
  { count: 6, moments: times },
  { count: 4, moments: [times[0], times[2], times[4], times[5]] },
])('recovers $count JPEGs from a real Range server after source.mp4 ENOSPC', async ({ count, moments }) => {
  const { server, origin, requests } = await startRangeServer()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin)
  vi.stubEnv('http_proxy', '')
  vi.stubEnv('HTTP_PROXY', '')
  try {
    const url = origin + managedPath + '?fixture-signature=test'
    const normal = await extractVideoFrames(url, moments)
    expect(requests).toHaveLength(1)
    requests.length = 0

    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let partialDir: string | undefined
    vi.mocked(open).mockImplementationOnce(async (path, flags, mode) => {
      const file = await fs.open(path, flags, mode)
      partialDir = dirname(String(path))
      const write = file.writeFile.bind(file)
      vi.spyOn(file, 'writeFile').mockImplementationOnce(write).mockRejectedValueOnce(noSpace)
      return file
    })
    const recovered = await extractVideoFrames(url, moments)
    expect(recovered).toHaveLength(count)
    expect(partialDir).toBeDefined()
    await expect(stat(partialDir!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(requests[0]).toEqual({ start: 0, range: undefined })
    expect(requests[1]).toEqual({ start: 1, range: 'bytes=1-1' })
    expect(requests.slice(2).some(request => request.start > 1)).toBe(true)

    const decoded = await Promise.all(recovered.map(decode))
    for (const [index, actual] of decoded.entries()) {
      const expected = await decode(normal[index])
      expect(actual.info).toEqual(expected.info)
      expect(actual.data.equals(expected.data)).toBe(true)
    }
    await verifyContactSheet(recovered, moments)
  } finally {
    vi.unstubAllEnvs()
    await closeServer(server)
  }
}, 45_000)
