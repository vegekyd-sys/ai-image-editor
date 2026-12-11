import { existsSync } from 'fs'
import fsPromises, { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'fs/promises'
import { execFileSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { tmpdir } from 'os'
import path from 'path'
import * as workspace from '@/lib/workspace'
import { runNodeMediaCode } from '@/lib/media-sandbox'
import { findFfmpeg } from '@/lib/ffmpeg-runtime'
import { Sandbox } from '@vercel/sandbox'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MEDIA_SANDBOX_RUNNER_SOURCE,
  runNodeMediaCodeInVercelSandbox,
  shouldUseVercelMediaSandbox,
  VercelMediaSandboxExecutionError,
} from '@/lib/media-sandbox-vercel'

vi.mock('@vercel/sandbox', () => ({
  Sandbox: { create: vi.fn() },
}))

const tempDirs: string[] = []
const realWriteFile = fsPromises.writeFile

beforeEach(() => {
  vi.spyOn(fsPromises, 'writeFile')
})

afterEach(async () => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(tempDirs.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

const remoteOutputDir = '/vercel/sandbox/agent-outputs'

async function workspaceRun(result: unknown, files: Record<string, Buffer>, remotePathOverrides: Record<string, string> = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'media-sandbox-output-test-'))
  tempDirs.push(dir)
  vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', 'vercel')
  vi.stubEnv('MAKARON_WORKSPACE_CACHE_DIR', dir)
  vi.stubEnv('KEEP_MEDIA_SANDBOX_TMP', 'false')

  const vmOutputs = new Map(Object.entries(files).map(([name, body]) => [`${remoteOutputDir}/${name}`, body]))
  const manifest = Buffer.from(JSON.stringify({
    result,
    outputs: Object.keys(files).map(name => ({ path: remotePathOverrides[name] || `${remoteOutputDir}/${name}`, relativePath: name })),
  }))
  const sandbox = {
    sandboxId: 'sb_output_test',
    mkDir: vi.fn(async () => {}),
    writeFiles: vi.fn(async () => {}),
    runCommand: vi.fn(async () => ({ exitCode: 0, stderr: async () => '' })),
    readFileToBuffer: vi.fn(async ({ path: source }: { path: string }) =>
      source === '/vercel/sandbox/agent-result.json' ? manifest : vmOutputs.get(source) ?? null),
    readFile: vi.fn(async ({ path: source }: { path: string }) => {
      const body = vmOutputs.get(source)
      return body ? Readable.from([body]) : null
    }),
    stop: vi.fn(async () => {}),
  }
  vi.mocked(Sandbox.create).mockResolvedValue(sandbox as never)
  const upload = vi.fn(async (_path: string, _body: Buffer, _opts: { contentType: string; upsert: boolean }) =>
    ({ error: null as null | { message: string; status: number } }))
  const index = vi.fn(async (_row: Record<string, unknown>) => ({ error: null as null | { message: string; status: number } }))
  const supabase = {
    storage: { from: vi.fn(() => ({ upload, getPublicUrl: (key: string) => ({ data: { publicUrl: `https://storage.example/${key}` } }) })) },
    from: vi.fn(() => ({ upsert: index })),
  }
  const run = () => runNodeMediaCode({
    code: 'throw new Error("unexpected local rerun")',
    mediaItems: [], projectId: 'project', userId: 'owner', supabase,
  })
  return { run, upload, index, sandbox }
}

function failOutputWrite(code = 'ENOSPC') {
  vi.mocked(fsPromises.writeFile).mockRejectedValueOnce(Object.assign(new Error(`${code}: write`), {
    code, errno: code === 'ENOSPC' ? -28 : -13, syscall: 'write',
  }))
}

describe('isolated Agent Node runtime', () => {
  it('uses Vercel Sandbox automatically in Vercel and when a dedicated media snapshot is configured', () => {
    expect(shouldUseVercelMediaSandbox({ VERCEL: '1' })).toBe(true)
    expect(shouldUseVercelMediaSandbox({ VERCEL_OIDC_TOKEN: 'token' })).toBe(true)
    expect(shouldUseVercelMediaSandbox({ MEDIA_SANDBOX_SNAPSHOT_ID: 'snap_media' })).toBe(true)
    expect(shouldUseVercelMediaSandbox({ REMOTION_SNAPSHOT_ID: 'snap_remotion' })).toBe(false)
  })

  it('keeps an explicit local escape hatch for development and tests', () => {
    expect(shouldUseVercelMediaSandbox({})).toBe(false)
    expect(shouldUseVercelMediaSandbox({
      VERCEL: '1',
      MEDIA_SANDBOX_EXECUTOR: 'local',
    })).toBe(false)
    expect(shouldUseVercelMediaSandbox({ MEDIA_SANDBOX_EXECUTOR: 'vercel' })).toBe(true)
  })

  it('uses standard Node and installs missing npm packages inside the disposable Sandbox', () => {
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).toContain("const {createRequire} = require('module')")
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).toContain("npm', ['install'")
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).toContain('return entryRequire(id)')
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).not.toContain('ALLOWED_MEDIA_PACKAGES')
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).not.toContain('BLOCKED_NODE_MODULES')
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).toContain("openRequire('ffprobe-static')")
  })

  it('materializes isolated outputs back into the server workspace', async () => {
    const localOutputDir = await mkdtemp(path.join(tmpdir(), 'media-sandbox-vercel-test-'))
    tempDirs.push(localOutputDir)
    const remoteOutput = '/vercel/sandbox/agent-outputs/demo.mp4'
    const outputBody = Buffer.from('mock-mp4-body')
    const fakeSandbox = {
      sandboxId: 'sb_test',
      mkDir: vi.fn(async () => {}),
      writeFiles: vi.fn(async () => {}),
      runCommand: vi.fn(async () => ({
        exitCode: 0,
        stderr: async () => '',
      })),
      readFileToBuffer: vi.fn(async ({ path: filePath }: { path: string }) => {
        if (filePath === '/vercel/sandbox/agent-result.json') {
          return Buffer.from(JSON.stringify({
            result: { type: 'video', path: remoteOutput, contentType: 'video/mp4' },
            outputs: [{ path: remoteOutput, relativePath: 'demo.mp4' }],
          }))
        }
        if (filePath === remoteOutput) return outputBody
        return null
      }),
      stop: vi.fn(async () => {}),
    }
    vi.mocked(Sandbox.create).mockResolvedValue(fakeSandbox as never)

    const execution = await runNodeMediaCodeInVercelSandbox({
      code: 'return {type: "video", path: outputDir + "/demo.mp4"}',
      compiledCode: 'return {type: "video", path: outputDir + "/demo.mp4"}',
      inputFiles: [],
      mediaItems: [],
      mediaRefs: [],
      workspacePaths: [],
      localOutputDir,
      projectId: 'project-test',
      userId: 'user-test',
      timeoutMs: 10_000,
    })

    const localPath = path.join(localOutputDir, 'demo.mp4')
    expect(execution.sandboxId).toBe('sb_test')
    expect(execution.result).toMatchObject({ type: 'video', path: localPath })
    expect(existsSync(localPath)).toBe(true)
    expect(await readFile(localPath)).toEqual(outputBody)
    expect(fakeSandbox.stop).toHaveBeenCalled()
  })

  it('delivers the same playable MP4 bytes after the host write returns ENOSPC', async () => {
    const ffmpeg = await findFfmpeg()
    const clip = execFileSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=10:d=0.5',
      '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
    ])
    const workspacePath = 'project/media/captioned.mp4'
    const { run, upload, index, sandbox } = await workspaceRun({
      type: 'video', content: 'captioned', outputs: [{
        path: { path: `${remoteOutputDir}/captioned.mp4`, workspacePath, contentType: 'video/mp4' },
        storageUrl: 'https://untrusted.example/forged.mp4', description: 'Captioned clip', duration: 0.5,
      }],
    }, { 'captioned.mp4': clip })
    const mirror = workspace.getLocalWorkspacePath('owner', workspacePath)
    await mkdir(path.dirname(mirror), { recursive: true })
    await realWriteFile(mirror, Buffer.alloc(clip.length))
    failOutputWrite()

    const result = await run()

    expect(result).toMatchObject({
      type: 'video', content: 'captioned', primaryOutput: {
        workspacePath, storageUrl: `https://storage.example/owner/workspace/${workspacePath}`,
        contentType: 'video/mp4', description: 'Captioned clip', duration: 0.5, width: 64, height: 48,
        probe: { codec: 'h264' },
      },
    })
    expect(result.primaryOutput?.path).toBeUndefined()
    expect(upload).toHaveBeenCalledExactlyOnceWith(`owner/workspace/${workspacePath}`, clip, { contentType: 'video/mp4', upsert: true })
    expect(index).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ user_id: 'owner', path: workspacePath, size_bytes: clip.length }), { onConflict: 'user_id,path' })
    expect(fsPromises.writeFile).toHaveBeenCalledTimes(1)
    expect(existsSync(mirror)).toBe(false)
    expect(sandbox.readFile).not.toHaveBeenCalled()
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1)
    expect(sandbox.stop).toHaveBeenCalledTimes(1)
    execFileSync(ffmpeg, ['-v', 'error', '-xerror', '-i', 'pipe:0', '-f', 'null', '-'], { input: upload.mock.calls[0][1] })
  })

  it('recovers all discovered files when a later scratch write fails', async () => {
    const files = { 'first.txt': Buffer.from('first'), 'nested/second.txt': Buffer.from('second'), 'last.txt': Buffer.from('last') }
    const { run, upload, sandbox } = await workspaceRun({ type: 'files', content: 'all files' }, files)
    vi.mocked(fsPromises.writeFile).mockImplementationOnce(realWriteFile)
    failOutputWrite()

    const result = await run()

    expect(result).toMatchObject({ type: 'files', content: 'all files' })
    expect(result.outputs.map(output => output.workspacePath?.split('-').at(-1))).toEqual(['first.txt', 'second.txt', 'last.txt'])
    expect(upload.mock.calls.map(([, bytes]) => bytes)).toEqual([files['nested/second.txt'], files['first.txt'], files['last.txt']])
    expect(sandbox.readFile).toHaveBeenCalledTimes(2)
    expect(fsPromises.writeFile).toHaveBeenCalledTimes(2)
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1)
  })

  it('keeps the local file and the legacy file alias on the healthy path', async () => {
    const content = Buffer.from('caption text')
    const { run, upload, sandbox } = await workspaceRun({ type: 'files', file: 'captions.txt', mimeType: 'text/plain' }, { 'captions.txt': content })
    const result = await run()

    expect(result.outputs).toEqual([expect.objectContaining({
      path: path.join(result.workDir, 'outputs', 'captions.txt'), contentType: 'text/plain',
      workspacePath: expect.stringMatching(/^project\/media\/\d+-captions\.txt$/), storageUrl: expect.any(String),
    })])
    expect(upload.mock.calls.map(([, bytes]) => bytes)).toEqual([content])
    expect(await readFile(workspace.getLocalWorkspacePath('owner', result.outputs[0].workspacePath!))).toEqual(content)
    expect(sandbox.readFile).not.toHaveBeenCalled()
  })

  it('recovers the legacy standalone descriptor under projects/<project>', async () => {
    const content = Buffer.from('legacy output')
    const workspacePath = 'projects/project/media/captions.txt'
    const { run, upload } = await workspaceRun({ file: 'captions.txt', workspacePath, mimeType: 'text/plain' }, { 'captions.txt': content })
    failOutputWrite()

    await expect(run()).resolves.toMatchObject({ type: 'files', outputs: [{ workspacePath, contentType: 'text/plain' }] })
    expect(upload).toHaveBeenCalledExactlyOnceWith(`owner/workspace/${workspacePath}`, content, { contentType: 'text/plain', upsert: true })
  })

  it('returns text-only results without publishing anything', async () => {
    const { run, upload } = await workspaceRun({ type: 'text', content: 'metadata only' }, {})
    await expect(run()).resolves.toMatchObject({ type: 'text', content: 'metadata only', outputs: [] })
    expect(upload).not.toHaveBeenCalled()
  })

  it.each(['upload', 'index'])('reports a partial recovery if workspace %s fails', async failure => {
    const { run, upload, index, sandbox } = await workspaceRun({ type: 'files' }, {
      'first.txt': Buffer.from('first'), 'second.txt': Buffer.from('second'),
    })
    const rejected = { error: { message: 'workspace denied', status: 403 } }
    if (failure === 'upload') upload.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce(rejected)
    else index.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce(rejected)
    failOutputWrite()

    await expect(run()).resolves.toMatchObject({ type: 'error', content: expect.stringMatching(/ENOSPC.*second\.txt.*workspace denied/), outputs: [] })
    expect(upload).toHaveBeenCalledTimes(2)
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1)
    expect(sandbox.stop).toHaveBeenCalledTimes(1)
  })

  it.each(['other-project/media/out.txt', 'project/media/../../out.txt', 'project/media/%2e%2e/out.txt'])(
    'rejects unscoped or unsafe workspace path %s before uploading', async workspacePath => {
      const { run, upload } = await workspaceRun({ outputs: [
        { path: `${remoteOutputDir}/good.txt` },
        { path: `${remoteOutputDir}/out.txt`, workspacePath },
      ] }, { 'good.txt': Buffer.from('good'), 'out.txt': Buffer.from('out') })
      failOutputWrite()

      await expect(run()).resolves.toMatchObject({ type: 'error', content: expect.stringMatching(/ENOSPC.*workspace path/), outputs: [] })
      expect(upload).not.toHaveBeenCalled()
    },
  )

  it('rejects a local result path with no matching output manifest entry', async () => {
    const { run, upload } = await workspaceRun({ outputs: [{ path: '/tmp/other-request.txt' }] }, { 'out.txt': Buffer.from('out') })
    failOutputWrite()

    await expect(run()).resolves.toMatchObject({ type: 'error', content: expect.stringMatching(/ENOSPC.*output manifest/), outputs: [] })
    expect(upload).not.toHaveBeenCalled()
  })

  it('rejects remote paths outside the Sandbox output directory before reading them', async () => {
    const { run, upload, sandbox } = await workspaceRun({}, { 'out.txt': Buffer.from('out') }, {
      'out.txt': '/vercel/sandbox/agent-inputs/in.txt',
    })

    await expect(run()).resolves.toMatchObject({ type: 'error', content: expect.stringContaining('Invalid file path in Sandbox output manifest'), outputs: [] })
    expect(sandbox.readFileToBuffer).toHaveBeenCalledTimes(1)
    expect(upload).not.toHaveBeenCalled()
  })

  it('stops reading a recovery stream that exceeds the workspace object limit', async () => {
    const { run, upload, sandbox } = await workspaceRun({}, { 'first.txt': Buffer.from('first'), 'large.bin': Buffer.from('large') })
    const chunk = Buffer.alloc(1024 * 1024)
    const finish = vi.fn()
    sandbox.readFile.mockResolvedValueOnce(Readable.from((function* () {
      for (let i = 0; i < 60; i++) yield chunk
      finish()
    })()))
    failOutputWrite()

    await expect(run()).resolves.toMatchObject({ type: 'error', content: expect.stringMatching(/ENOSPC.*50 MiB/), outputs: [] })
    expect(upload).toHaveBeenCalledTimes(1)
    expect(finish).not.toHaveBeenCalled()
  })

  it('only recovers the exact host ENOSPC error after VM execution', async () => {
    const { run, upload } = await workspaceRun({}, { 'out.txt': Buffer.from('out') })
    failOutputWrite('EACCES')

    await expect(run()).resolves.toMatchObject({ type: 'error', content: expect.stringMatching(/completed.*EACCES/), outputs: [] })
    expect(upload).not.toHaveBeenCalled()
  })

  it.each([true, false])('handles VM input assembly failure through run_code (source changed: %s)', async changed => {
    const dir = await mkdtemp(path.join(tmpdir(), 'media-assembly-'))
    tempDirs.push(dir)
    const localPath = path.join(dir, 'test.bin')
    await writeFile(localPath, '')
    await truncate(localPath, 16 * 1024 * 1024 + 1)
    const handle = vi.spyOn(workspace, 'resolveWorkspaceFile').mockResolvedValue({
      path: 'workspace/test.bin', localPath, localAvailable: true, contentType: 'application/octet-stream',
    })
    vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', 'vercel')
    vi.stubEnv('MAKARON_WORKSPACE_CACHE_DIR', dir)
    const command = vi.fn(async () => {
      if (changed) await truncate(localPath, 1)
      return { exitCode: 1 }
    })
    vi.mocked(Sandbox.create).mockResolvedValue({
      mkDir: async () => {}, writeFiles: async () => {}, stop: async () => {}, runCommand: command,
    } as never)
    try {
      const result = await runNodeMediaCode({
        code: 'return {type: "text", content: "local result"}',
        workspacePaths: ['workspace/test.bin'], mediaItems: [], projectId: 'project', userId: 'user', supabase: {},
      })
      expect(command).toHaveBeenCalledTimes(1)
      if (changed) {
        expect(result.type).toBe('error')
        expect(result.content).toContain('inputs changed')
      } else {
        expect(result).toMatchObject({ type: 'text', content: 'local result' })
      }
    } finally {
      vi.unstubAllEnvs()
      handle.mockRestore()
    }
  })

  it('returns process stderr so the Agent can repair dependency and FFmpeg failures', async () => {
    const localOutputDir = await mkdtemp(path.join(tmpdir(), 'media-sandbox-vercel-error-test-'))
    tempDirs.push(localOutputDir)
    const fakeSandbox = {
      sandboxId: 'sb_error',
      mkDir: vi.fn(async () => {}),
      writeFiles: vi.fn(async () => {}),
      runCommand: vi.fn(async () => ({
        exitCode: 1,
        stderr: async () => 'npm ERR! package unavailable\nffmpeg: invalid filter graph',
      })),
      readFileToBuffer: vi.fn(async ({ path: filePath }: { path: string }) => {
        if (filePath === '/vercel/sandbox/agent-result.json') {
          return Buffer.from(JSON.stringify({
            error: 'Error: Agent program failed',
            result: null,
            outputs: [],
          }))
        }
        return null
      }),
      stop: vi.fn(async () => {}),
    }
    vi.mocked(Sandbox.create).mockResolvedValue(fakeSandbox as never)

    await expect(runNodeMediaCodeInVercelSandbox({
      code: 'throw new Error("Agent program failed")',
      compiledCode: 'throw new Error("Agent program failed")',
      inputFiles: [],
      mediaItems: [],
      mediaRefs: [],
      workspacePaths: [],
      localOutputDir,
      projectId: 'project-test',
      userId: 'user-test',
      timeoutMs: 10_000,
    })).rejects.toEqual(expect.objectContaining<VercelMediaSandboxExecutionError>({
      name: 'VercelMediaSandboxExecutionError',
      message: expect.stringContaining('ffmpeg: invalid filter graph'),
    }))

    expect(fakeSandbox.stop).toHaveBeenCalled()
  })
})
