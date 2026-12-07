// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import { clearWorkspaceCache } from '@/lib/workspace';

const storageOrigin = 'https://workspace.test';
const objectPrefix = '/storage/v1/object/images/';
const publicPrefix = '/storage/v1/object/public/images/';
const workspacePrefix = 'owner/workspace/';
const sourcePath = 'test-project/code/生日短片.tsx';
const source = 'function Composition() { return <AbsoluteFill><div>生日快乐</div></AbsoluteFill>; }';

function createStorageStub() {
  const uploads: string[] = [];
  const objects = new Map<string, BodyInit>();
  const rows = new Map<string, { path: string; storage_url: string }>();
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    expect(url.origin).toBe(storageOrigin);
    if (method === 'POST' && url.pathname.startsWith(objectPrefix)) {
      const key = decodeURIComponent(url.pathname.slice(objectPrefix.length));
      uploads.push(key);
      // Supabase Storage's VALID_OBJECT_KEY (src/storage/limits.ts).
      if (!/^[A-Za-z0-9_/!.*'() &$=@;:+,?-]+$/.test(key)) {
        return Response.json({ statusCode: '400', error: 'InvalidKey', message: `Invalid key: ${key}` }, { status: 400 });
      }
      objects.set(key, init!.body!);
      return Response.json({ Key: `images/${key}` });
    }
    if (method === 'GET' && url.pathname.startsWith(publicPrefix)) {
      const body = objects.get(decodeURIComponent(url.pathname.slice(publicPrefix.length)));
      return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
    }
    if (method === 'GET' && url.pathname === '/rest/v1/snapshots') return Response.json([]);
    if (url.pathname === '/rest/v1/workspace_files') {
      if (method === 'POST') {
        const row = JSON.parse(String(init?.body));
        rows.set(row.path, row);
        return new Response(null, { status: 201 });
      }
      if (method === 'GET') {
        const path = url.searchParams.get('path')?.slice('like.'.length);
        const row = path ? rows.get(path) : undefined;
        return Response.json(path ? (row ? [row] : []) : [...rows.values()]);
      }
    }
    throw new Error(`Unexpected Supabase request: ${method} ${url.pathname}`);
  };
  const supabase = createClient(storageOrigin, 'fixture', {
    global: { fetch: fetchStub }, auth: { persistSession: false, autoRefreshToken: false },
  });
  vi.stubGlobal('fetch', fetchStub);
  return { supabase, uploads, objects, rows };
}

function makeTools(supabase: AgentContext['supabase']) {
  const ctx: AgentContext = {
    supabase, userId: 'owner', projectId: 'test-project', snapshotImages: [], currentSnapshotIndex: -1,
    currentImage: '', generatedImages: [], explicitMediaIndices: [],
  };
  const tools = createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never);
  const options = { toolCallId: 'fixture', messages: [], context: {} };
  const write = tools.write_code_file.execute!;
  const read = tools.read_file.execute!;
  const run = tools.run_code.execute!;
  return {
    write: (input: Parameters<typeof write>[0]) => write(input, options),
    read: (path: string) => read({ path }, options),
    run: (input: Parameters<typeof run>[0]) => run(input, options),
  };
}

describe('write_code_file storage paths', () => {
  let cacheDir: string;
  let storage: ReturnType<typeof createStorageStub>;

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), 'write-code-file-paths-'));
    vi.stubEnv('MAKARON_WORKSPACE_CACHE_DIR', cacheDir);
    storage = createStorageStub();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    clearWorkspaceCache();
    await rm(cacheDir, { recursive: true, force: true });
  });

  async function clearLocalMirror() {
    await rm(cacheDir, { recursive: true, force: true });
    clearWorkspaceCache();
  }

  it('persists a Chinese basename on the first upload and reuses the returned path for reading, running and patching', async () => {
    const { write } = makeTools(storage.supabase);
    const saved = await write({ path: sourcePath, content: source });
    expect(saved).toMatchObject({ success: true, runtime: 'composition' });
    const path = (saved as { path: string }).path;
    expect(path).toMatch(/^test-project\/code\/[A-Za-z0-9_-]+\.tsx$/);
    expect(saved).toHaveProperty('message', expect.stringContaining(`code_path: "${path}"`));
    const key = `${workspacePrefix}${path}`;
    expect(storage.uploads).toEqual([key]);
    expect(saved).toHaveProperty('storageUrl', `${storageOrigin}${publicPrefix}${key}`);
    expect(storage.rows.get(path)).toMatchObject({ path, storage_url: `${storageOrigin}${publicPrefix}${key}` });

    // Force subsequent tools to use the index and Storage object, without the writer's caches.
    await clearLocalMirror();
    const { read, run } = makeTools(storage.supabase);
    expect(await read(path)).toMatchObject({ path, content: source });
    expect(await run({ code_path: path })).toHaveProperty('content', expect.stringContaining('Composition ready'));
    const patched = await run({
      code_path: path,
      code: `return { type: 'patch', edits: [{ old: '生日快乐', new: '天天开心' }] };`,
    });
    expect(patched).toHaveProperty('content', expect.stringContaining(`Patched from ${path}`));
    await clearLocalMirror();
    expect(await read(path)).toMatchObject({ content: source.replace('生日快乐', '天天开心') });
    expect(await run({ code_path: path })).toHaveProperty('content', expect.stringContaining('Composition ready'));

    expect(await write({ path: sourcePath, content: source })).toMatchObject({ success: true, path });
    expect(await write({ path, content: source })).toMatchObject({ success: true, path });
    expect(storage.uploads.filter(key => key.includes('/code/'))).toEqual([key, key, key, key]);
  });

  it('keeps distinct Unicode names separate and preserves explicit extensions and runtime', async () => {
    const { write } = makeTools(storage.supabase);
    const paths = [
      ['test-project/media-code/镜头甲.mjs', /^test-project\/media-code\/[A-Za-z0-9_-]+\.mjs$/],
      ['test-project/media-code/镜头乙.mjs', /^test-project\/media-code\/[A-Za-z0-9_-]+\.mjs$/],
      ['test-project/media-code/镜头/inspect.cjs', /^test-project\/media-code\/[A-Za-z0-9_-]+\/inspect\.cjs$/],
      ['test-project/media-code/镜头', /^test-project\/media-code\/[A-Za-z0-9_-]+\.js$/],
    ] as const;
    for (const [path, expected] of paths) {
      const saved = await write({ path, runtime: 'node', content: path });
      expect(saved).toMatchObject({ success: true, path: expect.stringMatching(expected), runtime: 'node' });
    }
    expect(storage.objects.size).toBe(paths.length);
    expect([...storage.objects.values()]).toEqual(paths.map(([path]) => path));
  });

  it('preserves supported explicit ASCII paths and the existing omitted-path slug', async () => {
    const { write } = makeTools(storage.supabase);
    const explicit = 'test-project/code/Take_02 (final).JSX';
    const defaultPath = 'test-project/media-code/inspect-frames.js';
    expect(await write({ path: explicit, content: source })).toMatchObject({ success: true, path: explicit });
    expect(await write({ name: 'Inspect Frames', runtime: 'node', content: source })).toMatchObject({ success: true, path: defaultPath });
    expect(storage.uploads).toEqual([`${workspacePrefix}${explicit}`, `${workspacePrefix}${defaultPath}`]);
  });
});
