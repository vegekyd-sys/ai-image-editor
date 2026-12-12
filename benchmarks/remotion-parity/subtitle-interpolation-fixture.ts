export const fps = 30;
export const durationInFrames = 100;
export const shortCueStart = 30;
export const shortCueEnd = 38;

export const designProps = {
  cues: [
    { start: 4, end: 24, text: 'Normal cue' },
    { start: shortCueStart, end: shortCueEnd, text: 'Eight-frame cue' },
    { start: 56, end: 62, text: 'Six-frame cue' },
    { start: 70, end: 72, text: 'Two-frame cue' },
    { start: 80, end: 81, text: 'One-frame cue' },
  ],
};

// The original and repaired compositions differ only in SubtitleCue's opacity.
export function subtitleComposition(repaired: boolean): string {
  const cueOpacity = repaired
    ? `const fade = Math.min(4, Math.floor((duration - 1) / 2));
       const opacity = duration <= 2 ? 1 : interpolate(localFrame, [0, fade, duration - fade, duration], [0, 1, 1, 0], clamp);`
    : `const opacity = interpolate(localFrame, [0, 4, duration - 4, duration], [0, 1, 1, 0], clamp);`;
  return `
    const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' };
    function SubtitleCue({ localFrame, duration, text }) {
      ${cueOpacity}
      return <div data-caption="true" style={{ position: 'absolute', inset: 'auto 0 28px', textAlign: 'center', opacity }}>{text}</div>;
    }
    function Composition(props) {
      const frame = useCurrentFrame();
      const cue = props.cues.find(({ start, end }) => start <= frame && frame < end);
      const x = interpolate(frame, [0, 50, 99], [0, 100, 200], clamp);
      return <div style={{ position: 'absolute', inset: 0, background: '#172134', color: 'white', fontSize: 24 }}>
        <div data-marker="true" style={{ width: 20, height: 20, background: '#57dbcd', transform: 'translateX(' + x + 'px)' }} />
        {cue && <SubtitleCue localFrame={frame - cue.start} duration={cue.end - cue.start} text={cue.text} />}
      </div>;
    }
  `;
}
