// @vitest-environment node
import React from 'react';
import sharp from 'sharp';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'sucrase';
import { describe, expect, it } from 'vitest';
import type { DesignPayload } from '@/types';
import { isSvgCanvasDesign } from '@/lib/editor/svg-canvas-design';
import { listSvgSublayers, separateSvgSublayer } from '@/lib/editor/svg-sublayers.server';
import { buildNanoBananaSvgDesign, MAX_EDITABLE_SVG_BYTES } from '@/lib/nano-banana-3-svg-design';
import { prepareNanoBananaSvg, prepareProviderNanoBananaSvg } from '@/lib/publish-nano-banana-3-svg';

function renderScene(design: DesignPayload, props = design.props) {
  const { code } = transform(design.code, { transforms: ['jsx', 'imports'], production: true });
  const compiled = { exports: { default: null as React.ComponentType | null } };
  const imports = { react: React, remotion: { AbsoluteFill: 'div' } };
  new Function('require', 'exports', 'module', code)((id: keyof typeof imports) => imports[id], compiled.exports, compiled);
  return renderToStaticMarkup(React.createElement(compiled.exports.default!, props));
}

function fixture(contents: string) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80">${contents}</svg>`);
}

describe('Nano Banana SVG canvas', () => {
  it('keeps native text and styling in a fixed project canvas with editable props', async () => {
    const { design } = await buildNanoBananaSvgDesign(fixture(
      '<style>.title {fill:#123456;font-weight:700}</style><text x="10" y="20" class="title">Original</text>',
    ));
    expect(isSvgCanvasDesign(design)).toBe(true);
    expect(design.editables).toEqual([{ id: 'svg_1', propKey: 'svg_1', label: 'Original', type: 'text', source: 'svg' }]);
    const html = renderScene(design, { ...design.props, svg_1: 'New <text>' });
    expect(html).toContain('width="100" height="80"');
    expect(html).toMatch(/<text[^>]+data-editable="svg_1"[^>]*>New &lt;text&gt;<\/text>/);
    expect(html).toContain('fill:#123456;font-weight:700');
  });

  it('compacts a large embedded bitmap without replacing editable text or the SVG original', async () => {
    const png = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: '#20406080' } })
      .png({ compressionLevel: 0 }).toBuffer();
    const source = `data:image/png;base64,${png.toString('base64')}`;
    const { design, original } = await buildNanoBananaSvgDesign(fixture(
      `<image width="100" height="80" href="${source}"/><text x="10" y="20">Title</text>`,
    ));
    expect(original.toString().includes(source)).toBe(true);
    expect(design.code.length).toBeLessThan(100_000);
    expect(design.code).toContain('data:image/webp;base64,');
    const title = design.editables?.find(field => field.type === 'text');
    expect(title?.label).toBe('Title');
    expect(renderScene(design, { ...design.props, [title!.id]: 'New title' })).toContain('>New title</text>');
  });

  it('publishes oversized provider SVGs without shrinking or flattening the original', async () => {
    const png = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: '#20406080' } })
      .png({ compressionLevel: 0 }).toBuffer();
    const source = `data:image/png;base64,${png.toString('base64')}`;
    const leaves = Array.from({ length: 5 }, (_, index) =>
      `<g id="layer-subject-${index}"><image width="100" height="80" href="${source}"/></g>`).join('');
    const svg = fixture(`${leaves}<text x="10" y="20">Title</text>`);
    expect(svg.length).toBeGreaterThan(MAX_EDITABLE_SVG_BYTES);
    await expect(prepareNanoBananaSvg(svg)).rejects.toThrow('Unsupported SVG document');
    const preview = await sharp({ create: { width: 100, height: 80, channels: 3, background: 'white' } }).png().toBuffer();
    const { original, design } = await prepareProviderNanoBananaSvg(svg, preview);
    expect(original.equals(svg)).toBe(true);
    expect(design.code.length).toBeLessThan(100_000);
    expect(design.code).toContain('data:image/webp;base64,');
    expect(design.editables?.filter(field => field.type === 'image')).toHaveLength(5);
    const title = design.editables?.find(field => field.type === 'text');
    expect(title?.label).toBe('Title');
    expect(renderScene(design, { ...design.props, [title!.id]: 'Changed' })).toContain('>Changed</text>');
  });

  it('edits a multi-style SVG text line as one field while keeping its separate styles', async () => {
    const { design } = await buildNanoBananaSvgDesign(fixture(
      '<g id="layer-price"><rect width="100" height="80"/>'
      + '<text x="10" y="20" transform="skewY(2)"><tspan fill="#147">¥</tspan><tspan font-size="18">12</tspan></text></g>'
      + '<text x="10" y="50"><tspan fill="#147">双味</tspan><tspan fill="#f70">登场</tspan></text>',
    ));
    const price = design.editables?.find(field => field.label === '¥12');
    const title = design.editables?.find(field => field.label === '双味登场');
    expect(price?.type).toBe('text');
    expect(title?.type).toBe('text');
    const html = renderScene(design, { ...design.props, [price!.id]: '¥128', [title!.id]: '冰爽齐登场' });
    expect(html).toContain('<tspan fill="#147">¥</tspan><tspan font-size="18">128</tspan>');
    expect(html).toContain('<tspan fill="#147">冰爽</tspan><tspan fill="#f70">齐登场</tspan>');
    expect(html).toContain('transform="skewY(2)"');
  });

  it('keeps referenced lettering editable while its lighting effects use the same updated text', async () => {
    const { design } = await buildNanoBananaSvgDesign(fixture(`
      <defs>
        <filter id="brass"><feSpecularLighting lighting-color="#fbc">
          <feDistantLight azimuth="30" elevation="45"/>
        </feSpecularLighting></filter>
        <g id="lettering"><text x="20" y="30" transform="skewY(8)">12</text></g>
      </defs>
      <g id="door">
        <use href="#lettering" opacity="0.3" pointer-events="none"/>
        <use href="#lettering" filter="url(#brass)"/>
      </g>`));
    const field = design.editables?.find(item => item.type === 'text');
    expect(field?.label).toBe('12');
    const html = renderScene(design, {
      ...design.props,
      [field!.id]: '18',
      [`_pos_${field!.id}`]: { x: 12, y: -5 },
      [`_scale_${field!.id}`]: { w: 1.2, h: 0.8 },
    });
    expect(html.match(/>18<\/text>/g)).toHaveLength(2);
    expect(html.match(/data-editable="svg_2"/g)).toHaveLength(1);
    expect(html).toMatch(/<g data-editable="svg_2"[^>]*><text x="20" y="30" transform="skewY\(8\)">18<\/text><\/g>/);
    expect(html).toMatch(/data-makaron-svg-text-peer="svg_2"[^>]*translate:12px -5px;scale:1.2 0.8/);
    expect(html).toContain('lighting-color="#fbc"');
    expect(html).toContain('azimuth="30"');
    expect(html).toMatch(/<use[^>]+href="#mkr-svg-[\w-]+-lettering"[^>]*>/);
    expect(renderScene(design, {
      ...design.props,
      _layerState: { deleted: [field!.id] },
    })).not.toContain('>12</text>');
  });

  it('renders the same persisted pose and text for the subject and linked effects', async () => {
    const { design } = await buildNanoBananaSvgDesign(fixture(`
      <defs>
        <path id="curve" d="M20 30 Q35 24 50 30"/>
        <g id="subject"><rect x="15" y="10" width="50" height="40"/>
          <text><textPath href="#curve">Old</textPath></text>
        </g>
      </defs>
      <g id="layer-shadow" transform="skewX(20)"><use href="#subject"/></g>
      <g id="layer-reflection" transform="scale(1,-1)"><use href="#subject"/></g>
      <g id="layer-mug"><use href="#subject"/></g>`));
    expect(design.editables?.map(field => field.label)).toEqual(['mug', 'Old']);
    const props = { ...design.props, _pos_svg_1: { x: 12, y: -4 }, svg_2: 'New' };
    const html = renderScene(design, props);
    expect(html.match(/transform="translate\(12 -4\)[^"]*"/g)).toHaveLength(2);
    expect(html.match(/href="#mkr-svg-[\w-]+-subject"/g)).toHaveLength(2);
    expect(html.match(/<textPath[^>]*>New<\/textPath>/g)).toHaveLength(2);
    expect(html).toContain('data-makaron-svg-handle="svg_1"');
    const deleted = renderScene(design, { ...props, _layerState: { order: ['svg_1', 'svg_2'], deleted: ['svg_1'] } });
    expect(deleted).not.toContain('<use');
    expect(deleted).not.toContain('data-makaron-svg-handle');
  });

  it('makes an existing named part editable in its original paint slot', async () => {
    const { design } = await buildNanoBananaSvgDesign(fixture(`
      <g id="layer-card">
        <rect width="100" height="80"/>
        <g id="layer-dolphin" transform="rotate(2)"><path d="M20 20L30 20L25 30Z"/></g>
        <g id="layer-code"><rect width="4" height="4" x="20"/></g>
        <text x="12" y="12">Original</text>
      </g>`));
    design.props = { ...design.props, _pos_svg_1: { x: 10, y: 0 }, svg_2: 'Edited' };

    expect(listSvgSublayers(design)).toContainEqual({ id: 'layer-dolphin', label: 'dolphin', parent: 'card', editable: false });
    const result = separateSvgSublayer(design, 'layer-dolphin', '海豚')!;
    expect(result).toMatchObject({ fieldId: 'svg_3', label: '海豚', alreadyEditable: false });
    expect(result.design.props).toMatchObject({ _pos_svg_1: { x: 10, y: 0 }, svg_2: 'Edited',
      _layerState: { order: ['svg_1', 'svg_3', 'svg_2'] } });
    const after = renderScene(result.design);
    const unwrap = /<g data-editable="svg_3" data-makaron-svg-sublayer="layer-dolphin"[^>]*>(<g id="[^"]+-layer-dolphin"[^>]*>.*?<\/g>)<\/g>/;
    expect(after).toMatch(unwrap);
    const normalizeId = (html: string) => html.replace(/mkr-svg-[\w-]+?-(?=layer-)/g, 'svg-');
    expect(normalizeId(after.replace(unwrap, '$1'))).toBe(normalizeId(renderScene(design)));
    expect(listSvgSublayers(result.design)).toContainEqual({ id: 'layer-dolphin', label: '海豚', parent: 'card', editable: true });
    expect(separateSvgSublayer(result.design, 'layer-dolphin')).toMatchObject({ fieldId: 'svg_3', alreadyEditable: true });

    const deleted = renderScene(result.design, { ...result.design.props, _layerState: { deleted: [result.fieldId] } });
    expect(deleted).not.toContain('layer-dolphin');
    expect(deleted).toContain('layer-code');
    expect(deleted).toContain('>Edited</text>');
  });

  it('exposes requested children as part of the first published canvas and reports missing children', async () => {
    const prepared = await prepareNanoBananaSvg(fixture(`
      <g id="layer-card"><rect width="100" height="80"/>
        <g id="layer-dolphin"><path d="M20 20L30 20L25 30Z"/></g>
        <text x="12" y="12">Card title</text>
      </g>`), undefined, [
      { id: 'layer-dolphin', label: '海豚' },
      { id: 'layer-missing', label: '标志' },
    ]);
    expect(prepared.separatedParts).toEqual(['海豚']);
    expect(prepared.missingParts).toEqual(['标志']);
    expect(prepared.design.editables?.map(field => field.label)).toEqual(['card', 'Card title', '海豚']);
    expect(renderScene(prepared.design)).toMatch(/data-editable="svg_3"[^>]*><g id="[^"]+-layer-dolphin"/);
  });
});
