import { describe, expect, it } from 'vitest';
import { missingCompositionImageProps } from '@/lib/remotion-required-image-props';
import { imageProps, requiredImageCode } from './fixtures/remotionRequiredImageProps';

describe('required Remotion image bindings', () => {
  it('follows two local wrappers under Sequence and names only missing root fields', () => {
    expect(missingCompositionImageProps(requiredImageCode)).toContain('"cover", "schema"');
    expect(missingCompositionImageProps(requiredImageCode, { cover: imageProps.cover, schema: '' }))
      .toContain('for "schema".');
    expect(missingCompositionImageProps(requiredImageCode, imageProps)).toBeNull();
  });

  it('follows direct Remotion Img and a renamed destructured prop on the export default', () => {
    const code = `import { Img as Image } from 'remotion';
      function Design() { return null; }
      export default function Main({ cover: image }) { return <Image src={image} />; }`;
    expect(missingCompositionImageProps(code, { cover: null })).toContain('for "cover".');
  });

  it.each([
    'function Design(props) { return props.cover && <Cover src={props.cover} />; }',
    'function Design(props) { if (!props.cover) return null; return <Cover src={props.cover} />; }',
    'function Design({cover = fallback}) { return <Cover src={cover} />; }',
    'function Design(props) { return <Cover src={props.cover ?? fallback} />; }',
    'function Design(props) { return <Cover src={props.cover} {...rest} />; }',
    'function Design(props) { return <Cover src={props.cover} src={fallback} />; }',
    'function Design(props) { return <Cover src={props.cover} />; } Cover.defaultProps = {src: fallback};',
    'function Design(props) { return null; }',
    'function Design(props) { return <Opaque><Cover src={props.cover} /></Opaque>; }',
    'function Design(props) { return <div>{[props.cover].map(src => <Cover src={src} />)}</div>; }',
    'function Design(props) { return <Img src={props.cover} />; } const Img = () => null;',
  ])('leaves optional or indeterminate calls to the renderer (%s)', root => {
    const code = `function Cover({src}) { return <Img src={src} />; } ${root}`;
    expect(missingCompositionImageProps(code)).toBeNull();
  });

  it.each([
    'const Cover = ({src = fallback}) => <Img src={src} />;',
    'const Cover = ({src}) => src ? <Img src={src} /> : null;',
    'const Cover = ({src}) => <Img src={src || fallback} />;',
  ])('preserves a wrapper guard or default (%s)', wrapper => {
    expect(missingCompositionImageProps(`${wrapper} function Design(props) { return <Cover src={props.cover} />; }`))
      .toBeNull();
  });

  it('preserves saved editable deletion and an explicit provenance override', () => {
    const code = `function Design(props) {
      return <div data-editable="section">
        <Img data-editable="currentImage" data-editable-provenance={props.cover} src={props.cover} />
      </div>;
    }`;
    expect(missingCompositionImageProps(code)).toContain('for "cover".');
    expect(missingCompositionImageProps(code, { _layerState: { deleted: ['section'] } })).toBeNull();
    expect(missingCompositionImageProps(code, { currentImage: imageProps.cover })).toBeNull();
  });
});
