// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTools, type AgentContext } from '@/lib/agent-tools';
import type { AudioAttachmentContext } from '@/lib/agent-context';
import { loadCompositionDraft } from '@/lib/composition-draft';
import { resolveCompositionAudioForRender } from '@/lib/composition-audio.server';
import { projectAudioRef } from '@/lib/composition-audio';
import { bindCompositionAudioMarkers } from '@/lib/composition-audio-markers';
import { compileDynamicDesignComponent } from '@/remotion/DynamicDesign';

const seed = vi.hoisted(() => ({ start: vi.fn(), wait: vi.fn(), get: vi.fn() }));
vi.mock('@/lib/seed-audio15-jobs', () => ({ startSeed15: seed.start, waitSeed15: seed.wait, getSeed15: seed.get }));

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

const defaultAudioSource = `const CONTENT = { bgm: "<<<audio_1>>>", bgmVolume: 0.4, shots: ["Opening"] };
function Composition(props) {
  const p = props && props.shots ? props : CONTENT;
  return <><Audio src={p.bgm} volume={p.bgmVolume} /><div>{CONTENT.bgm}</div></>;
}`;

const mergedAudioSource = `const DEFAULTS = { audio: '<<<audio_1>>>', other: 1 };
function Composition(props) {
  const d = Object.assign({}, DEFAULTS, props || {});
  return <><Audio src={d.audio} volume={d.other} /><div>{d.audio}</div></>;
}`;

const memberFallbackSource = `const DEFAULTS = { soundtrack: '<<<audio_1>>>', cues: [], shot1: 'Opening' };
function Composition(props) {
  const soundtrack = props.soundtrack || DEFAULTS.soundtrack;
  return <><Audio src={soundtrack} /><div data-editable="caption">{DEFAULTS.shot1}{DEFAULTS.cues.length}</div></>;
}`;

const musicFallbackSource = `function Composition(props) {
  const vol = props.vol;
  const musicSrc = props.music || '<<<audio_1>>>';
  return <Audio src={musicSrc} volume={vol} />;
}`;

const forwardedSource = `function Inner(p) {
  return <><Audio src={p.music} volume={f => 1} /><div>{p.title}</div></>;
}
export default function Root() {
  return <Inner music="<<<audio_2>>>" title="<<<audio_2>>>" />;
}`;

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
    ctx, tools,
    scope: { supabase: ctx.supabase!, projectId: ctx.projectId, userId: ctx.userId! },
    async run(input: Parameters<typeof execute>[0]) {
      return await execute(input, { toolCallId: 'composition', messages: [], context: {} }) as { code_path?: string; content: string };
    },
    async publish(path: string) {
      return await tools.publish_draft.execute!({ design_path: path }, { toolCallId: 'publish', messages: [], context: {} });
    },
    async write(content: string) {
      return await tools.write_code_file.execute!({ content }, { toolCallId: 'write-code', messages: [], context: {} }) as {
        success: boolean; path?: string;
      };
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

  it('binds source literals and const string uses while retaining their display text and adjacent props', async () => {
    const { run, scope } = makeTools({ audioAttachments: [
      { audioUrl: managedVoice, trackIndex: 8, compositionAudioId: voiceId },
      { audioUrl: bedUrl, trackIndex: 3 },
    ] });
    const saved = await run({
      runtime: 'composition',
      composition: {
        code: `import React from 'react';
        import * as Remotion from 'remotion';
        function Composition(props) {
          const label = "<<<audio_2>>>";
          const sound = label;
          const h = React.createElement;
          return <AbsoluteFill>
            <Audio src="<<<audio_1>>>" />
            <Remotion.Html5Audio src={sound} />
            {h(Audio, { src: label, ["volume"]: 0.5 })}
            <Audio src={props.audio.src} />
            <Audio src="<<<audio_9>>>" />
            <Audio src="${projectAudioRef(bedId)}" />
            <Audio src="ordinary.mp3" />
            <div>{label}{"<<<audio_1>>>"}</div>
          </AbsoluteFill>;
        }`,
        width: 320, height: 180, props: { audio: { src: '<<<audio_2>>>' }, label: 'Take <<<audio_1>>>' },
      },
    });
    expect(saved.content).toContain('Composition ready');
    const { draft } = (await loadCompositionDraft(scope))!;
    expect(draft.code).toContain(`<Audio src={"${projectAudioRef(voiceId)}"}`);
    expect(draft.code).toContain(`<Remotion.Html5Audio src={"${bedUrl}"}`);
    expect(draft.code).toContain(`h(Audio, { src: "${bedUrl}", ["volume"]: 0.5 })`);
    expect(draft.code).toContain('const label = "<<<audio_2>>>";');
    expect(draft.code).toContain('{label}{"<<<audio_1>>>"}');
    expect(draft.code).toContain('<Audio src="<<<audio_9>>>"');
    expect(draft.code).toContain(`<Audio src="${projectAudioRef(bedId)}"`);
    expect(draft.code).toContain('<Audio src="ordinary.mp3"');
    expect(draft.props).toMatchObject({ audio: { src: bedUrl }, label: 'Take <<<audio_1>>>' });
    const render = await resolveCompositionAudioForRender(draft, scope);
    expect(render.code).toContain(`<Audio src={"${managedVoice}"}`);
    expect(render.code).toContain(`<Audio src="${managedBed}"`);
  });

  it('keeps shadowed components and factories, overridden sources, and dynamic sources intact', async () => {
    const { run, scope } = makeTools();
    const source = `function Composition(props) {
      function Custom(Audio, React) {
        return <div><Audio src="<<<audio_1>>>" />{React.createElement(Html5Audio, {src: "<<<audio_1>>>"})}</div>;
      }
      return <AbsoluteFill>
        <Audio src="<<<audio_1>>>" {...props.overrides} />
        {React.createElement(Audio, {src: "<<<audio_1>>>", ...props.overrides})}
        {React.createElement(Audio, {src: "<<<audio_1>>>", src: props.src})}
        <Audio src={props.select("<<<audio_1>>>")} />
        <Audio {...props.overrides} src="<<<audio_2>>>" />
      </AbsoluteFill>;
    }`;
    const saved = await run({ runtime: 'composition', composition: { code: source, width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    const { draft } = (await loadCompositionDraft(scope))!;
    expect(draft.code).toBe(source.replace('src="<<<audio_2>>>"', `src={"${bedUrl}"}`));
  });

  it('saves and renders a marker forwarded by a local JSX component without changing its title', async () => {
    const tracks = [attachments[0], { audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId }];
    const { run, scope } = makeTools({ audioAttachments: tracks });
    const saved = await run({ runtime: 'composition', composition: { code: forwardedSource, width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    const { draft } = (await loadCompositionDraft(scope))!;
    const expected = forwardedSource.replace('music="<<<audio_2>>>"', `music={"${projectAudioRef(bedId)}"}`);
    expect(draft.code).toContain(`<Inner music={"${projectAudioRef(bedId)}"} title="<<<audio_2>>>" />`);
    expect(bindCompositionAudioMarkers(forwardedSource, tracks)).toBe(expected);
    expect(bindCompositionAudioMarkers(expected, tracks)).toBe(expected);
    const render = await resolveCompositionAudioForRender(draft, scope);
    const Audio = vi.fn((_props: { src: string }) => null);
    const Component = compileDynamicDesignComponent(render.code, { React, Audio })!;
    expect(renderToStaticMarkup(React.createElement(Component))).toContain('&lt;&lt;&lt;audio_2&gt;&gt;&gt;');
    expect(Audio.mock.calls.at(-1)?.[0].src).toBe(managedBed);
  });

  it('follows lexical props through multiple direct audio reads and only binds effective static inputs', () => {
    const source = `const label = '<<<audio_1>>>';
      const Root = props => <>
        <Inner {...props} track={label} />
        <Inner track={props.music} />
        <Inner track={label} track="other.wav" />
        {((Inner) => <Inner track={label} />)(props.Other)}
        <div>{label}</div>
      </>;
      const Inner = p => <>
        <Remotion.Html5Audio src={p['track']} />
        <Audio {...p.options} src={p.track} />
        {((p) => <span>{p.track}</span>)({ track: label })}
      </>;`;
    expect(bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }]))
      .toBe(source.replace('track={label}', `track={"${projectAudioRef(bedId)}"}`));
  });

  it.each([
    ['a second display use', 'p.title', 'p.music'],
    ['a dynamic read', 'p.title', 'p[key]'],
    ['an escaped parameter', 'p.title', 'other(p)'],
    ['an arguments alias', 'p.title', '(() => arguments[0].music)()'],
    ['a write', 'p.title', 'p.music = other'],
    ['an indirect source', 'src={p.music}', 'src={p.music || other}'],
    ['an overridden source', 'src={p.music}', 'src={p.music} {...other}'],
    ['an overridden input', 'title=', '{...other} title='],
    ['a shadowed component', 'Root()', 'Root(Inner)'],
    ['a shadowed Audio', 'return <>', 'const Audio = Other; return <>'],
    ['a shadowed JSX factory in the caller', 'Root()', 'Root(React)'],
    ['a shadowed JSX factory in the callee', 'return <>', 'const React = other; return <>'],
    ['a reassigned component', 'export default', 'Inner = other; export default'],
    ['a second forwarding layer', '<Audio ', '<Next ', 'function Next(q) { return <Audio src={q.src} />; }'],
    ['an intrinsic JSX tag', '<Audio ', '<div ', 'import { Audio as div } from "remotion";'],
    ['a dynamic value', 'music="<<<audio_2>>>"', 'music={choose("<<<audio_2>>>")}'],
    ['dynamic scope', 'return <>', 'eval!(expression); return <>'],
  ])('leaves JSX inputs untouched with %s', (_, from, to, prefix = '') => {
    const source = prefix + forwardedSource.replace(from, to);
    expect(bindCompositionAudioMarkers(source, [attachments[0], { audioUrl: managedBed, compositionAudioId: bedId }])).toBe(source);
  });

  it('skips inherited and untracked JSX audio inputs', () => {
    const tracks = [attachments[0], { audioUrl: managedBed, compositionAudioId: bedId }];
    expect(bindCompositionAudioMarkers(forwardedSource, tracks, 'const old = "<<<audio_2>>>";')).toBe(forwardedSource);
    expect(bindCompositionAudioMarkers(forwardedSource, attachments)).toBe(forwardedSource);
  });

  it('binds section audio at the tool entry while keeping the same rows available to other readers', async () => {
    const { run, scope } = makeTools({ audioAttachments: [
      { audioUrl: managedVoice, trackIndex: 8 },
      { audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId },
    ] });
    const source = `const SECTIONS = [
      { audio: "<<<audio_2>>>", gain: 0.4, from: 0, caption: "<<<audio_1>>>" },
      { audio: \`<<<audio_1>>>\`, gain: 0.7, from: 24, caption: "Voice" },
      { audio: "<<<audio_9>>>", gain: 0.5, from: 48, caption: "Unknown" },
      { audio: null, gain: 0, from: 72, caption: "Silent" },
    ];
    function Composition() {
      return <AbsoluteFill>
        {SECTIONS.map((s, i) => {
          const from = s.from;
          return <Sequence key={i} from={from} durationInFrames={24}>
            {s.audio && <Audio src={s.audio} volume={s.gain} />}
            <div>{s.caption}{s.audio}</div>
          </Sequence>;
        })}
      </AbsoluteFill>;
    }`;
    const saved = await run({ runtime: 'composition', composition: { code: source, width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    const { draft } = (await loadCompositionDraft(scope))!;
    const [before, after] = source.split('src={s.audio}');
    expect(draft.code.startsWith(before)).toBe(true);
    expect(draft.code.endsWith(after)).toBe(true);
    expect(draft.code).toContain(projectAudioRef(voiceId));
    expect(draft.code).toContain(projectAudioRef(bedId));
    expect(draft.code.match(/<<<audio_9>>>/g)).toHaveLength(1);
    const render = await resolveCompositionAudioForRender(draft, scope);
    expect(render.code).toContain(managedVoice);
    expect(render.code).toContain(managedBed);
  });

  it('binds only an audio source with a proven row and component, without rebinding inherited labels', () => {
    const source = `const SECTIONS = [{audio: "<<<AUDIO_1>>>"}, {audio: "<<<audio_2>>>"}];
      function Composition(props) {
        const labels = SECTIONS.map(s => s.audio);
        return SECTIONS.map(s => <Sequence>
          <Audio src={s.audio} {...props.overrides} />
          <Audio src={s.audio} src={props.src} />
          {props.other.map(s => <Audio src={s.audio} />)}
          {((Audio) => <Audio src={s.audio} />)(props.CustomAudio)}
          <img src={s.audio} />
          <Html5Audio {...props.overrides} src={s["audio"]} />
          <div>{labels}{s.audio}</div>
        </Sequence>);
      }`;
    const bound = bindCompositionAudioMarkers(source, attachments, 'const old = "<<<audio_1>>>";');
    const originalSrc = 'src={s["audio"]}';
    const [before, after] = source.split(originalSrc);
    expect(bound.startsWith(before)).toBe(true);
    expect(bound.endsWith(after)).toBe(true);
    expect(bound).toContain(bedUrl);
    expect(bound).not.toContain(speechUrl);
    expect(bound.match(/<<<AUDIO_1>>>/g)).toHaveLength(1);
  });

  it.each([
    ['array mutation', 'SECTIONS.push({audio: props.src});', '', ''],
    ['array alias', 'const alias = SECTIONS;', '', ''],
    ['row alias', '', 'const row = s;', ''],
    ['row mutation in another reader', 'SECTIONS.map(s => { s.audio = props.src; });', '', ''],
    ['row update', '', 's.audio++;', ''],
    ['row deletion', '', 'delete s.audio;', ''],
    ['destructuring write', '', '({src: s.audio} = props);', ''],
    ['loop assignment', '', 'for (s.audio of props.urls) {}', ''],
    ['array callback argument', '', '', ', rows'],
    ['dynamic property', '', 's[props.field] = props.src;', ''],
    ['method receiving the row', '', 's.audio?.();', ''],
    ['lexical eval', '', 'eval(props.expression);', ''],
  ])('preserves the source when the static array proof fails for %s', (_, outer, inner, params) => {
    const source = `const SECTIONS = [{ audio: "<<<audio_1>>>" }];
      function Composition(props) {
        ${outer}
        return SECTIONS.map((s, i${params}) => {
          ${inner}
          return <Audio src={s.audio} />;
        });
      }`;
    expect(bindCompositionAudioMarkers(source, attachments)).toBe(source);
  });

  it('saves a default object audio source as a project ID and leaves the selected props branch alone', async () => {
    const { run, scope } = makeTools({ audioAttachments: [{ audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId }] });
    const props = { title: 'No shots in saved props' };
    const saved = await run({ runtime: 'composition', composition: { code: defaultAudioSource, width: 320, height: 180, props } });
    expect(saved.content).toContain('Composition ready');
    const { draft } = (await loadCompositionDraft(scope))!;
    expect(draft.code).toContain(projectAudioRef(bedId));
    expect(draft.code).toContain('const CONTENT = { bgm: "<<<audio_1>>>", bgmVolume: 0.4, shots: ["Opening"] };');
    expect(draft.props).toMatchObject(props);
    expect(draft.props).not.toHaveProperty('bgm');
    expect(draft.props).not.toHaveProperty('shots');

    const render = await resolveCompositionAudioForRender(draft, scope);
    const Audio = vi.fn((_props: { src: string; volume: number }) => null);
    const Component = compileDynamicDesignComponent(render.code, { React, Audio })!;
    expect(renderToStaticMarkup(React.createElement(Component, render.props))).toContain('&lt;&lt;&lt;audio_1&gt;&gt;&gt;</div>');
    expect(Audio.mock.calls.at(-1)?.[0]).toEqual({ src: managedBed, volume: 0.4 });

    const bgm = vi.fn(() => '<<<audio_1>>>');
    renderToStaticMarkup(React.createElement(Component, { shots: [], bgmVolume: 0.8,
      get bgm() { return bgm(); },
    }));
    expect(bgm).toHaveBeenCalledTimes(1);
    expect(Audio.mock.calls.at(-1)?.[0]).toEqual({ src: '<<<audio_1>>>', volume: 0.8 });
  });

  it('binds Object.assign defaults only at the audio source when saving without props', async () => {
    const track = { audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId };
    const { run, scope } = makeTools({ audioAttachments: [track] });
    const saved = await run({ runtime: 'composition', composition: { code: mergedAudioSource, width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    const { draft } = (await loadCompositionDraft(scope))!;
    expect(draft.code).toContain(projectAudioRef(bedId));
    expect(draft.code).toContain("const DEFAULTS = { audio: '<<<audio_1>>>', other: 1 };");
    expect(draft.code).toContain('>{d.audio}</div>');
    expect(draft.code.split(' volume=')[0].match(/d\.audio/g)).toHaveLength(1);
    const render = await resolveCompositionAudioForRender(draft, scope);
    const Audio = vi.fn((_props: { src: unknown; volume: number }) => null);
    const Component = compileDynamicDesignComponent(render.code, { React, Audio }) as React.FC<Record<string, unknown>>;
    expect(renderToStaticMarkup(React.createElement(Component, render.props))).toContain('&lt;&lt;&lt;audio_1&gt;&gt;&gt;</div>');
    expect(Audio.mock.calls.at(-1)?.[0]).toEqual({ src: managedBed, volume: 1 });

    for (const value of ['explicit.mp3', '<<<audio_2>>>', '', null, false, undefined]) {
      const audio = vi.fn(() => value);
      const props = { get audio() { return audio(); }, other: 0 };
      renderToStaticMarkup(React.createElement(() => Component(props)));
      expect(audio).toHaveBeenCalledTimes(1);
      expect(Audio.mock.calls.at(-1)?.[0]).toEqual({ src: value, volume: 0 });
    }
  });

  it.each(['generate_audio', 'get_audio_status'] as const)('binds the track from %s in the same run', async tool => {
    const { tools, write, run, publish, scope, ctx } = makeTools({ audioAttachments: [] });
    const job = {
      status: 'completed', model: 'evolink-seed-audio-1.5', firstTrackIndex: 0,
      tracks: [{ audioUrl: managedVoice, duration: 2, format: 'wav', sampleRate: 48000 }],
    };
    const options = { toolCallId: 'audio', messages: [], context: {} };
    seed.start.mockClear().mockResolvedValue({ status: 'processing', taskId: 'test' });
    seed.wait.mockResolvedValue(job);
    seed.get.mockResolvedValue(job);
    const generated = tool === 'generate_audio'
      ? await tools.generate_audio.execute!({ prompt: 'Synthetic test', model: 'evolink-seed-audio-1.5', kind: 'mixed' }, options)
      : await tools.get_audio_status.execute!({ request_id: bedId }, options);
    expect(generated).toMatchObject({ success: true });
    expect(ctx.audioAttachments).toMatchObject([{ audioUrl: managedVoice, compositionAudioId: voiceId }]);
    const written = await write(mergedAudioSource);
    const saved = await run({ runtime: 'composition', code_path: written.path, composition: { width: 320, height: 180 } });
    expect(await publish(saved.code_path!)).toMatchObject({ success: true, published: true });
    const { draft } = (await loadCompositionDraft(scope))!;
    expect(draft.code.split(projectAudioRef(voiceId))).toHaveLength(2);
    expect((await resolveCompositionAudioForRender(draft, scope)).code).toContain(managedVoice);
    expect(seed.start).toHaveBeenCalledTimes(tool === 'generate_audio' ? 1 : 0);
  });

  it.each([
    ['ambiguous', [managedRows[0], { ...managedRows[0], id: bedId }]],
    ['other project', [{ ...managedRows[0], project_id: 'other' }]],
    ['other owner', [{ ...managedRows[0], user_id: 'other' }]],
    ['incomplete', [{ ...managedRows[0], status: 'processing' }]],
    ['unavailable', []],
  ] as const)('does not guess an ID or repeat generation when the track is %s', async (reason, rows) => {
    const { tools, write, ctx } = makeTools({ audioAttachments: [], rows: [...rows] });
    if (reason === 'unavailable') vi.mocked(ctx.supabase!.from).mockImplementationOnce(() => { throw new Error('offline'); });
    seed.start.mockClear().mockResolvedValue({ status: 'processing', taskId: 'test' });
    seed.wait.mockResolvedValue({
      status: 'completed', model: 'evolink-seed-audio-1.5', firstTrackIndex: 0,
      tracks: [{ audioUrl: managedVoice, duration: 2, format: 'wav', sampleRate: 48000 }],
    });
    const generated = await tools.generate_audio.execute!(
      { prompt: 'Synthetic test', model: 'evolink-seed-audio-1.5', kind: 'mixed' },
      { toolCallId: 'audio', messages: [], context: {} },
    );
    expect(generated).toMatchObject({ success: true });
    expect(ctx.audioAttachments?.[0].audioUrl).toBe(managedVoice);
    expect(ctx.audioAttachments?.[0].compositionAudioId).toBeUndefined();
    const written = await write(mergedAudioSource);
    expect(files.get(written.path!)).toBe(mergedAudioSource);
    expect(seed.start).toHaveBeenCalledTimes(1);
  });

  it('binds Object.assign on write_code_file and keeps one binding through run_code and publish_draft', async () => {
    const track = { audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId };
    const { ctx, write, run, publish, scope } = makeTools({ audioAttachments: [track] });
    const written = await write(mergedAudioSource.replace('<div>{d.audio}</div>', ''));
    expect(written.success).toBe(true);
    const bound = files.get(written.path!)!;
    expect(bound.split(projectAudioRef(bedId))).toHaveLength(2);
    const input = { runtime: 'composition' as const, code_path: written.path, composition: { width: 320, height: 180 } };
    const saved = await run(input);
    expect(saved.content).toContain('Composition ready');
    expect((await loadCompositionDraft(scope))!.draft.code).toBe(bound);
    expect(await publish(saved.code_path!)).toMatchObject({ success: true, published: true, designPath: saved.code_path });
    expect(ctx).toMatchObject({ __pendingDesign: { code: bound }, __pendingDesignPublished: true });
    expect(files.get(written.path!)).toBe(bound);

    const reopened = makeTools({ audioAttachments: [{ audioUrl: managedVoice, trackIndex: 8, compositionAudioId: voiceId }] });
    expect((await reopened.run(input)).content).toContain('Composition ready');
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(bound);
  });

  it.each(['props', 'props ?? {}'])('binds Object.assign with %s via React.createElement', overrides => {
    const source = mergedAudioSource.replace('props || {}', overrides)
      .replace('<Audio src={d.audio} volume={d.other} />', '{React.createElement(Html5Audio, {src: d.audio})}');
    const bound = bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }]);
    expect(bound).toContain(projectAudioRef(bedId));
    expect(bound).toContain('<div>{d.audio}</div>');
  });

  it.each([
    ['a shadowed Object', 'Composition(props)', 'Composition(props, Object)'],
    ['a shadowed Audio', 'Composition(props)', 'Composition(props, Audio)'],
    ['a shadowed JSX factory', 'Composition(props)', 'Composition(props, React)'],
    ['an unknown source', 'props || {}', 'getProps()'],
    ['a non-empty fallback', 'props || {}', 'props || {audio: null}'],
    ['a reassigned parameter', 'const d =', 'props = other; const d ='],
    ['a non-empty target', 'assign({},', 'assign({audio: props.audio},'],
    ['an extra source', 'props || {}', 'props || {}, extra'],
    ['a dynamic default', 'other: 1', '...extra'],
    ['a duplicate key', 'other: 1', 'audio: null'],
    ['a computed key', 'other: 1', '[key]: 1'],
    ['a mutated default', 'const d =', 'DEFAULTS.audio = props.audio; const d ='],
    ['a mutated result', 'return <>', 'd.audio = props.audio; return <>'],
    ['an escaped result', 'return <>', 'mutate(d); return <>'],
    ['a dynamic read', 'src={d.audio}', 'src={d[props.key]}'],
    ['an overridden src', 'src={d.audio}', 'src={d.audio} {...props}'],
    ['an unknown marker', 'audio_1', 'audio_9'],
    ['dynamic scope', 'return <>', 'eval!(props.expression); return <>'],
  ])('leaves Object.assign audio untouched with %s', (_, from, to) => {
    const source = mergedAudioSource.replace(from, to);
    expect(bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }])).toBe(source);
  });

  it('leaves Object.assign legacy and inherited labels untouched', () => {
    expect(bindCompositionAudioMarkers(mergedAudioSource, attachments)).toBe(mergedAudioSource);
    const track = [{ audioUrl: managedBed, compositionAudioId: bedId }];
    expect(bindCompositionAudioMarkers(mergedAudioSource, track, "const old = '<<<audio_1>>>';")).toBe(mergedAudioSource);
  });

  it('preserves a default marker from an earlier turn on a patch and when reopening source', async () => {
    const initial = makeTools({ audioAttachments: [] });
    const saved = await initial.run({ runtime: 'composition', composition: { code: defaultAudioSource, width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    const { draft: base } = (await loadCompositionDraft(initial.scope))!;
    const reopened = makeTools({ audioAttachments: [{ audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId }] });
    const patched = await reopened.run({ runtime: 'composition', code: `return {
      type: 'patch', code_path: ${JSON.stringify(saved.code_path)},
      edits: [{ old: 'Opening', new: 'New opening' }]
    };` });
    expect(patched.content).toContain('Patched');
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(base.code.replace('Opening', 'New opening'));

    const path = 'project/code/legacy-default.js';
    files.set(path, defaultAudioSource);
    const loaded = await reopened.run({ runtime: 'composition', code_path: path, composition: { width: 320, height: 180 } });
    expect(loaded.content).toContain('Composition ready');
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(base.code);
  });

  it.each([
    ['a write to the default', defaultAudioSource.replace('function Composition', 'CONTENT.bgm = other;\nfunction Composition')],
    ['a write through the selected alias', defaultAudioSource.replace('return <>', 'p.bgm = props.bgm; return <>')],
    ['a destructuring write', defaultAudioSource.replace('return <>', '([p.bgm] = props.values); return <>')],
    ['a receiver call', defaultAudioSource.replace('return <>', 'p.bgm?.(); return <>')],
    ['an escaped object', defaultAudioSource.replace('return <>', 'mutate(p); return <>')],
    ['a dynamic member read', defaultAudioSource.replace('return <>', 'const title = p[props.key]; return <>')],
    ['a dynamic literal property', defaultAudioSource.replace('shots: ["Opening"]', '[key]: props.bgm')],
    ['an object spread', defaultAudioSource.replace('shots: ["Opening"]', '...overrides')],
    ['a duplicate property', defaultAudioSource.replace('shots: ["Opening"]', 'bgm: other')],
    ['a numeric key that duplicates a quoted one', defaultAudioSource.replace('bgm:', '"1":').replace('p.bgm}', 'p["1"]}').replace('shots: ["Opening"]', '1: other')],
    ['a getter', defaultAudioSource.replace('bgm: "<<<audio_1>>>"', 'get bgm() { return "<<<audio_1>>>"; }')],
    ['a dynamic fallback', defaultAudioSource.replace(': CONTENT;', ': defaultsFor(props);')],
    ['a shadowed audio component', defaultAudioSource.replace('Composition(props)', 'Composition(props, Audio)')],
    ['a shadowed selected alias', defaultAudioSource.replace('<Audio src={p.bgm} volume={p.bgmVolume} />', '{((p) => <Audio src={p.bgm} />)(props)}')],
    ['a shadowed default binding at the audio site', defaultAudioSource.replace('<Audio src={p.bgm} volume={p.bgmVolume} />', '{((CONTENT) => <Audio src={p.bgm} />)(props)}')],
    ['a same-named function with different bindings', `const CONTENT = { bgm: "<<<audio_1>>>" };
      function Composition(props) {
        const p = props && props.shots ? props : CONTENT;
        function renderOther() {
          function Composition(p) { return <Audio src={p.bgm} />; }
          return <Composition bgm={p.bgm} />;
        }
        return renderOther();
      }`],
    ['lexical eval', defaultAudioSource.replace('return <>', 'eval(props.expression); return <>')],
    ['lexical eval wrapped in TypeScript', defaultAudioSource.replace('return <>', 'eval!(props.expression); return <>')],
    ['an unknown marker', defaultAudioSource.replace('audio_1', 'audio_9')],
  ])('leaves default audio untouched with %s', (_, source) => {
    expect(bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }])).toBe(source);
  });

  it('leaves default audio untouched when the current attachment has no stable project ID', () => {
    expect(bindCompositionAudioMarkers(defaultAudioSource, attachments)).toBe(defaultAudioSource);
  });

  it.each(['||', '??'])('binds only the %s default member read while writing a standalone composition', async operator => {
    const track = { audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId };
    const { write, run, scope, publish, ctx } = makeTools({ audioAttachments: [track], rows: [managedRows[1]] });
    const source = memberFallbackSource.replace('||', operator);
    const written = await write(source);
    const bound = files.get(written.path!)!;
    expect(bound.split(projectAudioRef(bedId))).toHaveLength(2);
    expect(bound.split('function Composition')[0]).toBe(source.split('function Composition')[0]);
    ctx.audioAttachments = [{ audioUrl: managedVoice, trackIndex: 8, compositionAudioId: voiceId }];
    const saved = await run({ runtime: 'composition', code_path: written.path, composition: { width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    expect(await publish(saved.code_path!)).toMatchObject({ published: true });
    const { draft } = (await loadCompositionDraft(scope))!;
    expect(draft.code).toBe(bound);
    const render = await resolveCompositionAudioForRender(draft, scope);
    const Audio = vi.fn((_props: { src: unknown }) => null);
    const Component = compileDynamicDesignComponent(render.code, { React, Audio }) as React.FC<Record<string, unknown>>;
    expect(renderToStaticMarkup(React.createElement(Component, render.props))).toContain('Opening0');
    expect(Audio.mock.calls.at(-1)?.[0].src).toBe(managedBed);
    for (const [value, expected] of [['other.mp3', 'other.mp3'], ['<<<audio_1>>>', '<<<audio_1>>>'],
      [null, managedBed], ['', operator === '||' ? managedBed : '']] as const) {
      const read = vi.fn(() => value);
      renderToStaticMarkup(React.createElement(() => Component({ get soundtrack() { return read(); } })));
      expect(read).toHaveBeenCalledTimes(1);
      expect(Audio.mock.calls.at(-1)?.[0].src).toBe(expected);
    }
  });

  it('keeps non-audio reads of the same default and skips inherited or unverified project audio', () => {
    const source = memberFallbackSource.replace('DEFAULTS.shot1', 'DEFAULTS.soundtrack');
    const track = [{ audioUrl: managedBed, compositionAudioId: bedId }];
    const bound = bindCompositionAudioMarkers(source, track);
    expect(bound).toContain(projectAudioRef(bedId));
    expect(bound).toContain('{DEFAULTS.soundtrack}{DEFAULTS.cues.length}');
    expect(bindCompositionAudioMarkers(source, attachments)).toBe(source);
    expect(bindCompositionAudioMarkers(source, track, memberFallbackSource)).toBe(source);
  });

  it.each([
    ['a shared local', 'return <>', 'props.log(soundtrack); return <>'],
    ['a mutable source', 'const soundtrack', 'let soundtrack'],
    ['a writable object', 'const DEFAULTS', 'let DEFAULTS'],
    ['a shadowed object', 'const soundtrack', 'const DEFAULTS = props.defaults; const soundtrack'],
    ['a shadowed component', 'return <>', 'const Audio = props.Audio; return <>'],
    ['a dynamic key', 'DEFAULTS.soundtrack;', 'DEFAULTS[props.key];'],
    ['a dynamic read', 'DEFAULTS.shot1', 'DEFAULTS[props.key]'],
    ['an escaped object', 'const soundtrack', 'props.log(DEFAULTS); const soundtrack'],
    ['an assignment', 'const soundtrack', 'DEFAULTS.soundtrack = props.src; const soundtrack'],
    ['a spread', 'cues: []', '...overrides'],
    ['a getter', "soundtrack: '<<<audio_1>>>'", "get soundtrack() { return '<<<audio_1>>>'; }"],
    ['a duplicate key', 'cues: []', "soundtrack: 'other.mp3'"],
    ['an unknown marker', 'audio_1', 'audio_9'],
    ['a dynamic scope', 'const soundtrack', 'eval!(props.change); const soundtrack'],
  ])('does not bind a default member through %s', (_, from, to) => {
    const source = memberFallbackSource.replace(from, to);
    expect(bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }])).toBe(source);
  });

  it.each(['||', '??'])('saves and reopens a %s fallback using its original project track after the Audio Index changes', async (operator) => {
    const track = { audioUrl: managedBed, trackIndex: 3, compositionAudioId: bedId };
    const voice = { audioUrl: managedVoice, trackIndex: 8, compositionAudioId: voiceId };
    const initial = makeTools({ audioAttachments: [track, voice] });
    const source = musicFallbackSource.replace('||', operator);
    const saved = await initial.run({ runtime: 'composition', composition: {
      code: source, width: 320, height: 180, props: { vol: 0.4 },
    } });
    expect(saved.content).toContain('Composition ready');
    const persistedCode = source.replace("'<<<audio_1>>>'", JSON.stringify(projectAudioRef(bedId)));
    expect(JSON.parse(files.get(saved.code_path!)!)).toMatchObject({ code: persistedCode, props: { vol: 0.4 } });

    const currentBed = projectRoot + 'owner/project/seed-audio/job/bed-current.mp3';
    const reopened = makeTools({
      audioAttachments: [voice, { ...track, audioUrl: currentBed }],
      rows: [managedRows[0], { ...managedRows[1], audio_url: currentBed }],
    });
    const patched = await reopened.run({ runtime: 'composition', code: `return {
      type: 'patch', code_path: ${JSON.stringify(saved.code_path)}, props: { vol: 0.6 }
    };` });
    expect(patched.content).toContain('Patched');
    const { draft } = (await loadCompositionDraft(reopened.scope))!;
    expect(draft.code).toBe(persistedCode);
    expect(draft.props).toEqual({ vol: 0.6 });

    const render = await resolveCompositionAudioForRender(draft, reopened.scope);
    expect(render.code).toBe(source.replace("'<<<audio_1>>>'", JSON.stringify(currentBed)));
    const Audio = vi.fn((_props: { src: unknown; volume: number }) => null);
    const Component = compileDynamicDesignComponent(render.code, { React, Audio }) as React.FC<Record<string, unknown>>;
    renderToStaticMarkup(React.createElement(Component, render.props));
    expect(Audio.mock.calls.at(-1)?.[0]).toEqual({ src: currentBed, volume: 0.6 });

    for (const [value, expected] of [['explicit.mp3', 'explicit.mp3'], ['<<<audio_1>>>', '<<<audio_1>>>'],
      [null, currentBed], ['', operator === '||' ? currentBed : '']] as const) {
      const music = vi.fn(() => value);
      const props = { ...render.props, get music() { return music(); } };
      // Pass the getter to the component before React can read and copy it.
      renderToStaticMarkup(React.createElement(() => Component(props)));
      expect(music).toHaveBeenCalledTimes(1);
      expect(Audio.mock.calls.at(-1)?.[0]).toEqual({ src: expected, volume: 0.6 });
    }
  });

  it('counts only effective Audio sources and uses lexical identity across multiple readers', () => {
    const source = musicFallbackSource.replace('return <Audio src={musicSrc} volume={vol} />;', `return <>
      <Audio src={musicSrc} volume={vol} />
      <Remotion.Html5Audio {...props.overrides} src={musicSrc} />
      {React.createElement(Audio, { ...props.overrides, src: musicSrc })}
      {((musicSrc) => <div>{musicSrc}</div>)('<<<audio_1>>>')}
    </>;`);
    const track = [{ audioUrl: managedBed, compositionAudioId: bedId }];
    expect(bindCompositionAudioMarkers(source, track)).toBe(source.replace("'<<<audio_1>>>'", JSON.stringify(projectAudioRef(bedId))));
  });

  it.each([
    ['an alias', 'const other = musicSrc;'],
    ['a non-audio consumer', 'props.report(musicSrc);'],
    ['an Audio prop other than src', '<Audio volume={musicSrc} />;'],
    ['an overridden JSX src', '<Audio src={musicSrc} {...props.overrides} />;'],
    ['an overridden createElement src', 'React.createElement(Audio, { src: musicSrc, src: props.other });'],
    ['a shadowed Audio component', '{ const Audio = props.CustomAudio; <Audio src={musicSrc} />; }'],
    ['a shadowed JSX factory', '{ const React = props.React; <Audio src={musicSrc} />; }'],
    ['a shadowed React factory', '{ const React = props.React; React.createElement(Audio, { src: musicSrc }); }'],
    ['an assignment', 'musicSrc = props.other;'],
    ['lexical eval wrapped in TypeScript', 'eval!(props.expression);'],
  ])('leaves a logical fallback untouched with %s', (_, extraUse) => {
    const source = musicFallbackSource.replace('return <Audio', `${extraUse}\n  return <Audio`);
    expect(bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }])).toBe(source);
  });

  it.each([musicFallbackSource, memberFallbackSource])('keeps legacy fallbacks on reopen and patch (case %#)', async source => {
    const initial = makeTools({ audioAttachments: [{ audioUrl: `${managedBed}?token=legacy`, trackIndex: 3 }] });
    const saved = await initial.run({ runtime: 'composition', composition: { code: source, width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    expect((await loadCompositionDraft(initial.scope))!.draft.code).toBe(source);

    const reopened = makeTools({ audioAttachments: [{ audioUrl: managedVoice, trackIndex: 8, compositionAudioId: voiceId }] });
    const patch = await reopened.run({ runtime: 'composition', code: `return {
      type: 'patch', code_path: ${JSON.stringify(saved.code_path)},
      edits: [{ old: 'function Composition(props)', new: 'function Composition(props = {})' }]
    };` });
    expect(patch.content).toContain('Patched');
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(source.replace('Composition(props)', 'Composition(props = {})'));

    const path = 'project/code/legacy-music.js';
    files.set(path, source);
    const loaded = await reopened.run({ runtime: 'composition', code_path: path, composition: { width: 320, height: 180 } });
    expect(loaded.content).toContain('Composition ready');
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(source);
  });

  it('preserves an early props render before the default const is initialized', () => {
    const audioOnly = defaultAudioSource.replace('<div>{CONTENT.bgm}</div>', '');
    const source = `const early = Composition({ shots: [], bgm: "<<<audio_1>>>" });
      ${audioOnly.replace('return <>', 'return props.useEarly ? early : <>')}`;
    const bound = bindCompositionAudioMarkers(source, [{ audioUrl: managedBed, compositionAudioId: bedId }]);
    expect(bound).toContain(projectAudioRef(bedId));
    const Audio = vi.fn((_props: { src: string }) => null);
    const Component = compileDynamicDesignComponent(bound, { React, Audio })!;
    renderToStaticMarkup(React.createElement(Component, { useEarly: true }));
    expect(Audio.mock.calls.at(-1)?.[0].src).toBe('<<<audio_1>>>');
  });

  it('binds direct code file writes before saving or reopening the draft', async () => {
    const { run, scope, write } = makeTools({ audioAttachments: [{ audioUrl: managedVoice, trackIndex: 8 }] });
    const written = await write(`const { Audio } = Remotion;
      function Composition() { return React.createElement(Audio, {src: "<<<audio_1>>>"}); }`);
    expect(written.success).toBe(true);
    expect(files.get(written.path!)).toContain(`{src: "${managedVoice}"}`);
    const saved = await run({ runtime: 'composition', code_path: written.path, composition: { width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    expect((await loadCompositionDraft(scope))!.draft.code).toContain(`{src: "${projectAudioRef(voiceId)}"}`);
  });

  it('binds the composition returned by a new legacy wrapper, inline or from code_path', async () => {
    const { run, scope, write } = makeTools();
    const source = 'function Composition() { return <Html5Audio src={`<<<audio_1>>>`}/>; }';
    const script = `return { type: "render", code: ${JSON.stringify(source)}, width: 320, height: 180 };`;
    const saved = await run({ code: script });
    expect(saved.content).toContain('Composition ready');
    expect((await loadCompositionDraft(scope))!.draft.code).toContain(`<Html5Audio src={"${speechUrl}"}`);
    const written = await write(script);
    const fromFile = await run({ code_path: written.path });
    expect(fromFile.content).toContain('Composition ready');
    expect((await loadCompositionDraft(scope))!.draft.code).toContain(`<Html5Audio src={"${speechUrl}"}`);
    const reopened = makeTools({ audioAttachments: [attachments[1], attachments[0]] });
    await reopened.run({ code_path: written.path });
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(source);
  });

  it('keeps inherited legacy markers when reopening and binds only newly authored patch sources', async () => {
    const original = makeTools();
    const source = 'function Composition(props) { return <AbsoluteFill><Audio src={props.audio.src}/><Audio src="<<<audio_4>>>"/><Audio src="ordinary.mp3"/></AbsoluteFill>; }';
    const first = await original.run({ runtime: 'composition', composition: {
      code: source, width: 320, height: 180, props: { audio: { src: '<<<audio_2>>>' } },
    } });
    const reopened = makeTools({ audioAttachments: [...attachments, ...attachments] });
    const patch = await reopened.run({ runtime: 'composition', code: `return {
      type: "patch", code_path: "${first.code_path}",
      edits: [{old: '"ordinary.mp3"', new: '"<<<audio_1>>>"'}]
    };` });
    expect(patch.content).toContain('Patched');
    const { draft } = (await loadCompositionDraft(reopened.scope))!;
    expect(draft.code).toContain('src="<<<audio_4>>>"');
    expect(draft.code).toContain(`src={"${speechUrl}"}`);
    expect(draft.props?.audio).toEqual({ src: bedUrl });

    // A source file from an earlier turn has no current mapping even if rerun.
    const path = 'project/code/legacy.js';
    files.set(path, source);
    const saved = await reopened.run({ runtime: 'composition', code_path: path, composition: { width: 320, height: 180 } });
    expect(saved.content).toContain('Composition ready');
    expect((await loadCompositionDraft(reopened.scope))!.draft.code).toBe(source);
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
