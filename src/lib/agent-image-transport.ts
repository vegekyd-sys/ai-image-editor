import sharp from 'sharp';
import type { NativeVisionImageInput } from './agent-image-analysis';

import { convertIcoToPng, isIcoImage, isIcoMime, MAX_ICO_BYTES, normalizeInlineIcon } from './ico-image';
import { readProviderImage } from './provider-image-preflight';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_BATCH_BYTES = 16 * 1024 * 1024;
const MAX_IMAGES = 8;
// Only one owned still per batch may exceed the original inline limit.
const MAX_RESIZE_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_RESIZE_OUTPUT_BYTES = 2 * 1024 * 1024;

function isStillRaster(prefix: Buffer): boolean {
  return (prefix.readUInt32BE(0) === 0x89504e47 && prefix.readUInt32BE(4) === 0x0d0a1a0a)
    || prefix.readUIntBE(0, 3) === 0xffd8ff
    || (prefix.toString('latin1', 0, 4) === 'RIFF' && prefix.toString('latin1', 8, 12) === 'WEBP');
}

async function resizeForVision(bytes: Buffer): Promise<Buffer | undefined> {
  const input = sharp(bytes, { limitInputPixels: 20_000_000 });
  const metadata = await input.metadata();
  if (!['png', 'jpeg', 'webp'].includes(metadata.format)
    || (metadata.pages ?? 1) !== 1 || Math.max(metadata.width, metadata.height) > 8192) return;
  const jpeg = await input.rotate().resize(1536, 1536, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' }).jpeg({ quality: 85 }).timeout({ seconds: 2 }).toBuffer();
  return jpeg.length <= MAX_RESIZE_OUTPUT_BYTES ? jpeg : undefined;
}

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
 * Inline originals for DeepSeek, using a bounded vision copy for a large owned still.
 * Normalize legacy ICO snapshots in memory without updating the user's timeline.
 */
export async function prepareAgentImageTransport(
  images: NativeVisionImageInput[],
  abortSignal?: AbortSignal,
  inlineOriginals = true,
): Promise<NativeVisionImageInput[]> {
  const pending = new Map<string, Promise<string>>();
  let batchBytes = 0;
  let resizeClaimed = false;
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
        let timer: ReturnType<typeof setTimeout> | undefined;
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
          if (imported && !owned) {
            const timeout = AbortSignal.timeout(2_000);
            const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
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
          const deadline = new AbortController();
          const signal = abortSignal ? AbortSignal.any([abortSignal, deadline.signal]) : deadline.signal;
          timer = setTimeout(() => deadline.abort(), 2_000);
          const response = await fetch(image.source, {
            signal,
            redirect: 'error',
          });
          const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
          const compatibleMime = mime && /^image\/(jpeg|png|webp|gif)$/.test(mime);
          const declared = Number(response.headers.get('content-length'));
          const canResize = inlineOriginals && owned && !icoUrl
            && (mime === 'application/octet-stream' || mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp');
          if (!response.ok || (!compatibleMime && !isIcoMime(mime) && !icoUrl && mime !== 'application/octet-stream')
            || declared > MAX_RESIZE_INPUT_BYTES || !response.body
            || (declared > MAX_IMAGE_BYTES && (!canResize || resizeClaimed))) {
            await response.body?.cancel();
            return image.source;
          }
          // Reserve the extra read/decode budget once, even on failure. A CDN
          // response without Content-Length can claim it at the 8 MiB boundary.
          let resizing = false;
          const claimResize = () => {
            resizing = true;
            resizeClaimed = true;
            clearTimeout(timer);
            timer = setTimeout(() => deadline.abort(), 18_000);
          };
          if (declared > MAX_IMAGE_BYTES) claimResize();
          reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          let checkedSignature = false;
          while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            const previous = size;
            size += value.byteLength;
            if (size > MAX_RESIZE_INPUT_BYTES) return image.source;
            chunks.push(value);
            if (!resizing && size > MAX_IMAGE_BYTES) {
              if (!canResize || resizeClaimed) return image.source;
              claimResize();
              batchBytes -= previous;
            }
            if (resizing) {
              if (!checkedSignature && size >= 12) {
                if (!isStillRaster(Buffer.concat(chunks, 12))) return image.source;
                checkedSignature = true;
              }
            } else {
              if (batchBytes + value.byteLength > MAX_BATCH_BYTES) return image.source;
              batchBytes += value.byteLength;
            }
          }
          if (!size || signal.aborted) return image.source;
          const bytes = Buffer.concat(chunks, size);
          chunks.length = 0;
          if (resizing) {
            if (size <= MAX_IMAGE_BYTES) return image.source;
            const jpeg = await resizeForVision(bytes);
            if (!jpeg || signal.aborted || batchBytes + jpeg.length > MAX_BATCH_BYTES) return image.source;
            batchBytes += jpeg.length;
            return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
          }
          if (isIcoImage(bytes)) {
            const png = await convertIcoToPng(bytes);
            return `data:image/png;base64,${png.toString('base64')}`;
          }
          return compatibleMime ? `data:${mime};base64,${bytes.toString('base64')}` : image.source;
        } catch {
          return image.source;
        } finally {
          clearTimeout(timer);
          await reader?.cancel().catch(() => {});
        }
      })();
      pending.set(image.source, prepared);
    }
    const source = await prepared;
    return prepared ? { ...image, source: source || image.source, transportPrepared: true as const } : image;
  }));
}
