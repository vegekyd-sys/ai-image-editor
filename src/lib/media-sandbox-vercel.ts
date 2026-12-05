import { mkdir, writeFile } from 'fs/promises'
import { ASSEMBLE_SANDBOX_INPUTS, planSandboxInputUpload, SandboxInputChangedError, uploadMediaSandboxInputs } from './media-sandbox-upload'
import path from 'path'
import { after } from 'next/server'
import type { MediaInputFile, MediaItem } from './media-sandbox'
import { MediaSandboxPool, type PooledSandbox } from './media-sandbox-pool'

const SANDBOX_ROOT = '/vercel/sandbox'
const SANDBOX_INPUT_DIR = `${SANDBOX_ROOT}/agent-inputs`
const SANDBOX_OUTPUT_DIR = `${SANDBOX_ROOT}/agent-outputs`
const SANDBOX_WORK_DIR = `${SANDBOX_ROOT}/agent-work`
const SANDBOX_RESULT_PATH = `${SANDBOX_ROOT}/agent-result.json`
const SANDBOX_RESET_PATH = `${SANDBOX_ROOT}/media-sandbox-reset.cjs`

export interface VercelMediaSandboxOptions {
  code: string
  compiledCode: string
  codePath?: string
  description?: string
  inputFiles: MediaInputFile[]
  mediaItems: MediaItem[]
  mediaRefs: number[]
  workspacePaths: string[]
  localOutputDir: string
  projectId: string
  userId: string
  timeoutMs: number
}

interface SandboxOutputManifest {
  path: string
  relativePath: string
}

interface SandboxExecutionManifest {
  result: unknown
  outputs: SandboxOutputManifest[]
}

export { SandboxInputChangedError }

export class VercelMediaSandboxExecutionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VercelMediaSandboxExecutionError'
  }
}

export function shouldUseVercelMediaSandbox(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const configured = env.MEDIA_SANDBOX_EXECUTOR?.trim().toLowerCase()
  if (configured === 'local') return false
  if (configured === 'vercel') return true
  return Boolean(
    env.MEDIA_SANDBOX_SNAPSHOT_ID
    || env.VERCEL_OIDC_TOKEN
    || env.VERCEL,
  )
}

function safeFileName(name: string, fallback: string): string {
  const cleaned = path.basename(name).replace(/[^A-Za-z0-9._-]+/g, '-')
  return cleaned || fallback
}

function rewriteSandboxPaths(value: unknown, pathMap: Map<string, string>): unknown {
  if (typeof value === 'string') return pathMap.get(value) || value
  if (Array.isArray(value)) return value.map(item => rewriteSandboxPaths(item, pathMap))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key, rewriteSandboxPaths(item, pathMap)]),
  )
}

// This runner intentionally exposes normal Node inside the disposable Sandbox.
// Protection comes from the VM boundary, not from changing Node APIs or
// maintaining a package whitelist. Bare packages are installed on first use so
// an Agent can use the npm ecosystem without rewriting working code for Makaron.
export const MEDIA_SANDBOX_RUNNER_SOURCE = String.raw`
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const {createRequire} = require('module');
const {execFile, execFileSync} = require('child_process');
const {promisify} = require('util');

const ROOT = '/vercel/sandbox';
const INPUT_DIR = path.join(ROOT, 'agent-inputs');
const OUTPUT_DIR = path.join(ROOT, 'agent-outputs');
const WORK_DIR = path.join(ROOT, 'agent-work');
const RESULT_PATH = path.join(ROOT, 'agent-result.json');
const BASELINE_PATH = path.join(ROOT, '.makaron-media-baseline.json');
const SOURCE_PATH = path.join(WORK_DIR, 'agent-source.json');
const CONFIG_PATH = path.join(WORK_DIR, 'agent-context.json');
const source = JSON.parse(fs.readFileSync(SOURCE_PATH, 'utf8'));
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const entryFile = path.join(WORK_DIR, source.fileName || 'agent-media-code.js');
const entryRequire = createRequire(entryFile);
const installed = new Set();

function packageName(id) {
  if (!id || id.startsWith('.') || id.startsWith('/') || id.startsWith('node:')) return null;
  if (id.startsWith('@')) return id.split('/').slice(0, 2).join('/');
  return id.split('/')[0];
}

function installPackage(id) {
  const name = packageName(id);
  if (!name || installed.has(name)) return;
  installed.add(name);
  console.error('[media-sandbox] installing missing package ' + name);
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', name], {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
    timeout: 120000,
  });
}

function openRequire(id) {
  try {
    return entryRequire(id);
  } catch (error) {
    if (!error || error.code !== 'MODULE_NOT_FOUND' || !packageName(id)) throw error;
    installPackage(id);
    return entryRequire(id);
  }
}

async function findFfmpeg() {
  try {
    return String(openRequire('ffmpeg-static'));
  } catch {}
  try {
    return execFileSync('which', ['ffmpeg'], {encoding: 'utf8'}).trim();
  } catch {}
  installPackage('ffmpeg-static');
  return String(openRequire('ffmpeg-static'));
}

function findFfprobe() {
  try {
    const pkg = openRequire('ffprobe-static');
    if (pkg && typeof pkg.path === 'string') return pkg.path;
  } catch {}
  try {
    return execFileSync('which', ['ffprobe'], {encoding: 'utf8'}).trim();
  } catch {
    return '';
  }
}

function parseDuration(stderr) {
  const match = String(stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

async function probeVideo(filePath) {
  const ffprobePath = findFfprobe();
  if (ffprobePath) {
    const {stdout} = await promisify(execFile)(ffprobePath, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath,
    ], {maxBuffer: 12 * 1024 * 1024});
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const video = streams.find(stream => stream.codec_type === 'video');
    const audio = streams.find(stream => stream.codec_type === 'audio');
    const duration = Number(parsed.format && parsed.format.duration || video && video.duration);
    return {
      duration: Number.isFinite(duration) ? duration : null,
      width: video && video.width,
      height: video && video.height,
      codec: video && video.codec_name,
      audioCodec: audio && audio.codec_name,
      format: parsed.format,
      streams,
    };
  }

  const ffmpegPath = await findFfmpeg();
  try {
    await promisify(execFile)(ffmpegPath, ['-i', filePath, '-f', 'null', '-'], {
      maxBuffer: 12 * 1024 * 1024,
    });
    return {duration: null};
  } catch (error) {
    const stderr = error && error.stderr || '';
    const size = String(stderr).match(/Video:.*?,\s*(\d+)x(\d+)[,\s]/);
    return {
      duration: parseDuration(stderr),
      width: size ? Number(size[1]) : undefined,
      height: size ? Number(size[2]) : undefined,
    };
  }
}

async function downloadFile(url, filePath) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Download failed (' + response.status + '): ' + url);
  const body = Buffer.from(await response.arrayBuffer());
  await fsp.mkdir(path.dirname(filePath), {recursive: true});
  await fsp.writeFile(filePath, body);
  return {
    filePath,
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    size: body.length,
  };
}

const requestedOutputs = [];

function outputTarget(localPath) {
  const resolved = path.resolve(localPath);
  if (resolved === OUTPUT_DIR || resolved.startsWith(OUTPUT_DIR + path.sep)) return resolved;
  return path.join(OUTPUT_DIR, path.basename(resolved));
}

async function saveOutput(localPath, workspacePath, contentType) {
  const sourcePath = path.resolve(localPath);
  const targetPath = outputTarget(sourcePath);
  await fsp.mkdir(path.dirname(targetPath), {recursive: true});
  if (sourcePath !== targetPath) await fsp.copyFile(sourcePath, targetPath);
  const output = {path: targetPath, workspacePath, contentType};
  requestedOutputs.push(output);
  return {success: true, ...output};
}

async function saveToWorkspace(workspacePath, content, contentType) {
  const target = path.join(OUTPUT_DIR, path.basename(workspacePath));
  await fsp.mkdir(path.dirname(target), {recursive: true});
  await fsp.writeFile(target, Buffer.isBuffer(content) ? content : String(content));
  const output = {path: target, workspacePath, contentType};
  requestedOutputs.push(output);
  return {success: true, ...output};
}

function resultOutputs(result) {
  const values = [];
  if (result && typeof result === 'object') {
    if (typeof result.path === 'string') values.push(result);
    if (Array.isArray(result.outputs)) values.push(...result.outputs);
  }
  values.push(...requestedOutputs);
  return values.filter(item => item && typeof item.path === 'string');
}

async function materializeOutputs(result) {
  const seen = new Set();
  for (const output of resultOutputs(result)) {
    const sourcePath = path.resolve(output.path);
    if (!fs.existsSync(sourcePath)) continue;
    const targetPath = outputTarget(sourcePath);
    await fsp.mkdir(path.dirname(targetPath), {recursive: true});
    if (targetPath !== sourcePath) await fsp.copyFile(sourcePath, targetPath);
    output.path = targetPath;
    seen.add(targetPath);
  }

  async function walk(directory) {
    const entries = await fsp.readdir(directory, {withFileTypes: true}).catch(() => []);
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else seen.add(fullPath);
    }
  }
  await walk(OUTPUT_DIR);
  return [...seen].map(filePath => ({
    path: filePath,
    relativePath: path.relative(OUTPUT_DIR, filePath),
  }));
}

function listNames(directory) {
  try { return fs.readdirSync(directory); } catch { return []; }
}

// Recorded once, before the first program runs. A reused Sandbox is restored
// to this state between programs by media-sandbox-reset.cjs.
function recordBaseline() {
  if (fs.existsSync(BASELINE_PATH)) return;
  fs.writeFileSync(BASELINE_PATH, JSON.stringify({
    root: listNames(ROOT),
    tmp: listNames('/tmp'),
    pids: listNames('/proc').filter(name => /^\d+$/.test(name)).map(Number),
  }));
}

async function main() {
  await fsp.mkdir(INPUT_DIR, {recursive: true});
  await fsp.mkdir(OUTPUT_DIR, {recursive: true});
  await fsp.mkdir(WORK_DIR, {recursive: true});
  recordBaseline();
  if (!fs.existsSync(entryFile)) await fsp.writeFile(entryFile, source.originalCode || '');

  const ffmpegPath = await findFfmpeg();
  const ffprobePath = findFfprobe();
  const context = {
    ...config,
    inputFiles: config.inputFiles,
    paths: {workDir: WORK_DIR, inputDir: INPUT_DIR, outputDir: OUTPUT_DIR, workspaceDir: WORK_DIR},
    workspaceDir: WORK_DIR,
    ffmpegPath,
    ffprobePath,
  };
  const moduleState = {exports: {}};
  const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
  const runner = new AsyncFunction(
    'require', 'process', 'console', 'fetch', 'ctx', 'context', 'inputFiles',
    'outputDir', 'inputDir', 'workDir', 'workspaceDir', 'ffmpegPath', 'ffprobePath',
    'downloadFile', 'saveToWorkspace', 'saveOutput', 'probeVideo', '__filename',
    '__dirname', 'module', 'exports', source.compiledCode,
  );

  let result = await runner(
    openRequire, process, console, fetch, context, context, context.inputFiles,
    OUTPUT_DIR, INPUT_DIR, WORK_DIR, WORK_DIR, ffmpegPath, ffprobePath,
    downloadFile, saveToWorkspace, saveOutput, probeVideo, entryFile,
    path.dirname(entryFile), moduleState, moduleState.exports,
  );

  if (result === undefined) {
    const exported = moduleState.exports;
    const entry = exported && (exported.default ?? exported.main ?? exported.run ?? exported.handler);
    if (typeof entry === 'function') {
      result = await entry({
        require: openRequire, process, console, fetch, ctx: context, context,
        inputFiles: context.inputFiles, outputDir: OUTPUT_DIR, inputDir: INPUT_DIR,
        workDir: WORK_DIR, workspaceDir: WORK_DIR, ffmpegPath, ffprobePath,
        downloadFile, saveToWorkspace, saveOutput, probeVideo,
      });
    } else if (entry !== undefined) {
      result = entry;
    } else if (exported && (typeof exported !== 'object' || Object.keys(exported).length > 0)) {
      result = exported;
    }
  }

  const outputs = await materializeOutputs(result);
  await fsp.writeFile(RESULT_PATH, JSON.stringify({result, outputs}));
}

main().catch(async error => {
  const message = error && error.stack || String(error);
  await fsp.writeFile(RESULT_PATH, JSON.stringify({error: message, result: null, outputs: []})).catch(() => {});
  console.error(message);
  process.exitCode = 1;
});
`

// Restores a reused Sandbox to the state recorded before its first program:
// stops processes the program left behind and removes the files it created.
// Installed npm packages are kept, exactly as within one program today.
export const MEDIA_SANDBOX_RESET_SOURCE = String.raw`
const fs = require('fs');
const path = require('path');

const ROOT = '/vercel/sandbox';
const BASELINE_PATH = path.join(ROOT, '.makaron-media-baseline.json');
const KEEP = new Set(['node_modules', 'package.json', 'package-lock.json', '.npm', path.basename(BASELINE_PATH)]);
const WORK_DIRS = ['agent-inputs', 'agent-outputs', 'agent-work'];

function listNames(directory) {
  try { return fs.readdirSync(directory); } catch { return []; }
}

function parentOf(pid) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || 0;
  } catch { return 0; }
}

const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
const keepPids = new Set(baseline.pids);
for (let pid = process.pid; pid > 1; pid = parentOf(pid)) keepPids.add(pid);
for (const name of listNames('/proc')) {
  const pid = Number(name);
  if (!Number.isInteger(pid) || pid <= 1 || keepPids.has(pid)) continue;
  try { process.kill(pid, 'SIGKILL'); } catch {}
}

const rootBaseline = new Set(baseline.root);
for (const name of listNames(ROOT)) {
  if (KEEP.has(name) || rootBaseline.has(name)) continue;
  fs.rmSync(path.join(ROOT, name), {recursive: true, force: true});
}
for (const name of WORK_DIRS) {
  fs.rmSync(path.join(ROOT, name), {recursive: true, force: true});
  fs.mkdirSync(path.join(ROOT, name), {recursive: true});
}
fs.rmSync(path.join(ROOT, 'agent-result.json'), {force: true});

const tmpBaseline = new Set(baseline.tmp);
for (const name of listNames('/tmp')) {
  if (tmpBaseline.has(name)) continue;
  try { fs.rmSync(path.join('/tmp', name), {recursive: true, force: true}); } catch {}
}
`

type SandboxInstance = import('@vercel/sandbox').Sandbox

// Same user and project only: a warm Sandbox never crosses an ownership boundary.
const warmSandboxes = new MediaSandboxPool<SandboxInstance>({
  stop: sandbox => sandbox.stop({ signal: AbortSignal.timeout(10_000) }).then(() => undefined),
  background: work => after(work),
})

export function mediaSandboxReuseEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.MEDIA_SANDBOX_REUSE?.trim().toLowerCase() !== 'off'
}

function sandboxLifetimeMs(timeoutMs: number): number {
  return Math.max(60_000, Math.min(5 * 60_000, timeoutMs + 60_000))
}

async function createMediaSandbox(timeoutMs: number): Promise<PooledSandbox<SandboxInstance>> {
  const { Sandbox } = await import('@vercel/sandbox')
  const snapshotId = process.env.MEDIA_SANDBOX_SNAPSHOT_ID
  const lifetimeMs = sandboxLifetimeMs(timeoutMs)
  const createdAt = Date.now()
  const value = await Sandbox.create({
    ...(snapshotId
      ? { source: { type: 'snapshot' as const, snapshotId } }
      : { runtime: 'node24' }),
    resources: { vcpus: Math.max(1, Math.min(8, Number(process.env.MEDIA_SANDBOX_VCPUS || 4))) },
    timeout: lifetimeMs,
  })
  return { value, createdAt, timeoutAt: createdAt + lifetimeMs }
}

async function resetMediaSandbox(sandbox: SandboxInstance): Promise<void> {
  const result = await sandbox.runCommand({
    cmd: 'node',
    args: [SANDBOX_RESET_PATH],
    cwd: SANDBOX_ROOT,
    signal: AbortSignal.timeout(15_000),
  })
  if (result.exitCode !== 0) throw new Error(`Media Sandbox reset exited ${result.exitCode}`)
}

type StageLogger = (name: string, details?: Record<string, number>) => void

async function executeInMediaSandbox(
  options: VercelMediaSandboxOptions,
  session: PooledSandbox<SandboxInstance>,
  reuseKey: string | undefined,
  reused: boolean,
  stage: StageLogger,
): Promise<{ result: unknown; sandboxId: string }> {
  const sandbox = session.value
  // Set once the program has ended on its own and the Sandbox can serve another one.
  let reusable = false

  try {
    stage('prepare_inputs')
    if (!reused) {
      await sandbox.mkDir(SANDBOX_INPUT_DIR)
      await sandbox.mkDir(SANDBOX_OUTPUT_DIR)
      await sandbox.mkDir(SANDBOX_WORK_DIR)
    }

    const remoteInputs = options.inputFiles.map((input, index) => ({
      ...input,
      inputPath: `${SANDBOX_INPUT_DIR}/${String(index + 1).padStart(2, '0')}-${safeFileName(input.fileName, `input-${index + 1}`)}`,
    }))
    const sourceFileName = safeFileName(options.codePath || 'agent-media-code.tsx', 'agent-media-code.tsx')
    const context = {
      projectId: options.projectId,
      userId: options.userId,
      description: options.description || '',
      media: options.mediaItems,
      mediaRefs: options.mediaRefs,
      workspacePaths: options.workspacePaths,
      inputFiles: remoteInputs,
    }

    const plan = await planSandboxInputUpload(options.inputFiles.map((input, i) => ({
      local: input.inputPath,
      remote: remoteInputs[i].inputPath,
    })), [
      {
        path: `${SANDBOX_WORK_DIR}/agent-source.json`,
        content: JSON.stringify({
          originalCode: options.code,
          compiledCode: options.compiledCode,
          fileName: sourceFileName,
        }),
      },
      {
        path: `${SANDBOX_WORK_DIR}/agent-context.json`,
        content: JSON.stringify(context),
      },
      {
        path: `${SANDBOX_WORK_DIR}/${sourceFileName}`,
        content: options.code,
      },
      {
        path: `${SANDBOX_ROOT}/media-sandbox-runner.cjs`,
        content: MEDIA_SANDBOX_RUNNER_SOURCE,
      },
      ...(reuseKey && !reused ? [{
        path: SANDBOX_RESET_PATH,
        content: MEDIA_SANDBOX_RESET_SOURCE,
      }] : []),
    ], SANDBOX_INPUT_DIR)
    // A reused Sandbox may be close to the lifetime set for its first program.
    // Extend it while the inputs upload, so the reused call does not wait for it.
    const missingLifetimeMs = Date.now() + sandboxLifetimeMs(options.timeoutMs) - session.timeoutAt
    const extended = reused && missingLifetimeMs > 0
      ? sandbox.extendTimeout(missingLifetimeMs).then(() => { session.timeoutAt += missingLifetimeMs })
      : Promise.resolve()
    extended.catch(() => {})
    stage('upload_inputs', { files: remoteInputs.length, inputBytes: plan.inputBytes, setupBytes: plan.setupBytes, batches: plan.batches.length })
    try {
      await uploadMediaSandboxInputs(sandbox, plan, stage)
      if (plan.splitFiles > 0) {
        stage('assemble_inputs', { files: plan.splitFiles })
        const assembly = await sandbox.runCommand('node', ['-e', ASSEMBLE_SANDBOX_INPUTS, SANDBOX_INPUT_DIR, String(plan.splitFiles)])
        if (assembly.exitCode !== 0) throw new Error('Sandbox input assembly failed before Agent execution')
      }
    } catch (error) {
      if (error instanceof SandboxInputChangedError) throw error
      // Infrastructure failures can use the existing local executor only with
      // the same source versions that were selected for this attempt.
      try {
        await plan.verifyLocalInputs()
      } catch {
        throw new VercelMediaSandboxExecutionError('Sandbox inputs changed or became unavailable during staging')
      }
      throw error
    }
    await extended

    stage('vm_run')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs)
    let command
    try {
      try {
        command = await sandbox.runCommand({
          cmd: 'node',
          args: ['media-sandbox-runner.cjs'],
          cwd: SANDBOX_ROOT,
          env: {
            HOME: SANDBOX_ROOT,
            LANG: 'C.UTF-8',
            LC_ALL: 'C.UTF-8',
            NODE_ENV: 'production',
            NPM_CONFIG_CACHE: `${SANDBOX_ROOT}/.npm`,
            PATH: '/vercel/sandbox/bin:/vercel/sandbox/node_modules/.bin:/vercel/runtimes/node24/bin:/usr/local/bin:/usr/bin:/bin',
            TZ: process.env.TZ || 'UTC',
          },
          signal: controller.signal,
        })
      } catch (error) {
        if (controller.signal.aborted) {
          throw new VercelMediaSandboxExecutionError(`Agent code timed out after ${options.timeoutMs}ms in Vercel Sandbox`)
        }
        throw error
      }
    } finally {
      clearTimeout(timer)
    }

    stage('read_result', { exitCode: command.exitCode })
    const manifestBuffer = await sandbox.readFileToBuffer({ path: SANDBOX_RESULT_PATH })
    const stderr = await command.stderr().catch(() => '')
    if (!manifestBuffer) {
      throw new VercelMediaSandboxExecutionError(
        `Vercel media Sandbox did not produce a result (exit ${command.exitCode}): ${stderr.slice(-8000)}`,
      )
    }
    const manifest = JSON.parse(manifestBuffer.toString('utf8')) as SandboxExecutionManifest & { error?: string }
    if (command.exitCode !== 0 || manifest.error) {
      // The program reported its own failure; the Agent usually repairs it and runs again.
      reusable = true
      const executionError = manifest.error || `Vercel media Sandbox exited ${command.exitCode}`
      const processOutput = stderr.trim()
      throw new VercelMediaSandboxExecutionError(
        processOutput && !executionError.includes(processOutput)
          ? `${executionError}\n\nSandbox process stderr:\n${processOutput.slice(-8000)}`
          : executionError,
      )
    }

    stage('retrieve_outputs', { files: manifest.outputs.length })
    const pathMap = new Map<string, string>()
    for (const output of manifest.outputs) {
      const relativePath = output.relativePath
        .split(/[\\/]+/)
        .filter(part => part && part !== '.' && part !== '..')
        .join(path.sep)
      const localPath = path.join(options.localOutputDir, relativePath || safeFileName(output.path, 'output.bin'))
      const body = await sandbox.readFileToBuffer({ path: output.path })
      if (!body) continue
      await mkdir(path.dirname(localPath), { recursive: true })
      await writeFile(localPath, body)
      pathMap.set(output.path, localPath)
    }

    stage('complete')
    reusable = true
    return {
      result: rewriteSandboxPaths(manifest.result, pathMap),
      sandboxId: sandbox.sandboxId,
    }
  } finally {
    if (reuseKey && reusable) {
      await warmSandboxes.park(reuseKey, session, () => resetMediaSandbox(sandbox)).catch(() => {})
    } else {
      await sandbox.stop().catch(() => {})
    }
  }
}

export async function runNodeMediaCodeInVercelSandbox(
  options: VercelMediaSandboxOptions,
): Promise<{ result: unknown; sandboxId: string }> {
  const start = Date.now()
  function stage(name: string, details: Record<string, number> = {}) {
    console.info('[media-sandbox] stage', { name, elapsedMs: Date.now() - start, rssBytes: process.memoryUsage.rss(), processPeakRssBytes: process.resourceUsage().maxRSS * 1024, ...details })
  }
  const reuseKey = mediaSandboxReuseEnabled() ? `${options.userId}:${options.projectId}` : undefined
  const warm = reuseKey ? await warmSandboxes.take(reuseKey) : undefined
  if (warm) {
    try {
      stage('reuse', { ageMs: Date.now() - warm.createdAt })
      const execution = await executeInMediaSandbox(options, warm, reuseKey, true, stage)
      console.log('[media-sandbox-session]', JSON.stringify({ reused: true, sandboxId: execution.sandboxId, ageMs: Date.now() - warm.createdAt }))
      return execution
    } catch (error) {
      if (error instanceof VercelMediaSandboxExecutionError || error instanceof SandboxInputChangedError) throw error
      // The warm Sandbox itself failed. A fresh one keeps today's behaviour.
      console.warn('[media-sandbox] warm Sandbox unavailable; starting a fresh one:', error)
    }
  }
  stage('create')
  const execution = await executeInMediaSandbox(options, await createMediaSandbox(options.timeoutMs), reuseKey, false, stage)
  if (reuseKey) console.log('[media-sandbox-session]', JSON.stringify({ reused: false, sandboxId: execution.sandboxId }))
  return execution
}
