import { execFile, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Sandbox } from '@vercel/sandbox'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findFfmpeg } from '@/lib/ffmpeg-runtime'
import { runNodeMediaCode } from '@/lib/media-sandbox'
import * as workspace from '@/lib/workspace'

vi.mock('@vercel/sandbox', () => ({ Sandbox: { create: vi.fn() } }))

// Exercise the shipped runner and the host's download + persistence code.
// Only substitute the VM filesystem root, offline binaries and storage.
async function offlineSandbox(root: string) {
  const local = (file: string) => file.replace('/vercel/sandbox', root)
  await mkdir(join(root, 'node_modules'))
  for (const name of ['ffmpeg-static', 'ffprobe-static']) {
    await writeFile(join(root, 'node_modules', name + '.js'), 'module.exports = ""')
  }
  const command = vi.fn(async () => {
    const runner = join(root, 'media-sandbox-runner.cjs')
    await writeFile(runner, local(await readFile(runner, 'utf8')))
    return promisify(execFile)(process.execPath, [runner], { cwd: root, env: { NODE_ENV: 'test', PATH: '' } })
      .then(() => ({ exitCode: 0, stderr: async () => '' }))
      .catch(error => ({ exitCode: 1, stderr: async () => error.stderr }))
  })
  const vm = {
    sandboxId: 'offline',
    mkDir: (dir: string) => mkdir(local(dir)),
    writeFiles: (files: { path: string, content: Buffer | string }[]) =>
      Promise.all(files.map(file => writeFile(local(file.path), file.content))),
    runCommand: command,
    readFileToBuffer: ({ path }: { path: string }) => readFile(local(path)),
    stop: async () => {},
  }
  vi.mocked(Sandbox.create).mockResolvedValue(vm as never)
  return vm
}

const run = (code: string) => runNodeMediaCode({
  code, projectId: 'project', userId: 'test', supabase: {}, mediaItems: [],
})

describe.each(['vercel', 'local'])('Node media output delivery (%s)', executor => {
  let root: string
  let vm: Awaited<ReturnType<typeof offlineSandbox>>
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sandbox-output-'))
    vi.stubEnv('MEDIA_SANDBOX_EXECUTOR', executor)
    vi.stubEnv('MAKARON_WORKSPACE_CACHE_DIR', join(root, 'workspace'))
    vm = await offlineSandbox(root)
    vi.spyOn(workspace, 'writeFile').mockImplementation(async (file) => {
      await new Promise(resolve => setTimeout(resolve, 5))
      return { success: true, storageUrl: 'https://example.test/' + file }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
    expect(vm.runCommand).toHaveBeenCalledTimes(executor === 'vercel' ? 1 : 0)
  })

  it('delivers the exact WAV once when saveOutput is not awaited and path falls back to workspacePath', async () => {
    const fixture = join(root, 'tone.wav')
    execFileSync(await findFfmpeg(), ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', fixture])
    const wav = await readFile(fixture)
    const result = await run(`
      const wav = workDir + '/source.wav';
      require('fs').writeFileSync(wav, Buffer.from('${wav.toString('base64')}', 'base64'));
      const saved = saveOutput(wav, 'project/audio/mix.wav', 'audio/wav');
      return { type: 'files', outputs: [{
        path: saved && saved.path ? saved.path : 'project/audio/mix.wav', contentType: 'audio/wav', description: 'mix',
      }] };
    `)
    expect(result.type, result.content).toBe('files')
    expect(result.outputs).toMatchObject([{
      workspacePath: 'project/audio/mix.wav', description: 'mix', contentType: 'audio/wav',
      storageUrl: 'https://example.test/project/audio/mix.wav',
    }])
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
    expect(workspace.writeFile).toHaveBeenCalledWith('project/audio/mix.wav', wav, {}, 'test', 'audio/wav')
  })

  it('keeps same-name files distinct with awaited, nested and workspace aliases in reverse order', async () => {
    const result = await run(`
      for (const id of ['a', 'b']) {
        require('fs').mkdirSync(workDir + '/' + id);
        require('fs').writeFileSync(workDir + '/' + id + '/same.txt', id);
      }
      const a = await saveOutput(workDir + '/a/same.txt', 'project/a/same.txt', 'text/plain');
      saveOutput(workDir + '/b/same.txt', 'project/b/same.txt', 'text/plain');
      return {type: 'files', outputs: [{path: 'project/b/same.txt'}, {path: a}]};
    `)
    expect(result.outputs.map(o => o.workspacePath), result.content).toEqual(['project/b/same.txt', 'project/a/same.txt'])
    expect(workspace.writeFile).toHaveBeenCalledTimes(2)
    for (const id of ['a', 'b']) {
      expect(workspace.writeFile).toHaveBeenCalledWith('project/' + id + '/same.txt', Buffer.from(id), {}, 'test', 'text/plain')
    }
  })

  it('preserves the workspace destination when only the staged path is returned', async () => {
    const result = await run(`
      const saved = await saveToWorkspace('project/audio/demo.txt', 'demo', 'text/plain');
      return {type: 'files', path: saved.path || 'project/audio/demo.txt'};
    `)
    expect(result.primaryOutput?.workspacePath, result.content).toBe('project/audio/demo.txt')
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
  })

  it.each(['workDir', 'outputDir'])('snapshots reused scratch files in %s on each save', async dir => {
    const result = await run(`
      const scratch = ${dir} + '/scratch.txt';
      const outputs = [];
      for (const version of ['first', 'second']) {
        require('fs').writeFileSync(scratch, version);
        const saved = await saveOutput(scratch, 'project/' + version + '.txt');
        outputs.push({...saved, path: scratch});
      }
      return { type: 'files', outputs };
    `)
    expect(result.outputs.map(o => o.workspacePath), result.content).toEqual(['project/first.txt', 'project/second.txt'])
    expect(vi.mocked(workspace.writeFile).mock.calls.map(call => call[1].toString())).toEqual(['first', 'second'])
  })

  it('preserves a generated destination when saveOutput has no workspace argument', async () => {
    const result = await run(`
      const file = outputDir + '/default.txt';
      require('fs').writeFileSync(file, 'demo');
      await saveOutput(file);
      return {type: 'files', outputs: [{ path: file }]};
    `)
    expect(result.primaryOutput?.workspacePath, result.content).toMatch(/^project\/media\/.+-default.txt$/)
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
  })

  it('collects saves without a returned descriptor, including unawaited saveToWorkspace', async () => {
    const result = await run("saveToWorkspace('project/demo.txt', 'demo'); return { type: 'files' }")
    expect(result.primaryOutput?.workspacePath, result.content).toBe('project/demo.txt')
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
  })

  it('fails explicit saves offline', async () => {
    const result = await runNodeMediaCode({
      code: "saveToWorkspace('project/demo.txt', 'demo'); return { type: 'files' }",
      projectId: 'project', userId: 'test', mediaItems: [],
    })
    expect(result).toMatchObject({ type: 'error', outputs: [] })
  })

  it.each(['project/../other/mix.wav', '/outside/file', 'projects/other/mix.wav',
    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/mix.wav'])('blocks out-of-scope destination %s', async file => {
    const result = await run(`await saveToWorkspace('${file}', 'demo')`)
    expect(result.type).toBe('error')
    expect(workspace.writeFile).not.toHaveBeenCalled()
  })

  it.each([
    "return { path: 'project/audio/missing.wav' }",
    "return { path: 'missing.wav', storageUrl: 'https://example.test/missing.wav' }",
    "saveOutput(workDir + '/missing.wav', 'project/missing.wav'); return { type: 'files' }",
    "saveToWorkspace('project/audio/mix.wav', 'x'); return { path: 'other/audio/mix.wav' }",
    "return { type: 'files', outputs: [] }",
  ])('rejects unavailable outputs: %s', async code => {
    expect(await run(code)).toMatchObject({ type: 'error', outputs: [] })
  })

  it('rejects a conflicting descriptor instead of writing a second destination', async () => {
    const result = await run(`
      const file = workDir + '/example.txt';
      require('fs').writeFileSync(file, 'demo');
      const saved = await saveOutput(file, 'project/example.txt');
      return {path: saved.path, workspacePath: 'other/example.txt'};
    `)
    expect(result.type).toBe('error')
    expect(workspace.writeFile).toHaveBeenCalledTimes(1)
  })

  if (executor === 'vercel') {
    it('does not rerun locally when the VM output disappears on download', async () => {
      const read = vm.readFileToBuffer
      vm.readFileToBuffer = file => file.path.endsWith('agent-result.json')
        ? read(file)
        : Promise.reject(new Error('lost output'))
      const result = await run("await saveToWorkspace('project/output.txt', 'demo')")
      expect(result).toMatchObject({ type: 'error', outputs: [], content: 'lost output' })
      expect(workspace.writeFile).not.toHaveBeenCalled()
    })
  }

  it.each([{ success: false, error: 'upload failed' }, { success: true }])('rejects incomplete persistence %o', async receipt => {
    vi.mocked(workspace.writeFile).mockResolvedValue(receipt)
    expect(await run(`
      require('fs').writeFileSync(outputDir + '/output.txt', 'demo');
      return { path: 'output.txt' };
    `)).toMatchObject({ type: 'error', outputs: [] })
  })
})
