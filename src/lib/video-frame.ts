import { execFile } from 'node:child_process'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { findFfmpeg } from './ffmpeg-runtime'
import { extractRetakeSourceFileFrames } from './video-retake-media'

export const MAX_PREVIEW_SOURCE_BYTES = 64 * 1024 * 1024
const exec = promisify(execFile)
const USER_AGENT = 'Mozilla/5.0 MakaronPreview/1.0'
// At quality 2, a high-detail 1280px square can exceed 1 MiB.
const MAX_REMOTE_JPEG_BYTES = 4 * 1024 * 1024

export interface ExtractVideoFrameOptions {
  timestamp?: number
  quality?: number
  signal?: AbortSignal
}

class PreviewScratchFull extends Error {
  constructor(readonly original: NodeJS.ErrnoException) {
    super(original.message)
  }
}

async function stageToScratch<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation
  } catch (error) {
    const fsError = error as NodeJS.ErrnoException | undefined
    if (fsError?.code === 'ENOSPC') throw new PreviewScratchFull(fsError)
    throw error
  }
}

// Write each chunk before reading the next one so concurrent previews never
// hold complete source videos or concatenated copies in memory.
async function downloadSmallSource(body: ReadableStream<Uint8Array>, path: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  const file = await stageToScratch(open(path, 'wx', 0o600))
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let failed = false
  let bytes = 0
  try {
    reader = body.getReader()
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > MAX_PREVIEW_SOURCE_BYTES) return false
      await stageToScratch(file.writeFile(chunk.value))
    }
    if (!bytes) throw new Error('Downloaded video is empty')
    return true
  } catch (error) {
    failed = true
    throw error
  } finally {
    reader?.releaseLock()
    await stageToScratch(file.close()).catch(error => {
      if (!failed) throw error
    })
  }
}

async function extractStagedFrames(response: Response, times: number[], quality: number, signal: AbortSignal): Promise<Buffer[] | null> {
  const body = response.body
  if (!body) throw new Error('Video response has no body')
  let dir: string | undefined
  let failed = false
  try {
    let sourcePath: string
    try {
      if (Number(response.headers.get('content-length')) > MAX_PREVIEW_SOURCE_BYTES) return null
      signal.throwIfAborted()
      dir = await stageToScratch(mkdtemp(join(tmpdir(), 'makaron-preview-')))
      sourcePath = join(dir, 'source.mp4')
      if (!await downloadSmallSource(body, sourcePath, signal)) return null
    } finally {
      await body.cancel().catch(() => undefined)
    }
    signal.throwIfAborted()
    return await extractRetakeSourceFileFrames(sourcePath, times, quality, signal)
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(error => {
      if (!failed) throw error
    })
  }
}

function isManagedVideoObject(url: URL): boolean {
  // Only application storage has a new remote decode path after a failed write.
  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL
  const configuredOrigin = configured && URL.canParse(configured) ? new URL(configured).origin : undefined
  return !url.username && !url.password
    && (url.origin === 'https://cdn.makaron.app' || url.origin === configuredOrigin)
    && /^\/storage\/v1\/object\/(?:public|sign)\/images\/.+\.(?:mp4|mov|webm)$/i.test(url.pathname)
    && !/%(?:25|2e|2f|5c)/i.test(url.pathname)
}

async function supportsVideoRange(url: URL, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  try {
    // A nonzero offset distinguishes seek support from a full-object 206.
    const response = await fetch(url.href, {
      headers: { 'User-Agent': USER_AGENT, Range: 'bytes=1-1', 'Accept-Encoding': 'identity' },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    })
    const range = /^bytes 1-1\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
    const size = Number(range?.[1])
    const encoding = response.headers.get('content-encoding') ?? 'identity'
    await response.body?.cancel().catch(() => undefined)
    return !response.redirected && response.status === 206 && encoding === 'identity'
      && Number.isSafeInteger(size) && size > 1
  } catch {
    signal.throwIfAborted()
    return false
  }
}

/** Seek over HTTP Range and collect one bounded JPEG per FFmpeg process. */
async function extractRemoteFrames(url: string, times: number[], quality: number, signal: AbortSignal, scratchError?: NodeJS.ErrnoException): Promise<Buffer[]> {
  try {
    signal.throwIfAborted()
    const ffmpeg = await findFfmpeg()
    const images: Buffer[] = []
    for (const time of times) {
      signal.throwIfAborted()
      // Recovery accepts video containers only. A stored playlist could issue its own requests.
      const { stdout } = await exec(ffmpeg, ['-v','error','-nostdin','-protocol_whitelist','http,https,tcp,tls,crypto',
        '-rw_timeout','15000000','-user_agent',USER_AGENT,
        ...(scratchError ? ['-seekable','1','-format_whitelist','mov,matroska,webm'] : []),
        '-ss',String(time),'-i',url,
        '-map','0:v:0','-an','-frames:v','1','-vf',"scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuvj420p",
        '-q:v',String(quality),'-threads','1','-c:v','mjpeg','-f','image2pipe','pipe:1'],
      {timeout:45_000,maxBuffer:MAX_REMOTE_JPEG_BYTES,encoding:'buffer',signal})
      signal.throwIfAborted()
      // An out-of-range seek can exit successfully without producing a frame.
      if (stdout.length < 4 || stdout.readUInt16BE(0) !== 0xffd8 || stdout.readUInt16BE(stdout.length - 2) !== 0xffd9) {
        throw new Error('Missing or incomplete JPEG')
      }
      images.push(stdout)
    }
    return images
  } catch {
    // Child-process errors include the command line and signed source URL.
    if (signal.aborted) throw new Error('Video preview cancelled or timed out')
    const message = 'Remote video frame extraction failed; check source access and seek support'
    throw scratchError ? new Error(`Video preview scratch is full (ENOSPC). ${message}`, { cause: scratchError }) : new Error(message)
  }
}

export async function extractVideoFrames(videoUrl: string, timestamps: number[], options: Omit<ExtractVideoFrameOptions, 'timestamp'> = {}): Promise<Buffer[]> {
  if (!timestamps.length || timestamps.length > 6 || timestamps.some(time => !Number.isFinite(time) || time < 0)) {
    throw new Error('Video preview requires 1–6 finite nonnegative timestamps')
  }
  const parsed = new URL(videoUrl)
  if (!['http:','https:'].includes(parsed.protocol)) throw new Error('Video preview requires an HTTP(S) source')
  const signal = AbortSignal.any([AbortSignal.timeout(120_000), ...(options.signal ? [options.signal] : [])])
  const quality = Number.isFinite(options.quality) ? Math.max(2, Math.min(31, Number(options.quality))) : 4
  signal.throwIfAborted()
  const response = await fetch(videoUrl, { headers: { 'User-Agent': USER_AGENT }, signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    signal.throwIfAborted()
    throw new Error(`Failed to download video: HTTP ${response.status}`)
  }
  try {
    const images = await extractStagedFrames(response, timestamps, quality, signal)
    signal.throwIfAborted()
    if (images) return images
  } catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof PreviewScratchFull)) throw error
    if (response.redirected || !isManagedVideoObject(parsed) || !await supportsVideoRange(parsed, signal)) {
      signal.throwIfAborted()
      throw error.original
    }
    return await extractRemoteFrames(parsed.href, timestamps, quality, signal, error.original)
  }
  return await extractRemoteFrames(videoUrl, timestamps, quality, signal)
}

/** Real videos, with exact visual-tail handling retained for small sources. */
export async function extractVideoFrame(videoUrl: string, options: ExtractVideoFrameOptions = {}): Promise<Buffer> {
  const timestamp = Number.isFinite(options.timestamp) ? Math.max(0, Number(options.timestamp)) : 0.5
  return (await extractVideoFrames(videoUrl, [timestamp], options))[0]
}
