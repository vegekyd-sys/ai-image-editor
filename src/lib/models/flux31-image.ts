import sharp from 'sharp';
import { setTimeout as delay } from 'node:timers/promises';
import { providerCostToCredits } from '../billing/token-rates';
import { flux31BoundingBoxesSchema } from '../flux31-layout';
import { validateImageModelRequest } from '../image-model-capabilities';
import { readProviderImage } from '../provider-image-preflight';
import type { ModelBackend, GenerateImageRequest, ImageGenerationOptions } from './types';

export const FLUX31_IMAGE_MODEL = 'flux-3.1-image';
const API = 'https://api.bfl.ai/v1/flux-3.1-image';
const MAX_INPUT_BYTES = 20_000_000;
const MAX_OUTPUT_BYTES = 30 * 1024 * 1024;
const MAX_INLINE_INPUT_BYTES = 256 * 1024;
const USD_PER_BFL_CREDIT = 0.01;
const LIST_PRICES = {
  fast: { '1K': 0.015, '2K': 0.04, '4K': 0.11 },
  quality: { '1K': 0.03, '2K': 0.06, '4K': 0.28 },
} as const;

export interface Flux31ImageReceipt {
  taskId: string;
  provider: 'bfl';
  providerModel: string;
  status: 'IN_QUEUE' | 'COMPLETED' | 'FAILED';
  pollingOrigin?: string;
  providerCostUsd?: number;
}

export class Flux31ImageError extends Error {
  constructor(message: string, readonly taskId?: string) {
    super(`FLUX 3.1 Image: ${message}${taskId ? ` Task: ${taskId}.` : ''}`);
  }
}

function flux31Mode(quality: ImageGenerationOptions['imageQuality']) {
  return quality === 'high' ? 'quality' : 'fast';
}

export function flux31Endpoint(quality?: ImageGenerationOptions['imageQuality']): string {
  return `flux-3.1-image/${flux31Mode(quality)}`;
}

function listPrice(quality: ImageGenerationOptions['imageQuality'], resolution = '1K') {
  const prices = LIST_PRICES[flux31Mode(quality)];
  if (!Object.hasOwn(prices, resolution)) throw new Flux31ImageError('Unsupported output resolution.');
  return prices[resolution as keyof typeof prices];
}

export function estimateFlux31ImageCredits(input: Pick<GenerateImageRequest, 'imageQuality' | 'imageResolution'>, markup: number): number {
  // Admission uses the full list price. Successful tasks settle the native receipt, including discounts.
  return providerCostToCredits(listPrice(input.imageQuality, input.imageResolution), markup);
}

export function buildFlux31ImageRequest(req: GenerateImageRequest) {
  validateImageModelRequest(req, FLUX31_IMAGE_MODEL);
  if (!req.prompt.trim()) throw new Flux31ImageError('A prompt is required.');
  const sources = [req.image, ...(req.references ?? []).map(ref => ref.url)].filter((url): url is string => Boolean(url));
  const boxes = req.flux31BoundingBoxes && flux31BoundingBoxesSchema.parse(req.flux31BoundingBoxes);
  const coords = (rect: NonNullable<NonNullable<typeof boxes>[number]['box']>) =>
    [rect.y_min, rect.x_min, rect.y_max, rect.x_max];
  const boundingBoxes = boxes?.map((box, index) => {
    const base = { id: box.label ?? `box_${index + 1}`, desc: box.description };
    if (box.box) return sources.length ? { ...base, from: 'target', tgt_bbox: coords(box.box) } : { ...base, bbox: coords(box.box) };
    if (box.source_image_index === undefined || !box.source_box || box.source_image_index >= sources.length) {
      throw new Flux31ImageError('Each source box must refer to an existing input image.');
    }
    return { ...base, from: `ref_image_${box.source_image_index}`, src_bbox: coords(box.source_box),
      ...(box.target_box ? { tgt_bbox: coords(box.target_box) } : {}) };
  });
  if (boundingBoxes && new Set(boundingBoxes.map(box => box.id)).size !== boundingBoxes.length) {
    throw new Flux31ImageError('Use unique bounding box labels.');
  }
  for (const source of sources) {
    const url = URL.parse(source);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) {
      throw new Flux31ImageError('Upload inputs as HTTPS originals first.');
    }
  }
  return {
    endpoint: flux31Endpoint(req.imageQuality),
    body: {
      prompt: req.prompt,
      mode: flux31Mode(req.imageQuality),
      resolution: (req.imageResolution ?? '1K').toLowerCase(),
      aspect_ratio: req.aspectRatio ?? (sources.length ? 'match_first_image' : '1:1'),
      output_format: req.outputFormat ?? 'jpeg',
      ...(sources.length ? { images: sources } : {}),
      ...(boundingBoxes ? { bounding_boxes: boundingBoxes } : {}),
    },
  };
}

async function providerInput(source: string, signal?: AbortSignal): Promise<string> {
  const bytes = await readProviderImage(source, MAX_INPUT_BYTES, { signal });
  const meta = await sharp(bytes, { limitInputPixels: 64_000_000 }).metadata();
  if (!meta.width || !meta.height || meta.width < 256 || meta.height < 256 || (meta.pages ?? 1) > 1
    || !['jpeg', 'png', 'webp'].includes(meta.format ?? '')) {
    throw new Flux31ImageError('Each input must be a still JPEG, PNG or WebP of at least 256×256.');
  }
  // BFL accepts base64 originals. Small images can travel with the request so BFL need not fetch them again.
  return bytes.length <= MAX_INLINE_INPUT_BYTES ? bytes.toString('base64') : source;
}

function bflFetch(url: string, key: string, signal?: AbortSignal, body?: string) {
  const timeout = AbortSignal.timeout(body ? 45_000 : 12_000);
  return fetch(url, {
    ...(body ? { method: 'POST', body } : {}),
    headers: { 'x-key': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

function checkedBflUrl(raw: unknown, kind: 'api' | 'delivery'): URL | null {
  const url = typeof raw === 'string' ? URL.parse(raw) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
  if (kind === 'api' ? !/^api(?:\.[a-z0-9-]+)?\.bfl\.ai$/.test(url.hostname)
    : !/^delivery\.[a-z0-9-]+\.bfl\.ai$/.test(url.hostname)) return null;
  return url;
}

export const flux31ImageBackend: ModelBackend = {
  id: FLUX31_IMAGE_MODEL,
  canHandle: () => Boolean(process.env.BFL_API_KEY?.trim()),
  async generate(req) {
    const built = buildFlux31ImageRequest(req);
    const journal = req.flux31Journal;
    const key = process.env.BFL_API_KEY?.trim();
    if (!journal) throw new Flux31ImageError('An authenticated durable request is required.');
    if (!key) throw new Flux31ImageError('Black Forest Labs API is unavailable.');
    const deadline = Math.min(req.deadlineMs ?? Infinity, Date.now() + 240_000);
    const budget = deadline - Date.now();
    if (budget <= 0) throw new Flux31ImageError('The generation deadline elapsed before submission.');
    const timeout = AbortSignal.timeout(budget);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;

    let images: string[] | undefined;
    try {
      if (built.body.images) images = await Promise.all(built.body.images.map(source => providerInput(source, signal)));
    } catch (error) {
      if (error instanceof Flux31ImageError) throw error;
      throw new Flux31ImageError('An input image could not be verified. Nothing was submitted.');
    }
    signal.throwIfAborted();
    await journal.claim(built);
    let taskId: string | undefined;
    try {
      const submission = await bflFetch(API, key, signal, JSON.stringify({ ...built.body, ...(images ? { images } : {}) }));
      const accepted = await submission.json().catch(() => null);
      if (typeof accepted?.id === 'string' && /^[a-z0-9-]{1,100}$/i.test(accepted.id)) taskId = accepted.id;
      if (!taskId) throw new Flux31ImageError(`BFL submission HTTP ${submission.status}; do not repeat this request.`);
      const url = checkedBflUrl(accepted.polling_url, 'api');
      const pollUrl = url?.pathname === '/v1/get_result' && url.searchParams.get('id') === taskId ? url : null;
      const price = typeof accepted.cost === 'number' ? Number((accepted.cost * USD_PER_BFL_CREDIT).toFixed(8)) : NaN;
      const exactPrice = Number.isFinite(price) && price > 0 ? price : undefined;
      const receipt = { taskId, provider: 'bfl' as const, providerModel: built.endpoint,
        ...(pollUrl ? { pollingOrigin: pollUrl.origin } : {}), ...(exactPrice ? { providerCostUsd: exactPrice } : {}) };
      await journal.save({ ...receipt, status: 'IN_QUEUE' });
      if (!submission.ok || !pollUrl) throw new Flux31ImageError('BFL did not confirm a verifiable polling URL.', taskId);
      if (!exactPrice || exactPrice > listPrice(req.imageQuality, req.imageResolution)) {
        throw new Flux31ImageError('BFL did not return a billable rate within the authorized estimate.', taskId);
      }

      let missingReads = 0;
      while (!signal.aborted) {
        const response = await bflFetch(pollUrl.href, key, signal).catch(() => null);
        if (!response || response.status === 429 || response.status >= 500) {
          const retryAfter = Number(response?.headers.get('retry-after'));
          await delay(retryAfter > 0 ? Math.min(retryAfter * 1000, 8000) : 850, undefined, { signal });
          continue;
        }
        const status = await response.json();
        if (response.status === 404 && status.id === taskId && status.status === 'Task not found' && missingReads++ < 3) {
          await delay(350, undefined, { signal });
          continue;
        }
        if (!response.ok || (status.id !== undefined && status.id !== taskId)) {
          throw new Flux31ImageError(`Could not verify the BFL task (HTTP ${response.status}).`, taskId);
        }
        if (status.status === 'Ready') {
          const asset = checkedBflUrl(status.result?.sample, 'delivery');
          if (!asset) throw new Flux31ImageError('BFL returned an unexpected image host.', taskId);
          const [bytes] = await Promise.all([
            readProviderImage(asset.href, MAX_OUTPUT_BYTES, { bflAsset: true, signal }),
            journal.save({ ...receipt, status: 'COMPLETED' }),
          ]);
          const output = sharp(bytes, { failOn: 'error', limitInputPixels: 32_000_000 });
          const meta = await output.metadata();
          if (meta.format !== built.body.output_format || !meta.width || !meta.height || (meta.pages ?? 1) > 1) {
            throw new Flux31ImageError('BFL returned an unexpected image format.', taskId);
          }
          if (req.background === 'opaque' && meta.hasAlpha && (await output.clone().stats()).channels.at(-1)?.min !== 255) {
            throw new Flux31ImageError('BFL returned transparent pixels for an opaque request.', taskId);
          }
          await output.resize({ width: 32, height: 32, fit: 'inside' }).raw().toBuffer();
          return {
            image: `data:image/${built.body.output_format};base64,${bytes.toString('base64')}`,
            taskId, provider: 'bfl',
            usage: { modelId: FLUX31_IMAGE_MODEL, inputTokens: 0, outputTokens: 0, provider: 'bfl', providerCostUsd: exactPrice },
          };
        }
        if (['Error', 'Failed', 'Request Moderated', 'Content Moderated'].includes(status.status)) {
          await journal.save({ ...receipt, status: 'FAILED' });
          throw new Flux31ImageError(`BFL task ended with status ${status.status}.`, taskId);
        }
        if (!['Pending', 'Processing', 'Running', 'Generating', 'Reasoning', 'Queued', 'Task not found'].includes(status.status)) {
          throw new Flux31ImageError('BFL returned an unexpected task status.', taskId);
        }
        await delay(350, undefined, { signal });
      }
      throw new Flux31ImageError('The waiting period ended; check the accepted BFL task.', taskId);
    } catch (error) {
      if (error instanceof Flux31ImageError) throw error;
      throw new Flux31ImageError('The BFL task outcome could not be verified. Check the saved request before repeating.', taskId);
    }
  },
};
