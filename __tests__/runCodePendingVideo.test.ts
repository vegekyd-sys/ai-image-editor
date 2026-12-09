// @vitest-environment node
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSnapshotIndexRow } from '@/lib/agent-media-index';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import { compositionDraftPath } from '@/lib/composition-draft';
import { VIDEO_PLACEHOLDER_IMAGE } from '@/lib/editor/timeline-derivations';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/workspace', () => ({
  readFile: vi.fn(async (path: string) => files.has(path) ? { content: files.get(path) } : null),
  writeFile: vi.fn(async (path: string, content: string) => {
    files.set(path, content);
    return { success: true, storageUrl: `https://workspace.test/${path}` };
  }),
}));

const draftPath = compositionDraftPath('project');
const sourcePath = 'project/code/clip.js';
const imageUrl = 'https://assets.test/still.png';
const videoUrl = `data:video/mp4;base64,${readFileSync('__tests__/fixtures/mp4-color-range.mp4').toString('base64')}`;
const composition = 'function Composition({ scenes }) { return <AbsoluteFill><Video src={scenes[0].clipThree} /></AbsoluteFill>; }';
const animation = { fps: 30, durationInSeconds: 1 };
const props = { scenes: [{ clipThree: '<<<media_4>>>' }] };
const input = { runtime: 'composition' as const, code_path: sourcePath, target_aspect_ratio: '1:1' };

function makeTools() {
  const rows: AgentSnapshotIndexRow[] = [
    { image_url: imageUrl },
    { image_url: 'https://assets.test/still-two.png' },
    { image_url: 'https://assets.test/still-three.png' },
    { type: 'video', image_url: VIDEO_PLACEHOLDER_IMAGE, video_meta: { status: 'processing', videoUrl: null } },
  ];
  const refresh = vi.fn(async () => ({ data: rows }));
  const query = { select: () => query, eq: () => query, order: refresh };
  const ctx = {
    userId: 'owner', projectId: 'project', snapshotImages: rows.map(row => row.image_url),
    currentSnapshotIndex: 0, supabase: { from: () => query },
  } as unknown as AgentContext;
  const tools = createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never);
  const execute = tools.run_code.execute!;
  return {
    ctx, rows, refresh, tools,
    run: async (input: Parameters<typeof execute>[0]) =>
      await execute(input, { toolCallId: 'composition', messages: [], context: {} }) as { code_path?: string; content: string },
  };
}

describe('run_code composition video readiness', () => {
  beforeEach(() => files.clear());

  it('preserves the previous draft until the saved script’s media_4 binds to a real MP4', async () => {
    const { ctx, rows, refresh, run } = makeTools();
    const still = await run({ runtime: 'composition', composition: {
      code: 'function Composition({ image }) { return <Img src={image} />; }',
      width: 32, height: 32, props: { image: '<<<media_1>>>', cardPlaceholder: VIDEO_PLACEHOLDER_IMAGE },
    } });
    expect(still.code_path).toBe(draftPath);
    const previousDraft = files.get(draftPath);
    expect(JSON.parse(previousDraft!).props).toMatchObject({ image: imageUrl, cardPlaceholder: VIDEO_PLACEHOLDER_IMAGE });
    const source = `return { type: 'render', code: ${JSON.stringify(composition)}, width: 32, height: 32,
      animation: ${JSON.stringify(animation)}, props: ${JSON.stringify(props)} };`;
    files.set(sourcePath, source);

    const blocked = await run(input);
    expect(blocked).not.toHaveProperty('code_path');
    expect(blocked.content).toContain('<<<media_4>>>');
    expect(blocked.content).toContain('still processing');
    expect(files.get(draftPath)).toBe(previousDraft);
    expect(files.get(sourcePath)).toBe(source);
    expect(ctx.snapshotImages[3]).toBe(VIDEO_PLACEHOLDER_IMAGE);

    rows[3].video_meta = { status: 'completed', videoUrl, width: 32, height: 32 };
    const saved = await run(input);
    expect(saved.code_path).toBe(draftPath);
    expect(JSON.parse(files.get(draftPath)!)).toMatchObject({
      code: expect.stringContaining('<Video src={scenes[0].clipThree}'), animation,
      props: { scenes: [{ clipThree: videoUrl }] },
    });
    expect(files.get(sourcePath)).toBe(source);
    expect(ctx.snapshotImages[3]).toBe(videoUrl);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('checks merged patch props before replacing the draft or writing source edits', async () => {
    const { rows, run } = makeTools();
    const source = 'function Composition({ scenes }) { return <AbsoluteFill />; }';
    files.set(sourcePath, source);
    await run({ ...input, composition: { width: 32, height: 32, props: { title: 'existing' } } });
    const previousDraft = files.get(draftPath);
    const code = `return { type: 'patch', props: ${JSON.stringify(props)}, edits: ${JSON.stringify([
      { old: source, new: composition },
    ])} };`;
    rows[3].image_url = 'https://assets.test/video-poster.jpg';

    const blocked = await run({ ...input, code });
    expect(blocked).not.toHaveProperty('code_path');
    expect(blocked.content).toContain('<<<media_4>>>');
    expect(files.get(sourcePath)).toBe(source);
    expect(files.get(draftPath)).toBe(previousDraft);

    rows[3].video_meta = { status: 'completed', videoUrl, width: 32, height: 32 };
    expect((await run({ ...input, code })).code_path).toBe(draftPath);
    expect(files.get(sourcePath)).toBe(composition);
    expect(JSON.parse(files.get(draftPath)!).props).toMatchObject({ title: 'existing', scenes: [{ clipThree: videoUrl }] });
  });

  it('recognizes the placeholder in a source-code marker even when no snapshot row is available', async () => {
    const { rows, run } = makeTools();
    rows.pop();
    const blocked = await run({ runtime: 'composition', composition: {
      code: 'function Composition() { return <Video src="<<<media_4>>>" />; }', width: 32, height: 32,
    } });
    expect(blocked.content).toContain('<<<media_4>>>');
    expect(blocked.content).toContain('still processing');
    expect(files.has(draftPath)).toBe(false);
  });

  it('binds numbered composition parts through the same readiness gate', async () => {
    const { rows, tools } = makeTools();
    const write = tools.write_file.execute!;
    const writePart = (input: Parameters<typeof write>[0]) => write(input, {
      toolCallId: 'write-part', messages: [], context: {},
    });
    const root = { path: 'project/drafts/composition-parts/90-root.js', content: composition };
    await writePart({
      path: 'project/drafts/composition-parts/00-foundation.js', content: 'const background = "black";',
      compositionMetadata: { width: 32, height: 32, props, animation },
    });
    expect(await writePart(root)).toMatchObject({ compositionWorkspace: {
      status: 'invalid', diagnostics: [expect.stringContaining('<<<media_4>>>')],
    } });
    expect(files.has(draftPath)).toBe(false);
    expect(files.get(root.path)).toBe(composition);

    rows[3].video_meta = { status: 'completed', videoUrl };
    expect(await writePart(root)).toMatchObject({ compositionWorkspace: { status: 'ready', designPath: draftPath } });
    expect(JSON.parse(files.get(draftPath)!).props).toMatchObject({ scenes: [{ clipThree: videoUrl }] });
  });
});
