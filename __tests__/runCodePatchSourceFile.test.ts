// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import { createPersistedCompositionDraft } from '@/lib/composition-draft';
import { resolveCompositionPatchBase } from '@/lib/composition-patch-base';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/workspace', () => ({
  readFile: vi.fn(async (path: string) => files.has(path) ? { content: files.get(path) } : null),
  writeFile: vi.fn(async (path: string, content: string) => {
    files.set(path, content);
    return { success: true, storageUrl: `https://workspace.test/${path}` };
  }),
}));

const runNode = vi.hoisted(() => vi.fn(async () => ({ type: 'error', content: 'mock node runtime' })));
vi.mock('@/lib/media-sandbox', () => ({ buildMediaItems: async () => [], runNodeMediaCode: runNode }));

const SOURCE_PATH = 'project/code/birthday-v2.js';
const source = [
  'function EndScene() {',
  '  const frame = useCurrentFrame();',
  '  return <AbsoluteFill style={{ opacity: 0.33, background: "#FFF7EC" }}><div>我们爱你</div></AbsoluteFill>;',
  '}',
  'function Composition(props) { return <AbsoluteFill><EndScene /></AbsoluteFill>; }',
].join('\n');

function makeTools(currentDesignPath?: string) {
  const query = { select: () => query, eq: () => query, order: async () => ({ data: [] }) };
  const ctx = {
    userId: 'owner', projectId: 'project', snapshotImages: [], currentSnapshotIndex: -1, currentDesignPath,
    supabase: { from: () => query },
  } as unknown as AgentContext;
  const tools = createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never);
  const execute = tools.run_code.execute!;
  return async (input: Parameters<typeof execute>[0]) =>
    await execute(input, { toolCallId: 'run', messages: [], context: {} }) as { code_path?: string; content: string };
}

const draftCode = (path?: string) => JSON.parse(files.get(path!)!).code as string;

describe('run_code patches a write_code_file source', () => {
  beforeEach(() => {
    files.clear();
    files.set(SOURCE_PATH, source);
  });

  it('runs the inline patch instead of silently re-rendering code_path, and updates the source file', async () => {
    const run = makeTools();
    const first = await run({ runtime: 'composition', code_path: SOURCE_PATH, composition: { width: 1080, height: 1920, props: { title: 'Hi' } } });
    expect(draftCode(first.code_path)).toContain('opacity: 0.33');

    const patched = await run({
      runtime: 'composition',
      code_path: SOURCE_PATH,
      code: `return { type: 'patch', code_path: '${SOURCE_PATH}', edits: [{ old: 'opacity: 0.33', new: 'opacity: 1' }] };`,
    });
    expect(patched.content).toContain('Patched');
    expect(draftCode(patched.code_path)).toContain('opacity: 1');
    expect(draftCode(patched.code_path)).not.toContain('opacity: 0.33');
    expect(JSON.parse(files.get(patched.code_path!)!)).toMatchObject({ width: 1080, height: 1920, props: { title: 'Hi' } });
    expect(files.get(SOURCE_PATH)).toContain('opacity: 1');

    // A later plain run of the file renders the patched source, not the old one.
    const rerun = await run({ runtime: 'composition', code_path: SOURCE_PATH });
    expect(draftCode(rerun.code_path)).toContain('opacity: 1');
  });

  it('uses the call-level code_path as the patch base when the patch result omits it', async () => {
    const run = makeTools();
    await run({ runtime: 'composition', code_path: SOURCE_PATH, composition: { width: 720, height: 1280 } });
    const patched = await run({
      runtime: 'composition',
      code_path: SOURCE_PATH,
      code: `return { type: 'patch', edits: [{ old: '我们爱你', new: '生日快乐' }] };`,
    });
    expect(patched.content).toContain(`from ${SOURCE_PATH}`);
    expect(draftCode(patched.code_path)).toContain('生日快乐');
  });

  it('still patches saved composition drafts', async () => {
    const run = makeTools();
    const first = await run({ runtime: 'composition', composition: { code: source, width: 1080, height: 1920 } });
    const patched = await run({
      runtime: 'composition',
      code: `return { type: 'patch', code_path: '${first.code_path}', edits: [{ old: 'opacity: 0.33', new: 'opacity: 0.8' }] };`,
    });
    expect(draftCode(patched.code_path)).toContain('opacity: 0.8');
    expect(files.get(SOURCE_PATH)).toContain('opacity: 0.33');
  });

  it('patches a script that returns a render result, re-runs it, and keeps the script in sync', async () => {
    const SCRIPT_PATH = 'project/code/birthday-card.js';
    files.set(SCRIPT_PATH, [
      'const code = String.raw`',
      'var CARD_END_OPACITY = 0.33;',
      'function Composition(props) { return <AbsoluteFill style={{ opacity: CARD_END_OPACITY }}><div>{props.title}</div></AbsoluteFill>; }',
      '`;',
      'return {',
      "  type: 'render',",
      '  code,',
      '  width: 1080,',
      '  height: 1920,',
      "  props: { title: '生日快乐', note: '岁岁平安' },",
      '  animation: { fps: 30, durationInSeconds: 6 },',
      '};',
    ].join('\n'));
    const run = makeTools();
    await run({ runtime: 'composition', code_path: SCRIPT_PATH });

    const patched = await run({
      runtime: 'composition',
      code_path: SCRIPT_PATH,
      code: `return { type: 'patch', code_path: '${SCRIPT_PATH}', edits: [
        { old: 'var CARD_END_OPACITY = 0.33;', new: 'var CARD_END_OPACITY = 1;' },
        { old: "title: '生日快乐',", new: "title: '妈妈生日快乐'," },
      ] };`,
    });
    expect(patched.content).toContain('Patched');
    const draft = JSON.parse(files.get(patched.code_path!)!);
    expect(draft.code).toContain('CARD_END_OPACITY = 1;');
    expect(draft.props).toEqual({ title: '妈妈生日快乐', note: '岁岁平安' });
    expect(draft).toMatchObject({ width: 1080, height: 1920, animation: { fps: 30, durationInSeconds: 6 } });
    expect(files.get(SCRIPT_PATH)).toContain("title: '妈妈生日快乐',");

    const rerun = await run({ runtime: 'composition', code_path: SCRIPT_PATH });
    expect(JSON.parse(files.get(rerun.code_path!)!).props.title).toBe('妈妈生日快乐');

    const broken = await run({
      runtime: 'composition',
      code: `return { type: 'patch', code_path: '${SCRIPT_PATH}', edits: [{ old: '\`;', new: '' }] };`,
    });
    expect(broken.content).toContain('no longer runs after the edits');
    expect(files.get(SCRIPT_PATH)).toContain('CARD_END_OPACITY = 1;');
  });

  it('explains why a non-composition file cannot be a patch base', () => {
    const base = resolveCompositionPatchBase('project/media-code/probe.js', 'const x = 1;\nreturn { type: "text", content: x };');
    expect(base).toHaveProperty('error');
    expect((base as { error: string }).error).toContain('is not a saved composition draft, a Remotion component source file, or a script');
  });
});

describe('run_code replays a saved composition draft', () => {
  const path = 'project/drafts/backup.json';
  const design = { code: source, width: 640, height: 480 };
  const saved = createPersistedCompositionDraft(design);
  beforeEach(() => files.clear());

  it('reopens the actual autosave by path in a new run and retains the saved design and provenance', async () => {
    const first = await makeTools('project/code/original.json')({
      runtime: 'composition', description: 'Title card', video_layout: 'inset',
      composition: {
        code: 'const Composition = function(props) { return <AbsoluteFill><div>{props.title}</div></AbsoluteFill>; };',
        width: 960, height: 540, props: { title: 'A new day' },
        animation: { fps: 24, durationInSeconds: 4.5, format: 'mp4' },
        fontSubstitutions: { STKaiti: 'Ma Shan Zheng' },
      },
    });
    const autosave = first.code_path!;
    expect(autosave).toBe('project/drafts/latest-composition.json');
    const original = JSON.parse(files.get(autosave)!);
    expect(original.__makaronDraft.sourceDesignPath).toBe('project/code/original.json');
    const run = makeTools('project/code/unrelated.json');
    const replay = await run({ runtime: 'composition', code_path: autosave });
    expect(replay.content).toContain('Composition ready');
    expect(replay.code_path).toBe(autosave);
    expect(JSON.parse(files.get(autosave)!)).toEqual({
      ...original, __makaronDraft: { ...original.__makaronDraft, savedAt: expect.any(String) },
    });
    const edited = await run({ runtime: 'composition', code: "return { type: 'patch', props: { title: 'Updated' } };" });
    expect(edited.content).toContain('Patched');
    expect(JSON.parse(files.get(autosave)!)).toMatchObject({ code: original.code, props: { title: 'Updated' } });
  });

  it('recognizes a named JSX draft before source detection without inheriting unrelated metadata or rewriting the backup', async () => {
    const run = makeTools('project/code/other.json');
    await run({ composition: {
      code: source, width: 1080, height: 1920, props: { unrelated: true },
      animation: { fps: 30, durationInSeconds: 10 },
    } });
    // A field in the file cannot select a different run_code result handler.
    const backup = JSON.stringify({ ...saved, __makaronScaffold: true, type: 'patch', edits: [] });
    files.set(path, backup);
    const replay = await run({ runtime: 'design', code_path: path });
    expect(replay.content).toContain('Composition ready');
    expect(files.get(path)).toBe(backup);
    const output = JSON.parse(files.get(replay.code_path!)!);
    expect(output).toMatchObject({ width: 640, height: 480, __makaronScaffold: true });
    expect(output.code).toContain('opacity: 0.33');
    expect(output.animation).toBeUndefined();
    expect(output.props).toBeUndefined();
    expect(output.__makaronDraft.sourceDesignPath).toBeUndefined();
  });

  it.each([
    ['bad JSON', '{', 'Invalid JSON'],
    ['unmarked JSON', JSON.stringify(design), 'Invalid composition draft'],
    ['bad dimensions', JSON.stringify({ ...saved, width: -1 }), 'Invalid composition draft'],
    ['bad layout', JSON.stringify({ ...saved, videoLayout: 'invalid' }), 'Invalid composition draft'],
    ['bad animation', JSON.stringify({ ...saved, animation: { fps: 0 } }), 'Invalid composition draft'],
    ['invalid JSX', JSON.stringify({ ...saved, code: 'function Composition() { return <div>' }), 'compile error'],
  ])('does not autosave %s', async (_, content, error) => {
    files.set(path, content);
    const result = await makeTools()({ runtime: 'composition', code_path: path });
    expect(result.content).toContain(error);
    expect([...files]).toEqual([[path, content]]);
  });

  it('checks the requested aspect and still honors inline patches on the same path', async () => {
    const run = makeTools();
    const content = JSON.stringify(saved);
    files.set(path, content);
    const rejected = await run({ runtime: 'composition', code_path: path, target_aspect_ratio: '9:16' });
    expect(rejected.content).toContain('does not match the requested');
    expect([...files]).toEqual([[path, content]]);
    const edited = await run({
      runtime: 'composition', code_path: path,
      code: "return { type: 'patch', edits: [{ old: 'opacity: 0.33', new: 'opacity: 0.9' }] };",
    });
    expect(edited.content).toContain('Patched');
    expect(draftCode(edited.code_path)).toContain('opacity: 0.9');
    expect(files.get(path)).toBe(content);
  });

  it('leaves node dispatch untouched', async () => {
    const content = JSON.stringify(saved);
    files.set(path, content);
    const result = await makeTools()({ runtime: 'node', code_path: path });
    expect(result.content).toContain('mock node runtime');
    expect(runNode).toHaveBeenCalledWith(expect.objectContaining({ code: content, codePath: path }));
    expect([...files]).toEqual([[path, content]]);
  });
});
