// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import { applyTextEdits, resolveCompositionPatchBase } from '@/lib/composition-patch-base';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/workspace', () => ({
  readFile: vi.fn(async (path: string) => files.has(path) ? { content: files.get(path) } : null),
  writeFile: vi.fn(async (path: string, content: string) => {
    files.set(path, content);
    return { success: true, storageUrl: `https://workspace.test/${path}` };
  }),
}));

const SOURCE_PATH = 'project/code/birthday-v2.js';
const source = [
  'function EndScene() {',
  '  const frame = useCurrentFrame();',
  '  return <AbsoluteFill style={{ opacity: 0.33, background: "#FFF7EC" }}><div>我们爱你</div></AbsoluteFill>;',
  '}',
  'function Composition(props) { return <AbsoluteFill><EndScene /></AbsoluteFill>; }',
].join('\n');

function makeTools(snapshotImages: string[] = []) {
  const query = { select: () => query, eq: () => query, in: async () => ({ data: [] }), order: async () => ({ data: [] }) };
  const ctx = {
    userId: 'owner', projectId: 'project', snapshotImages, currentSnapshotIndex: -1,
    supabase: {
      from: () => query,
      storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: 'https://storage.test/' } }) }) },
    },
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

  const storage = 'https://cdn.makaron.app/storage/v1/object/public/images/owner';
  const oldUrl = `${storage}/old-project/audio/orig.mp3`;
  const newUrl = `${storage}/workspace/project/media/audio/new.wav`;
  const audioCode = `const a = '${oldUrl}'; function Composition() { return <AbsoluteFill><Audio src={a} /></AbsoluteFill>; }`;

  it.each(['draft', 'source', 'script'])('rejects a nested audio URL before saving a %s and accepts a whole-URL retry', async kind => {
    const path = kind === 'draft' ? 'project/drafts/audio.json' : SOURCE_PATH;
    const design = { code: audioCode, width: 640, height: 360, animation: { fps: 30, durationInSeconds: 2 } };
    files.set(path, kind === 'draft' ? JSON.stringify(design) : kind === 'source' ? audioCode
      : `const code = String.raw\`${audioCode}\`; return { type: 'render', code, width: 640, height: 360 };`);
    const before = new Map(files);
    const run = makeTools();
    const patch = (old: string) => run({
      runtime: 'composition',
      code_path: path,
      code: `return { type: 'patch', edits: [{ old: '${old}', new: '${newUrl}' }] };`,
    });

    const rejected = await patch('orig.mp3');
    expect(rejected.content).toContain('Patch failed');
    expect(rejected.content).toContain('entire original URL');
    expect(rejected.content).not.toContain(storage);
    expect(files).toEqual(before);

    const retry = await patch(oldUrl);
    expect(retry.content).toContain('Patched');
    expect(draftCode(retry.code_path)).toBe(audioCode.replace(oldUrl, newUrl));
  });

  const script = [
    `const path = '${storage}/old-project/audio/';`,
    "const song = path + 'orig.mp3';",
    "const code = 'const a = ' + JSON.stringify(song) + '; function Composition() { return <Audio src={a} />; }';",
    "return { type: 'render', code, width: 640, height: 360 };",
  ].join('\n');

  it.each([
    ['a media marker', audioCode, '<<<media_1>>>'],
    ['a concatenated script URL', script, newUrl],
    ['a concatenated marker', script, '<<<media_1>>>'],
  ])('checks %s after expansion before writing the source or draft', async (_, input, replacement) => {
    files.set(SOURCE_PATH, input);
    const before = new Map(files);
    const run = makeTools([newUrl]);
    const rejected = await run({
      runtime: 'composition', code_path: SOURCE_PATH,
      code: `return { type: 'patch', edits: [{ old: 'orig.mp3', new: '${replacement}' }] };`,
    });
    expect(rejected.content).toContain('Patch failed');
    expect(rejected.content).not.toContain(storage);
    expect(files).toEqual(before);
  });

  it('checks script-generated props and explicit props before saving', async () => {
    files.set(SOURCE_PATH, script.replace('code, width:', 'code: "function Composition(p){return <Audio src={p.src}/>}", props: {src: song}, width:'));
    const before = new Map(files);
    const run = makeTools([newUrl]);
    for (const patch of [
      { edits: [{ old: 'orig.mp3', new: newUrl }] },
      { props: { src: oldUrl.replace('orig.mp3', '<<<media_1>>>') } },
    ]) {
      const result = await run({
        runtime: 'composition', code_path: SOURCE_PATH,
        code: 'return ' + JSON.stringify({ type: 'patch', ...patch }),
      });
      expect(result.content).toContain('Patch failed');
      expect(files).toEqual(before);
    }
  });

  it.each([
    ['an inherited marker', audioCode.replace('orig.mp3', '<<<media_1>>>'), 'const a', 'let a'],
    ['a previously concatenated script URL', script.replace('orig.mp3', newUrl), 'width: 640', 'width: 720'],
  ])('allows unrelated edits with %s', async (_, input, old, replacement) => {
    files.set(SOURCE_PATH, input);
    const run = makeTools([newUrl]);
    const result = await run({
      runtime: 'composition', code_path: SOURCE_PATH,
      code: `return { type: 'patch', edits: [{ old: '${old}', new: '${replacement}' }] };`,
    });
    expect(result.content).toContain('Patched');
    expect(files.get(SOURCE_PATH)).toBe(input.replace(old, replacement));
  });

  it('allows a comma-separated list of storage URLs in a single literal', async () => {
    const list = audioCode.replace(oldUrl, `${oldUrl},SECOND`).replace('src={a}', "src={a.split(',')[1]}");
    files.set(SOURCE_PATH, list);
    const result = await makeTools()({
      runtime: 'composition', code_path: SOURCE_PATH,
      code: `return { type: 'patch', edits: [{ old: 'SECOND', new: '${newUrl}' }] };`,
    });
    expect(result.content).toContain('Patched');
    expect(draftCode(result.code_path)).toBe(list.replace('SECOND', newUrl));
  });

  it('allows filename edits, URL-valued queries and fragments, and separate URLs', () => {
    const code = `const src = "${oldUrl}?next=redirect#fallback", other = "ref";`;
    expect(applyTextEdits(code, [
      { old: 'orig.mp3', new: 'different.wav' },
      { old: 'redirect', new: newUrl },
      { old: 'fallback', new: newUrl },
      { old: '"ref"', new: `"${newUrl}"` },
    ])).toEqual({ text: `const src = "${storage}/old-project/audio/different.wav?next=${newUrl}#${newUrl}", other = "${newUrl}";` });
  });

  it('keeps adjacent CSS URLs and proxy paths separate from storage keys', () => {
    const css = `background:url(${storage}/one.png),url(${storage}/two.png)`;
    const proxy = `https://proxy.test/resize/640/${newUrl}`;
    for (const value of [css, proxy]) {
      expect(applyTextEdits('const v = "ref";', [{ old: 'ref', new: value }])).toEqual({ text: `const v = "${value}";` });
    }
  });

  it('does not block unrelated edits or repairs of an already broken source', () => {
    const broken = audioCode.replace('orig.mp3', newUrl);
    const mp3 = newUrl.replace('.wav', '.mp3');
    expect(applyTextEdits(broken, [{ old: newUrl, new: mp3 }])).toHaveProperty('error');
    expect(applyTextEdits(broken, [{ old: 'const a', new: 'let a' }])).toEqual({ text: broken.replace('const a', 'let a') });
    expect(applyTextEdits(broken, [{ old: `${storage}/old-project/audio/${newUrl}`, new: newUrl }]))
      .toEqual({ text: audioCode.replace(oldUrl, newUrl) });
  });

  it('checks the final batch and catches another occurrence of the same nested URL', () => {
    const duplicate = audioCode.replace('orig.mp3', newUrl);
    const code = `${duplicate} const track = "${oldUrl}";`;
    expect(applyTextEdits(code, [{ old: 'orig.mp3', new: newUrl }])).toHaveProperty('error');
    expect(applyTextEdits(audioCode, [
      { old: 'orig.mp3', new: newUrl },
      { old: `${storage}/old-project/audio/`, new: '' },
    ])).toEqual({ text: audioCode.replace(oldUrl, newUrl) });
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
