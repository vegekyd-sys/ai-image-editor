import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { findFfmpeg } from './ffmpeg-runtime'
import { readProviderImage } from './provider-image-preflight'

/** Inspect downloaded bytes. FFmpeg never opens caller-controlled URLs. */
export async function inspectProviderMedia(url: string, kind: 'audio' | 'video', maxBytes: number, mioAsset = false) {
  const bytes = await readProviderImage(url, maxBytes, { falAsset: true, ...(mioAsset ? { muleAsset: true } : {}), mediaType: kind === 'video' ? 'video' : undefined })
  const ffmpeg = await findFfmpeg()
  const dir = await mkdtemp(join(tmpdir(), 'provider-media-'))
  try {
    const file = join(dir, 'source')
    await writeFile(file, bytes)
    let log = ''
    try {
      await promisify(execFile)(ffmpeg, ['-hide_banner', '-protocol_whitelist', 'file,pipe', '-i', file], { timeout: 15_000, maxBuffer: 512 * 1024 })
    } catch (error) {
      log = (error as { stderr?: string }).stderr ?? ''
    }
    const clock = log.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    return {
      seconds: clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : NaN,
      formats: log.match(/Input #0, (.+), from /)?.[1]?.split(',') ?? [],
      fps: Number(log.match(/Video:.*?\b(\d+(?:\.\d+)?) fps/)?.[1]),
      hasAudio: /Stream .*Audio:/.test(log),
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
