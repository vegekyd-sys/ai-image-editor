import { validateImageModelRequest } from '../image-model-capabilities';
import sharp from 'sharp';
import type { GenerateImageRequest, ModelBackend } from './types';
import { isImageBase64, parseImageDataUrl } from './image-data-url';

export const NANO_BANANA_21_MODEL = 'google/gemini-nano-banana-2.1';

function paymentRejection(metadata?: Record<string, unknown>) {
  // OpenRouter messages, remedy hints and arbitrary metadata may echo user input.
  const source = metadata?.limit_source;
  const reason = metadata?.reason;
  return {
    limitSource: source === 'openrouter_in_flight_budget' || source === 'openrouter_key_limit' || source === 'openrouter_credits' ? source : 'unknown',
    reason: reason === 'in_flight_budget_exhausted' || reason === 'weight_exceeds_budget' ? reason : undefined,
  };
}

export class NanoBanana21RequestError extends Error {
  constructor(message: string, public readonly contentBlocked = false) { super(message); }
}

// A POST was attempted. Transport and output failures can leave the outcome unknown.
export class NanoBanana21SubmissionError extends NanoBanana21RequestError {
  constructor(message: string, contentBlocked: boolean, public readonly payment?: ReturnType<typeof paymentRejection>) {
    super(message, contentBlocked);
  }
}

async function resolveNanoBanana21Reference(url: string): Promise<string> {
  if (url.startsWith('https://')) {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) throw new NanoBanana21RequestError('Input image URLs must not contain credentials.');
    return url;
  }

  const dataUrl = url.startsWith('data:') ? parseImageDataUrl(url) : null;
  const encoded = dataUrl?.base64 ?? url;
  if (!isImageBase64(encoded)) throw new NanoBanana21RequestError('Input images require HTTPS URLs or valid base64 image data.');

  const bytes = Buffer.from(encoded, 'base64');
  const image = await sharp(bytes).metadata().catch(() => null);
  let mimeType: string;
  switch (image?.format) {
    case 'png':
    case 'jpeg':
    case 'webp':
      mimeType = `image/${image.format}`;
      break;
    case 'heif':
      if (image.compression !== 'hevc') throw new NanoBanana21RequestError('Unsupported input image format.');
      mimeType = dataUrl?.mimeType === 'image/heif' ? 'image/heif' : 'image/heic';
      break;
    default:
      throw new NanoBanana21RequestError('Unsupported input image format.');
  }
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

export async function buildNanoBanana21Request(req: GenerateImageRequest) {
  validateImageModelRequest(req, 'gemini-2.1');
  const images = [...(req.image ? [{ url: req.image, role: 'Base image to edit' }] : []), ...(req.references ?? [])];
  if (!req.prompt.trim()) throw new NanoBanana21RequestError('Nano Banana 2.1 requires a non-empty prompt.');
  const aspectRatio = req.aspectRatio ?? 'auto';
  const resolution = req.imageResolution ?? '1K';
  const inputReferences = await Promise.all(images.map(async image => ({
    type: 'image_url',
    image_url: { url: await resolveNanoBanana21Reference(image.url) },
  })));
  // Image API discovery advertises the full extended-ratio and reference contract.
  // Chat completions currently rejects new 2.1 panoramic ratios in its legacy validator.
  return {
    model: NANO_BANANA_21_MODEL,
    stream: false,
    n: 1,
    resolution,
    ...(aspectRatio === 'auto' ? {} : { aspect_ratio: aspectRatio }),
    prompt: images.length ? `${images.map((image, i) => `Image ${i + 1}: ${image.role}`).join('\n')}\n\n${req.prompt}` : req.prompt,
    ...(inputReferences.length ? { input_references: inputReferences } : {}),
  };
}

export const nanoBanana21Backend: ModelBackend = {
  id: 'gemini-2.1',
  canHandle: () => Boolean(process.env.OPENROUTER_API_KEY?.trim()),
  async generate(req) {
    const key = process.env.OPENROUTER_API_KEY?.trim();
    if (!key) throw new NanoBanana21RequestError('Nano Banana 2.1 requires OPENROUTER_API_KEY.');
    const body = await buildNanoBanana21Request(req);
    let requestId: string | undefined;
    let stage = 'submission';
    let status: number | undefined;
    let contentType: string | null = null;
    let responseBytes: number | undefined;
    let payment: ReturnType<typeof paymentRejection> | undefined;
    let firstCodePoint: number | undefined;
    const started = Date.now();
    try {
      // One paid submission. Do not repeat an uncertain outcome or discard references.
      const response = await fetch('https://openrouter.ai/api/v1/images', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(240000)]) : AbortSignal.timeout(240000),
        redirect: 'error',
      });
      status = response.status;
      contentType = response.headers.get('content-type');
      requestId = response.headers.get('x-request-id') ?? undefined;
      stage = 'response body';
      const responseText = await response.text();
      responseBytes = Buffer.byteLength(responseText);
      firstCodePoint = responseText.trimStart().codePointAt(0);
      stage = 'response JSON';
      const data = JSON.parse(responseText);
      requestId = typeof data?.id === 'string' ? data.id : requestId;
      if (!response.ok || data?.error) {
        stage = 'provider rejection';
        if (status === 402 || (response.ok && data.error?.code === 402)) payment = paymentRejection(data?.error?.metadata);
        const blocked = data?.error?.metadata?.block_reason === 'PROHIBITED_CONTENT'
          || data?.error?.metadata?.finish_reason === 'PROHIBITED_CONTENT'
          || data?.error?.metadata?.error_type === 'content_policy_violation';
        throw new NanoBanana21RequestError(`Nano Banana 2.1 provider rejected the request (HTTP ${response.status}).`, blocked);
      }
      const images = data.data;
      stage = 'image payload';
      if (!Array.isArray(images) || images.length !== 1) throw new NanoBanana21RequestError('Nano Banana 2.1 returned no single completed image.');
      const mediaType = images[0]?.media_type;
      const base64 = images[0]?.b64_json;
      if (typeof base64 !== 'string' || !isImageBase64(base64) || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) throw new NanoBanana21RequestError('Nano Banana 2.1 returned an unsupported image payload.');
      const usage = data.usage;
      stage = 'supplier usage';
      if (!usage || !Number.isFinite(usage.cost) || usage.cost <= 0
        || !Number.isInteger(usage.prompt_tokens) || usage.prompt_tokens < 0
        || !Number.isInteger(usage.completion_tokens) || usage.completion_tokens < 0) {
        throw new NanoBanana21RequestError('Nano Banana 2.1 returned no valid supplier usage/cost. Inspect the provider request before resubmitting.');
      }
      const url = `data:${mediaType};base64,${base64}`;
      const buffer = Buffer.from(base64, 'base64');
      stage = 'image decode';
      if (buffer.length > 50 * 1024 * 1024) throw new NanoBanana21RequestError('Nano Banana 2.1 output exceeds the image size limit.');
      // Decode the entire output before publishing it; keep the generated canvas and format.
      await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).raw().toBuffer();
      console.log(`[gemini-2.1] provider=openrouter request=${requestId ?? 'unknown'} costUsd=${usage.cost}`);
      return { image: url, provider: 'openrouter', usage: {
        modelId: NANO_BANANA_21_MODEL, inputTokens: usage.prompt_tokens,
        outputTokens: usage.completion_tokens, providerCostUsd: usage.cost, provider: 'openrouter',
      } };
    } catch (error) {
      // Do not log prompts, input images, response bodies or native error messages
      // (JSON parse errors can include excerpts of a base64 image).
      const code = error instanceof Error && 'cause' in error && error.cause && typeof error.cause === 'object' && 'code' in error.cause ? String(error.cause.code) : undefined;
      if (status === 402) payment ??= paymentRejection(); // A missing or unreadable body still has a known HTTP status.
      console.error('[gemini-2.1] failed', { stage, status, ...(payment ? { payment, inputCount: body.input_references?.length ?? 0 } : {}), contentType, responseBytes, firstCodePoint,
        elapsedMs: Date.now() - started, requestId, resolution: body.resolution,
        errorType: error instanceof Error ? error.name : 'unknown', code: error instanceof RangeError && error.message === 'Maximum call stack size exceeded' ? 'stack_overflow' : code && /^[A-Z0-9_]+$/.test(code) ? code : undefined });
      if (payment) {
        const detail = payment.reason ? `${payment.limitSource}, reason: ${payment.reason}` : payment.limitSource;
        throw new NanoBanana21SubmissionError(`OpenRouter rejected the Nano Banana 2.1 image request (${status === 402 ? 'HTTP 402' : 'provider code 402'}, limit source: ${detail}).${requestId ? ` Request: ${requestId}.` : ''} No automatic retry or model fallback.`, error instanceof NanoBanana21RequestError && error.contentBlocked, payment);
      }
      const reason = error instanceof NanoBanana21RequestError ? error.message : `Nano Banana 2.1 request did not complete during ${stage}; provider outcome may be unknown.`;
      throw new NanoBanana21SubmissionError(`${reason}${requestId ? ` Request: ${requestId}.` : ''} No automatic retry or model fallback.`, error instanceof NanoBanana21RequestError && error.contentBlocked);
    }
  },
};
