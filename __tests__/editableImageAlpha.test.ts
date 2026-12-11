import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editablePaintedBox, isPaintedEditableHit, pendingEditableAlphaAtPoint, pickPaintedEditable, warmEditableSvgRasters } from '@/lib/editor/editable-image-alpha';

let sourceId = 0;
const pixels = new WeakMap<HTMLImageElement, number[]>();
const unreadable = new WeakSet<HTMLImageElement>();

function image(id: string, alpha: number[]) {
  const node = document.createElement('img');
  node.dataset.editable = id;
  node.src = `https://example.test/alpha-${sourceId++}.png`;
  Object.defineProperties(node, {
    naturalWidth: { value: 2 }, naturalHeight: { value: 1 }, complete: { value: true },
    offsetWidth: { value: 100 }, offsetHeight: { value: 50 },
    decode: { configurable: true, value: vi.fn().mockResolvedValue(undefined) },
  });
  node.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50, toJSON() {} });
  pixels.set(node, alpha);
  document.body.append(node);
  return node;
}

beforeEach(() => {
  vi.stubGlobal('DOMMatrix', class { a = 1; b = 0; c = 0; d = 1; is2D = true; });
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transform: 'none', scale: 'none', rotate: 'none', objectFit: 'fill', objectPosition: '50% 50%' } as CSSStyleDeclaration);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () {
    let drawn: HTMLImageElement;
    return {
      drawImage(node: HTMLImageElement) { drawn = node; },
      getImageData() {
        if (unreadable.has(drawn)) throw new Error('Tainted canvas');
        return { data: new Uint8ClampedArray((pixels.get(drawn) ?? []).flatMap(a => [0, 0, 0, a])) };
      },
    } as unknown as CanvasRenderingContext2D;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext);
});

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('painted editable hit testing', () => {
  it('passes through clear front pixels and preserves painted stacking order', async () => {
    const front = image('brother', [0, 255]), back = image('baby', [255, 255]);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [front, back] });
    const rects = [{ id: 'brother', domEl: front }, { id: 'baby', domEl: back }];
    await pendingEditableAlphaAtPoint(rects, 25, 25);
    expect(pickPaintedEditable(rects, 25, 25)).toBe('baby');
    expect(pickPaintedEditable(rects, 75, 25)).toBe('brother');
  });

  it('places handles around the visible pixels of an existing padded layer', async () => {
    const node = image('padded', [0, 255]);
    const pending: Promise<void>[] = [];
    expect(editablePaintedBox(node, promise => pending.push(promise))).toBeUndefined();
    await Promise.all(pending);
    const geometry = editablePaintedBox(node, () => {});
    expect(geometry?.rect).toEqual({ left: 50, right: 100, top: 0, bottom: 50, width: 50, height: 50 });
    expect(geometry?.padding).toEqual({ left: -50, right: 0, top: 0, bottom: 0 });
  });

  it('uses the visible SVG subject to pick its handle ahead of the background', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.innerHTML = '<g data-makaron-svg-link="mug"><image/><text data-editable="label">Coffee</text></g><rect data-editable="table"/>';
    const handle = document.createElement('div');
    const subject = svg.querySelector('image')!;
    const label = svg.querySelector('text')! as unknown as HTMLElement;
    const table = svg.querySelector('rect')! as unknown as HTMLElement;
    const bounds = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50, toJSON() {} };
    for (const node of [handle, label, table]) node.getBoundingClientRect = () => bounds;
    const rects = [{ id: 'table', domEl: table }, { id: 'mug', domEl: handle }, { id: 'label', domEl: label }];
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [subject, table] });
    expect(pickPaintedEditable(rects, 25, 25)).toBe('mug');
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [label, subject, table] });
    expect(pickPaintedEditable(rects, 25, 25)).toBe('label');
  });

  it('picks an SVG text glyph through the bounds of a full-canvas raster reference', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.innerHTML = '<defs><g id="art"><image/></g></defs><g data-editable="text"><text>Lobby</text></g><g data-editable="art" data-editable-canvas-cover><use href="#art"/></g>';
    document.body.append(svg);
    const [label, art] = svg.querySelectorAll<HTMLElement>('[data-editable]');
    const reference = art.querySelector('use')!;
    const glyph = label.querySelector('text')!;
    const bounds = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50, toJSON() {} };
    for (const node of [label, art]) node.getBoundingClientRect = () => bounds;
    const rects = [{ id: 'text', domEl: label }, { id: 'art', domEl: art }];
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [reference, glyph] });
    expect(pickPaintedEditable(rects, 25, 25)).toBe('text');
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [reference] });
    expect(pickPaintedEditable(rects, 25, 25)).toBe('art');
  });

  it('picks visible rear artwork through clear SVG use pixels', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.innerHTML = '<defs><image id="front-source" href="data:image/png;base64,AAAB"/></defs><rect data-editable="rear"/><g data-editable="front"><use href="#front-source"/></g>';
    document.body.append(svg);
    const [rear, front] = svg.querySelectorAll<HTMLElement>('[data-editable]');
    const source = svg.querySelector('image')!;
    const reference = svg.querySelector('use')!;
    const length = (value: number) => ({ baseVal: { value } });
    Object.defineProperties(source, {
      x: { value: length(0) }, y: { value: length(0) },
      width: { value: length(100) }, height: { value: length(50) },
      transform: { value: { baseVal: { numberOfItems: 0 } } },
      preserveAspectRatio: { value: { baseVal: { align: 1 } } },
    });
    const transform = {
      a: 1, b: 0, c: 0, d: 1, e: 0, f: 0,
      translate: () => transform, inverse: () => transform, multiply: () => transform,
    };
    Object.defineProperties(front, {
      getBBox: { value: () => ({ x: 0, y: 0, width: 100, height: 50 }) },
      getScreenCTM: { value: () => transform },
    });
    Object.defineProperties(reference, {
      x: { value: length(0) }, y: { value: length(0) },
      getScreenCTM: { value: () => transform },
    });
    vi.stubGlobal('DOMPoint', class { constructor(private x: number, private y: number) {} matrixTransform() { return { x: this.x, y: this.y }; } });
    vi.stubGlobal('Image', function () { return image('probe', [0, 255]); });
    const bounds = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50, toJSON() {} };
    for (const node of [rear, front]) node.getBoundingClientRect = () => bounds;
    const rects = [{ id: 'rear', domEl: rear }, { id: 'front', domEl: front }];
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [reference, rear] });
    warmEditableSvgRasters(front);
    await Promise.resolve();
    expect(pickPaintedEditable(rects, 25, 25)).toBe('rear');
    expect(pickPaintedEditable(rects, 75, 25)).toBe('front');
    expect(editablePaintedBox(front, () => {})?.padding).toEqual({ left: -50, right: 0, top: 0, bottom: 0 });
    expect(isPaintedEditableHit(front, 25, 25)).toBe(false);
    expect(isPaintedEditableHit(front, 75, 25)).toBe(true);
  });

  it('does not restore a rectangular hit when every layer is transparent', async () => {
    const node = image('clear', [0, 0]);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [node] });
    await pendingEditableAlphaAtPoint([{ domEl: node }], 25, 25);
    expect(pickPaintedEditable([{ id: 'clear', domEl: node }], 25, 25)).toBeNull();
  });

  it('allows an explicitly selected rear layer to move under an occluder', async () => {
    const front = image('girl', [255, 255]), back = image('rocket', [255, 0]);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [front, back] });
    await pendingEditableAlphaAtPoint([{ domEl: front }, { domEl: back }], 25, 25);
    expect(pickPaintedEditable([{ id: 'girl', domEl: front }, { id: 'rocket', domEl: back }], 25, 25)).toBe('girl');
    expect(isPaintedEditableHit(back, 25, 25)).toBe(true);
    expect(isPaintedEditableHit(back, 75, 25)).toBe(false);
  });

  it('never advertises unknown alpha on hover, then passes through decoded clear pixels', async () => {
    const front = image('front', [0, 255]), back = image('rear', [255, 255]);
    let decoded!: () => void;
    Object.defineProperty(front, 'decode', { value: () => new Promise<void>(resolve => { decoded = resolve; }) });
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [front, back] });
    const rects = [{ id: 'front', domEl: front }, { id: 'rear', domEl: back }];
    expect(pickPaintedEditable(rects, 25, 25, { requireDecodedAlpha: true })).toBeNull();
    const pending = pendingEditableAlphaAtPoint(rects, 25, 25);
    decoded(); await pending;
    expect(pickPaintedEditable(rects, 25, 25, { requireDecodedAlpha: true })).toBe('rear');
    expect(pickPaintedEditable(rects, 75, 25, { requireDecodedAlpha: true })).toBe('front');
  });

  it('waits for image decoding before caching pixels on Safari', async () => {
    const node = image('rocket', [0, 0]);
    let finishDecode!: () => void;
    Object.defineProperty(node, 'decode', { value: () => new Promise<void>(resolve => { finishDecode = () => { pixels.set(node, [255, 255]); resolve(); }; }) });
    const pending = pendingEditableAlphaAtPoint([{ domEl: node }], 25, 25);
    expect(pending).not.toBeNull();
    expect(isPaintedEditableHit(node, 25, 25)).toBe(false);
    finishDecode();
    await pending;
    expect(isPaintedEditableHit(node, 25, 25)).toBe(true);
  });

  it('preserves the rectangular fallback for unsupported 3D transforms after decoding', async () => {
    const node = image('perspective', [255, 255]);
    await pendingEditableAlphaAtPoint([{ domEl: node }], 25, 25);
    vi.stubGlobal('DOMMatrix', class { is2D = false; });
    expect(isPaintedEditableHit(node, 25, 25)).toBe(true);
  });

  it('waits for a recoverable CORS mask before resolving a touch hit', async () => {
    const front = image('brother', [0, 255]), back = image('baby', [255, 255]);
    unreadable.add(front);
    let recovered: HTMLImageElement;
    vi.stubGlobal('Image', function () { recovered = image('cors-copy', [0, 255]); return recovered; });
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [front, back] });
    const rects = [{ id: 'brother', domEl: front }, { id: 'baby', domEl: back }];
    const pending = pendingEditableAlphaAtPoint(rects, 25, 25);
    expect(pending).not.toBeNull();
    expect(isPaintedEditableHit(front, 25, 25)).toBe(false);
    await Promise.resolve();
    recovered!.onload!(new Event('load'));
    await pending;
    expect(pickPaintedEditable(rects, 25, 25)).toBe('baby');
  });
});
