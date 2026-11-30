import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { findFfmpeg, probeVideoFile } from './ffmpeg-runtime'
import { readProviderImage } from './provider-image-preflight'
import { getSupabaseAdmin } from './supabase/service'
import { LOCAL_MIX, type Seed15Request } from './seed-audio15-contract'
import type { saveSeed15Result } from './seed-audio15-results'

const exec = promisify(execFile)
type Range = { start: number; end: number }

async function render(
  files: { url: string; video?: boolean; supplier?: boolean }[],
  make: (paths: string[], output: string) => Promise<string[]> | string[],
  extension: string,
) {
  const dir = await mkdtemp(join(tmpdir(), 'makaron-audio-edit-'))
  try {
    const paths: string[] = []
    for (const [i, file] of files.entries()) {
      const path = join(dir, 'source-' + i)
      const bytes = await readProviderImage(file.url, file.video ? 200_000_000 : 90_000_000, {
        mediaType: 'video',
        evolinkAsset: file.supplier,
      })
      await writeFile(path, bytes)
      paths.push(path)
    }
    const output = join(dir, 'output.' + extension)
    const args = await make(paths, output)
    await exec(await findFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], {
      timeout: 150_000,
      maxBuffer: 2_000_000,
    })
    const meta = await probeVideoFile(output, true)
    if (!meta.duration) throw new Error('Could not verify rendered media duration.')
    return { bytes: await readFile(output), duration: meta.duration }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
const input = (path: string) => ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'wav,mp3,mov,ogg,flac,aac,matroska,webm', '-i', path]

async function store(path: string, bytes: Buffer, contentType: string) {
  const bucket = getSupabaseAdmin().storage.from('images')
  const { error } = await bucket.upload(path, bytes, { contentType, upsert: true })
  if (error) throw new Error('Could not store edited media.')
  return bucket.getPublicUrl(path).data.publicUrl
}

export async function prepareAudioSelection(url: string, range: Range, root: string) {
  const result = await render(
    [{ url, video: true }],
    ([src], out) => [
      ...input(src),
      '-ss',
      String(range.start),
      '-t',
      String(range.end - range.start),
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '18',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      out,
    ],
    'mp4',
  )
  return store(root + '/selection.mp4', result.bytes, 'video/mp4')
}

export async function replaceAudioRange(url: string, replacement: string, range: Range) {
  return render(
    [
      { url, video: true },
      { url: replacement, supplier: true },
    ],
    async ([src, patch], out) => {
      const meta = await probeVideoFile(src, true)
      const duration = meta.duration!
      const format = 'aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo'
      const original = meta.audioCodec ? '[0:a]' + format : 'anullsrc=r=48000:cl=stereo'
      const sample = (t: number) => Math.round(t * 48000)
      const parts = [
        ...(range.start > 0 ? [original + ',apad,atrim=end_sample=' + sample(range.start)] : []),
        '[1:a]' + format + ',apad,atrim=end_sample=' + (sample(range.end) - sample(range.start)),
        ...(range.end < duration
          ? [
              original +
                ',atrim=start_sample=' +
                sample(range.end) +
                (meta.audioCodec ? '' : ':end_sample=' + sample(duration)),
            ]
          : []),
      ]
      const graph =
        parts.map((p, i) => p + ',asetpts=PTS-STARTPTS[a' + i + ']').join(';') +
        ';' +
        parts.map((_, i) => '[a' + i + ']').join('') +
        'concat=n=' +
        parts.length +
        ':v=0:a=1[mix]'
      return [
        ...input(src),
        ...input(patch),
        '-filter_complex',
        graph,
        '-map',
        '0:v:0',
        '-map',
        '[mix]',
        '-c:v',
        'copy',
        '-c:a',
        'alac',
        '-movflags',
        '+faststart',
        out,
      ]
    },
    'mp4',
  )
}

export async function renderProjectMix(
  request: Extract<Seed15Request, { model: typeof LOCAL_MIX }>,
  root: string,
): Promise<Awaited<ReturnType<typeof saveSeed15Result>>> {
  const layers = request.layers.filter((l) => l.gain > 0)
  const result = await render(
    layers,
    (paths, out) => {
      const graph =
        layers
          .map(
            (l, i) =>
              `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${l.gain},apad,atrim=duration=${request.duration_seconds}[a${i}]`,
          )
          .join(';') +
        ';' +
        layers.map((_, i) => '[a' + i + ']').join('') +
        'amix=inputs=' +
        layers.length +
        ':normalize=0[mix]'
      return [...paths.flatMap(input), '-filter_complex', graph, '-map', '[mix]', '-c:a', 'pcm_s24le', out]
    },
    'wav',
  )
  const audioUrl = await store(root + '/mix.wav', result.bytes, 'audio/wav')
  return {
    tracks: [
      {
        audioUrl,
        originalUrl: audioUrl,
        title: request.title,
        duration: result.duration,
        format: 'wav',
        sampleRate: 48000,
        subtitles: [],
        videoUrl: undefined,
        videoDuration: result.duration,
        trackType: 'mix',
      },
    ],
    billedSeconds: 0,
    providerBilledSeconds: 0,
    trackSeconds: result.duration,
    providerCredits: 0,
  }
}
