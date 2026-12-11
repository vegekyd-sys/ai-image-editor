import { execFile } from 'child_process'
import { existsSync } from 'fs'
import path from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

async function commandExists(command: string): Promise<boolean> {
  try {
    await execFileAsync(command, ['-version'], { timeout: 2000 })
    return true
  } catch {
    return false
  }
}

function firstExisting(paths: string[]): string | null {
  for (const p of paths) {
    if (p && existsSync(p)) return p
  }
  return null
}

export async function findFfmpeg(): Promise<string> {
  if (await commandExists('ffmpeg')) return 'ffmpeg'

  let packagePath = ''
  try {
    packagePath = require('ffmpeg-static') || ''
  } catch {
    packagePath = ''
  }

  const found = firstExisting([
    packagePath,
    path.resolve(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg'),
    path.resolve(process.cwd(), 'node_modules/.pnpm/ffmpeg-static@5.3.0/node_modules/ffmpeg-static/ffmpeg'),
    path.resolve(process.cwd(), 'node_modules/.pnpm/ffmpeg-static@5.2.0/node_modules/ffmpeg-static/ffmpeg'),
  ])
  if (found) return found

  throw new Error('ffmpeg not found - install ffmpeg-static or add ffmpeg to PATH')
}

export async function findFfprobe(): Promise<string> {
  if (await commandExists('ffprobe')) return 'ffprobe'

  throw new Error('ffprobe not found on PATH')
}

export interface VideoProbe {
  duration: number | null
  width?: number
  height?: number
  fps?: number
  frameCount?: number
  codec?: string
  audioCodec?: string
  format?: unknown
  streams?: unknown[]
}

export interface AudioLoudnessMeasurement {
  integratedLufs: number
  truePeakDbfs: number
}

export function parseEbur128Summary(output: string): AudioLoudnessMeasurement | null {
  const integrated = output.match(/Integrated loudness:\s*[\r\n]+\s*I:\s*(-?\d+(?:\.\d+)?)\s+LUFS/i)
  const truePeak = output.match(/True peak:\s*[\r\n]+\s*Peak:\s*(-?\d+(?:\.\d+)?)\s+dBFS/i)
  if (!integrated || !truePeak) return null
  return {
    integratedLufs: Number(integrated[1]),
    truePeakDbfs: Number(truePeak[1]),
  }
}

export async function measureAudioLoudness(input: string): Promise<AudioLoudnessMeasurement> {
  const ffmpegPath = await findFfmpeg()
  let stderr = ''
  try {
    const result = await execFileAsync(ffmpegPath, [
      '-hide_banner',
      '-nostats',
      '-i', input,
      '-map', '0:a:0',
      '-af', 'ebur128=peak=true',
      '-f', 'null',
      '-',
    ], { timeout: 120_000, maxBuffer: 12 * 1024 * 1024 })
    stderr = result.stderr
  } catch (error) {
    stderr = typeof (error as { stderr?: unknown }).stderr === 'string'
      ? (error as { stderr: string }).stderr
      : ''
  }
  const measurement = parseEbur128Summary(stderr)
  if (!measurement) throw new Error('FFmpeg did not return an EBU R128 loudness summary')
  return measurement
}

function parseFps(value?: string): number | undefined {
  if (!value || value === '0/0') return undefined
  const [num, den] = value.split('/').map(Number)
  if (!num || !den) return undefined
  return num / den
}

function parseDuration(value?: string): number | null {
  if (!value) return null
  const match = value.match(/(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!match) return null
  const [, hours, minutes, seconds] = match
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
}

function runVideoProbe(command: string, args: string[], maxBuffer: number, signal?: AbortSignal, input?: Buffer) {
  const execution = execFileAsync(command, args, { timeout: 30_000, maxBuffer, signal })
  if (input) {
    // A header-only probe can close stdin before consuming the entire file.
    execution.child.stdin?.on('error', () => {})
    execution.child.stdin?.end(input)
  }
  return execution
}

async function probeVideoFileWithFfmpeg(file: string | Buffer, localOnly: boolean, signal?: AbortSignal): Promise<VideoProbe> {
  const ffmpegPath = await findFfmpeg()
  try {
    // Header inspection intentionally exits without an output. Decoding the
    // whole video was both expensive and discarded metadata on success.
    await runVideoProbe(ffmpegPath, ['-hide_banner', ...probeInputArgs(file, localOnly), '-i', typeof file === 'string' ? file : 'pipe:0'],
      10 * 1024 * 1024, signal, Buffer.isBuffer(file) ? file : undefined)
  } catch (e) {
    signal?.throwIfAborted()
    const stderr = typeof (e as { stderr?: unknown }).stderr === 'string'
      ? (e as { stderr: string }).stderr
      : ''
    const duration = parseDuration(stderr.match(/Duration:\s*([^,\n]+)/)?.[1])
    const sizeMatch = stderr.match(/Video:.*?,\s*(\d+)x(\d+)[,\s]/)
    const fpsMatch = stderr.match(/Video:[^\r\n]*?([\d.]+) fps/)
    const codecMatch = stderr.match(/Video:\s*([^\s,(]+)/)
    const audioMatch = stderr.match(/Audio:\s*([^\s,(]+)/)
    return {
      duration,
      width: sizeMatch ? Number(sizeMatch[1]) : undefined,
      height: sizeMatch ? Number(sizeMatch[2]) : undefined,
      fps: fpsMatch ? Number(fpsMatch[1]) : undefined,
      codec: codecMatch?.[1],
      audioCodec: audioMatch?.[1],
    }
  }
  return { duration: null }
}

function probeInputArgs(file: string | Buffer, localOnly: boolean): string[] {
  if (Buffer.isBuffer(file)) return ['-protocol_whitelist', 'pipe']
  return localOnly ? ['-protocol_whitelist', 'file,pipe'] : []
}

export async function probeVideoFile(file: string | Buffer, localOnly = false, signal?: AbortSignal): Promise<VideoProbe> {
  signal?.throwIfAborted()
  const ffprobePath = await findFfprobe().catch(() => null)
  if (!ffprobePath) return probeVideoFileWithFfmpeg(file, localOnly, signal)

  const { stdout } = await runVideoProbe(ffprobePath, [
    '-v', 'error',
    ...probeInputArgs(file, localOnly),
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    typeof file === 'string' ? file : 'pipe:0',
  ], 10 * 1024 * 1024, signal, Buffer.isBuffer(file) ? file : undefined)

  const parsed = JSON.parse(stdout)
  const streams = Array.isArray(parsed.streams) ? parsed.streams : []
  const video = streams.find((s: Record<string, unknown>) => s.codec_type === 'video') as Record<string, unknown> | undefined
  const audio = streams.find((s: Record<string, unknown>) => s.codec_type === 'audio') as Record<string, unknown> | undefined
  const duration = Number(parsed.format?.duration ?? video?.duration)

  return {
    duration: Number.isFinite(duration) ? duration : null,
    width: typeof video?.width === 'number' ? video.width : undefined,
    height: typeof video?.height === 'number' ? video.height : undefined,
    fps: parseFps(String(video?.avg_frame_rate || video?.r_frame_rate || '')),
    frameCount: Number(video?.nb_frames) > 0 ? Number(video?.nb_frames) : undefined,
    codec: typeof video?.codec_name === 'string' ? video.codec_name : undefined,
    audioCodec: typeof audio?.codec_name === 'string' ? audio.codec_name : undefined,
    format: parsed.format,
    streams,
  }
}
