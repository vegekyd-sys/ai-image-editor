import sharp from 'sharp';
import { providerCostToCredits } from '../billing/token-rates';
import { flux31BoundingBoxesSchema } from '../flux31-layout';
import { validateImageModelRequest } from '../image-model-capabilities';
import { readProviderImage } from '../provider-image-preflight';
import type { ModelBackend, GenerateImageRequest, ImageGenerationOptions } from './types';

export const FLUX31_IMAGE_MODEL = 'flux-3.1-image';
const FAMILY = 'blackforestlabs/flux-3.1';
const QUEUE = 'https://queue.fal.run';
const QUALITY_UNIT_USD = 0.03;
const FAST_UNIT_USD = 0.015;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export interface Flux31ImageReceipt {
  taskId: string;
  provider: 'fal';
  providerModel: string;
  status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  billableUnits?: number;
  providerCostUsd?: number;
}

export class Flux31ImageError extends Error {
  constructor(message: string, readonly taskId?: string) {
    super(`FLUX 3.1 Image: ${message}${taskId ? ` Task: ${taskId}.` : ''}`);
  }
}

function flux31Family(quality: ImageGenerationOptions['imageQuality']): string {
  return quality === 'low' ? `${FAMILY}/fast` : FAMILY;
}

function flux31UnitPrice(quality: ImageGenerationOptions['imageQuality']): number {
  return quality === 'low' ? FAST_UNIT_USD : QUALITY_UNIT_USD;
}

export function flux31Endpoint(inputs: number, quality?: ImageGenerationOptions['imageQuality']): string {
  return `${flux31Family(quality)}/${inputs ? 'edit-image' : 'text-to-image'}`;
}

export function estimateFlux31ImageCredits(input: Pick<ImageGenerationOptions, 'imageQuality'>, markup: number): number {
  return providerCostToCredits(flux31UnitPrice(input.imageQuality), markup);
}

export function buildFlux31ImageRequest(req: GenerateImageRequest) {
  validateImageModelRequest(req, FLUX31_IMAGE_MODEL);
  if (!req.prompt.trim()) throw new Flux31ImageError('A prompt is required.');
  const sources = [req.image, ...(req.references ?? []).map(ref => ref.url)].filter((url): url is string => Boolean(url));
  const boundingBoxes = req.flux31BoundingBoxes && flux31BoundingBoxesSchema.parse(req.flux31BoundingBoxes);
  if (boundingBoxes?.some(box => box.source_image_index !== undefined && box.source_image_index >= sources.length)) {
    throw new Flux31ImageError('Each source box must refer to an existing input image.');
  }
  for (const source of sources) {
    const url = URL.parse(source);
    if (!url || url.protocol !== 'https:' || url.username || url.password) {
      throw new Flux31ImageError('Upload inputs as HTTPS originals first.');
    }
  }
  return {
    endpoint: flux31Endpoint(sources.length, req.imageQuality),
    body: {
      prompt: req.prompt,
      resolution: (req.imageResolution ?? '1K').toLowerCase(),
      aspect_ratio: req.aspectRatio ?? (sources.length ? 'auto' : '1:1'),
      output_format: req.outputFormat ?? 'jpeg',
      ...(sources.length ? { image_urls: sources } : {}),
      ...(boundingBoxes ? { bounding_boxes: boundingBoxes } : {}),
    },
  };
}

function fetchFal(url: string, headers: Record<string, string>, signal?: AbortSignal, init?: RequestInit) {
  const timeout = AbortSignal.timeout(init?.method === 'POST' ? 60_000 : 20_000);
  return fetch(url, { ...init, headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

export const flux31ImageBackend: ModelBackend = {
  id: FLUX31_IMAGE_MODEL,
  canHandle: () => Boolean(process.env.FAL_KEY?.trim()),
  async generate(req) {
    const { endpoint, body } = buildFlux31ImageRequest(req);
    const unitPrice = flux31UnitPrice(req.imageQuality);
    const journal = req.flux31Journal;
    if (!journal) throw new Flux31ImageError('An authenticated durable request is required.');
    const key = process.env.FAL_KEY?.trim();
    if (!key) throw new Flux31ImageError('The fal API key is unavailable.');
    const headers = { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };
    for (const source of body.image_urls ?? []) {
      const bytes = await readProviderImage(source, MAX_IMAGE_BYTES, { falAsset: true, signal: req.signal });
      const meta = await sharp(bytes, { limitInputPixels: 64_000_000 }).metadata();
      if (!meta.width || !meta.height || meta.width < 256 || meta.height < 256 || (meta.pages ?? 1) > 1
        || !['jpeg', 'png', 'webp'].includes(meta.format ?? '')) {
        throw new Flux31ImageError('Each input must be a still JPEG, PNG or WebP of at least 256×256.');
      }
    }
    const pricing = await fetchFal(`https://api.fal.ai/v1/models/pricing?endpoint_id=${encodeURIComponent(endpoint)}`, headers, req.signal);
    const { prices } = await pricing.json();
    if (!pricing.ok || !Array.isArray(prices) || !prices.some(rate =>
      rate.endpoint_id === endpoint && rate.currency === 'USD' && rate.unit === 'images' && rate.unit_price === unitPrice)) {
      throw new Flux31ImageError('Fal pricing could not be verified. Nothing was submitted.');
    }
    const deadline = Math.min(req.deadlineMs ?? Infinity, Date.now() + 240_000);
    req.signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Flux31ImageError('The generation deadline elapsed before submission.');
    await journal.claim({ endpoint, body });
    let taskId: string | undefined;
    try {
      const submission = await fetchFal(`${QUEUE}/${endpoint}`, headers, req.signal, { method: 'POST', body: JSON.stringify(body) });
      const accepted = await submission.json().catch(() => null);
      if (typeof accepted?.request_id === 'string' && /^[a-z0-9-]{1,100}$/i.test(accepted.request_id)) taskId = accepted.request_id;
      if (!taskId) throw new Flux31ImageError(`Submission HTTP ${submission.status}. Check the saved request before repeating.`);
      const receipt = { taskId, provider: 'fal' as const, providerModel: endpoint };
      await journal.save({ ...receipt, status: 'IN_QUEUE' });
      if (!submission.ok) throw new Flux31ImageError(`Submission HTTP ${submission.status}. Check this accepted task.`, taskId);
      // Queue responses may normalize the path to the model family. The ID and origin remain fixed.
      const resultUrl = typeof accepted.response_url === 'string'
        ? new URL(accepted.response_url) : new URL(`${QUEUE}/${endpoint}/requests/${taskId}`);
      const allowedResultPaths = [endpoint, flux31Family(req.imageQuality), FAMILY].map(path => `/${path}/requests/${taskId}`);
      if (resultUrl.origin !== QUEUE || resultUrl.username || resultUrl.password || resultUrl.search || resultUrl.hash
        || !allowedResultPaths.includes(resultUrl.pathname)) throw new Flux31ImageError('Unexpected queue URL.', taskId);
      while (Date.now() < deadline && !req.signal?.aborted) {
        const statusResponse = await fetchFal(`${resultUrl.href}/status`, headers, req.signal);
        const status = await statusResponse.json();
        if (statusResponse.ok && status.request_id === taskId && status.status === 'COMPLETED') {
          const response = await fetchFal(resultUrl.href, headers, req.signal);
          if (!response.ok) {
            if (response.status < 500 && response.status !== 429) await journal.save({ ...receipt, status: 'FAILED' });
            throw new Flux31ImageError(`Result HTTP ${response.status}. Check this task before starting another.`, taskId);
          }
          const { images } = await response.json();
          const units = Number(response.headers.get('x-fal-billable-units'));
          if (!Number.isFinite(units) || units <= 0) throw new Flux31ImageError('Fal returned no valid billing receipt for this output.', taskId);
          const providerCostUsd = Number((units * unitPrice).toFixed(8));
          await journal.save({ ...receipt, status: 'COMPLETED', billableUnits: units, providerCostUsd });
          if (!Array.isArray(images) || images.length !== 1 || typeof images[0]?.url !== 'string') {
            throw new Flux31ImageError('Fal returned an unexpected number of images.', taskId);
          }
          const url = new URL(images[0].url);
          if (url.protocol !== 'https:' || !url.hostname.endsWith('.fal.media') || url.username || url.password) {
            throw new Flux31ImageError('Fal returned an unexpected image host.', taskId);
          }
          const bytes = await readProviderImage(url.href, MAX_IMAGE_BYTES, { falAsset: true, signal: req.signal });
          const output = sharp(bytes, { failOn: 'error', limitInputPixels: 32_000_000 });
          const meta = await output.metadata();
          if (meta.format !== body.output_format || !meta.width || !meta.height || (meta.pages ?? 1) > 1) {
            throw new Flux31ImageError('Fal returned an unexpected image format.', taskId);
          }
          if (req.background === 'opaque' && meta.hasAlpha && (await output.clone().stats()).channels.at(-1)?.min !== 255) {
            throw new Flux31ImageError('Fal returned transparent pixels for an opaque request.', taskId);
          }
          await output.resize({ width: 32, height: 32, fit: 'inside' }).raw().toBuffer();
          return {
            image: `data:image/${body.output_format};base64,${bytes.toString('base64')}`,
            taskId, provider: 'fal',
            usage: { modelId: FLUX31_IMAGE_MODEL, inputTokens: 0, outputTokens: 0, provider: 'fal', providerCostUsd },
          };
        }
        if (!statusResponse.ok || status.request_id !== taskId || !['IN_QUEUE', 'IN_PROGRESS'].includes(status.status)) {
          throw new Flux31ImageError(`Could not verify queue status (HTTP ${statusResponse.status}). Check this task.`, taskId);
        }
        await new Promise(resolve => setTimeout(resolve, 850));
      }
      throw new Flux31ImageError('The waiting period ended. The accepted task may still be running.', taskId);
    } catch (error) {
      if (error instanceof Flux31ImageError) throw error;
      throw new Flux31ImageError('The fal task outcome could not be verified. Check the saved request before repeating.', taskId);
    }
  },
};
