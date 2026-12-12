// Two video shots and an independent branch with its own nested shot data.
export function shotTableDesign(origin = 'http://127.0.0.1:53532', repaired = false) {
  return {
    code: `
const footage = { primary: '${origin}/red.mp4', secondary: '${origin}/blue.mp4' };
const fps = 24;
const frames = (seconds: number) => Math.round(seconds * fps);
const labels = [{ group: 'caption' }];

function UnrelatedAnimation() {
  let counter = 0;
  counter++;
  const layout = { offset: 0 };
  layout.offset = counter;
  return <div style={{ marginLeft: layout.offset }} />;
}

const edits = [
  { kind: 'split', start: 0, duration: 1, background: footage.${repaired ? 'primary' : 'absentIntro'}, inset: footage.primary },
  { kind: 'caption', start: 1, duration: 1, background: footage.${repaired ? 'secondary' : 'absentOutro'} },
  { kind: 'stats', start: 1.75, duration: 0.25, stats: [{ label: 'One' }], panels: ['An independent panel'] },
];

function unpack(value) {
  if (typeof value !== 'string' || value[0] !== '#') return { grade: null, still: false, value };
  const match = value.match(/^#(.*)$/);
  return { grade: match?.[1], still: false, value: value.slice(1) };
}
function Footage({ input, style }) {
  const clip = unpack(input);
  return <Video src={clip.value} style={style} muted />;
}
function Backdrop({ source }) {
  return <Footage input={source} style={{ width: '100%', height: '100%' }} />;
}
function SplitShot({ item }) {
  return <AbsoluteFill><Backdrop source={item.background} /><div style={{ position: 'absolute', top: 0, right: 0, width: 64, height: 36 }}><Footage input={item.inset} /></div></AbsoluteFill>;
}
function CaptionShot({ background }) {
  return <Backdrop source={background} />;
}
function StatsShot({ item }) {
  return <div>{item.stats.map(stat => stat.label)}</div>;
}
function StatsShot({ item }) {
  return <div>{item.stats.map(stat => stat.label)}{item.panels.map(panel => panel)}</div>;
}
function Composition() {
  return <AbsoluteFill>{edits.map((item) => {
    const labelCount = labels.filter(label => label.group === item.kind).length;
    const description = labelCount > 0 ? 'labeled' : 'unlabeled';
    return <Sequence key={item.start} from={frames(item.start)} durationInFrames={frames(item.duration)}>
      <span>{description || ''}</span>
      {item.kind === 'split' ? <SplitShot item={item} /> : null}
      {item.kind === 'caption' ? <CaptionShot background={item.background} /> : null}
      {item.kind === 'stats' || item.kind === 'details' ? <StatsShot item={item} /> : null}
    </Sequence>;
  })}</AbsoluteFill>;
}
`,
    width: 320,
    height: 180,
    animation: { fps: 24, durationInSeconds: 2 },
  }
}

export function rootVideoPropDesign(origin = 'http://127.0.0.1:53532', repaired = false) {
  return {
    code: `
function Clip({ src, trimBefore, trimAfter }) {
  return <Video src={src} trimBefore={trimBefore} trimAfter={trimAfter} muted
    data-editable={React.__makaronEditableId(src, [{"id":"clipDemo","paths":["props.clipDemo"]},{"id":"clipIntro","paths":["props.clipIntro"]}])}
    data-editable-provenance={src} />;
}
function Composition(props) {
  const cuts = [
    { src: props.clipIntro, from: 0, dur: 24, trimBefore: 0, trimAfter: 24 },
    { src: props.clipDemo, from: 24, dur: 24, trimBefore: 0, trimAfter: 24 },
  ];
  return <AbsoluteFill>{cuts.map(cut =>
    <Sequence from={cut.from} durationInFrames={cut.dur}>
      <Clip src={cut.src} trimBefore={cut.trimBefore} trimAfter={cut.trimAfter} />
    </Sequence>
  )}</AbsoluteFill>;
}
`,
    props: { clipIntro: `${origin}/red.mp4`, ...(repaired ? { clipDemo: `${origin}/blue.mp4` } : {}) },
    width: 320,
    height: 180,
    animation: { fps: 24, durationInSeconds: 2 },
  }
}
