// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { missingCompositionAudioProps } from '@/lib/composition-audio-markers'

const animation = { fps: 24, durationInSeconds: 2 }
const source = 'function Design(props) { return <Audio src={props.voice} /> }'

describe('required composition audio', () => {
  it('reports each missing key once, including visible sequences, ignoring unrelated JSX forwarding', () => {
    const code = `function Design(props) {
      return <AbsoluteFill>
        <Child data={props} />
        <Audio src={props.voice} />
        <Audio src={props.voice} />
        <Sequence from={12} durationInFrames={24}><Audio src={props['cue']} /></Sequence>
        <Sequence from={48} durationInFrames={24}><Audio src={props.unused} /></Sequence>
      </AbsoluteFill>
    }`
    expect(missingCompositionAudioProps({ code, animation })).toEqual(['voice', 'cue'])
    expect(missingCompositionAudioProps({ code, animation, props: { voice: 'voice.wav', cue: 'cue.wav' } })).toEqual([])
  })

  it('honors module default selection and the final JSX source', () => {
    const code = source + `
      export default function Scene(p) {
        return <><Audio src={p.hidden} src="fixed.wav"/><Remotion.Audio src={p.cue} /></>
      }`
    expect(missingCompositionAudioProps({ code, animation })).toEqual(['cue'])
  })

  it.each([
    'props => <Audio src={props.voice ?? "backup.wav"}/>',
    'props => <Audio src={props.voice || "backup.wav"}/>',
    '({voice = "backup.wav"}) => <Audio src={voice}/>',
    'props => { props = {...defaults, ...props}; return <Audio src={props.voice}/> }',
    'props => { props.voice ||= "fallback.wav"; return <Audio src={props.voice}/> }',
    'props => { Object.assign(props, defaults); return <Audio src={props.voice}/> }',
    'props => { if (!props.voice) return null; return <Audio src={props.voice}/> }',
    'props => <>{props.voice && <Audio src={props.voice}/>}</>',
    'props => <>{enabled ? <Audio src={props.voice}/> : null}</>',
    'props => <Custom><Audio src={props.voice}/></Custom>',
    'props => <Audio src={props[key]}/>',
    'props => <Audio src={props.voice} {...overrides}/>',
    'props => { const Audio = Custom; return <Audio src={props.voice}/> }',
    'props => { const React = other; return <Audio src={props.voice}/> }',
    'props => <>{rows.map(props => <Audio src={props.voice}/>)}</>',
    'props => <Sequence from={start}><Audio src={props.voice}/></Sequence>',
  ])('does not infer a required key from %s', expression => {
    expect(missingCompositionAudioProps({ code: 'const Design = ' + expression, animation })).toEqual([])
  })

  it('recognizes arrow roots even when comments mention defaults', () => {
    const code = '// with defaultProps mentioned in a comment only\nconst Design = p => <Audio src={p.voice}/>'
    expect(missingCompositionAudioProps({ code, animation })).toEqual(['voice'])
  })

  it('leaves stills, single frames and component defaults alone', () => {
    expect(missingCompositionAudioProps({ code: source })).toEqual([])
    expect(missingCompositionAudioProps({ code: source, animation: { fps: 30, durationInSeconds: 1 / 30 } })).toEqual([])
    expect(missingCompositionAudioProps({ code: source + '; Design.defaultProps = {voice:"ok.wav"}', animation })).toEqual([])
  })
})
