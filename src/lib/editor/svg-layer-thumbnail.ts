import { getLoadedRemotionFontFaces } from '@/remotion/font-catalog';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SAMPLE_SIZE = 384;
const THUMBNAIL_SIZE = 128;

function appendReferencedDefinitions(source: SVGSVGElement, thumbnail: SVGSVGElement) {
  const defs = document.createElementNS(SVG_NS, 'defs');
  const included = new Set(Array.from(thumbnail.querySelectorAll('[id]'), node => node.id));
  const scan = (branch: Element) => {
    for (const node of [branch, ...branch.querySelectorAll('*')]) {
      for (const { localName, value } of Array.from(node.attributes)) {
        // Embedded images can have large data URLs. Only inspect fragment references.
        const references = localName === 'href'
          ? (value.startsWith('#') ? [value.slice(1)] : [])
          : Array.from(value.matchAll(/url\(\s*['"]?#([\w:.-]+)['"]?\s*\)/g), match => match[1]);
        for (const id of references) {
          if (included.has(id)) continue;
          included.add(id);
          const definition = source.getElementById(id);
          if (!definition) continue;
          defs.append(definition.cloneNode(true));
          for (const child of definition.querySelectorAll('[id]')) included.add(child.id);
          scan(definition);
        }
      }
    }
  };
  scan(thumbnail);
  if (defs.childElementCount) thumbnail.prepend(defs);
}

function isolateLayer(container: HTMLElement, id: string) {
  const field = CSS.escape(id);
  const editable = container.querySelector(`[data-editable="${field}"]`);
  const artwork = editable?.namespaceURI === SVG_NS ? editable
    : Array.from(container.querySelectorAll(`[data-makaron-svg-link="${field}"]`)).find(node => !node.closest('defs'));
  const source = artwork?.closest('svg');
  if (!source || !artwork) return undefined;

  // Keep ancestor transforms and masks. Only copy the selected branch and
  // definitions it actually uses, so other high-resolution layers stay out.
  const root = source.cloneNode(false) as SVGSVGElement;
  let branch = artwork.cloneNode(true) as SVGElement;
  for (let parent: Element | null = artwork.parentElement; parent && parent !== source; parent = parent.parentElement) {
    const wrapper = parent.cloneNode(false) as SVGElement;
    wrapper.append(branch);
    branch = wrapper;
  }
  root.append(branch);
  for (const element of root.querySelectorAll<SVGElement>('[data-editable], [data-makaron-svg-link], [data-makaron-svg-text-peer]')) {
    element.style.removeProperty('translate');
    element.style.removeProperty('scale');
    if (element.hasAttribute('data-makaron-svg-link')) element.removeAttribute('transform');
  }
  appendReferencedDefinitions(source, root);
  const width = source.width.baseVal.value, height = source.height.baseVal.value;
  if (width <= 0 || height <= 0) return undefined;
  if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const ratio = SAMPLE_SIZE / Math.max(width, height);
  root.setAttribute('width', String(Math.max(1, Math.round(width * ratio))));
  root.setAttribute('height', String(Math.max(1, Math.round(height * ratio))));
  return root;
}

function cropThumbnail(image: HTMLImageElement): string | undefined {
  const sample = document.createElement('canvas');
  const width = image.naturalWidth, height = image.naturalHeight;
  sample.width = width;
  sample.height = height;
  const context = sample.getContext('2d', { willReadFrequently: true });
  if (!context || !width || !height) return undefined;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] <= 8) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
  }
  if (right <= left || bottom <= top) return undefined;
  const croppedWidth = right - left, croppedHeight = bottom - top;
  const ratio = Math.min(1, THUMBNAIL_SIZE / Math.max(croppedWidth, croppedHeight));
  const thumbnail = document.createElement('canvas');
  thumbnail.width = Math.max(1, Math.round(croppedWidth * ratio));
  thumbnail.height = Math.max(1, Math.round(croppedHeight * ratio));
  const output = thumbnail.getContext('2d');
  if (!output) return undefined;
  output.drawImage(sample, left, top, croppedWidth, croppedHeight, 0, 0, thumbnail.width, thumbnail.height);
  return thumbnail.toDataURL('image/png');
}

const embeddedFontCache = new Map<string, Promise<string>>();

function embeddedFontSource(url: string) {
  const existing = embeddedFontCache.get(url);
  if (existing) return existing;
  const pending = (async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Thumbnail font request failed: ${response.status}`);
    const bytes = await response.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(bytes);
    });
  })();
  embeddedFontCache.set(url, pending);
  const oldest = embeddedFontCache.keys().next().value;
  if (embeddedFontCache.size > 32 && oldest) embeddedFontCache.delete(oldest);
  void pending.catch(() => { if (embeddedFontCache.get(url) === pending) embeddedFontCache.delete(url); });
  return pending;
}

async function embedThumbnailFonts(root: SVGSVGElement) {
  const textNodes = Array.from(root.querySelectorAll('text, tspan, textPath'));
  if (!textNodes.length) return;
  const allFamilies = new Set<string>();
  for (const node of [root, ...root.querySelectorAll('*')]) {
    const family = (node as SVGElement).style?.fontFamily || node.getAttribute('font-family');
    for (const name of family?.split(',') ?? []) allFamilies.add(name.trim().replace(/^['"]|['"]$/g, ''));
  }
  const matching = getLoadedRemotionFontFaces(root.ownerDocument, [...allFamilies], textNodes.map(node => node.textContent).join(''));
  if (!matching.length) return;
  // Standalone SVG images cannot inherit the editor document's FontFaceSet.
  const rules = await Promise.all(matching.map(async face =>
    `@font-face{font-family:${JSON.stringify(face.internalFamily)};font-weight:${face.weight};font-style:${face.style};`
    + `unicode-range:${face.unicodeRange};src:url(${JSON.stringify(await embeddedFontSource(face.url))}) format("woff2")}`));
  const style = root.ownerDocument.createElementNS(SVG_NS, 'style');
  style.textContent = rules.join('');
  root.prepend(style);
}

/** A small preview of one live SVG layer. The editable design stays in the canvas. */
export async function createSvgLayerThumbnail(container: HTMLElement, id: string): Promise<string | undefined> {
  const root = isolateLayer(container, id);
  if (!root) return undefined;
  await embedThumbnailFonts(root);
  const source = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    return cropThumbnail(image);
  } finally {
    URL.revokeObjectURL(source);
  }
}
