import { describe, expect, it } from 'vitest';
import { assembleCompositionParts } from '@/lib/composition-parts';
import { validateMappedVideoSources } from '@/lib/composition-video-sources';
import { validateDesign, validateDesignReport } from '@/lib/design-harness';

const animation = { fps: 30, durationInSeconds: 20 };
const keys = Array.from({ length: 9 }, (_, i) => 'v' + i);
const props = Object.fromEntries(keys.map(k => [k, 'https://example.test/' + k + '.mp4']));

function assembled(rows: number, count: number) {
  const shots = keys.slice(0, rows).map((key, i) => ({
    key, from: i === 8 ? 492 : i * 60, dur: i === 8 ? 108 : i === 7 ? 72 : 60, scale: 1.1,
  }));
  return assembleCompositionParts({
    projectId: 'local',
    parts: [
      { path: 'local/drafts/composition-parts/00-shots.js', content: `
        const shots = ${JSON.stringify(shots)};
        function Clip({src, dur, scale}) {
          const frame = useCurrentFrame();
          const zoom = interpolate(frame, [0,dur], [1,scale]);
          return <AbsoluteFill><Video src={src} data-label={React.useMemo(() => src, [src])} style={{opacity: zoom}} /></AbsoluteFill>;
        }` },
      { path: 'local/drafts/composition-parts/10-root.js', content: `
        function Composition(props) {
          const sources = [${keys.slice(0, count).map(k => 'props.' + k).join(',')}];
          const captions = props.captions || [];
          return <AbsoluteFill>
            <Audio src={props.audio} />
            {shots.map((shot,i) => (
              <Sequence key={shot.key} from={shot.from} durationInFrames={shot.dur}>
                <Clip src={sources[i]} dur={shot.dur} scale={shot.scale} />
              </Sequence>
            ))}
            <Sequence from={3} durationInFrames={20}><div /></Sequence>
            {captions.map(c => <div key={c}>{c}</div>)}
          </AbsoluteFill>;
        }` },
    ],
  }).code;
}

const broken = assembled(9, 8);

describe('mapped video sources', () => {
  it('blocks a late shot added in another part until its existing source is listed', () => {
    expect(validateDesign({ code: assembled(8, 8), animation, props })).toBeNull();
    const draft = { code: broken, animation, props };
    expect(validateDesignReport(draft).blocking).toEqual([
      expect.stringMatching(/shots\[8\].*frame 492.*sources\[8\].*8 entries/),
    ]);
    expect(draft.code).toContain('sources[i]');
    expect(draft.props).toEqual(props);
    expect(validateDesign({ code: assembled(9, 9), animation, props })).toBeNull();
  });

  it('uses actual names and also handles a direct Video', () => {
    const code = broken.replace('<Clip src=', '<Video src=').replaceAll('shots', 'cuts').replaceAll('sources', 'files');
    expect(validateMappedVideoSources(code, animation)).toMatch(/cuts\[8\].*files\[8\]/);
  });

  it('does not mistake an index named Sequence for the injected component', () => {
    const code = broken.replace('(shot,i)', '(shot,Sequence)').replace('sources[i]', 'sources[Sequence]');
    expect(validateMappedVideoSources(code, animation)).toBeNull();
  });

  it.each([
    ['guarded call', 'shots.map', 'props.show && shots.map'],
    ['early return', 'const frame', 'if (!src) return null; const frame'],
    ['conditional video', 'return <AbsoluteFill><Video', 'return src && <AbsoluteFill><Video'],
    ['fallback', 'sources[i]', 'sources[i] ?? props.v8'],
    ['wrapper fallback', 'src={src}', 'src={src || props.v8}'],
    ['parameter default', 'Clip({src,', 'Clip({src = "fallback.mp4",'],
    ['component default', 'function Composition', 'Clip.defaultProps = {src:"fallback.mp4"}; function Composition'],
    ['prop override', 'src={sources[i]}', 'src={sources[i]} {...props}'],
    ['mutated source array', 'const captions', 'sources.push(props.v8); const captions'],
    ['mutated via alias', 'const captions', 'const alias = sources; alias[8] = props.v8; const captions'],
    ['mutated table', 'const captions', 'shots.pop(); const captions'],
    ['spread', 'props.v7]', 'props.v7,...props.extra]'],
    ['masked Video', 'const frame', 'const Video = () => null; const frame'],
    ['masked Sequence', 'const captions', 'const Sequence = () => null; const captions'],
    ['replaced entry', 'const shots =', 'Composition = () => null; const shots ='],
    ['changed timing', 'key={shot.key}', 'key={shot.from = 601}'],
    ['inner index', '<Clip src={sources[i]} dur={shot.dur} scale={shot.scale} />', '{[1].map((item,i) => <Clip src={sources[i]} />)}'],
    ['non-video', '<Video', '<Img'],
    ['unreachable helper', 'function Composition', 'function Unused'],
    ['outside timeline', '"from":492', '"from":600'],
    ['dynamic timing', 'from={shot.from}', 'from={props.start}'],
  ])('leaves %s to runtime', (_name, find, replace) => {
    const code = broken.replace(find, replace);
    expect(code).not.toBe(broken);
    expect(validateMappedVideoSources(code, animation)).toBeNull();
  });
});
