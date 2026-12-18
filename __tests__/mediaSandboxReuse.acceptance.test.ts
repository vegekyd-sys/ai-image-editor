// @vitest-environment node
/**
 * Real Vercel Sandbox acceptance for warm reuse of the Node media runtime.
 * Skipped unless explicitly enabled; creates a handful of one-minute Sandboxes.
 *
 * Run from a checkout linked to the Vercel project (`.vercel/project.json`)
 * with the Vercel CLI logged in:
 *   MEDIA_SANDBOX_ACCEPTANCE=1 MEDIA_SANDBOX_SNAPSHOT_ID=snap_xxx \
 *     pnpm exec vitest run __tests__/mediaSandboxReuse.acceptance.test.ts
 */
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { afterAll, describe, expect, it, vi } from 'vitest'

// Outside a request there is no after(); the test process itself keeps idle timers alive.
vi.mock('next/server', () => ({ after: () => {} }))

const enabled = process.env.MEDIA_SANDBOX_ACCEPTANCE === '1'
const tempDirs: string[] = []
const projectId = `acceptance-${Date.now()}`

const MAKE_CLIP = `
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');
const out = path.join(outputDir, 'clip.mp4');
execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=15', '-pix_fmt', 'yuv420p', out]);
const probe = await probeVideo(out);
return {type: 'video', path: out, contentType: 'video/mp4', bytes: fs.statSync(out).size, width: probe.width, codec: probe.codec,
  inputs: fs.readdirSync(inputDir), inputText: inputFiles[0] ? fs.readFileSync(inputFiles[0].inputPath, 'utf8') : null};
`

const LEAVE_RESIDUE = `
const {spawn} = require('child_process');
const fs = require('fs');
const path = require('path');
fs.writeFileSync('stray-in-cwd.txt', 'x');
fs.writeFileSync('/tmp/makaron-acceptance-stray.txt', 'x');
fs.writeFileSync(path.join(workDir, 'stray-in-work.txt'), 'x');
fs.writeFileSync(path.join(outputDir, 'stray-output.txt'), 'x');
const child = spawn('sleep', ['600'], {detached: true, stdio: 'ignore'});
child.unref();
return {pid: child.pid, alive: fs.existsSync('/proc/' + child.pid)};
`

const inspectResidue = (pid: number) => `
const fs = require('fs');
return {
  cwdFile: fs.existsSync('/vercel/sandbox/stray-in-cwd.txt'),
  tmpFile: fs.existsSync('/tmp/makaron-acceptance-stray.txt'),
  workFiles: fs.readdirSync(workDir).filter(name => name.startsWith('stray')),
  outputFiles: fs.readdirSync(outputDir),
  inputFiles: fs.readdirSync(inputDir),
  processAlive: fs.existsSync('/proc/${pid}'),
  packages: fs.existsSync('/vercel/sandbox/node_modules/ffmpeg-static'),
};
`

async function run(code: string, inputText?: string) {
  const { runNodeMediaCodeInVercelSandbox } = await import('@/lib/media-sandbox-vercel')
  const localOutputDir = await mkdtemp(path.join(tmpdir(), 'media-sandbox-acceptance-'))
  tempDirs.push(localOutputDir)
  const inputFiles = []
  if (inputText !== undefined) {
    const inputPath = path.join(localOutputDir, 'note.txt')
    await writeFile(inputPath, inputText)
    inputFiles.push({ ref: 1, inputPath, fileName: 'note.txt', contentType: 'text/plain', url: '' })
  }
  const started = Date.now()
  const execution = await runNodeMediaCodeInVercelSandbox({
    code,
    compiledCode: code,
    inputFiles: inputFiles as never,
    mediaItems: [],
    mediaRefs: [],
    workspacePaths: [],
    localOutputDir,
    projectId,
    userId: 'acceptance-user',
    timeoutMs: 120_000,
  })
  return { ...execution, wallMs: Date.now() - started, localOutputDir }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

afterAll(async () => {
  await Promise.all(tempDirs.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe.skipIf(!enabled)('warm media Sandbox reuse on real Vercel Sandbox', () => {
  it('runs one Sandbox per call when reuse is off', async () => {
    vi.stubEnv('MEDIA_SANDBOX_REUSE', 'off')
    const calls = []
    for (let index = 0; index < 3; index++) calls.push(await run(MAKE_CLIP, `baseline-${index}`))
    vi.unstubAllEnvs()

    console.log('[acceptance] reuse off wall ms', calls.map(call => call.wallMs), calls.map(call => call.sandboxId))
    expect(new Set(calls.map(call => call.sandboxId)).size).toBe(3)
    for (const call of calls) expect(call.result).toMatchObject({ type: 'video', width: 320, codec: 'h264' })
  }, 300_000)

  it('reuses one Sandbox, keeps outputs identical in kind, restores a clean workspace, and stops inside the billed minute', async () => {
    const { Sandbox } = await import('@vercel/sandbox')
    const first = await run(MAKE_CLIP, 'first')
    const second = await run(MAKE_CLIP, 'second')
    const third = await run(MAKE_CLIP, 'third')
    console.log('[acceptance] reuse on wall ms', [first, second, third].map(call => call.wallMs), first.sandboxId)

    expect(second.sandboxId).toBe(first.sandboxId)
    expect(third.sandboxId).toBe(first.sandboxId)
    for (const [call, text] of [[first, 'first'], [second, 'second'], [third, 'third']] as const) {
      expect(call.result).toMatchObject({ type: 'video', width: 320, codec: 'h264', inputs: ['01-note.txt'], inputText: text })
      const clip = await readFile(path.join(call.localOutputDir, 'clip.mp4'))
      expect(clip.length).toBe((call.result as { bytes: number }).bytes)
      expect(clip.subarray(4, 8).toString()).toBe('ftyp')
    }

    const residue = await run(LEAVE_RESIDUE)
    expect(residue.sandboxId).toBe(first.sandboxId)
    expect(residue.result).toMatchObject({ alive: true })
    const inspected = await run(inspectResidue((residue.result as { pid: number }).pid))
    console.log('[acceptance] after reset', JSON.stringify(inspected.result))
    expect(inspected.sandboxId).toBe(first.sandboxId)
    expect(inspected.result).toEqual({
      cwdFile: false,
      tmpFile: false,
      workFiles: [],
      outputFiles: [],
      inputFiles: [],
      processAlive: false,
      packages: true,
    })

    await expect(run('throw new Error("deliberate failure")')).rejects.toThrow('deliberate failure')
    const repaired = await run(MAKE_CLIP, 'repaired')
    expect(repaired.sandboxId).toBe(first.sandboxId)

    // Left idle, the Sandbox must be stopped before a billing boundary.
    const sandbox = await Sandbox.get({ sandboxId: first.sandboxId })
    const age = Date.now() - sandbox.createdAt.getTime()
    const boundary = Math.ceil((age + 1_000) / 60_000) * 60_000
    await sleep(Math.max(0, boundary - age - 2_000))
    const stopped = await Sandbox.get({ sandboxId: first.sandboxId })
    console.log('[acceptance] idle stop', JSON.stringify({ status: stopped.status, boundaryMs: boundary, checkedAtAgeMs: Date.now() - sandbox.createdAt.getTime() }))
    expect(['stopping', 'stopped']).toContain(stopped.status)
  }, 300_000)
})
