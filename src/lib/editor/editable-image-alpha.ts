import { closestEditableRuntimeElement, readEditableRuntimeId } from './scene-registry';

type Affine = { a: number; b: number; c: number; d: number; e: number; f: number };
type Edges = { left: number; top: number; right: number; bottom: number };
type Alpha = { width: number; height: number; data: Uint8Array; edges?: Edges };
type AlphaEntry = { alpha?: Alpha; loading?: Promise<void>; failed?: boolean };
export type EditablePaintedBox = { padding: Edges; rect: Edges & { width: number; height: number } };
const cache = new Map<string, AlphaEntry>();
const svgRasterProbes = new WeakMap<SVGImageElement, HTMLImageElement>();
const MAX_CACHE = 48;
const multiply = (p: Affine, q: Affine): Affine => ({ a: p.a * q.a + p.c * q.b, b: p.b * q.a + p.d * q.b,
  c: p.a * q.c + p.c * q.d, d: p.b * q.c + p.d * q.d, e: 0, f: 0 });

export function editableMediaImage(element: HTMLElement): HTMLImageElement | null {
  const id = readEditableRuntimeId(element);
  const images = element.matches('img') ? [element] : Array.from(element.querySelectorAll('img'));
  return images.find(image => { const node = closestEditableRuntimeElement(image); return node && readEditableRuntimeId(node) === id; }) as HTMLImageElement | undefined || null;
}

function decodeAlpha(image: HTMLImageElement): Alpha {
  const ratio = Math.min(1, 768 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Pixel sampling unavailable');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { width, height } = canvas;
  try {
    const rgba = context.getImageData(0, 0, width, height).data;
    const data = new Uint8Array(Math.ceil(width * height / 8));
    let left = width, top = height, right = 0, bottom = 0;
    for (let pixel = 0; pixel < width * height; pixel++) {
      if (!(rgba[pixel * 4 + 3] > 8)) continue;
      data[pixel >> 3] |= 1 << (pixel & 7);
      const x = pixel % width, y = Math.floor(pixel / width);
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
    return { width, height, data, edges: right > left ? { left, top, right, bottom } : undefined };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function warmEditableAlpha(image: HTMLImageElement): void {
  const src = image.currentSrc || image.src;
  if (!src || cache.has(src)) return;
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
  const entry: AlphaEntry = {};
  cache.set(src, entry);
  entry.loading = (async () => {
    // Safari can report complete/naturalWidth before drawImage has decoded pixels.
    // Caching that early read permanently turns a visible layer into an empty mask.
    try {
      await image.decode();
      entry.alpha = decodeAlpha(image);
      return;
    } catch { /* Retry with an anonymous CORS image, never credentials. */ }
    await new Promise<void>(resolve => {
      const readable = new Image(); readable.crossOrigin = 'anonymous';
      readable.onload = async () => {
        try { await readable.decode(); entry.alpha = decodeAlpha(readable); }
        catch { entry.failed = true; }
        resolve();
      };
      readable.onerror = () => { entry.failed = true; resolve(); };
      readable.src = src;
    });
  })();
}

/** Affine viewport transform, including CSS rotate/scale and scaled Player ancestors. */
export function editableViewportMatrix(element: HTMLElement): { matrix: Affine; width: number; height: number } | null {
  let linear: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node), transform = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
    if (!transform.is2D) return null;
    if (/^[xy]\s/.test(style.rotate)) return null;
    const parts = style.scale === 'none' ? [1, 1] : style.scale.split(/\s+/).map(v => v.endsWith('%') ? parseFloat(v) / 100 : Number(v));
    const angle = style.rotate === 'none' ? 0 : parseFloat(style.rotate.split(/\s+/).at(-1) || '0');
    const radians = angle * (style.rotate.endsWith('rad') ? 1 : style.rotate.endsWith('turn') ? Math.PI * 2 : Math.PI / 180);
    const cos = Math.cos(radians), sin = Math.sin(radians), sx = parts[0] ?? 1, sy = parts[1] ?? sx;
    const independent = { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy, e: 0, f: 0 };
    linear = multiply(multiply(independent, transform), linear);
  }
  const rect = element.getBoundingClientRect(), width = element.offsetWidth, height = element.offsetHeight;
  if (!width || !height) return null;
  const xs = [0, linear.a * width, linear.c * height, linear.a * width + linear.c * height];
  const ys = [0, linear.b * width, linear.d * height, linear.b * width + linear.d * height];
  return { matrix: { ...linear, e: rect.left - Math.min(...xs), f: rect.top - Math.min(...ys) }, width, height };
}

export function imagePaintRect(box: { width: number; height: number }, natural: { width: number; height: number }, fit: string, position = '50% 50%') {
  let width = box.width, height = box.height;
  if (fit !== 'fill') {
    let scale = fit === 'cover' ? Math.max(box.width / natural.width, box.height / natural.height) : Math.min(box.width / natural.width, box.height / natural.height);
    if (fit === 'none') scale = 1;
    if (fit === 'scale-down') scale = Math.min(1, scale);
    width = natural.width * scale; height = natural.height * scale;
  }
  const parts = position.split(/\s+/), offset = (value: string, space: number) => {
    if (value === 'center') return space / 2;
    if (value === 'left' || value === 'top') return 0;
    if (value === 'right' || value === 'bottom') return space;
    return value.endsWith('%') ? space * parseFloat(value) / 100 : parseFloat(value) || 0;
  };
  return { left: offset(parts[0] || '50%', box.width - width), top: offset(parts[1] || '50%', box.height - height), width, height };
}

export function sampleEditableImage(image: HTMLImageElement, x: number, y: number): boolean | null {
  warmEditableAlpha(image);
  const alpha = cache.get(image.currentSrc || image.src)?.alpha;
  const geometry = editableViewportMatrix(image);
  if (!alpha || !geometry) return null;
  const { matrix: m, width, height } = geometry, det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < .000001) return null;
  const dx = x - m.e, dy = y - m.f, lx = (m.d * dx - m.c * dy) / det, ly = (-m.b * dx + m.a * dy) / det;
  if (lx < 0 || ly < 0 || lx >= width || ly >= height) return false;
  const style = getComputedStyle(image), paint = imagePaintRect({ width, height }, { width: image.naturalWidth, height: image.naturalHeight }, style.objectFit, style.objectPosition);
  const u = (lx - paint.left) / paint.width, v = (ly - paint.top) / paint.height;
  if (u < 0 || v < 0 || u >= 1 || v >= 1) return false;
  const px = Math.min(alpha.width - 1, Math.floor(u * alpha.width)), py = Math.min(alpha.height - 1, Math.floor(v * alpha.height));
  const pixel = py * alpha.width + px;
  return (alpha.data[pixel >> 3] & (1 << (pixel & 7))) !== 0;
}

function svgRasterReference(use: Element) {
  if (use.localName !== 'use') return null;
  const href = use.getAttribute('href');
  const artwork = href?.startsWith('#') ? use.ownerDocument.getElementById(href.slice(1)) : null;
  if (artwork?.localName === 'image') return artwork as unknown as SVGImageElement;
  if (artwork?.localName !== 'g' || artwork.childElementCount !== 1) return null;
  const image = artwork.firstElementChild;
  return image?.localName === 'image' ? image as SVGImageElement : null;
}

function svgRasterProbe(image: SVGImageElement) {
  const href = image.getAttribute('href');
  if (!href?.startsWith('data:image/')) return null;
  let probe = svgRasterProbes.get(image);
  if (!probe) {
    probe = new Image();
    probe.src = href;
    svgRasterProbes.set(image, probe);
  }
  warmEditableAlpha(probe);
  return probe;
}

function svgRaster(element: Element) {
  return element.localName === 'image' ? element as SVGImageElement : svgRasterReference(element);
}

export function warmEditableSvgRasters(element: HTMLElement) {
  if (element.namespaceURI !== 'http://www.w3.org/2000/svg') return;
  for (const paint of [element, ...element.querySelectorAll('image, use')]) {
    const image = svgRaster(paint);
    if (image) svgRasterProbe(image);
  }
}

function svgRasterMatrix(element: SVGGraphicsElement, image: SVGImageElement) {
  let matrix = element.getScreenCTM?.();
  if (!matrix || element === image) return matrix;
  const use = element as SVGUseElement;
  matrix = matrix.translate(use.x.baseVal.value, use.y.baseVal.value);
  // The referenced element paints in the use element's coordinate system.
  const subject = use.getAttribute('href') === `#${image.id}` ? null : image.parentElement as unknown as SVGGElement;
  for (const node of [subject, image]) {
    const transforms = node?.transform.baseVal;
    for (let i = 0; transforms && i < transforms.numberOfItems; i++) matrix = matrix.multiply(transforms.getItem(i).matrix);
  }
  return matrix;
}

function svgRasterPaint(image: SVGImageElement, probe: HTMLImageElement) {
  const box = { width: image.width.baseVal.value, height: image.height.baseVal.value };
  const aspect = image.preserveAspectRatio.baseVal;
  const align = aspect.align >= 2 ? aspect.align - 2 : 4;
  const fit = aspect.align === 1 ? 'fill' : aspect.meetOrSlice === 2 ? 'cover' : 'contain';
  const position = `${(align % 3) * 50}% ${Math.floor(align / 3) * 50}%`;
  const paint = imagePaintRect(box, { width: probe.naturalWidth, height: probe.naturalHeight }, fit, position);
  return { ...paint, left: paint.left + image.x.baseVal.value, top: paint.top + image.y.baseVal.value };
}

function sampleSvgRaster(element: SVGGraphicsElement, image: SVGImageElement, x: number, y: number): boolean | null {
  const probe = svgRasterProbe(image);
  const alpha = probe && cache.get(probe.src)?.alpha;
  const matrix = svgRasterMatrix(element, image);
  if (!probe || !alpha || !matrix) return null;
  const local = new DOMPoint(x, y).matrixTransform(matrix.inverse());
  const paint = svgRasterPaint(image, probe);
  const u = (local.x - paint.left) / paint.width, v = (local.y - paint.top) / paint.height;
  if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || v < 0 || u >= 1 || v >= 1) return false;
  const index = Math.floor(v * alpha.height) * alpha.width + Math.floor(u * alpha.width);
  return (alpha.data[index >> 3] & (1 << (index & 7))) !== 0;
}

function mapEdges(bounds: Edges, matrix: Affine): Edges {
  const corners = [[bounds.left, bounds.top], [bounds.right, bounds.top],
    [bounds.left, bounds.bottom], [bounds.right, bounds.bottom]];
  const xs = corners.map(([x, y]) => matrix.a * x + matrix.c * y + matrix.e);
  const ys = corners.map(([x, y]) => matrix.b * x + matrix.d * y + matrix.f);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

function alphaEdges(alpha: Alpha, paint: { left: number; top: number; width: number; height: number }): Edges | undefined {
  if (!alpha.edges) return undefined;
  const { edges, width, height } = alpha;
  return { left: paint.left + edges.left / width * paint.width, top: paint.top + edges.top / height * paint.height,
    right: paint.left + edges.right / width * paint.width, bottom: paint.top + edges.bottom / height * paint.height };
}

function readAlpha(entry: AlphaEntry | undefined, onPending: (decoding: Promise<void>) => void) {
  if (entry?.loading && !entry.alpha && !entry.failed) onPending(entry.loading);
  return entry?.alpha;
}

function svgSelectionEdges(element: SVGGraphicsElement, screen: DOMMatrix, onPending: (decoding: Promise<void>) => void) {
  if (element.localName !== 'image' && !element.querySelector('image,use')) return undefined;
  let hasRaster = false;
  let bounds: Edges | undefined;
  const toLocal = screen.inverse();
  const leaves = [element, ...element.querySelectorAll('image,use,path,rect,circle,ellipse,polygon,polyline,line,text')];
  for (const item of leaves) {
    const leaf = item as SVGGraphicsElement;
    if (leaf.closest('defs') || ['g', 'svg'].includes(leaf.localName)) continue;
    if (getComputedStyle(leaf).pointerEvents === 'none') continue;
    const raster = svgRaster(leaf);
    let edges: Edges | undefined;
    let matrix: DOMMatrix | null;
    if (raster) {
      hasRaster = true;
      const probe = svgRasterProbe(raster);
      const alpha = readAlpha(probe ? cache.get(probe.src) : undefined, onPending);
      if (!probe || !alpha) return undefined;
      edges = alphaEdges(alpha, svgRasterPaint(raster, probe));
      matrix = svgRasterMatrix(leaf, raster);
    } else {
      const box = leaf.getBBox?.();
      if (!box) return undefined;
      edges = { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };
      matrix = leaf.getScreenCTM?.();
    }
    if (!matrix) return undefined;
    if (!edges) continue;
    const local = mapEdges(edges, toLocal.multiply(matrix));
    bounds = bounds ? { left: Math.min(bounds.left, local.left), top: Math.min(bounds.top, local.top),
      right: Math.max(bounds.right, local.right), bottom: Math.max(bounds.bottom, local.bottom) } : local;
  }
  return hasRaster ? bounds : undefined;
}

/** Trim only the interaction geometry, preserving authored pixels, effects and transforms. */
export function editablePaintedBox(element: HTMLElement, onPending: (decoding: Promise<void>) => void): EditablePaintedBox | undefined {
  let layout: Edges, painted: Edges | undefined, matrix: Affine;
  if (element.namespaceURI === 'http://www.w3.org/2000/svg') {
    const svg = element as unknown as SVGGraphicsElement;
    const screen = svg.getScreenCTM?.(), box = svg.getBBox?.();
    if (!screen || !box) return undefined;
    layout = { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };
    painted = svgSelectionEdges(svg, screen, onPending);
    matrix = screen;
  } else {
    const image = editableMediaImage(element);
    // A wrapper can contribute its own paint or layout.
    if (!image || image !== element) return undefined;
    warmEditableAlpha(image);
    const alpha = readAlpha(cache.get(image.currentSrc || image.src), onPending);
    const geometry = editableViewportMatrix(image);
    if (!alpha || !geometry) return undefined;
    const { width, height } = geometry;
    const style = getComputedStyle(image);
    layout = { left: 0, top: 0, right: width, bottom: height };
    painted = alphaEdges(alpha, imagePaintRect({ width, height },
      { width: image.naturalWidth, height: image.naturalHeight }, style.objectFit, style.objectPosition));
    matrix = geometry.matrix;
  }
  if (!painted || !Object.values(painted).every(Number.isFinite)) return undefined;
  const inner = { left: Math.max(layout.left, painted.left), top: Math.max(layout.top, painted.top),
    right: Math.min(layout.right, painted.right), bottom: Math.min(layout.bottom, painted.bottom) };
  if (inner.right <= inner.left || inner.bottom <= inner.top) return undefined;
  const sx = Math.hypot(matrix.a, matrix.b), sy = Math.hypot(matrix.c, matrix.d);
  const padding = { left: (layout.left - inner.left) * sx, top: (layout.top - inner.top) * sy,
    right: (inner.right - layout.right) * sx, bottom: (inner.bottom - layout.bottom) * sy };
  if (Math.min(...Object.values(padding)) >= -1) return undefined;
  const rect = mapEdges(inner, matrix);
  return { padding, rect: { ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top } };
}

/** An explicitly selected layer can move through occluding layers, but its own
 * transparent padding must still pass taps/drags through to visible content. */
export function isPaintedEditableHit(element: HTMLElement, x: number, y: number): boolean {
  const r = element.getBoundingClientRect();
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
  const image = editableMediaImage(element);
  if (!image) {
    if (element.namespaceURI !== 'http://www.w3.org/2000/svg') return true;
    const painted = editablePaintedBox(element, () => {});
    const id = readEditableRuntimeId(element);
    return !painted || !id || pickPaintedEditable([{ id, domEl: element, painted }], x, y) === id;
  }
  if (!image.complete || !image.naturalWidth) return false;
  const painted = sampleEditableImage(image, x, y);
  const state = cache.get(image.currentSrc || image.src);
  return painted === true || (painted === null && (Boolean(state?.alpha) || !state?.loading || state.failed === true));
}

/** Wait for masks at the touched point to decode, including CORS recovery. */
export function pendingEditableAlphaAtPoint(rects: Array<{ domEl: HTMLElement }>, x: number, y: number): Promise<void> | null {
  const pending: Promise<void>[] = [];
  for (const { domEl } of rects) {
    const r = domEl.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const image = editableMediaImage(domEl);
    if (!image) continue;
    warmEditableAlpha(image);
    const state = cache.get(image.currentSrc || image.src);
    if (state?.loading && !state.alpha && !state.failed) pending.push(state.loading);
  }
  return pending.length ? Promise.all(pending).then(() => {}) : null;
}

export function pickPaintedEditable(rects: Array<{ id: string; domEl: HTMLElement; painted?: EditablePaintedBox }>, x: number, y: number, options?: { requireDecodedAlpha?: boolean }): string | null {
  const hits = rects.filter(({ domEl, painted }) => { const r = painted?.rect ?? domEl.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
  const paintOrder = new Map<string, number>();
  const transparentSvgLayers = new Set<string>();
  const stack = document.elementsFromPoint(x, y);
  const svgText = stack.find(element => element.closest('text')?.closest('[data-editable]')?.closest('svg'));
  stack.forEach((element, index) => {
    const node = closestEditableRuntimeElement(element);
    const id = (node && readEditableRuntimeId(node))
      || element.closest('[data-makaron-svg-link]')?.getAttribute('data-makaron-svg-link');
    if (!id || paintOrder.has(id)) return;
    const raster = svgRaster(element);
    if (raster) {
      const painted = sampleSvgRaster(element as SVGGraphicsElement, raster, x, y);
      if (painted === false || (painted === null && svgText && node?.hasAttribute('data-editable-canvas-cover'))) {
        transparentSvgLayers.add(id);
        return;
      }
    }
    paintOrder.set(id, index);
  });
  hits.sort((a, b) => (paintOrder.get(a.id) ?? 10000 - rects.indexOf(a)) - (paintOrder.get(b.id) ?? 10000 - rects.indexOf(b)));
  for (const hit of hits) {
    if (!paintOrder.has(hit.id) && (transparentSvgLayers.has(hit.id)
      || (hit.painted && hit.domEl.namespaceURI === 'http://www.w3.org/2000/svg'))) continue;
    const image = editableMediaImage(hit.domEl);
    // Keep un-readable external images selectable rather than inventing alpha.
    if (!image) return hit.id;
    const painted = sampleEditableImage(image, x, y);
    // A hover hint must never advertise unknown transparent padding. Nor may
    // it shine through a front layer whose mask has not finished decoding.
    if (painted === null && options?.requireDecodedAlpha) return null;
    if (painted !== false) return hit.id;
  }
  return null;
}
