const positionalSpring = 'spring(frame, { fps: 30, damping: 200, delay: 0 })';
const optionsSpring = 'spring({ frame, fps: 30, delay: 0, config: { damping: 200 } })';

export const springTailCard = {
  width: 320,
  height: 180,
  animation: { fps: 30, durationInSeconds: 15 },
  code: `function TailCard({ badgeUrl }) {
  const frame = useCurrentFrame();
  const markIn = ${positionalSpring};
  return <AbsoluteFill style={{ background: '#183147', color: '#fff' }}>
    <div style={{ position: 'absolute', left: 24, top: 30, fontSize: 24 }}>Synthetic tail card</div>
    {badgeUrl && <Img src={badgeUrl} alt="" style={{ position: 'absolute', left: 28, top: 96, width: 36, height: 36, transform: 'translateX(' + (markIn * 150) + 'px)' }} />}
  </AbsoluteFill>;
}

function Design({ badgeUrl }) {
  return <AbsoluteFill style={{ background: '#20132b' }}>
    <Sequence from={420} durationInFrames={30}><TailCard badgeUrl={badgeUrl} /></Sequence>
  </AbsoluteFill>;
}`,
};

export const fixedSpringTailCard = {
  ...springTailCard,
  code: springTailCard.code.replace(positionalSpring, optionsSpring),
};
