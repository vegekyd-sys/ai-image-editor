// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import type { AudioAttachmentContext } from '@/lib/agent-context';
import { loadCompositionDraft } from '@/lib/composition-draft';
import { resolveCompositionAudioForRender } from '@/lib/composition-audio.server';
import { projectAudioRef } from '@/lib/composition-audio';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/workspace', () => ({
  readFile: vi.fn(async (path: string) => files.has(path) ? { content: files.get(path) } : null),
  writeFile: vi.fn(async (path: string, content: string) => {
    files.set(path, content);
    return { success: true, storageUrl: 'https://workspace.test/draft.json' };
  }),
}));

const speechUrl = 'https://workspace.test/speech.wav';
const bedUrl = 'https://workspace.test/bed.wav';
const attachments = [{ audioUrl: speechUrl, trackIndex: 8 }, { audioUrl: bedUrl, trackIndex: 3 }];
const code = 'function Composition(props) { return <AbsoluteFill><Audio src={props.audio.src} /></AbsoluteFill>; }';

const projectRoot = 'https://storage.test/storage/v1/object/public/images/';
const managedVoice = projectRoot + 'owner/project/audio/voice.wav';
const managedBed = projectRoot + 'owner/project/seed-audio/job/bed.mp3';
const voiceId = '132ac14c-6eda-4fca-9e5e-4f1c9093ee12';
const bedId = '473c17f9-9871-41b0-bf22-ec2fd602be28';
const managedRows = [
  { id: voiceId, audio_url: managedVoice, user_id: 'owner', project_id: 'project', status: 'completed' },
  { id: bedId, audio_url: managedBed, user_id: 'owner', project_id: 'project', status: 'completed' },
];

function makeTools(options: { audioAttachments?: AudioAttachmentContext[]; rows?: typeof managedRows } = {}) {
  const from = vi.fn((table: string) => {
    const filters = new Map<string, unknown>();
    const query = {
      select: () => query,
      eq: (field: string, value: unknown) => { filters.set(field, value); return query; },
      order: async () => ({ data: [] }),
      in: async (field: 'id' | 'audio_url', values: string[]) => ({
        data: table === 'project_music' ? (options.rows ?? managedRows).filter(row =>
          [...filters].every(([key, expected]) => row[key as keyof typeof row] === expected)
          && values.includes(row[field])) : [],
      }),
    };
    return query;
  });
  const ctx = {
    userId: 'owner', projectId: 'project', snapshotImages: [], currentSnapshotIndex: -1,
    supabase: { from, storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: projectRoot } }) }) } },
    audioAttachments: options.audioAttachments ?? attachments,
  } as unknown as AgentContext;
  const tools = createTools(ctx, { spec: { provider: 'test', supportsImageInput: true } } as never);
  const execute = tools.run_code.execute!;
  return {
    ctx,
    scope: { supabase: ctx.supabase!, projectId: ctx.projectId, userId: ctx.userId! },
    async run(input: Parameters<typeof execute>[0]) {
      return await execute(input, { toolCallId: 'composition', messages: [], context: {} }) as { code_path?: string; content: string };
    },
  };
}

describe('composition audio props', () => {
  beforeEach(() => files.clear());

  it('saves URLs selected from the active Audio Index and preserves ordinary text', async () => {
    const { run } = makeTools();
    const saved = await run({
      runtime: 'composition',
      composition: {
        code, width: 320, height: 180, props: { audio: { src: '<<<audio_2>>>' }, label: 'Take <<<audio_1>>>' },
      },
    });
    expect(saved.code_path).toBeDefined();
    expect(JSON.parse(files.get(saved.code_path!)!).props).toEqual({
      audio: { src: bedUrl }, label: 'Take <<<audio_1>>>',
    });
  });

  it('resolves a new patch marker while preserving the existing bound track', async () => {
    const { ctx, run } = makeTools();
    await run({
      runtime: 'composition',
      composition: {
        code, width: 320, height: 180, props: { audio: { src: bedUrl }, unrelated: '<<<audio_4>>>' },
      },
    });
    ctx.audioAttachments = [attachments[1], attachments[0]];
    const saved = await run({
      runtime: 'composition',
      code: "return { type: 'patch', props: { replacement: ['<<<audio_2>>>'] } };",
    });
    expect(saved.code_path).toBeDefined();
    expect(JSON.parse(files.get(saved.code_path!)!).props).toEqual({
      audio: { src: bedUrl }, unrelated: '<<<audio_4>>>', replacement: [speechUrl],
    });
  });

  it('saves IDs, reopens, and changes the mix in one run_code call without rebinding reordered audio', async () => {
    const initial = makeTools({ audioAttachments: [
      { audioUrl: managedVoice, trackIndex: 8, compositionAudioId: voiceId }, { audioUrl: managedBed, trackIndex: 3 },
    ] });
    const saved = await initial.run({
      runtime: 'composition',
      composition: {
        code: `function Composition({audio, bedGain, cue, external}) {
          const score = "${managedBed}";
          return <AbsoluteFill><Audio src={audio.src}/><Sequence from={cue}>
            <Audio src={score} volume={f => f < 6 ? bedGain : bedGain / 2}/>
          </Sequence><Audio src={external}/></AbsoluteFill>;
        }`,
        width: 320, height: 180, animation: { fps: 24, durationInSeconds: 2 },
        props: { audio: { src: '<<<audio_1>>>' }, bedGain: 0.6, cue: 12, external: speechUrl },
      },
    });
    expect(saved.content).toContain('Composition ready');
    const path = saved.code_path!;
    expect(files.get(path)).not.toContain(managedVoice);
    expect(files.get(path)).not.toContain(managedBed);
    const movedVoice = projectRoot + 'owner/project/audio/voice-current.wav';
    const reopened = makeTools({
      rows: [{ ...managedRows[0], audio_url: movedVoice }, managedRows[1]],
      audioAttachments: [{ audioUrl: managedBed, trackIndex: 3 }, { audioUrl: movedVoice, trackIndex: 8 }],
    });
    const prior = (await loadCompositionDraft(reopened.scope))!.draft;
    expect(prior.props?.audio).toEqual({ src: projectAudioRef(voiceId) });
    expect(prior.code).toContain(projectAudioRef(bedId));
    const preview = await resolveCompositionAudioForRender(prior, reopened.scope);
    expect(preview.props?.audio).toEqual({ src: movedVoice });
    const edited = await reopened.run({
      runtime: 'composition',
      code: `return {type:"patch", code_path:${JSON.stringify(path)}, props:{bedGain:0.35,cue:24}};`,
    });
    expect(edited.content).toContain('Patched');
    const latest = (await loadCompositionDraft(reopened.scope))!.draft;
    const render = await resolveCompositionAudioForRender(latest, reopened.scope);
    expect(latest.code).toBe(prior.code);
    expect(latest.props).toEqual({ audio: { src: projectAudioRef(voiceId) }, bedGain: 0.35, cue: 24, external: speechUrl });
    expect(render.code).toBe(preview.code);
    expect(render.props).toEqual({ audio: { src: movedVoice }, bedGain: 0.35, cue: 24, external: speechUrl });
    expect((reopened.ctx as unknown as { __pendingDesign: { props: unknown } }).__pendingDesign.props).toEqual(latest.props);
    expect(files.size).toBe(1);
  });

  it('preserves unproven URLs and rejects a bound ID outside the authorized project', async () => {
    const encoded = projectRoot + 'owner/project/audio/%252fother.mp3';
    const { run, scope } = makeTools({ rows: [
      { ...managedRows[0], project_id: 'another-project' },
      managedRows[1],
      { ...managedRows[1], id: '57deb4a5-cf59-4519-a496-2c4bc320d92d' },
      { ...managedRows[0], audio_url: encoded, id: '292efea3-4d94-42c8-9cbb-dbc9ceb22b8e' },
    ] });
    const saved = await run({
      runtime: 'composition',
      composition: { code, width: 320, height: 180, props: { audio: { src: managedVoice }, bed: managedBed, encoded } },
    });
    const draft = JSON.parse(files.get(saved.code_path!)!);
    expect(draft.props).toEqual({ audio: { src: managedVoice }, bed: managedBed, encoded });
    await expect(resolveCompositionAudioForRender({
      ...draft, props: { audio: { src: projectAudioRef(voiceId) } },
    }, scope)).rejects.toMatchObject({ audioIds: [voiceId] });
  });
});
