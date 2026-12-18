export const requiredImageCode = `
function Cover({src, __makaronEditable_src}) {
  return <Img src={src} style={{width: '100%', height: '100%'}} />;
}
const Still = ({src}) => <Img src={src} style={{width: '100%', height: '100%'}} />;
function Design(props) {
  return <AbsoluteFill>
    <Sequence from={0} durationInFrames={3}><Cover src={props.cover} /></Sequence>
    <Sequence from={3} durationInFrames={3}><Still src={props.schema} /></Sequence>
  </AbsoluteFill>;
}
`;

export const imageProps = {
  cover: 'https://remotion-images.test/cover.png',
  schema: 'https://remotion-images.test/schema.png',
};

export const legacyImageDesign = {
  code: requiredImageCode,
  width: 320,
  height: 180,
  description: 'Two synthetic stills',
  editables: [],
  __makaronDraft: true,
};
