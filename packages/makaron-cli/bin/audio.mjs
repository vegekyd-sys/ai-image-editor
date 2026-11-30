import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

export const audioHelp = `makaron audio create --project <uuid> --request-id <uuid> --input <request.json>
makaron audio status --project <uuid> --request-id <same uuid> [--wait]
Explicit Seed Audio 1.5 models: evolink-seed-audio-1.5, -video-to-audio, -video-dubbing, -audio-separation (append the suffix to the base ID).
For a selected video range, add source_range {start,end} in seconds. For a free mix use makaron-audio-mix with title, duration_seconds and layers [{url,gain,locked}]. Use HTTPS media URLs. Text supports six ordered voices or one image. Video modes take one 4–360s MP4/MOV. Separation takes one 2–360s WAV/MP3. Details and request examples are in the CLI README.
Keep the request ID when resuming. JSON output includes permanent tracks, videos, subtitles and charged credits on completion.`

export async function runAudio(args, { baseUrl, headers }) {
  const { values: v } = parseArgs({
    args: args.slice(1),
    options: {
      project: { type: 'string' },
      'request-id': { type: 'string' },
      input: { type: 'string' },
      wait: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  const start = args[0] === 'create'
  if ((!start && args[0] !== 'status') || !v.project || !v['request-id'] || (start ? !v.input : v.input))
    throw new Error(audioHelp)
  const ids = { projectId: v.project, requestId: v['request-id'] }
  const url = baseUrl + '/api/audio/seed-1.5'
  async function call(submit) {
    const r = submit
      ? await fetch(url, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...ids, request: JSON.parse(readFileSync(v.input, 'utf8')) }),
        })
      : await fetch(url + '?' + new URLSearchParams(ids), { headers })
    const result = await r.json()
    if (!r.ok) throw new Error(result.error || 'Audio request failed; query the same request ID.')
    return result
  }
  let result = await call(start)
  while (v.wait && result.status === 'processing') {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    result = await call(false)
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.status === 'failed') process.exitCode = 1
}
