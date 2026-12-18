// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sandbox } from '@vercel/sandbox'
import { findFfmpeg } from '@/lib/ffmpeg-runtime'
import { runNodeMediaCode } from '@/lib/media-sandbox'
import * as workspace from '@/lib/workspace'

vi.mock('@vercel/sandbox', () => ({ Sandbox: { create: vi.fn() } }))

let root: string
const remote = '/vercel/sandbox'
const local = (file: string) => file.replace(remote, root)
const reads: string[] = []
const save = vi.fn<typeof workspace.writeFile>()
const run = (code: string) => runNodeMediaCode({
  code, mediaItems: [], projectId: 'project', userId: 'user', supabase: {},
})

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sandbox-outputs-'))
  reads.length = 0
  vi.stubEnv('MAKARON_WORKSPACE_CACHE_DIR', root)
  vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', 'vercel')
  save.mockReset().mockResolvedValue({ success: true, storageUrl: 'https://example.com/output' })
  vi.spyOn(workspace, 'writeFile').mockImplementation(save)
  const ffmpeg = await findFfmpeg()
  // Exercise the actual uploaded runner, with isolated directories and no npm/network.
  vi.mocked(Sandbox.create).mockResolvedValue({
    sandboxId: 'sb_local',
    mkDir: async (file: string) => mkdir(local(file), { recursive: true }),
    writeFiles: async (files: { path: string; content: Buffer | string }[]) => {
      for (const file of files) await writeFile(local(file.path), file.content)
    },
    runCommand: async () => {
      const runner = (await readFile(path.join(root, 'media-sandbox-runner.cjs'), 'utf8'))
        .replace(remote, root)
        .replace("openRequire('ffmpeg-static')", JSON.stringify(ffmpeg))
        .replace("openRequire('ffprobe-static')", 'null')
      let exitCode = 0
      try {
        execFileSync(process.execPath, ['-e', runner], { cwd: root, stdio: 'pipe' })
      } catch { exitCode = 1 }
      return { exitCode, stderr: async () => '' }
    },
    readFile: async ({ path: file }: { path: string }) => {
      reads.push(path.basename(file))
      return createReadStream(local(file))
    },
    stop: async () => {},
  } as never)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

const scratch = `
  const fs = require('fs');
  const raw = outputDir + '/frames.rgb';
  fs.writeFileSync(raw, '');
  fs.truncateSync(raw, 1080 * 1920 * 3);
`

describe.each(['vercel', 'local'])('%s output selection', executor => {
  beforeEach(() => { vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', executor) })

  it('keeps RGB24 scratch frames out of text analysis', async () => {
    save.mockResolvedValue({ success: false, error: '<html>413 Request Entity Too Large</html>' })
    const result = await run(scratch + `
      fs.writeFileSync(outputDir + '/debug.jpg', 'preview');
      for (let n = 1; n < 21; n++) fs.linkSync(raw, outputDir + '/' + n + '.rgb');
      return { type: 'text', content: 'done' }
    `)
    expect({ reads: reads.filter(f => f.endsWith('.rgb')), writes: save.mock.calls.length, outputs: result.outputs })
      .toEqual({ reads: [], writes: 0, outputs: [] })
    expect(result).toMatchObject({ type: 'text', content: 'done' })
  })

  it('keeps explicit saveOutput in a text result and ignores other files', async () => {
    const result = await run(scratch + `
      const jpg = outputDir + '/still.jpg';
      fs.writeFileSync(jpg, 'still');
      await saveOutput(jpg, 'analysis/still.jpg', 'image/jpeg');
      return { type: 'text', content: 'done' }
    `)
    expect(result.type).toBe('text')
    expect(save).toHaveBeenCalledTimes(1)
    expect(result.outputs).toMatchObject([{ workspacePath: 'analysis/still.jpg' }])
    expect(reads).not.toContain('frames.rgb')
  })

  it.each([false, true])('delivers a playable MP4 without raw intermediates (explicit: %s)', async explicit => {
    const result = await run(scratch + `
      require('child_process').execFileSync(ffmpegPath, [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10',
        '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outputDir + '/final.mp4',
      ]);
      if (${explicit}) {
        fs.writeFileSync(outputDir + '/debug.jpg', 'preview');
        await saveOutput(outputDir + '/final.mp4', 'media/final.mp4');
        return {type: 'video', file: 'final.mp4'};
      }
    `)
    expect(result.type, result.content).toBe('video')
    if (explicit) expect(result.primaryOutput?.workspacePath).toBe('media/final.mp4')
    expect(reads).not.toContain('debug.jpg')
    expect(result.primaryOutput).toMatchObject({ duration: 1, width: 160, height: 120, contentType: 'video/mp4' })
    expect(reads).not.toContain('frames.rgb')
    expect(save).toHaveBeenCalledTimes(1)
    const frames = execFileSync(await findFfmpeg(), ['-v', 'error', '-xerror', '-i', 'pipe:0', '-f', 'framemd5', '-'], {
      input: save.mock.calls[0][1], encoding: 'utf8',
    })
    expect(frames.match(/^0,/gm)).toHaveLength(10)
  })

  it('preserves direct workspace saves outside the implicit media list', async () => {
    const result = await run(scratch + `
      await saveToWorkspace('analysis/frames.csv', 'n,pts', 'text/csv');
      return {type: 'text', content: 'analysis'};
    `)
    expect(result.outputs).toMatchObject([{ workspacePath: 'analysis/frames.csv', contentType: 'text/csv' }])
    expect(save).toHaveBeenCalledTimes(1)
    expect(reads).not.toContain('frames.rgb')
  })

  it('preserves explicit non-media sources, skips undeclared media and deduplicates nested saves', async () => {
    const result = await run(scratch + `
      fs.writeFileSync(outputDir + '/debug.jpg', 'preview');
      const saved = await saveOutput(raw, 'analysis/source.rgb');
      return {type: 'files', outputs: [{path: saved}]};
    `)
    expect(result.outputs).toMatchObject([{ workspacePath: 'analysis/source.rgb' }])
    expect(reads).not.toContain('debug.jpg')
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][1].length).toBe(6220800)
  })

  it('matches workspace-only descriptors and relative path strings', async () => {
    const result = await run(scratch + `
      await saveOutput(raw, 'analysis/source.rgb');
      fs.writeFileSync(outputDir + '/notes.txt', 'ok');
      return {type: 'files', outputs: [{workspacePath: 'analysis/source.rgb'}, 'notes.txt']};
    `)
    expect(result.outputs).toMatchObject([{ workspacePath: 'analysis/source.rgb' }, { contentType: 'text/plain' }])
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('rejects oversized files before reading them for retrieval or upload', async () => {
    const result = await run(scratch + `
      fs.truncateSync(raw, 500 * 1024 * 1024 + 1);
      return { type: 'files', outputPath: 'frames.rgb' };
    `)
    expect(result).toMatchObject({type: 'error', content: expect.stringContaining('500 MiB')})
    expect(reads).not.toContain('frames.rgb')
    expect(save).not.toHaveBeenCalled()
  })

  it('surfaces workspace refusal instead of reporting a saved file or retrying', async () => {
    save.mockResolvedValue({ success: false, error: '<html>413 Request Entity Too Large</html>' })
    const result = await run(scratch + "return {type:'files', outputs:[{path: raw}]}")
    expect(result).toMatchObject({ type: 'error', outputs: [], content: expect.stringContaining('413') })
    expect(result.content).not.toContain('<html>')
    expect(save).toHaveBeenCalledTimes(1)
  })
})

it.each(['truncated', 'grew', 'missing', 'disk error'])('does not replay the VM locally when retrieval fails (%s)', async failure => {
  const output = remote + '/agent-outputs/file.png'
  const manifest = {
    result: { type: 'image', path: output },
    outputs: [{ path: output, relativePath: 'file.png', size: 2 }],
  }
  const stop = vi.fn(async () => {})
  vi.mocked(Sandbox.create).mockResolvedValue({
    mkDir: async () => {}, writeFiles: async () => {}, stop,
    runCommand: async () => ({ exitCode: 0, stderr: async () => '' }),
    readFile: async ({ path: file }: { path: string }) => {
      if (file !== output) return Readable.from(Buffer.from(JSON.stringify(manifest)))
      if (failure === 'disk error') throw new Error('ENOSPC')
      if (failure === 'missing') return null
      return Readable.from(Buffer.alloc(failure === 'grew' ? 3 : 1))
    },
  } as never)
  const result = await run(`return { type: 'text', content: 'unexpected local replay' }`)
  expect(result).toMatchObject({ type: 'error', content: expect.stringMatching(/retrieval failed/) })
  expect(stop).toHaveBeenCalledTimes(1)
  expect(save).not.toHaveBeenCalled()
})
