import { existsSync } from 'fs'
import { mkdtemp, readFile, rm, truncate, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import * as workspace from '@/lib/workspace'
import { runNodeMediaCode } from '@/lib/media-sandbox'
import { Sandbox } from '@vercel/sandbox'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

afterEach(async () => {
  vi.clearAllMocks()
  await Promise.all(tempDirs.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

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

  it('rejects an empty MP4 returned by the isolated executor before saving it', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'media-empty-output-'))
    tempDirs.push(cacheDir)
    const remoteOutput = '/vercel/sandbox/agent-outputs/empty.mp4'
    const upload = vi.spyOn(workspace, 'writeFile')
    const stop = vi.fn(async () => {})
    vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', 'vercel')
    vi.stubEnv('MAKARON_WORKSPACE_CACHE_DIR', cacheDir)
    vi.mocked(Sandbox.create).mockResolvedValue({
      mkDir: async () => {}, writeFiles: async () => {}, stop,
      runCommand: async () => ({ exitCode: 0, stderr: async () => '' }),
      readFileToBuffer: async ({ path: filePath }: { path: string }) => {
        if (filePath === remoteOutput) return Buffer.alloc(0)
        return Buffer.from(JSON.stringify({
          result: { type: 'video', path: remoteOutput, contentType: 'video/mp4' },
          outputs: [{ path: remoteOutput, relativePath: 'empty.mp4' }],
        }))
      },
    } as never)

    try {
      const result = await runNodeMediaCode({
        code: 'return {type: "video", path: outputDir + "/empty.mp4"}',
        mediaItems: [], projectId: 'project', userId: 'user', supabase: {} as never,
      })
      expect(result).toMatchObject({
        type: 'error', content: expect.stringContaining('0-byte video'), outputs: [],
      })
      expect(upload).not.toHaveBeenCalled()
      expect(stop).toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
      upload.mockRestore()
    }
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
