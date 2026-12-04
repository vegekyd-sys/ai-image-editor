import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { providerCostToCredits } from '../billing/token-rates';
import { validateImageModelRequest } from '../image-model-capabilities';
import { readProviderImage } from '../provider-image-preflight';
import { isMioQwenImage, type GenerateImageRequest, type MioQwenImageId, type ModelBackend } from './types';

const API = 'https://api.miorouter.com/vendors';
const MAX_INPUT_BYTES = 10_000_000;
const MAX_SIZE_PIXELS = 2048 ** 2;
const PROVIDER_MODELS = {
  'qwen-image-3.0': 'mtree/Quenepa_image_3.0',
  'qwen-image-3.0-pro': 'mtree/Quenepa_image_3.0_pro',
} as const;

export function mioQwenProviderModel(model: string | undefined) {
  return isMioQwenImage(model) ? PROVIDER_MODELS[model] : undefined;
}

export interface MioQwenImageReceipt {
  taskId: string;
  model: MioQwenImageId;
  providerModel: typeof PROVIDER_MODELS[MioQwenImageId];
  requestId?: string;
  status: string;
  failureCode?: string;
}

export class MioQwenImageRequestError extends Error {
  constructor(message: string, readonly taskId?: string) {
    super(`MioRouter Qwen Image 3.0: ${message}${taskId ? ` Query existing task ${taskId} before submitting again.` : ''}`);
  }
}

type SizeTier = '1K' | '2K';
interface MioImageMeter {
  input_image_count: number;
  input_image_type: string;
  output_image_count: number;
  output_image_type: string;
}

interface MioTaskResponse {
  code?: string | number;
  request_id?: string;
  output?: { task_id?: string; task_status?: string; image_url?: string[]; output_images?: string[]; code?: string };
  usage?: Partial<MioImageMeter>;
}

function mioUnitCostUsd(model: MioQwenImageId, tier: SizeTier, inputCount: number): number {
  // USD micro-units at the connected account's 25% discount, verified on its model cards.
  const output = model === 'qwen-image-3.0' ? 22_500 : tier === '2K' ? 56_250 : 30_000;
  return (output + 2250 * inputCount) / 1_000_000;
}

export function estimateMioQwenCredits(model: MioQwenImageId, options: { imageResolution?: string; imageInputCount: number }, markup: number): number {
  return providerCostToCredits(mioUnitCostUsd(model, options.imageResolution === '2K' ? '2K' : '1K', options.imageInputCount), markup);
}

function taskIdOf(payload: MioTaskResponse | null): string | undefined {
  const id = payload?.output?.task_id;
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id) ? id : undefined;
}

function taskReceipt(payload: MioTaskResponse | null, model: MioQwenImageId, expectedId?: string): MioQwenImageReceipt {
  const taskId = taskIdOf(payload);
  const status = payload?.output?.task_status;
  const failed = status === 'FAILED' || status === 'CANCELED';
  if (!status || !taskId || (expectedId && taskId !== expectedId)
    || (!failed && (String(payload?.code) !== '200' || !['PENDING', 'RUNNING', 'SUCCEEDED'].includes(status)))) {
    throw new MioQwenImageRequestError('Invalid task response. Check provider History for the request before submitting again.', expectedId ?? taskId);
  }
  const requestId = payload?.request_id;
  const failureCode = failed ? payload?.output?.code ?? payload?.code : undefined;
  return { taskId, model, providerModel: PROVIDER_MODELS[model], status,
    ...(typeof failureCode === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(failureCode) ? { failureCode } : {}),
    ...(typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(requestId) ? { requestId } : {}) };
}

function outputSize(req: GenerateImageRequest, sourceRatio: number): string {
  const ratio = req.aspectRatio && req.aspectRatio !== 'auto'
    ? Number(req.aspectRatio.split(':')[0]) / Number(req.aspectRatio.split(':')[1])
    : sourceRatio;
  if (ratio < 1 / 8 || ratio > 8) {
    throw new MioQwenImageRequestError('The source ratio exceeds 8:1. Choose a supported output aspect ratio. No generation was submitted.');
  }
  const pixels = req.imageResolution === '2K' ? MAX_SIZE_PIXELS : 1024 ** 2;
  const width = Math.floor(Math.sqrt(pixels * ratio) / 8) * 8;
  const height = Math.floor(Math.sqrt(pixels / ratio) / 8) * 8;
  return `${width}*${height}`;
}

async function inputRatio(source: string, index: number, signal: AbortSignal): Promise<number> {
  try {
    const bytes = await readProviderImage(source, MAX_INPUT_BYTES, { signal });
    const image = await sharp(bytes, { failOn: 'error', limitInputPixels: MAX_SIZE_PIXELS }).metadata();
    const width = image.width ?? 0;
    const height = image.height ?? 0;
    if (!['jpeg', 'png', 'webp'].includes(image.format ?? '') || (image.pages ?? 1) !== 1
      || Math.min(width, height) < 384 || Math.max(width, height) > 2048) throw new Error('Invalid source dimensions or format');
    return width / height;
  } catch {
    throw new MioQwenImageRequestError(`Input image ${index + 1} must be a downloadable HTTPS original or image data URL, with a still JPEG/PNG/WebP image of 384–2048 pixels per side and at most 10 MB. No generation was submitted.`);
  }
}

async function queryTask(endpoint: string, headers: Record<string, string>, receipt: MioQwenImageReceipt, signal: AbortSignal): Promise<MioTaskResponse | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${endpoint}/${encodeURIComponent(receipt.taskId)}`, {
      headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    }).catch(() => null);
    if (response?.ok) return response.json().catch(() => null);
    if (response && response.status < 500 && response.status !== 429) {
      throw new MioQwenImageRequestError(`Task query returned HTTP ${response.status}.`, receipt.taskId);
    }
    if (attempt < 2) await sleep(1000, undefined, { signal });
  }
  throw new MioQwenImageRequestError('Task query did not respond.', receipt.taskId);
}

async function downloadImage(url: URL, signal: AbortSignal): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readProviderImage(url.href, 20 * 1024 * 1024, { signal, mioAsset: true });
    } catch (error) {
      if (attempt >= 2 || signal.aborted) throw error;
      await sleep(1200, undefined, { signal });
    }
  }
}

export function createMioQwenImageBackend(model: MioQwenImageId): ModelBackend {
  return {
    id: model,
    canHandle: () => Boolean(process.env.MIOROUTER_API_KEY?.trim()),
    async generate(req) {
      validateImageModelRequest(req, model);
      const key = process.env.MIOROUTER_API_KEY?.trim();
      if (!key || !req.prompt.trim()) throw new MioQwenImageRequestError('An API key and a non-empty prompt are required. No generation was submitted.');
      const deadline = Math.min(req.deadlineMs ?? Infinity, Date.now() + 240_000);
      const signal = AbortSignal.any([...(req.signal ? [req.signal] : []), AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
      const images = [req.image, ...(req.references ?? []).map(ref => ref.url)].filter((source): source is string => Boolean(source));
      const [sourceRatio = 1] = await Promise.all(images.map((source, index) => inputRatio(source, index, signal)));
      const size = outputSize(req, sourceRatio);
      const endpoint = `${API}/${PROVIDER_MODELS[model]}/v1/generation`;
      const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
      if (signal.aborted || Date.now() >= deadline) throw new MioQwenImageRequestError('The request expired before submission.');
      const response = await fetch(endpoint, {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        body: JSON.stringify({ model: PROVIDER_MODELS[model], input: { payload: {
          prompt: req.prompt, size, n: 1, prompt_extend: false, watermark: false,
          ...(images.length ? { image: images } : {}),
        } } }),
      }).catch(() => null);
      if (!response) throw new MioQwenImageRequestError('Submission outcome is unknown. Check provider History before submitting again.');
      let payload: MioTaskResponse | null = await response.json().catch(() => null);
      if (!response.ok) throw new MioQwenImageRequestError(`Submission HTTP ${response.status}. Check provider History before submitting again.`, taskIdOf(payload));
      let receipt = taskReceipt(payload, model);
      console.info('[miorouter-image] accepted', receipt);
      try {
        await req.onMioQwenImageReceipt?.(receipt);
        while (receipt.status === 'PENDING' || receipt.status === 'RUNNING') {
          await sleep(4000, undefined, { signal });
          payload = await queryTask(endpoint, headers, receipt, signal);
          receipt = taskReceipt(payload, model, receipt.taskId);
        }
        if (receipt.status !== 'SUCCEEDED') {
          const detail = receipt.failureCode ? ` (${receipt.failureCode})` : '';
          throw new MioQwenImageRequestError(`Task ended with status ${receipt.status}${detail}.`, receipt.taskId);
        }
        const urls = payload?.output?.image_url ?? payload?.output?.output_images;
        const usage = payload?.usage;
        const tier = usage?.output_image_type === 'qima_output_2k' ? '2K' : usage?.output_image_type === 'qima_output_1k' ? '1K' : undefined;
        if (urls?.length !== 1 || !tier || usage?.output_image_count !== 1 || usage.input_image_count !== images.length
          || tier !== (req.imageResolution ?? '1K')) {
          throw new MioQwenImageRequestError('The completed task did not match the requested output or metered usage.', receipt.taskId);
        }
        const url = new URL(urls[0]);
        if (url.protocol !== 'https:' || url.hostname !== 'files.miorouter.com') throw new Error('Unexpected image host');
        const bytes = await downloadImage(url, signal);
        const png = await sharp(bytes, { failOn: 'error', limitInputPixels: MAX_SIZE_PIXELS }).png().toBuffer();
        return {
          image: `data:image/png;base64,${png.toString('base64')}`, taskId: receipt.taskId, provider: 'miorouter',
          usage: { modelId: model, inputTokens: 0, outputTokens: 0, provider: 'miorouter', providerCostUsd: mioUnitCostUsd(model, tier, images.length) },
        };
      } catch (error) {
        if (error instanceof MioQwenImageRequestError) throw error;
        throw new MioQwenImageRequestError('The accepted task did not deliver a verified image to Makaron.', receipt.taskId);
      }
    },
  };
}
