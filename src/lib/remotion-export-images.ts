import {createHash} from 'node:crypto';
import sharp from 'sharp';
import type {DesignPayload} from '@/types';
import {analyzeEditableProvenance} from './editor/editable-provenance';
import {readProviderImage} from './provider-image-preflight';

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_IMAGES = 20;

function isHttpImage(source: unknown): source is string {
  if (typeof source !== 'string' || !/^http:\/\//i.test(source) || /[\s\\]/.test(source)) return false;
  try {
    const url = new URL(source);
    return !url.username && !url.password && !url.port && !url.hash
      && /\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname);
  } catch { return false; }
}

/** Follow image bindings across component boundaries, never scan arbitrary text or execute JSX. */
export function collectHttpImageProps(design: DesignPayload): Map<string, string[]> {
  const sources = new Map<string, string[]>();
  const props = design.props || {};
  if (!Object.values(props).some(isHttpImage)) return sources;
  const keys = new Set(design.editables?.filter(e => e?.type === 'image' && typeof e.propKey === 'string').map(e => e.propKey));
  // Older drafts may have no manifest. Use exact top-level origins only, as a
  // synthesized editable key for a nested path can collide with a real prop.
  if (!keys.size) {
    try {
      for (const node of analyzeEditableProvenance(design).nodes) {
        if (node.type !== 'image') continue;
        for (const origin of node.origins) {
          if (origin.sourcePath === 'props.' + origin.bindingKey) keys.add(origin.bindingKey);
        }
      }
    } catch { return sources; }
  }
  for (const key of keys) {
    const source = props[key];
    if (!isHttpImage(source)) continue;
    const bindings = sources.get(source) || [];
    bindings.push(key);
    sources.set(source, bindings);
  }
  return sources;
}

export type StoreExportImage = (key: string, bytes: Buffer, type: string, signal: AbortSignal) => Promise<string>;

/** HTTPS render pages auto-upgrade HTTP images, even with disableWebSecurity.
 * Preserve the exact bytes (including alpha, dimensions and animation) privately. */
export async function stageHttpImages(
  design: DesignPayload, sources: Map<string, string[]>, userId: string, store: StoreExportImage,
): Promise<{design: DesignPayload; prepared: number}> {
  const props = {...design.props};
  const deadline = AbortSignal.timeout(60_000);
  let attempted = 0, prepared = 0, remaining = 2 * MAX_IMAGE_BYTES;
  for (const [source, keys] of sources) {
    if (deadline.aborted || remaining <= 0 || ++attempted > MAX_IMAGES) break;
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(15_000)]);
    try {
      const bytes = await readProviderImage(source, Math.min(remaining, MAX_IMAGE_BYTES), {externalImport: true, signal});
      remaining -= bytes.length;
      const image = sharp(bytes, {limitInputPixels: 64_000_000, failOn: 'warning'});
      const {format} = await image.metadata();
      if (!format || !['png','jpeg','webp','gif'].includes(format)) continue;
      // Decode before signing. Never upload an HTML error, SVG or truncated PNG.
      await image.resize(1, 1, {fit: 'fill'}).raw().toBuffer();
      signal.throwIfAborted();
      const hash = createHash('sha256').update(JSON.stringify([userId, source])).update(bytes).digest('hex');
      const url = await store(`renders/7-days-media-${hash}/image.${format}`, bytes, 'image/' + format, signal);
      if (new URL(url).protocol !== 'https:') continue;
      for (const key of keys) props[key] = url;
      prepared++;
    } catch {
      // Optional layers may be unused, or the origin may support HTTPS after
      // all. Keep the authored binding and let the renderer verify it. Only
      // an actual Img failure is actionable. Never log the URL or remove it.
    }
  }
  return {design: prepared ? {...design, props} : design, prepared};
}

/** Resolve the failing rendered URL before redaction, including private signed copies.
 * Persist only an ordinal, never an arbitrary prop name, source URL or worker text. */
export function imageRenderFailure(error: unknown, design: DesignPayload): Error | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = /Error loading image with src:\s*(\S*?)(?:; |\s|$)/i.exec(message);
  if (!match) return;
  const props = design.props || {};
  const keys = Object.keys(props).sort();
  // Lambda may join multiple errors with "; ". Never match a URL prefix.
  const source = match[1];
  const candidates = keys.filter(key => props[key] === source);
  const images = new Set(design.editables?.filter(e => e?.type === 'image').map(e => e.propKey));
  const bindings = candidates.length > 1 ? candidates.filter(key => images.has(key)) : candidates;
  const index = bindings.length === 1 ? keys.indexOf(bindings[0]) : -1;
  const hint = index >= 0 ? ' [image prop #' + (index + 1) + ']' : '';
  return new Error('Error loading image with src: [URL]' + hint);
}
