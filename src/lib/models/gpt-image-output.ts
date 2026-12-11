import sharp from 'sharp';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { ImageBackground, ImageOutputFormat } from './types';

export class GeneratedSvgValidationError extends Error {
  constructor(readonly reason: string, readonly element?: string) {
    super(reason);
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_ELEMENTS = new Set('svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc linearGradient radialGradient stop clipPath mask pattern filter feGaussianBlur feOffset feBlend feColorMatrix feComposite feFlood feMerge feMergeNode feDropShadow'.split(' '));
const EMBEDDED_SVG_FILTERS = new Set([
  'feMorphology', 'feSpecularLighting', 'feDiffuseLighting', 'feDistantLight',
  'feComponentTransfer', 'feFuncR', 'feFuncG', 'feFuncB', 'feFuncA', 'feDisplacementMap',
]);
const SVG_CSS_FUNCTIONS = new Set('url rgb rgba hsl hsla lab lch oklab oklch color color-mix calc min max clamp matrix matrix3d translate translatex translatey scale scalex scaley rotate skewx skewy blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia'.split(' '));

function validateSvgCss(css: string) {
  if (/[@\\<>]|\/\*|javascript:|vbscript:|data:/i.test(css)) throw new GeneratedSvgValidationError('Unsupported SVG stylesheet');
  for (const match of css.matchAll(/([\w-]+)\s*\(/g)) {
    if (!SVG_CSS_FUNCTIONS.has(match[1].toLowerCase())) throw new GeneratedSvgValidationError('Unsupported SVG CSS function');
  }
  for (const match of css.matchAll(/url\s*\(([^)]*)\)/gi)) {
    if (!/^\s*['"]?#[\w:.-]+['"]?\s*$/.test(match[1])) throw new GeneratedSvgValidationError('External SVG URL rejected');
  }
}

/** Reject active/external SVG content, retain genuine vector paths. Render only as img, never inline HTML. */
export function validateGeneratedSvg(buffer: Buffer, options?: { embeddedRaster?: true; maxBytes?: number }): string {
  const maxBytes = options?.maxBytes ?? (options?.embeddedRaster ? 25 : 5) * 1024 * 1024;
  if (buffer.length > maxBytes) throw new GeneratedSvgValidationError('Unsupported SVG document');
  const source = buffer.toString('utf8');
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) throw new GeneratedSvgValidationError('Unsupported SVG document');
  const document = new DOMParser({ onError: (level) => { throw new GeneratedSvgValidationError(`Invalid SVG XML (${level})`); } }).parseFromString(source, 'image/svg+xml');
  const root = document.documentElement;
  if (!root || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) throw new GeneratedSvgValidationError('Expected SVG root');
  const nodes = root.getElementsByTagName('*');
  if (nodes.length > 50000) throw new GeneratedSvgValidationError('SVG element limit exceeded');
  for (const node of [root, ...Array.from(nodes)]) {
    const localFilter = options?.embeddedRaster && EMBEDDED_SVG_FILTERS.has(node.localName ?? '');
    const raster = options?.embeddedRaster && (node.localName === 'image' || node.localName === 'feImage');
    const stylesheet = options?.embeddedRaster && node.localName === 'style';
    if (node.namespaceURI !== SVG_NS || (!raster && !stylesheet && !localFilter && !SVG_ELEMENTS.has(node.localName ?? ''))) {
      const tag = node.localName ?? '';
      const element = /^(?:fe[A-Z][A-Za-z]{1,30}|metadata|switch|animate|foreignObject|script)$/.test(tag) ? tag : undefined;
      throw new GeneratedSvgValidationError('Unsupported SVG element', element);
    }
    if (stylesheet) {
      // The provider can request web fonts. Keep the font family and local CSS,
      // but remove remote stylesheet imports from the downloadable document.
      const css = (node.textContent ?? '').replace(/@import\s+url\(\s*(['"]?)https:\/\/fonts\.googleapis\.com\/[^()"'<>]*\1\s*\)\s*;/gi, '');
      validateSvgCss(css);
      if (Array.from(node.childNodes).some(child => child.nodeType !== 3 && child.nodeType !== 4)) throw new GeneratedSvgValidationError('Invalid SVG stylesheet');
      node.textContent = css;
    }
    for (const attr of Array.from(node.attributes)) {
      const name = (attr.localName ?? attr.name).toLowerCase();
      const value = attr.value;
      if (options?.embeddedRaster && name === 'style') validateSvgCss(value);
      if (raster && name === 'href' && (!attr.namespaceURI || attr.namespaceURI === 'http://www.w3.org/1999/xlink')) {
        if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new GeneratedSvgValidationError('Expected embedded raster SVG layer');
        continue;
      }
      if (/^on/i.test(name) || /javascript:|vbscript:|data:|@import|expression\s*\(|[\\\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(value)) throw new GeneratedSvgValidationError('Active SVG attribute rejected');
      if (attr.namespaceURI && !['http://www.w3.org/2000/xmlns/', 'http://www.w3.org/XML/1998/namespace', 'http://www.w3.org/1999/xlink'].includes(attr.namespaceURI)) throw new GeneratedSvgValidationError('Unsupported SVG attribute namespace');
      if (name === 'href' && !/^#[A-Za-z_][\w:.-]*$/.test(value)) throw new GeneratedSvgValidationError('External SVG reference rejected');
      if (/url\s*\(/i.test(value) && !/^.*url\(\s*['"]?#[\w:.-]+['"]?\s*\).*$/.test(value)) throw new GeneratedSvgValidationError('External SVG URL rejected');
      if (name === 'base') throw new GeneratedSvgValidationError('SVG base URL rejected');
      // Every url() must be local, including additional CSS declarations.
      for (const match of value.matchAll(/url\s*\(([^)]*)\)/gi)) if (!/^\s*['"]?#[\w:.-]+['"]?\s*$/.test(match[1])) throw new GeneratedSvgValidationError('External SVG URL rejected');
    }
  }
  return new XMLSerializer().serializeToString(document);
}

/** Pick a delivery format after validating the provider bytes and checking actual alpha. */
export async function prepareGptImageOutput(buffer: Buffer, requestedFormat?: ImageOutputFormat, background?: ImageBackground): Promise<string> {
  if (buffer.length > 50 * 1024 * 1024) throw new Error('Image output exceeds 50 MB');
  const format = requestedFormat ?? 'png';
  const safe = format === 'svg' ? Buffer.from(validateGeneratedSvg(buffer)) : buffer;
  const input = sharp(safe, { animated: format === 'gif', failOn: 'error', limitInputPixels: 8294400 });
  const metadata = await input.metadata();
  if (metadata.format !== format) throw new Error(`Expected ${format}, received ${metadata.format}`);
  const frames = metadata.pages ?? 1;
  if (format === 'gif' && frames < 2) throw new Error('Provider returned a static GIF');
  if (format !== 'gif' && frames > 1) throw new Error('Unexpected animated output');
  if (!metadata.width || !metadata.height || metadata.width > 3840 || (metadata.pageHeight ?? metadata.height) > 3840) throw new Error('Invalid output dimensions');

  const autoJpeg = requestedFormat === undefined && background !== 'transparent';
  const checkAlpha = metadata.hasAlpha && (autoJpeg || background === 'transparent');
  const hasTransparency = checkAlpha && !(await input.stats()).isOpaque;
  if (background === 'transparent') {
    if (!metadata.hasAlpha) throw new Error('Requested transparent image has no alpha');
    if (!hasTransparency) throw new Error('Requested transparent image is opaque');
  }
  if (autoJpeg && !hasTransparency) {
    const jpeg = await input.jpeg({ quality: 95 }).toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  }
  if (!checkAlpha) await input.raw().toBuffer();
  const mime = format === 'svg' ? 'image/svg+xml' : `image/${format}`;
  return `data:${mime};base64,${safe.toString('base64')}`;
}
