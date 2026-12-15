import { describe, expect, it } from 'vitest'
import { findMissingRemotionVideoSources } from '@/lib/remotion-missing-video-source'
import { normalizeRemotionScopeDeclarations, pickRemotionComponentName } from '@/lib/remotion-code-normalization'
import { rootVideoPropDesign, shotTableDesign } from './fixtures/remotionMissingVideoSource'

const design = shotTableDesign()
const check = (code = design.code, durationInSeconds = 2) => findMissingRemotionVideoSources(
  normalizeRemotionScopeDeclarations(code), 'Composition', { fps: 24, durationInSeconds },
)

describe('required Remotion video props without a shot table', () => {
  const wrapper = 'const Clip = ({src: input}) => <Video src={input} />;'
  const inspect = (source: string) => findMissingRemotionVideoSources(
    source, pickRemotionComponentName(source), design.animation, { cues: ['intro'], fallback: 'clip.mp4' },
  )

  it('traces the exported component and an aliased Video through two local components', () => {
    const source = `import { Video as Footage } from '@remotion/media';
      function Composition(props) { return <Footage src={props.unused} />; }
      const Clip = ({src: input}) => <Footage src={input} />;
      const Scene = ({clip}) => <Clip src={clip} />;
      export default function Main(props) { return <Scene clip={props.required} />; }`
    expect(inspect(source)).toEqual([expect.stringContaining('Video.src reads missing prop props["required"]')])
  })

  it('admits optional overlays without hiding a required clip', () => {
    expect(inspect(`${wrapper} function Design(props) {
      return <><Clip src={props.required}/>{props.extra && <Clip src={props.extra}/>}</>;
    }`)).toEqual([expect.stringContaining('props["required"]')])
  })

  it.each([
    'function Composition(props) { return <Clip src={props.missing ?? props.fallback} />; }',
    'function Composition(props) { return props.missing ? <Clip src={props.missing} /> : null; }',
    'function Composition(props) { if (!props.missing) return null; return <Clip src={props.missing} />; }',
    'function Composition(props) { return <Clip src={props[getKey()]} />; }',
    'function Composition(props) { return <Clip src={props.missing} {...extra} />; }',
    'function Composition(props) { return <Clip src={props.missing} />; } Clip.defaultProps = {src:"ok.mp4"};',
    'function Composition(props) { return <Clip src={props.missing} />; } Composition.defaultProps = {missing:"ok.mp4"};',
    'function Composition(props) { return <Clip src={props.missing} />; } const Video = () => null;',
    'function Composition(props) { const Clip = () => null; return <Clip src={props.missing} />; }',
    'function Composition(props) { const update = props.fill(); return <Clip src={props.missing} />; }',
    'function Composition(props) { const x = props.cues.map(() => props.missing = "ok.mp4"); return <Clip src={props.missing} />; }',
    'function Composition(props) { const x = props.cues.map(() => update(props)); return <Clip src={props.missing} />; }',
    'function Composition(props) { return <Sequence from={200}><Clip src={props.late} /></Sequence>; }',
  ])('leaves optional or indeterminate sources alone: %s', root => {
    expect(inspect(`${wrapper} ${root}`)).toEqual([])
  })
})

describe('a literal video shot sourced from explicit root props', () => {
  const { code, props, animation } = rootVideoPropDesign()
  const inspect = (source: string, input: Record<string, unknown> = props) => (
    findMissingRemotionVideoSources(source, 'Composition', animation, input)
  )

  it('distinguishes an absent root field from an unknown props payload and a present field', () => {
    expect(inspect(code)).toEqual([expect.stringContaining('cuts[1].src reads missing prop props["clipDemo"]')])
    expect(findMissingRemotionVideoSources(code, 'Composition', animation)).toEqual([])
    expect(inspect(code, { ...props, clipDemo: props.clipIntro })).toEqual([])
    expect(inspect(code, { ...props, clipDemo: null })).toEqual([])
  })

  it.each([
    ['an optional source', '<Clip src={cut.src} trimBefore={cut.trimBefore} trimAfter={cut.trimAfter} />',
      '{cut.src && <Clip src={cut.src} trimBefore={cut.trimBefore} trimAfter={cut.trimAfter} />}'],
    ['a source fallback', 'src: props.clipDemo', 'src: props.clipDemo ?? props.clipIntro'],
    ['a dynamic property', 'src: props.clipDemo', 'src: props[pickVideoKey()]'],
    ['a wrapper parameter default', 'Clip({ src,', 'Clip({ src = "https://example.invalid/default.mp4",'],
    ['a root parameter default', 'Composition(props)', 'Composition(props = { clipDemo: "https://example.invalid/default.mp4" })'],
    ['a render before the shot', 'from: 24, dur:', 'from: 72, dur:'],
    ['an opaque marker', 'React.__makaronEditableId(src, [', 'customEditableId(src, ['],
    ['a root-props escape', 'const cuts =', 'const filled = Object.assign(props, {clipDemo: props.clipIntro}); const cuts ='],
    ['a direct root-props write', 'const cuts =', 'const filled = (props.clipDemo = props.clipIntro); const cuts ='],
  ])('leaves %s unblocked', (_name, before, after) => {
    expect(inspect(code.replace(before, after))).toEqual([])
  })

  it('does not infer absence when the entry can supply defaultProps', () => {
    expect(inspect(code + '\nComposition.defaultProps = { clipDemo: "https://example.invalid/default.mp4" };')).toEqual([])
  })

  it('respects real editable overrides and layer removal even when the source is missing', () => {
    const singleCandidate = code.replace(/\[\{"id":"clipDemo".*?\}\]/, '["clipIntro"]')
    expect(inspect(singleCandidate)).toEqual([])

    const alias = code.replace('"id":"clipDemo"', '"id":"videoOverride"')
    expect(inspect(alias, { ...props, videoOverride: props.clipIntro })).toEqual([])

    expect(inspect(code, { ...props, _layerState: { deleted: ['clipDemo'] } })).toEqual([])
  })

  it('does not let an unrelated deleted layer or unrelated editable source hide the error', () => {
    expect(inspect(code, { ...props, _layerState: { deleted: ['clipIntro'] } })).toHaveLength(1)
  })
})

describe('known missing sources in a literal Remotion shot table', () => {
  it('traces each mounted shot through a timing helper, JSX wrappers and a short-circuit projection', () => {
    expect(check()).toEqual([
      'edits[0].background reads absent key footage["absentIntro"] (line 15)',
      'edits[1].background reads absent key footage["absentOutro"] (line 16)',
    ])
    expect(check(shotTableDesign(undefined, true).code)).toEqual([])
  })

  it('reports just the affected shot when the other source is present', () => {
    expect(check(design.code.replace('footage.absentIntro', 'footage.primary'))).toEqual([
      expect.stringContaining('edits[1].background'),
    ])
  })

  it('ignores a scene beyond the export frame range', () => {
    expect(check(design.code, 1)).toEqual([expect.stringContaining('edits[0].background')])
  })

  it('traces late shots across the full composition without inspecting rendered frames', () => {
    const late = design.code.replace('start: 0', 'start: 105.9').replace('start: 1,', 'start: 109.1,')
    expect(check(late, 122)).toHaveLength(2)
    expect(check(late, 90)).toEqual([])
  })

  it('preserves an editable source override and a deleted layer', () => {
    const code = design.code.replace('<Video src=', '<Video data-editable="backdrop" data-editable-provenance="legacy" src=')
    expect(check(code)).toHaveLength(2)
    for (const props of [{ backdrop: 'https://example.invalid/replacement.mp4' }, { _layerState: { deleted: ['backdrop'] } }]) {
      expect(findMissingRemotionVideoSources(code, 'Composition', design.animation, props)).toEqual([])
    }
  })

  it.each([
    ['an optional source', 'return <Footage input={source}', 'return source && <Footage input={source}'],
    ['a readable default', 'input={source}', 'input={source ?? footage.primary}'],
    ['an early return', 'return <Footage input={source}', 'if (!source) return null; return <Footage input={source}'],
    ['a dynamic source', 'input={source}', 'input={lookupSource(source)}'],
    ['the last src attribute', 'src={clip.value}', 'src={clip.value} src={footage.primary}'],
    ['a later unknown prop spread', 'src={clip.value}', 'src={clip.value} {...getVideoOverrides()}'],
    ['a dynamic timing helper', 'Math.round(seconds * fps)', 'lookupFrame(seconds)'],
    ['a hidden sequence', 'key={item.start}', 'key={item.start} hidden'],
    ['a dynamically hidden sequence', 'key={item.start}', 'key={item.start} hidden={isHidden(item.kind)}'],
    ['a custom Video', 'function Footage', 'function Video() { return null; }\nfunction Footage'],
    ['children an unknown component may ignore', '<AbsoluteFill>{edits.map', '<SomeWrapper>{edits.map'],
    ['children a local component ignores', '<AbsoluteFill>{edits.map', '<Skip>{edits.map'],
  ])('leaves %s to the renderer', (name, before, after) => {
    let code = design.code.replace(before, after)
    if (after.includes('SomeWrapper')) code = code.replace('})}</AbsoluteFill>', '})}</SomeWrapper>')
    if (name.includes('local component')) {
      code = code.replace('})}</AbsoluteFill>', '})}</Skip>') + '\nfunction Skip({children}) { return null; }'
    }
    expect(check(code)).toEqual([])
  })

  it.each([
    ['direct dictionary writes', 'function Composition() {', 'footage.absentIntro = footage.primary;\nfunction Composition() {'],
    ['dictionary escape', 'const edits = [', 'Object.assign(footage, { absentIntro: footage.primary });\nconst edits = ['],
    ['a changed map receiver', 'function Composition() {', 'edits.push({kind: "split"});\nfunction Composition() {'],
    ['an array exposed to the map callback', 'edits.map((item)', 'edits.map((item, index, collection)'],
    ['a mutated row', 'const labelCount =', 'item.background = footage.primary;\n    const labelCount ='],
    ['a row passed to a mutator', 'const labelCount =', 'const changed = Object.assign(item, {background: footage.primary});\n    const labelCount ='],
    ['a reassigned local prop', 'return <Footage input={source}', 'source = footage.primary; return <Footage input={source}'],
    ['a modified projection value', 'return <Video src={clip.value}', 'clip.value = footage.primary; return <Video src={clip.value}'],
    ['a projection object passed to a mutator', 'const clip = unpack(input);', 'const clip = unpack(input); const updated = Object.assign(clip, {value: footage.primary});'],
    ['a destructuring assignment to a dictionary field', 'const edits = [', '({ first: footage.absentIntro } = { first: footage.primary });\nconst edits = ['],
    ['an untracked input through arguments', 'function Composition() {', 'function Composition() {\n  const ambient = arguments[0];'],
  ])('does not prove missing values with %s', (name, before, after) => {
    const findings = check(design.code.replace(before, after))
    expect(findings.some(finding => finding.includes('edits[0].background'))).toBe(false)
    if (name === 'a mutated row' || name === 'a row passed to a mutator') expect(findings).toEqual([])
  })

  it('does not transport a mutable row through an opaque wrapper', () => {
    const code = design.code.replace('function SplitShot({ item }) {', `function SplitShot({ item }) {
      const value = Object.assign(item, { background: footage.primary });`)
    expect(check(code)).toEqual([expect.stringContaining('edits[1].background')])
  })

  it.each([
    ["item.kind === 'stats'", 2],
    ["item.kind === 'split'", 1],
    ["item.kind === 'split' || needsRepair(item.kind)", 0],
    ['needsRepair(item.kind)', 0],
  ])('accounts for a row mutation guarded by %s', (test, count) => {
    const code = design.code.replace('const labelCount =', `const override =
      ${test} ? Object.assign(item, { background: footage.primary }) : null;
    const labelCount =`)
    expect(check(code)).toHaveLength(count)
    if (count === 1) expect(check(code)).toEqual([expect.stringContaining('edits[1].background')])
  })

  it('keeps a guarded escape relevant when another expression can change its discriminator', () => {
    const code = design.code.replace('const labelCount =', `
      const kindChange = optionalEdit() ? (item.kind = 'stats') : null;
      const override = item.kind === 'stats' && Object.assign(item, { background: footage.primary });
      const labelCount =`)
    expect(check(code)).toEqual([])
  })
})
