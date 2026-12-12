import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { Sandbox } from '@vercel/sandbox'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MEDIA_SANDBOX_RESET_SOURCE,
  MEDIA_SANDBOX_RUNNER_SOURCE,
  mediaSandboxReuseEnabled,
  runNodeMediaCodeInVercelSandbox,
  VercelMediaSandboxExecutionError,
} from '@/lib/media-sandbox-vercel'

vi.mock('@vercel/sandbox', () => ({
  Sandbox: { create: vi.fn() },
}))

// Inside a request, after() keeps the idle timer alive. Here it only has to accept the work.
vi.mock('next/server', () => ({
  after: vi.fn(),
}))

const RESULT_PATH = '/vercel/sandbox/agent-result.json'
const RESET_PATH = '/vercel/sandbox/media-sandbox-reset.cjs'
const tempDirs: string[] = []
let projectCounter = 0

interface FakeOptions {
  manifest?: () => Record<string, unknown> | null
  exitCode?: () => number
  runProgram?: (signal?: AbortSignal) => Promise<void>
  resetExitCode?: number
}

function fakeSandbox(sandboxId: string, options: FakeOptions = {}) {
  const sandbox = {
    sandboxId,
    mkDir: vi.fn(async () => {}),
    writeFiles: vi.fn(async (_files: Array<{ path: string }>) => {}),
    extendTimeout: vi.fn(async (_duration: number) => {}),
    runCommand: vi.fn(async ({ args, signal }: { args: string[]; signal?: AbortSignal }) => {
      if (args[0] === RESET_PATH) return { exitCode: options.resetExitCode ?? 0, stderr: async () => '' }
      await options.runProgram?.(signal)
      return { exitCode: options.exitCode?.() ?? 0, stderr: async () => '' }
    }),
    readFileToBuffer: vi.fn(async ({ path: filePath }: { path: string }) => {
      if (filePath !== RESULT_PATH) return null
      const manifest = options.manifest ? options.manifest() : { result: { ok: true }, outputs: [] }
      return manifest ? Buffer.from(JSON.stringify(manifest)) : null
    }),
    stop: vi.fn(async () => {}),
  }
  return sandbox
}

function programRuns(sandbox: ReturnType<typeof fakeSandbox>): number {
  return sandbox.runCommand.mock.calls.filter(([params]) => params.args[0] === 'media-sandbox-runner.cjs').length
}

function resetRuns(sandbox: ReturnType<typeof fakeSandbox>): number {
  return sandbox.runCommand.mock.calls.filter(([params]) => params.args[0] === RESET_PATH).length
}

async function run(projectId: string, overrides: { userId?: string; timeoutMs?: number } = {}) {
  const localOutputDir = await mkdtemp(path.join(tmpdir(), 'media-sandbox-reuse-test-'))
  tempDirs.push(localOutputDir)
  return runNodeMediaCodeInVercelSandbox({
    code: 'return {ok: true}',
    compiledCode: 'return {ok: true}',
    inputFiles: [],
    mediaItems: [],
    mediaRefs: [],
    workspacePaths: [],
    localOutputDir,
    projectId,
    userId: overrides.userId ?? 'user-test',
    timeoutMs: overrides.timeoutMs ?? 10_000,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  projectCounter++
})

afterEach(async () => {
  // Let every parked Sandbox reach its stop time so tests stay independent.
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  await Promise.all(tempDirs.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('warm reuse of the Agent Node runtime', () => {
  it('runs the next program of the same project in the same Sandbox', async () => {
    const projectId = `project-${projectCounter}`
    const sandbox = fakeSandbox('sb_warm')
    vi.mocked(Sandbox.create).mockResolvedValue(sandbox as never)

    const first = await run(projectId)
    await vi.advanceTimersByTimeAsync(19_000)
    const second = await run(projectId)

    expect(Sandbox.create).toHaveBeenCalledTimes(1)
    expect(first.sandboxId).toBe('sb_warm')
    expect(second.sandboxId).toBe('sb_warm')
    expect(programRuns(sandbox)).toBe(2)
    // The workspace is restored after each program, before the Sandbox is handed out again.
    expect(resetRuns(sandbox)).toBe(2)
    expect(sandbox.mkDir).toHaveBeenCalledTimes(3)
    expect(sandbox.stop).not.toHaveBeenCalled()
  })

  it('stops the idle Sandbox before its billed minute ends', async () => {
    const sandbox = fakeSandbox('sb_idle')
    vi.mocked(Sandbox.create).mockResolvedValue(sandbox as never)

    await run(`project-${projectCounter}`)
    await vi.advanceTimersByTimeAsync(53_000)
    expect(sandbox.stop).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2_000)
    expect(sandbox.stop).toHaveBeenCalledTimes(1)
  })

  it('starts a fresh Sandbox for another project or another user', async () => {
    const projectId = `project-${projectCounter}`
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(fakeSandbox('sb_1') as never)
      .mockResolvedValueOnce(fakeSandbox('sb_2') as never)
      .mockResolvedValueOnce(fakeSandbox('sb_3') as never)

    expect((await run(projectId)).sandboxId).toBe('sb_1')
    expect((await run(`${projectId}-other`)).sandboxId).toBe('sb_2')
    expect((await run(projectId, { userId: 'another-user' })).sandboxId).toBe('sb_3')
  })

  it('gives parallel programs their own Sandbox instead of queueing them', async () => {
    const projectId = `project-${projectCounter}`
    let releaseFirst!: () => void
    let firstStarted!: () => void
    const firstRunning = new Promise<void>(resolve => { releaseFirst = resolve })
    const started = new Promise<void>(resolve => { firstStarted = resolve })
    const slow = fakeSandbox('sb_slow', { runProgram: () => { firstStarted(); return firstRunning } })
    const parallel = fakeSandbox('sb_parallel')
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(slow as never)
      .mockResolvedValueOnce(parallel as never)

    const first = run(projectId)
    await started
    const second = await run(projectId)
    releaseFirst()

    expect(second.sandboxId).toBe('sb_parallel')
    expect((await first).sandboxId).toBe('sb_slow')
    expect(Sandbox.create).toHaveBeenCalledTimes(2)
  })

  it('reuses the Sandbox after the program reports its own error', async () => {
    const projectId = `project-${projectCounter}`
    let failing = true
    const sandbox = fakeSandbox('sb_repair', {
      exitCode: () => (failing ? 1 : 0),
      manifest: () => (failing
        ? { error: 'Error: invalid filter graph', result: null, outputs: [] }
        : { result: { ok: true }, outputs: [] }),
    })
    vi.mocked(Sandbox.create).mockResolvedValue(sandbox as never)

    await expect(run(projectId)).rejects.toBeInstanceOf(VercelMediaSandboxExecutionError)
    failing = false
    const repaired = await run(projectId)

    expect(repaired.sandboxId).toBe('sb_repair')
    expect(Sandbox.create).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a Sandbox whose program timed out', async () => {
    const projectId = `project-${projectCounter}`
    let programStarted!: () => void
    const started = new Promise<void>(resolve => { programStarted = resolve })
    const stuck = fakeSandbox('sb_stuck', {
      runProgram: signal => new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
        programStarted()
      }),
    })
    const fresh = fakeSandbox('sb_fresh')
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(stuck as never)
      .mockResolvedValueOnce(fresh as never)

    const timedOut = expect(run(projectId, { timeoutMs: 5_000 })).rejects.toThrow('timed out after 5000ms')
    await started
    await vi.advanceTimersByTimeAsync(5_000)
    await timedOut

    expect(stuck.stop).toHaveBeenCalledTimes(1)
    expect((await run(projectId)).sandboxId).toBe('sb_fresh')
  })

  it('does not reuse a Sandbox that produced no result', async () => {
    const projectId = `project-${projectCounter}`
    const broken = fakeSandbox('sb_broken', { manifest: () => null, exitCode: () => 137 })
    const fresh = fakeSandbox('sb_fresh')
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(broken as never)
      .mockResolvedValueOnce(fresh as never)

    await expect(run(projectId)).rejects.toThrow('did not produce a result')
    expect(broken.stop).toHaveBeenCalledTimes(1)
    expect((await run(projectId)).sandboxId).toBe('sb_fresh')
  })

  it('falls back to a fresh Sandbox when the warm one stops responding', async () => {
    const projectId = `project-${projectCounter}`
    const warm = fakeSandbox('sb_gone')
    const fresh = fakeSandbox('sb_fresh')
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(warm as never)
      .mockResolvedValueOnce(fresh as never)
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await run(projectId)
    warm.writeFiles.mockRejectedValueOnce(new Error('410 gone'))
    const second = await run(projectId)

    expect(second.sandboxId).toBe('sb_fresh')
    expect(warm.stop).toHaveBeenCalledTimes(1)
    expect(programRuns(warm)).toBe(1)
  })

  it('starts fresh when the workspace could not be restored', async () => {
    const projectId = `project-${projectCounter}`
    const dirty = fakeSandbox('sb_dirty', { resetExitCode: 1 })
    const fresh = fakeSandbox('sb_fresh')
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(dirty as never)
      .mockResolvedValueOnce(fresh as never)

    await run(projectId)
    const second = await run(projectId)

    expect(second.sandboxId).toBe('sb_fresh')
    expect(dirty.stop).toHaveBeenCalledTimes(1)
  })

  it('extends the lifetime of a reused Sandbox to cover the next program', async () => {
    const projectId = `project-${projectCounter}`
    const sandbox = fakeSandbox('sb_extend')
    vi.mocked(Sandbox.create).mockResolvedValue(sandbox as never)

    await run(projectId, { timeoutMs: 180_000 })
    await vi.advanceTimersByTimeAsync(20_000)
    await run(projectId, { timeoutMs: 180_000 })

    expect(Sandbox.create).toHaveBeenCalledWith(expect.objectContaining({ timeout: 240_000 }))
    expect(sandbox.extendTimeout).toHaveBeenCalledTimes(1)
    expect(sandbox.extendTimeout).toHaveBeenCalledWith(20_000)
  })

  it('keeps the one-Sandbox-per-call behaviour when reuse is switched off', async () => {
    const projectId = `project-${projectCounter}`
    vi.stubEnv('MEDIA_SANDBOX_REUSE', 'off')
    const first = fakeSandbox('sb_1')
    const second = fakeSandbox('sb_2')
    vi.mocked(Sandbox.create)
      .mockResolvedValueOnce(first as never)
      .mockResolvedValueOnce(second as never)

    expect((await run(projectId)).sandboxId).toBe('sb_1')
    expect((await run(projectId)).sandboxId).toBe('sb_2')
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(resetRuns(first)).toBe(0)
    expect(first.writeFiles.mock.calls[0][0].map(file => file.path)).not.toContain(RESET_PATH)
  })

  it('is on by default and has an explicit off switch', () => {
    expect(mediaSandboxReuseEnabled({})).toBe(true)
    expect(mediaSandboxReuseEnabled({ MEDIA_SANDBOX_REUSE: 'off' })).toBe(false)
    expect(mediaSandboxReuseEnabled({ MEDIA_SANDBOX_REUSE: ' OFF ' })).toBe(false)
  })

  it('records the clean state before the first program and restores it between programs', () => {
    expect(MEDIA_SANDBOX_RUNNER_SOURCE).toContain('recordBaseline();')
    expect(MEDIA_SANDBOX_RUNNER_SOURCE.indexOf('recordBaseline();'))
      .toBeLessThan(MEDIA_SANDBOX_RUNNER_SOURCE.indexOf('const runner = new AsyncFunction('))
    // Installed packages survive, exactly as they do within one program.
    expect(MEDIA_SANDBOX_RESET_SOURCE).toContain("'node_modules', 'package.json', 'package-lock.json', '.npm'")
    for (const directory of ['agent-inputs', 'agent-outputs', 'agent-work']) {
      expect(MEDIA_SANDBOX_RESET_SOURCE).toContain(directory)
    }
    expect(MEDIA_SANDBOX_RESET_SOURCE).toContain("process.kill(pid, 'SIGKILL')")
  })
})
