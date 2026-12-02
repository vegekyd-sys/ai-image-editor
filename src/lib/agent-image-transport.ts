import sharp from 'sharp';
import type { NativeVisionImageInput } from './agent-image-analysis';

import { convertIcoToPng, isIcoImage, isIcoMime, MAX_ICO_BYTES, normalizeInlineIcon } from './ico-image';
import { readProviderImage } from './provider-image-preflight';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_BATCH_BYTES = 16 * 1024 * 1024;
const MAX_IMAGES = 8;

/** Only owned storage gets the general-purpose CDN prefetch. */
function isOwnedImage(source: string): boolean {
  try {
    const url = new URL(source);
    const configured = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const origins = new Set(['https://cdn.makaron.app', 'https://www.makaron.app', 'https://makaron.app', 'https://sdyrtztrjgmmpnirswxt.supabase.co']);
    if (configured) origins.add(new URL(configured).origin);
    return url.protocol === 'https:' && !url.username && !url.password
      && origins.has(url.origin) && url.pathname.startsWith('/storage/v1/object/');
  } catch { return false; }
}

/**
 * Inline owned and previously imported originals for DeepSeek. Normalize legacy ICO snapshots in memory,
 * scoped to this turn, without reimporting or updating the user's timeline.
 */
export async function prepareAgentImageTransport(
  images: NativeVisionImageInput[],
  abortSignal?: AbortSignal,
  inlineOriginals = true,
): Promise<NativeVisionImageInput[]> {
  const pending = new Map<string, Promise<string>>();
  let batchBytes = 0;
  return Promise.all(images.map(async (image) => {
    if (image.transportPrepared) return image;
    const inlineIcon = /^data:image\/[\w.+-]+;base64,AAABA/.test(image.source);
    const owned = isOwnedImage(image.source);
    let icoUrl = false;
    if (!inlineIcon) {
      try { icoUrl = /\.ico$/i.test(new URL(image.source).pathname); } catch { /* not a URL */ }
    }
    const imported = inlineOriginals && image.importedExternalOriginal === true;
    if (!inlineIcon && !icoUrl && !(inlineOriginals && owned) && !imported) return image;
    let prepared = pending.get(image.source);
    if (!prepared && pending.size < MAX_IMAGES) {
      prepared = (async () => {
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
          if (inlineIcon || (icoUrl && !owned)) {
            if (batchBytes + MAX_ICO_BYTES > MAX_BATCH_BYTES) return image.source;
            batchBytes += MAX_ICO_BYTES;
            if (inlineIcon) return await normalizeInlineIcon(image.source);
            // Use the DNS-checked, redirect-free reader for caller-selected hosts.
            const icon = await readProviderImage(image.source, MAX_ICO_BYTES, { signal: abortSignal });
            const png = await convertIcoToPng(icon);
            return `data:image/png;base64,${png.toString('base64')}`;
          }
          const timeout = AbortSignal.timeout(2_000);
          const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
          if (imported && !owned) {
            const limit = Math.min(MAX_IMAGE_BYTES, MAX_BATCH_BYTES - batchBytes);
            if (limit <= 0) return image.source;
            // Reuse the bounded reader that validates DNS on the socket and refuses redirects.
            const bytes = await readProviderImage(image.source, limit, { signal });
            if (batchBytes + bytes.length > MAX_BATCH_BYTES) return image.source;
            batchBytes += bytes.length;
            if (isIcoImage(bytes)) {
              const png = await convertIcoToPng(bytes);
              return `data:image/png;base64,${png.toString('base64')}`;
            }
            const { format } = await sharp(bytes, { limitInputPixels: 64_000_000 }).metadata();
            if (format === 'jpeg' || format === 'png' || format === 'webp' || format === 'gif') {
              return `data:image/${format};base64,${bytes.toString('base64')}`;
            }
            return image.source;
          }
          const response = await fetch(image.source, {
            signal,
            redirect: 'error',
          });
          const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
          const compatibleMime = mime && /^image\/(jpeg|png|webp|gif)$/.test(mime);
          if (!response.ok || (!compatibleMime && !isIcoMime(mime) && !icoUrl && mime !== 'application/octet-stream')
            || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES || !response.body) {
            await response.body?.cancel();
            return image.source;
          }
          reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_IMAGE_BYTES || batchBytes + value.byteLength > MAX_BATCH_BYTES) return image.source;
            batchBytes += value.byteLength;
            chunks.push(value);
          }
          if (!size) return image.source;
          const bytes = Buffer.concat(chunks);
          if (isIcoImage(bytes)) {
            const png = await convertIcoToPng(bytes);
            return `data:image/png;base64,${png.toString('base64')}`;
          }
          return compatibleMime ? `data:${mime};base64,${bytes.toString('base64')}` : image.source;
        } catch {
          return image.source;
        } finally {
          await reader?.cancel().catch(() => {});
        }
      })();
      pending.set(image.source, prepared);
    }
    const source = await prepared;
    return prepared ? { ...image, source: source || image.source, transportPrepared: true as const } : image;
  }));
}
