import { readFileSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { parseArgs } from 'node:util'

export const audioHelp = `makaron audio create --project <uuid> --request-id <uuid> --input <request.json>
makaron audio status --project <uuid> --request-id <same uuid> [--wait]
makaron video sound --project <uuid> --video <file|url> --start 4 --end 10 --prompt 'Say exactly "Ready."' [--voice <url>] [--request-id <uuid>] [--wait]
makaron audio separate --project <uuid> --audio <file|url> --prompt "Both voices together; ambience separately" [--request-id <uuid>] [--wait]
Explicit Seed Audio 1.5 models: evolink-seed-audio-1.5, -video-to-audio, -video-dubbing, -audio-separation (append the suffix to the base ID).
For a selected video range, add source_range {start,end} in seconds. For a free mix use makaron-audio-mix with title, duration_seconds and layers [{url,gain,locked}]. Use HTTPS media URLs. Text supports six ordered voices or one image. Video modes take one 4–360s MP4/MOV. Separation takes one 2–360s WAV/MP3. Details and request examples are in the CLI README.
Keep the request ID when resuming. JSON output includes permanent tracks, videos, subtitles and charged credits on completion.`

export async function runAudio(args, { baseUrl, headers }, uploadFile) {
  const command = args[0],
    sound = command === 'sound',
    separate = command === 'separate'
  if (!['create', 'status', 'sound', 'separate'].includes(command)) throw Error(audioHelp)
  const named = sound || separate
  const { values: v } = parseArgs({
    args: args.slice(1),
    options: {
      project: { type: 'string' },
      'request-id': { type: 'string' },
      ...(command === 'create' ? { input: { type: 'string' } } : {}),
      ...(named ? { prompt: { type: 'string' }, title: { type: 'string' } } : {}),
      ...(sound
        ? {
            video: { type: 'string' },
            start: { type: 'string' },
            end: { type: 'string' },
            voice: { type: 'string', multiple: true },
          }
        : {}),
      ...(separate ? { audio: { type: 'string' } } : {}),
      wait: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  if (
    !v.project ||
    (!named && !v['request-id']) ||
    (command === 'create' && !v.input) ||
    (named && !v.prompt?.trim())
  )
    throw Error(audioHelp)
  const ids = { projectId: v.project, requestId: v['request-id'] || randomUUID() }
  let request
  if (command === 'create') request = JSON.parse(readFileSync(v.input, 'utf8'))
  if (named) {
    const file = sound ? v.video : v.audio
    if (
      !file ||
      (sound &&
        (!v.start ||
          !v.end ||
          ![Number(v.start), Number(v.end)].every(Number.isFinite) ||
          Number(v.start) < 0 ||
          Number(v.end) - Number(v.start) < 4 ||
          Number(v.end) - Number(v.start) > 360))
    )
      throw Error(audioHelp)
    const types = sound
      ? { '.mp4': 'video/mp4', '.mov': 'video/quicktime' }
      : { '.wav': 'audio/wav', '.mp3': 'audio/mpeg' }
    let source = file
    if (!/^https:\/\//i.test(file)) {
      const mime = types[extname(file).toLowerCase()]
      if (!mime || statSync(file).size > (sound ? 200 : 90) * 1000000) throw Error(audioHelp)
      source = await uploadFile(
        baseUrl,
        headers,
        v.project,
        file,
        mime,
        separate ? { uploadKind: 'audio' } : {},
      )
      if (!source) throw Error('Source upload failed.')
    }
    request = sound
      ? {
          model: 'evolink-seed-audio-1.5-video-to-audio',
          video_urls: [source],
          source_range: { start: Number(v.start), end: Number(v.end) },
          prompt: v.prompt,
          ...(v.title ? { title: v.title } : {}),
          format: 'wav',
          sample_rate: 48000,
          ...(v.voice ? { audio_urls: v.voice } : {}),
        }
      : {
          model: 'evolink-seed-audio-1.5-audio-separation',
          audio_urls: [source],
          prompt: v.prompt,
          ...(v.title ? { title: v.title } : {}),
          format: 'wav',
          sample_rate: 48000,
        }
    console.error('Request ID: ' + ids.requestId)
  }
  const url = baseUrl + '/api/audio/seed-1.5'
  async function call(submit) {
    const r = submit
      ? await fetch(url, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...ids, request }),
        })
      : await fetch(url + '?' + new URLSearchParams(ids), { headers })
    const result = await r.json()
    if (!r.ok) throw new Error(result.error || 'Audio request failed; query the same request ID.')
    return result
  }
  let result = await call(command !== 'status')
  while (v.wait && result.status === 'processing') {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    result = await call(false)
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.status === 'failed') process.exitCode = 1
}
