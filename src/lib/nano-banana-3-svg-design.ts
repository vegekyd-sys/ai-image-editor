import { DOMParser, XMLSerializer, type Element as XmlElement } from '@xmldom/xmldom';
import sharp from 'sharp';
import type { DesignPayload, EditableField } from '@/types';
import { validateGeneratedSvg } from './models/gpt-image-output';
import { parseImageDataUrl } from './models/image-data-url';
import { SVG_CANVAS_CODE_MARKER } from './editor/svg-canvas-design';
import { svgLayerTransform } from './editor/svg-layer-transform';

export const MAX_EDITABLE_SVG_BYTES = 25 * 1024 * 1024;
const MAX_CANVAS_CODE_BYTES = 3 * 1024 * 1024 + 64 * 1024;
const TAGS_WITHOUT_LAYER = new Set(['defs', 'style', 'title', 'desc']);
const SVG_NAMES = new Set(('id class viewBox x y x1 x2 y1 y2 width height rx ry r cx cy d points transform fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity vector-effect preserveAspectRatio href role aria-label aria-hidden clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits filter filterUnits primitiveUnits gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity fx fy fr patternUnits patternContentUnits patternTransform font-family font-size font-style font-weight font-variant letter-spacing text-anchor dominant-baseline alignment-baseline baseline-shift textLength lengthAdjust startOffset method spacing text-rendering shape-rendering dx dy rotate xml:space display visibility pointer-events color in in2 result operator radius stdDeviation values type mode k1 k2 k3 k4 flood-color flood-opacity color-interpolation-filters lighting-color surfaceScale specularConstant specularExponent diffuseConstant azimuth elevation paint-order slope intercept amplitude exponent tableValues scale xChannelSelector yChannelSelector').split(' '));
const SVG_STYLE_NAMES = new Set(('font-family font-size font-style font-weight font-variant letter-spacing text-rendering text-anchor dominant-baseline alignment-baseline fill stroke stroke-width stroke-opacity stroke-linejoin stroke-linecap fill-opacity fill-rule opacity mix-blend-mode paint-order pointer-events color clip-path mask filter display visibility stop-opacity stop-color').split(' '));

function elements(parent: XmlElement) {
  return Array.from(parent.childNodes).filter((node): node is XmlElement => node.nodeType === 1);
}
function jsxString(value: string) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}
function camel(name: string) {
  return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}
function cssDeclarations(input: string) {
  const rules: Record<string, string> = {};
  for (const declaration of input.split(';')) {
    if (!declaration.trim()) continue;
    const match = /^\s*([a-z-]+)\s*:\s*([^{};]+?)\s*$/.exec(declaration);
    if (!match || !SVG_STYLE_NAMES.has(match[1])) throw new Error('The SVG uses a style that cannot be preserved in the canvas.');
    rules[camel(match[1])] = match[2];
  }
  return rules;
}

function cssClasses(root: XmlElement) {
  const rules = new Map<string, Record<string, string>>();
  for (const element of Array.from(root.getElementsByTagName('style'))) {
    const css = element.textContent ?? '';
    let leftover = css;
    for (const match of css.matchAll(/(\.[\w-]+(?:\s*,\s*\.[\w-]+)*)\s*\{([^{}]*)\}/g)) {
      const style = cssDeclarations(match[2]);
      for (const name of match[1].split(',').map(selector => selector.trim().slice(1))) {
        rules.set(name, { ...rules.get(name), ...style });
      }
      leftover = leftover.replace(match[0], '');
    }
    if (leftover.trim()) throw new Error('The SVG uses selectors that cannot be preserved in the canvas.');
  }
  return rules;
}

type TextLeaf = { field: EditableField; slice?: { start: number; end?: number } };
type Layer = { node: XmlElement; field?: EditableField; linked?: LinkedSubject };
type Bounds = readonly [number, number, number, number];
type LinkedSubject = { source: XmlElement; primaryUse: XmlElement; field: EditableField; bounds: Bounds };

function labelFor(node: XmlElement, fallback: string) {
  return node.getAttribute('aria-label')?.trim().slice(0, 100)
    || node.getAttribute('id')?.replace(/^layer-/, '').replace(/[-_]+/g, ' ').trim().slice(0, 100)
    || fallback;
}

function canvasSize(root: XmlElement) {
  const view = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const w = Number(root.getAttribute('width')?.replace(/px$/, '')) || view?.[2];
  const h = Number(root.getAttribute('height')?.replace(/px$/, '')) || view?.[3];
  if (!w || !h || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 16 || h < 16
    || w * h > 4_300_000 || Math.max(w, h) > 4096) throw new Error('The SVG canvas dimensions are unsupported.');
  return { width: w, height: h };
}

async function measureSubject(root: XmlElement, use: XmlElement, width: number, height: number): Promise<Bounds> {
  const probe = root.cloneNode(false) as XmlElement;
  probe.setAttribute('width', String(width));
  probe.setAttribute('height', String(height));
  for (const child of elements(root)) {
    if (child.localName === 'defs' || child.localName === 'style') probe.appendChild(child.cloneNode(true));
  }
  probe.appendChild(use.cloneNode(true));
  const { data, info } = await sharp(Buffer.from(new XMLSerializer().serializeToString(probe)))
    .resize({ width: Math.min(512, width) }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let left = info.width, top = info.height, right = 0, bottom = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] < 20) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
  }
  if (right <= left || bottom <= top) throw new Error('The linked SVG object has no visible selection bounds.');
  const sx = width / info.width, sy = height / info.height;
  return [left * sx, top * sy, (right - left) * sx, (bottom - top) * sy];
}

function fragment(node: XmlElement) {
  return (node.getAttribute('href') ?? node.getAttribute('xlink:href'))?.match(/^#(.+)$/)?.[1];
}

// Keep the original SVG in project storage. Only the embedded images in the
// interactive copy need to fit the normal design payload budget.
async function compactCanvasRasters(sources: string[], quality: number): Promise<string[]> {
  const compacted: string[] = [];
  for (const source of sources) {
    const data = parseImageDataUrl(source);
    if (!data || source.length < 64 * 1024) { compacted.push(source); continue; }
    const raster = sharp(Buffer.from(data.base64, 'base64'), { limitInputPixels: 16_777_216 });
    const bytes = await raster.webp({ quality, alphaQuality: 100, effort: 4 }).toBuffer();
    const url = `data:image/webp;base64,${bytes.toString('base64')}`;
    compacted.push(url.length < source.length ? url : source);
  }
  return compacted;
}

/** Translate validated SVG into an ordinary Makaron editable scene. Keep SVG filters,
 * text paths, and use references native so the browser and still exporter render them alike. */
export async function buildNanoBananaSvgDesign(bytes: Buffer, maxBytes = MAX_EDITABLE_SVG_BYTES): Promise<{ design: DesignPayload; original: Buffer }> {
  const validated = validateGeneratedSvg(bytes, { embeddedRaster: true, maxBytes });
  const original = Buffer.from(validated);
  const document = new DOMParser().parseFromString(validated, 'image/svg+xml');
  const root = document.documentElement!;
  const { width, height } = canvasSize(root);
  const styles = cssClasses(root);
  const allNodes = Array.from(root.getElementsByTagName('*'));
  if (allNodes.length > 2500) throw new Error('The SVG has too many elements for interactive editing.');
  const ids = new Map<string, XmlElement>();
  for (const node of allNodes) {
    const id = node.getAttribute('id');
    if (!id) continue;
    if (!/^[A-Za-z_][\w:.-]*$/.test(id) || ids.has(id)) throw new Error('The SVG contains invalid or duplicate references.');
    ids.set(id, node);
  }
  const visual = elements(root).filter(node => !TAGS_WITHOUT_LAYER.has(node.localName!));
  const editables: EditableField[] = [];
  const values: Record<string, unknown> = { _canvasSizing: 'fixed' };
  let nextId = 0;
  const newField = (type: 'text' | 'image', label: string) => {
    const id = `svg_${++nextId}`;
    return { id, propKey: id, type, label, source: 'svg' as const };
  };
  const byUse = new Map<XmlElement, LinkedSubject>();
  const bySource = new Map<XmlElement, LinkedSubject>();
  const effects = new Map<XmlElement, LinkedSubject>();
  const uses = Array.from(root.getElementsByTagName('use'));
  for (const layer of visual) {
    const children = elements(layer);
    if (layer.localName !== 'g' || children.length !== 1 || children[0].localName !== 'use'
      || ['transform', 'filter', 'mask'].some(name => layer.hasAttribute(name))) continue;
    const primaryUse = children[0], reference = fragment(primaryUse);
    if (['x', 'y', 'transform', 'filter', 'mask'].some(name => primaryUse.hasAttribute(name))) continue;
    const source = reference ? ids.get(reference) : undefined;
    const linkedUses = uses.filter(node => fragment(node) === reference);
    if (!source || source.localName !== 'g' || source.parentNode?.nodeName !== 'defs' || bySource.has(source) || linkedUses.length < 2) continue;
    const field = newField('image', labelFor(layer, 'Object'));
    const linked = { source, primaryUse, field, bounds: await measureSubject(root, primaryUse, width, height) };
    byUse.set(primaryUse, linked);
    bySource.set(source, linked);
    for (const dependent of linkedUses) {
      if (dependent === primaryUse) continue;
      const owner = visual.find(item => item === dependent || item.getElementsByTagName('use').length > 0
        && Array.from(item.getElementsByTagName('use')).includes(dependent));
      if (owner && owner !== layer) effects.set(owner, linked);
    }
  }

  const textBindings = new Map<XmlElement, EditableField>();
  const textLeafBindings = new Map<XmlElement, TextLeaf>();
  function registerText(node: XmlElement) {
    const registered = textBindings.get(node);
    if (registered) return registered;
    const children = elements(node);
    const leaves = children.length ? children : [node];
    if (children.length && (leaves.some(child => elements(child).length)
      || Array.from(node.childNodes).some(child => (child.nodeType === 3 || child.nodeType === 4) && child.textContent?.trim())
      || (leaves.length === 1 ? !['textPath', 'tspan'].includes(leaves[0].localName!)
        : leaves.some(child => child.localName !== 'tspan')))) return undefined;
    const content = leaves.map(leaf => leaf.textContent ?? '');
    const text = content.join('');
    if (!text.trim()) return undefined;
    const field = newField('text', text.trim().slice(0, 100));
    textBindings.set(node, field);
    let start = 0;
    for (const [index, leaf] of leaves.entries()) {
      const end = start + Array.from(content[index]).length;
      textLeafBindings.set(leaf, { field, ...(leaves.length > 1 ? { slice: { start, end: index === leaves.length - 1 ? undefined : end } } : {}) });
      start = end;
    }
    values[field.id] = text;
    return field;
  }

  // The provider often draws lettering via <use>, reusing the same
  // definition for shadows and highlights. Keep those references intact,
  // and render the front copy inline so its text can receive a canvas click.
  const primaryUseByTextSource = new Map<XmlElement, XmlElement>();
  const insideDefinitions = (node: XmlElement) => {
    for (let parent = node.parentNode; parent; parent = parent.parentNode) {
      if (parent.nodeName === 'defs') return true;
    }
    return false;
  };
  for (const use of uses) {
    if (byUse.has(use) || insideDefinitions(use) || use.hasAttribute('x') || use.hasAttribute('y')
      || use.getAttribute('pointer-events') === 'none') continue;
    const target = ids.get(fragment(use) ?? '');
    if (!target || !insideDefinitions(target) || bySource.has(target)) continue;
    if (target.localName === 'text' || target.getElementsByTagName('text').length) {
      primaryUseByTextSource.set(target, use);
    }
  }
  const textSourceByUse = new Map(Array.from(primaryUseByTextSource, ([target, use]) => [use, target]));
  const includeTextSources = (node: XmlElement) => {
    const referenced = node.localName === 'use' ? [node] : Array.from(node.getElementsByTagName('use'));
    for (const use of referenced) {
      const source = textSourceByUse.get(use);
      if (!source) continue;
      const texts = source.localName === 'text' ? [source] : Array.from(source.getElementsByTagName('text'));
      for (const text of texts) {
        const field = registerText(text);
        if (field && !editables.includes(field)) editables.push(field);
      }
    }
  };

  const layers: Layer[] = [];
  const groupRows = new Map<XmlElement, XmlElement>();
  for (const node of visual) {
    if (effects.has(node)) { layers.push({ node, linked: effects.get(node) }); continue; }
    const linked = elements(node).map(child => byUse.get(child)).find(Boolean);
    if (linked) {
      editables.push(linked.field);
      layers.push({ node, field: linked.field, linked });
      for (const text of Array.from(linked.source.getElementsByTagName('text'))) {
        const field = registerText(text);
        if (field) editables.push(field);
      }
      continue;
    }
    const children = elements(node);
    if (node.localName === 'g' && children.length > 1 && children.every(child => child.localName === 'text')) {
      for (const child of children) {
        groupRows.set(child, node);
        const field = registerText(child);
        if (field) editables.push(field);
        layers.push({ node: child, field });
      }
      continue;
    }
    const field = node.localName === 'text' ? registerText(node) : newField('image', labelFor(node, 'Layer'));
    if (field) editables.push(field);
    layers.push({ node, field });
    includeTextSources(node);
    if (node.localName !== 'text') {
      for (const text of Array.from(node.getElementsByTagName('text'))) {
        const textField = registerText(text);
        if (textField) editables.push(textField);
      }
    }
  }
  if (!editables.length) throw new Error('The SVG contains no editable layers.');
  const referencedTextFields = new Set(Array.from(textSourceByUse.values()).flatMap(source =>
    (source.localName === 'text' ? [source] : Array.from(source.getElementsByTagName('text')))
      .map(node => textBindings.get(node)?.id)));

  const declaredLayerIds = editables.map(field => field.id);
  values._layerState = { order: declaredLayerIds, deleted: [] };

  const localRef = (value: string) => value
    .replace(/url\(\s*['"]?#([\w:.-]+)['"]?\s*\)/g, (_match, id: string) => `url(#${id})`);
  const rasterIndexes = new Map<string, number>();
  function attrCode(node: XmlElement, omitId = false, marker?: string, canvasRoot = false, useWrapper = false) {
    const output: string[] = [];
    const classes = node.getAttribute('class')?.trim().split(/\s+/) ?? [];
    const style: Record<string, string> = Object.assign({}, ...classes.map(name => styles.get(name) ?? {}), cssDeclarations(node.getAttribute('style') ?? ''));
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name === 'xlink:href' ? 'href' : attr.name;
      if (name === 'class' || (name === 'id' && omitId) || !SVG_NAMES.has(name)
        || (canvasRoot && (name === 'width' || name === 'height')) || (useWrapper && name === 'href')) continue;
      const prop = name === 'xml:space' ? 'xmlSpace' : name.startsWith('aria-') ? name : camel(name);
      const value = attr.value;
      if (name === 'id') output.push(`id={prefix + ${jsxString(value)}}`);
      else if (name === 'href' && value.startsWith('data:')) {
        if (!rasterIndexes.has(value)) rasterIndexes.set(value, rasterIndexes.size);
        output.push(`href={rasters[${rasterIndexes.get(value)}]}`);
      }
      else if (name === 'href' && value.startsWith('#')) output.push(`href={'#' + prefix + ${jsxString(value.slice(1))}}`);
      else output.push(`${prop}={${value.includes('url(') ? `refs(${jsxString(localRef(value))})` : jsxString(value)}}`);
    }
    if (Object.keys(style).length || marker) {
      const entries = Object.entries(style).map(([k, v]) => `${jsxString(k)}:${v.includes('url(') ? `refs(${jsxString(localRef(v))})` : jsxString(v)}`);
      if (marker) entries.push('transformBox:"fill-box"', 'transformOrigin:"center"');
      output.push(`style={{${entries.join(',')}}}`);
    }
    if (marker) output.push(`data-editable=${jsxString(marker)}`);
    return output.length ? ` ${output.join(' ')}` : '';
  }
  function editableTransform(node: XmlElement, marker: string | undefined, drawNode: (innerMarker?: string) => string) {
    if (!marker || !node.hasAttribute('transform')) return drawNode(marker);
    // Center interactive scaling on the wrapper, preserving the SVG's
    // original coordinate origin for its authored skew, rotation or scale.
    return `<g data-editable=${jsxString(marker)} style={{transformBox:"fill-box",transformOrigin:"center"}}>${drawNode()}</g>`;
  }
  function draw(node: XmlElement, options: { marker?: string; inDefs?: boolean; clone?: boolean; linkedSource?: boolean } = {}): string {
    if (['style', 'title', 'desc'].includes(node.localName!)) return '';
    const source = !options.linkedSource && bySource.get(node);
    if (source) {
      const [x, y, w, h] = source.bounds;
      const center = `[${x + w / 2},${y + h / 2}]`;
      const pose = `transform={pose(${jsxString(source.field.id)},${center})} data-makaron-svg-link=${jsxString(source.field.id)} data-makaron-svg-origin=${jsxString(`${x + w / 2} ${y + h / 2}`)}`;
      if (options.clone) return `<g ${pose}>${draw(node, { clone: true, linkedSource: true })}</g>`;
      return `<g id={prefix + ${jsxString(node.getAttribute('id')!)}}><g ${pose}>${draw(node, { inDefs: true, linkedSource: true })}</g></g>`;
    }
    const use = byUse.get(node);
    if (use) return draw(use.source, { clone: true });
    const textSource = !options.inDefs && textSourceByUse.get(node);
    if (textSource) return editableTransform(node, options.marker, marker =>
      `<g${attrCode(node, options.clone, marker, false, true)}>${draw(textSource, { clone: true })}</g>`);
    const text = textBindings.get(node);
    const leaf = textLeafBindings.get(node);
    const marker = options.inDefs ? undefined : options.marker ?? text?.id;
    const inDefs = options.inDefs || node.localName === 'defs';
    const childOptions = { inDefs, clone: options.clone };
    const valueCode = leaf && `props.${leaf.field.id}`;
    const leafCode = leaf?.slice ? `Array.from(String(${valueCode} ?? '')).slice(${leaf.slice.start}${leaf.slice.end === undefined ? '' : `,${leaf.slice.end}`}).join('')` : valueCode;
    const body = leafCode ? `{${leafCode}}` : Array.from(node.childNodes).map(child =>
      child.nodeType === 1 ? draw(child as XmlElement, childOptions)
        : (child.nodeType === 3 || child.nodeType === 4) && child.textContent?.trim() ? `{${jsxString(child.textContent)}}` : '').join('');
    const fieldId = text?.id;
    const drawnNode = (innerMarker?: string) =>
      `<${node.localName}${attrCode(node, options.clone || options.linkedSource, innerMarker)}>${body}</${node.localName}>`;
    if (fieldId && referencedTextFields.has(fieldId)) {
      const id = jsxString(fieldId);
      const originalId = inDefs && node.getAttribute('id');
      const wrapper = inDefs
        ? `${originalId ? `id={prefix + ${jsxString(originalId)}} ` : ''}data-makaron-svg-text-peer=${id} style={textPose(${id})}`
        : `data-editable=${id} style={textTransformOrigin}`;
      const content = originalId ? `<${node.localName}${attrCode(node, true)}>${body}</${node.localName}>` : drawnNode();
      return `<>{!deleted.has(${id}) && <g ${wrapper}>${content}</g>}</>`;
    }
    return editableTransform(node, marker, drawnNode);
  }
  const definitions = elements(root).filter(node => node.localName === 'defs').map(node => draw(node)).join('');
  const renderLayers = layers.map(({ node, field, linked }) => {
    const rowParent = groupRows.get(node);
    const layer = draw(node, { marker: linked ? undefined : field?.id });
    return `{key:${jsxString(field?.id ?? '')}, owner:${jsxString(linked?.field.id ?? '')}, draw:()=>${rowParent ? `<g${attrCode(rowParent, true)}>${layer}</g>` : layer}}`;
  });
  const anchors = Array.from(bySource.values()).map(({ field, bounds: [left, top, width, height] }) =>
    `{!deleted.has(${jsxString(field.id)}) && <div data-editable=${jsxString(field.id)} data-makaron-svg-handle=${jsxString(field.id)} style={{position:"absolute",left:${left},top:${top},width:${width},height:${height},pointerEvents:"none"}} />}`).join('');
  const renderCode = (rasterSources: string[]) => `${SVG_CANVAS_CODE_MARKER}
import React from 'react';
import {AbsoluteFill} from 'remotion';
const layerTransform = ${svgLayerTransform.toString()};
const textTransformOrigin = {transformBox:"fill-box",transformOrigin:"center"};
const rasters = ${JSON.stringify(rasterSources)};
export default function Composition(props) {
  const prefix = 'mkr-svg-' + React.useId().replace(/[^a-zA-Z0-9_-]/g,'_') + '-';
  const refs = value => value.replace(/url\\(#([\\w:.-]+)\\)/g, (_, id) => 'url(#' + prefix + id + ')');
  const pose = (id, origin) => layerTransform(origin, props['_pos_' + id], props['_scale_' + id]);
  const textPose = id => {
    const position = props['_pos_' + id];
    const scale = props['_scale_' + id];
    return {...textTransformOrigin, translate:position ? position.x + 'px ' + position.y + 'px' : undefined, scale:scale ? scale.w + ' ' + scale.h : undefined};
  };
  const deleted = new Set(props._layerState?.deleted || []);
  const layerOrder = props._layerState?.order || [];
  const layers = [${renderLayers.join(',\n')}];
  const drawing = layers.filter(layer => (!layer.key || !deleted.has(layer.key)) && (!layer.owner || !deleted.has(layer.owner)));
  if (props._layerState?.stacking) {
    // Effect layers retain their paint slots. Only the visible layer slots are reordered.
    const ordered = drawing.filter(layer => layer.key).sort((a,b) => layerOrder.indexOf(a.key)-layerOrder.indexOf(b.key));
    for (let i=0, n=0; i<drawing.length; i++) if (drawing[i].key) drawing[i] = ordered[n++];
  }
  return <AbsoluteFill><svg xmlns="http://www.w3.org/2000/svg" width={${width}} height={${height}}${attrCode(root, true, undefined, true)}>${definitions}{drawing.map((layer,i)=><React.Fragment key={layer.key || 'effect-' + i}>{layer.draw()}</React.Fragment>)}</svg>${anchors}</AbsoluteFill>;
}`;
  const rasterSources = Array.from(rasterIndexes.keys());
  let code = renderCode(rasterSources);
  for (const quality of [93, 80, 64]) {
    if (Buffer.byteLength(code) <= MAX_CANVAS_CODE_BYTES || !rasterSources.length) break;
    code = renderCode(await compactCanvasRasters(rasterSources, quality));
  }
  if (Buffer.byteLength(code) > MAX_CANVAS_CODE_BYTES) throw new Error('The SVG is too large to edit on this canvas.');
  return { original, design: { code, width, height, props: values, editables } };
}
