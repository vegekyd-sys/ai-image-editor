# Dedicated Node Media Sandbox

`runtime: "node"` runs in a Vercel Sandbox created from
`MEDIA_SANDBOX_SNAPSHOT_ID`. It must not reuse `REMOTION_SNAPSHOT_ID`.

## Lifecycle

1. Next.js resolves project media and workspace files.
2. A Node 24 Sandbox is taken for the call: the warm one of the same user
   and project if it is idle, otherwise a fresh one from the media snapshot.
3. Agent code and inputs are copied into the Sandbox.
4. The program runs with standard Node, npm, FFmpeg, and FFprobe.
5. Outputs are copied back and persisted to Supabase/workspace.
6. The Sandbox is restored to a clean workspace and kept warm until shortly
   before its next billed minute, then stopped.

## Warm reuse

Vercel bills Sandbox memory per instance in whole minutes, and `run_code`
programs usually finish in seconds and repeat within one Agent run. Stopping
after every call paid for a full minute each time. Now a Sandbox that ended a
program normally stays available to the same user and project until about six
seconds before its next minute boundary. Holding it there never adds a billed
minute, and a reused call skips the Sandbox start.

- Scope: one user and one project. A warm Sandbox is never handed to another
  user or another project. Parallel programs each get their own Sandbox.
- Clean workspace: before the first program the runner records the files in
  `/vercel/sandbox` and `/tmp` and the running processes. Between programs
  `media-sandbox-reset.cjs` stops processes the program left behind, removes
  files it created, and recreates the input, output and work directories.
  npm packages installed on demand are kept.
- Not reused: a Sandbox whose program timed out, produced no result, or
  failed at the platform level is stopped. If a warm Sandbox stops responding,
  the call starts a fresh one.
- Off switch: `MEDIA_SANDBOX_REUSE=off` restores one Sandbox per call.
- Logs: `[media-sandbox-session] {"reused":true|false,...}` per call.

Real-Sandbox acceptance:
`MEDIA_SANDBOX_ACCEPTANCE=1 MEDIA_SANDBOX_SNAPSHOT_ID=<id> pnpm exec vitest run __tests__/mediaSandboxReuse.acceptance.test.ts`

Missing bare npm packages are installed on demand inside the disposable
Sandbox. Common packages are pinned in `scripts/create-media-sandbox-snapshot.mjs`
to reduce latency and make normal media programs reproducible.

## Default commands

- `node`, `npm`, `npx`
- `ffmpeg`, `ffprobe`
- package CLIs under `/vercel/sandbox/node_modules/.bin`
- standard system commands from `/usr/local/bin`, `/usr/bin`, and `/bin`

## Preinstalled npm packages

- FFmpeg/probing: `ffmpeg-static`, `ffprobe-static`
- Image/media: `sharp`, `canvas`, `@napi-rs/canvas`, `exifr`,
  `heic-convert`, `image-size`, `jimp`, `pngjs`
- Archives/metadata: `jszip`, `music-metadata`, `file-type`
- Agent code: `typescript`, `tsx`, `sucrase`, `esbuild`
- Previous runtime compatibility: `remotion`, `@remotion/media`,
  `@remotion/media-utils`, `@remotion/renderer`

System fonts include Noto Sans CJK, Noto Color Emoji, Liberation, and DejaVu.

## Injected programming API

- `require`, `process`, `fetch`, `console`
- `ctx` / `context`
- `inputFiles`, `inputDir`, `outputDir`, `workDir`, `workspaceDir`
- `ffmpegPath`, `ffprobePath`
- `downloadFile`, `saveOutput`, `saveToWorkspace`, `probeVideo`

## Common FFmpeg operations

- probe duration, dimensions, codecs, and streams
- exact trim/split and H.264/AAC transcode
- resize, crop, pad, rotate, and mobile-safe `yuv420p` output
- extract frames and contact sheets
- preserve, mute, replace, normalize, or mux audio
- concatenate generated chunks into a final MP4
- add overlays/subtitles and create web-compatible `faststart` files

Create a new snapshot with `pnpm run snapshot:media`, set the resulting ID as
`MEDIA_SANDBOX_SNAPSHOT_ID`, then run the real Sandbox and `makaron chat` smoke
before promoting the ID to Production.
