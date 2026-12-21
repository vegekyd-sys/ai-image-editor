import { createHash } from 'node:crypto';
import type { LanguageModelMiddleware } from 'ai';
import sharp from 'sharp';

const MAX_IMAGE_SIDE = 8192;
const MAX_BATCH_IMAGE_SIDE = 4096;
const BATCH_IMAGE_THRESHOLD = 15;
const MAX_DECODE_PIXELS = 64_000_000;
const MAX_CACHE_ENTRIES = 16;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;

function isImage(mediaType: string): boolean {
  return mediaType === 'image' || mediaType.startsWith('image/');
}

async function resizeInlineImage(
  data: string | Uint8Array,
  maxSide: number,
): Promise<Buffer | undefined> {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.from(data);
  const image = sharp(bytes, { animated: true, limitInputPixels: MAX_DECODE_PIXELS });
  const { width, height, pageHeight, format } = await image.metadata();
  if (!width || !height || Math.max(width, pageHeight ?? height) <= maxSide) return;
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp' && format !== 'gif') return;
  return image.resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
    .toFormat(format)
    .toBuffer();
}

/** Apply DeepSeek's input limits to inline user and tool evidence at the provider boundary. */
export function createDeepSeekImageDimensions(): LanguageModelMiddleware {
  const cache = new Map<string, Buffer | undefined>();
  let cachedBytes = 0;
  return {
    specificationVersion: 'v4',
    async transformParams({ params }) {
      const imageCount = params.prompt.reduce((count, message) => count + (
        message.role === 'user'
          ? message.content.filter(part => part.type === 'file' && isImage(part.mediaType)).length
          : 0
      ), 0);
      const maxSide = imageCount >= BATCH_IMAGE_THRESHOLD ? MAX_BATCH_IMAGE_SIDE : MAX_IMAGE_SIDE;
      const prompt: typeof params.prompt = [];
      for (const message of params.prompt) {
        if (message.role !== 'user') {
          prompt.push(message);
          continue;
        }
        const content: typeof message.content = [];
        for (const part of message.content) {
          if (part.type !== 'file' || !isImage(part.mediaType) || part.data.type !== 'data') {
            content.push(part);
            continue;
          }
          params.abortSignal?.throwIfAborted();
          const data = part.data.data;
          const key = createHash('sha256').update(String(maxSide)).update(data).digest('base64url');
          if (!cache.has(key)) {
            // Keep the previous provider behavior for bytes we cannot decode safely.
            const resized = await resizeInlineImage(data, maxSide).catch(() => undefined);
            if (resized && resized.length > MAX_CACHE_BYTES) {
              content.push({ ...part, data: { type: 'data', data: resized } });
              continue;
            }
            const resizedBytes = resized?.length ?? 0;
            for (const [oldest, value] of cache) {
              if (cache.size < MAX_CACHE_ENTRIES && cachedBytes + resizedBytes <= MAX_CACHE_BYTES) break;
              cachedBytes -= value?.length ?? 0;
              cache.delete(oldest);
            }
            cache.set(key, resized);
            cachedBytes += resizedBytes;
          }
          const resized = cache.get(key);
          content.push(resized ? { ...part, data: { type: 'data', data: resized } } : part);
        }
        prompt.push({ ...message, content });
      }
      return { ...params, prompt };
    },
  };
}
