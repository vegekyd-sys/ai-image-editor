import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { convertIcoToPng, isIcoImage } from './ico-image';
import sharp from 'sharp';
import { readProviderImage } from './provider-image-preflight';

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/** Inspect the actual ISO BMFF brands: Scene URLs need not have an extension. */
export function isHeicImage(bytes: Uint8Array): boolean {
  const buffer = Buffer.from(bytes);
  if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') return false;
  const brands = [buffer.toString('ascii', 8, 12)];
  const end = Math.min(buffer.readUInt32BE(0), buffer.length);
  for (let i = 16; i + 4 <= end; i += 4) brands.push(buffer.toString('ascii', i, i + 4));
  // AVIF also advertises mif1, but is already supported by Chromium.
  return !brands.some(b => b === 'avif' || b === 'avis') && brands.some(b => HEIC_BRANDS.has(b));
}

export async function convertHeicToJpeg(buffer: Buffer): Promise<Buffer> {
  const mod = await import('heic-convert');
  const convert = mod.default;
  const converted = await convert({ buffer, format: 'JPEG', quality: 0.92 });
  return sharp(converted instanceof ArrayBuffer ? Buffer.from(new Uint8Array(converted)) : Buffer.from(converted)).rotate()
    .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 92 }).toBuffer();
}

/** Store a renderable copy for the timeline, Agent and composition renderer. */
export async function prepareExternalImage(options: {
  sourceUrl: string;
  userId: string;
  projectId: string;
  supabase: SupabaseClient;
}): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readProviderImage(options.sourceUrl, MAX_IMAGE_BYTES, { externalImport: true });
  } catch {
    throw new Error('Unable to download the external image. Check that the source URL still works and that the image is at most 30 MB.');
  }

  let stored: Buffer;
  let format: 'jpeg' | 'png' | 'gif' | 'webp';
  try {
    if (isIcoImage(bytes)) {
      stored = await convertIcoToPng(bytes);
      format = 'png';
    } else if (isHeicImage(bytes)) {
      stored = await convertHeicToJpeg(bytes);
      format = 'jpeg';
    } else {
      const image = sharp(bytes, { failOn: 'error', limitInputPixels: 64_000_000 });
      const metadata = await image.metadata();
      // Preserve the existing linked-vector behavior and keep animated images intact.
      if (metadata.format === 'svg') return options.sourceUrl;
      if (metadata.format === 'gif' || (metadata.format === 'webp' && (metadata.pages ?? 0) > 1)) {
        stored = bytes;
        format = metadata.format;
      } else {
        const resized = image.rotate().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true });
        format = metadata.hasAlpha ? 'png' : 'jpeg';
        stored = format === 'png'
          ? await resized.png().toBuffer()
          : await resized.jpeg({ quality: 92, progressive: true }).toBuffer();
      }
    }
  } catch {
    throw new Error('Unable to decode the external image. Import a JPEG or PNG version.');
  }

  const hash = createHash('sha256').update(stored).digest('hex');
  const extension = format === 'jpeg' ? 'jpg' : format;
  const path = `${options.userId}/${options.projectId}/imports/${hash}.${extension}`;
  const bucket = options.supabase.storage.from('images');
  const { error } = await bucket.upload(path, stored, { contentType: `image/${format}`, upsert: true });
  if (error) throw new Error('Unable to store the external image.');
  return bucket.getPublicUrl(path).data.publicUrl;
}
