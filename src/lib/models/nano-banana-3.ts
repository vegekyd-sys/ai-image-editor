import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { nanoMapPreset } from '../../../packages/makaron-cli/bin/nano-maps.mjs';
import { providerCostToCredits } from '../billing/token-rates';
import type { ImagePricingInput } from '../billing/image-pricing-policy';
import { validateImageModelRequest } from '../image-model-capabilities';
import { NANO_BANANA_3_ID, NANO_BANANA_3_MODEL, NANO_BANANA_3_RATES as RATES, NANO_BANANA_3_SVG_MAX_BYTES, nanoBanana3Canvas, nanoBanana3OutputTokens } from '../nano-banana-3-options';
import { readProviderImage } from '../provider-image-preflight';
import { GeneratedSvgValidationError, validateGeneratedSvg } from './gpt-image-output';
import { isImageBase64, parseImageDataUrl } from './image-data-url';
import type { GenerateImageRequest, ModelBackend } from './types';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_PIXELS = 70_000_000;
const MAX_INPUT_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_INPUT_BYTES = 24 * 1024 * 1024;
const PROVIDER = 'google';

export class NanoBanana3RequestError extends Error {
  constructor(message: string, public readonly taskId?: string) {
    super(`Nano Banana 3: ${message}${taskId ? ` Request: ${taskId}. Do not resubmit automatically.` : ''}`);
  }
}

export function estimateNanoBanana3Credits(input: ImagePricingInput, markup: number) {
  const size = input.imageResolution ?? nanoMapPreset(input.nanoBananaTask)?.imageResolution ?? (input.nanoBananaTask === 'upscale' ? '2K' : '1K');
  const outputs = input.nanoBananaTask === 'layers' ? 6 : input.outputFormat === 'svg' ? 2 : 1;
  const imageUsd = nanoBanana3OutputTokens(size) * outputs * RATES.image / 1_000_000;
  const inputUsd = (input.imageInputCount * 1120 + 500) * RATES.input / 1_000_000;
  const textUsd = (input.outputFormat === 'svg' ? 9000 : 2000) * RATES.text / 1_000_000;
  return providerCostToCredits(imageUsd + inputUsd + textUsd, markup);
}

async function readInput(source: string, signal: AbortSignal) {
  const encoded = source.startsWith('data:') ? parseImageDataUrl(source)?.base64 : source;
  const bytes = /^https:\/\//i.test(source)
    ? await readProviderImage(source, MAX_INPUT_BYTES, { signal })
    : encoded && isImageBase64(encoded) && Buffer.byteLength(encoded, 'base64') <= MAX_INPUT_BYTES
      ? Buffer.from(encoded, 'base64')
      : undefined;
  if (!bytes) throw new Error('Invalid image input');
  const image = sharp(bytes, { failOn: 'error', limitInputPixels: MAX_PIXELS });
  const metadata = await image.metadata();
  if ((metadata.pages ?? 1) !== 1 || !metadata.width || !metadata.height) throw new Error('Invalid still image');
  const { format } = metadata;
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp') throw new Error('Expected PNG, JPEG or WebP');
  return { image, metadata, bytes, mimeType: `image/${format}` };
}

type ImagePart = {
  type: 'image';
  mime_type: string;
  data: string;
  annotations?: { type: 'image_metadata'; reference_type: 'base_image' | 'mask' }[];
};

export async function buildNanoBanana3Request(req: GenerateImageRequest, signal = AbortSignal.timeout(25_000)) {
  validateImageModelRequest(req, NANO_BANANA_3_ID);
  const map = nanoMapPreset(req.nanoBananaTask, req.prompt);
  if (!map && !req.prompt.trim() && req.nanoBananaTask !== 'upscale') throw new NanoBanana3RequestError('Enter an image instruction.');
  const sources = [...(req.image ? [{ url: req.image, role: 'Base image to edit' }] : []), ...(req.references ?? [])];
  const read = async (source: string, label: string) => {
    try { return await readInput(source, signal); }
    catch { throw new NanoBanana3RequestError(`${label} is unavailable or invalid. Use an original still PNG, JPEG or WebP up to 15 MiB.`); }
  };
  const input: (ImagePart | { type: 'text'; text: string })[] = [];
  let totalBytes = 0;
  const append = (value: Awaited<ReturnType<typeof readInput>>, annotation?: 'base_image' | 'mask') => {
    totalBytes += value.bytes.length;
    if (totalBytes > MAX_TOTAL_INPUT_BYTES) throw new NanoBanana3RequestError('Combined inputs exceed 24 MiB.');
    input.push({ type: 'image', mime_type: value.mimeType, data: value.bytes.toString('base64'),
      ...(annotation ? { annotations: [{ type: 'image_metadata', reference_type: annotation }] } : {}) });
  };
  for (const [index, source] of sources.entries()) {
    const value = await read(source.url, `Image ${index + 1}`);
    if (index === 0 && req.maskImage) {
      const mask = await read(req.maskImage, 'Mask');
      const base = value.metadata;
      const m = mask.metadata;
      const sourceHasTransparency = base.hasAlpha && !(await value.image.stats()).isOpaque;
      if (base.width! * base.height! > 2048 ** 2 || (base.orientation ?? 1) !== 1 || sourceHasTransparency
        || m.format !== 'png' || m.width !== base.width || m.height !== base.height) {
        throw new NanoBanana3RequestError('A mask needs a matching-size PNG and an opaque, upright base image at 2K or below.');
      }
      const pixels = await mask.image.toColourspace('srgb').ensureAlpha().raw().toBuffer();
      let black = false;
      let white = false;
      for (let i = 0; i < pixels.length; i += 4) {
        const v = pixels[i];
        if (pixels[i + 3] !== 255 || v !== pixels[i + 1] || v !== pixels[i + 2] || (v !== 0 && v !== 255)) {
          throw new NanoBanana3RequestError('Mask pixels must be opaque black or white.');
        }
        black ||= v === 0;
        white ||= v === 255;
      }
      if (!black || !white) throw new NanoBanana3RequestError('Include both white edit pixels and black preserved pixels in the mask.');
      append(value, 'base_image');
      append(mask, 'mask');
    } else {
      if (req.nanoBananaTask === 'upscale' && req.imageResolution === '8K'
        && value.metadata.width! * value.metadata.height! < 2048 ** 2 * 0.95) {
        throw new NanoBanana3RequestError('8K upscaling requires a source of at least approximately 2K. Upscale to 2K first.');
      }
      append(value);
    }
  }
  const svg = req.outputFormat === 'svg';
  const size = (req.imageResolution ?? map?.imageResolution ?? (req.nanoBananaTask === 'upscale' ? '2K' : '1K')).toUpperCase().replace('X', 'x');
  const canvas = nanoBanana3Canvas(size);
  const mimeType = req.outputFormat === 'jpeg' || (!req.outputFormat && size === '8K' && req.background !== 'transparent') ? 'image/jpeg' : 'image/png';
  const roles = sources.length > 1 && !req.maskImage ? `${sources.map(({ role }, index) => `Image ${index + 1}: ${role}`).join('\n')}\n\n` : '';
  if (req.nanoBananaTask !== 'upscale') {
    const instructions = req.nanoBananaTask === 'layers'
      ? 'Decompose the source into 2–6 aligned PNG layers. Return the inpainted opaque background first, then the isolated RGBA layers from back to front, preserving source positions and canvas size. Remove each extracted object from the lower layer beneath it. '
      : svg
        ? 'Return a complete SVG with local assets. Draw each extracted object once and reconstruct the clean surface behind it. Keep requested editable lettering in visible SVG text elements using the source wording. Group artwork with the text, shadow, or reflection that belongs to it. '
        : '';
    input.push({ type: 'text', text: map?.prompt ?? (roles + instructions + req.prompt) });
  }
  return {
    model: NANO_BANANA_3_MODEL,
    // Makaron owns version history. Don't retain another session in Google.
    store: false,
    input,
    ...(svg ? { response_modalities: ['text', 'image'] } : {}),
    generation_config: {
      thinking_level: (req.imageReasoningEffort ?? map?.imageReasoningEffort) === 'high' ? 'high' : req.imageReasoningEffort === 'medium' || svg || req.maskImage || req.nanoBananaTask === 'layers' ? 'medium' : 'minimal',
      ...(svg || req.nanoBananaTask === 'upscale' || canvas ? { image_config: {
        ...(svg || req.nanoBananaTask === 'upscale' ? { task: svg ? 'svg_layering' : 'upscale' } : {}),
        ...(canvas ? { image_size: size } : {}),
      } } : {}),
    },
    response_format: {
      type: 'image',
      ...(!canvas ? { image_size: size } : {}),
      ...(!svg ? { mime_type: mimeType } : {}),
      ...(req.aspectRatio && req.aspectRatio !== 'auto' ? { aspect_ratio: req.aspectRatio } : {}),
      ...(req.background && req.background !== 'auto' ? { background: req.background } : {}),
    },
  };
}

type ImageOutput = { type: 'image'; mime_type?: string; data?: string };
type Usage = {
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_thought_tokens?: number;
  total_cached_tokens?: number;
  output_tokens_by_modality?: { modality: string; tokens: number }[];
};

export function nanoBanana3Usage(usage: Usage | undefined, taskId?: string, svg?: 'vector' | 'layered') {
  const { total_input_tokens: inputTokens, total_output_tokens: output, total_thought_tokens: thoughts = 0,
    total_cached_tokens: cached = 0, output_tokens_by_modality: modalities } = usage ?? {};
  const image = modalities?.filter(entry => entry.modality === 'image').reduce((sum, entry) => sum + entry.tokens, 0)
    ?? (svg === 'vector' ? 0 : undefined);
  // Google can omit the modality breakdown entirely when billing a pure vector SVG.
  // Mixed SVGs need a receipt that explicitly accounts for the output as text or image.
  const textOnlySvg = svg && image === 0 && typeof output === 'number' && output > 0
    && ((svg === 'vector' && modalities === undefined)
      || modalities?.filter(entry => entry.modality === 'text').reduce((sum, entry) => sum + entry.tokens, 0) === output);
  if (typeof inputTokens !== 'number' || typeof output !== 'number' || typeof image !== 'number'
    || ![inputTokens, output, thoughts, cached, image].every(n => Number.isSafeInteger(n) && n >= 0)
    || (image === 0 && !textOnlySvg) || image > output || cached > inputTokens) {
    throw new NanoBanana3RequestError('Google did not return valid metered image usage.', taskId);
  }
  if (cached > 0) throw new NanoBanana3RequestError('Google reported caching without a published cache tariff for this model.', taskId);
  const providerCostUsd = (inputTokens * RATES.input + image * RATES.image + (output - image + thoughts) * RATES.text) / 1_000_000;
  return { modelId: NANO_BANANA_3_MODEL, inputTokens, outputTokens: output + thoughts, provider: PROVIDER, providerCostUsd };
}

async function prepareRaster(part: ImageOutput, req: GenerateImageRequest, mimeType: string, taskId: string) {
  if (part.mime_type !== mimeType || !part.data || !isImageBase64(part.data) || Buffer.byteLength(part.data, 'base64') > MAX_BYTES) {
    throw new NanoBanana3RequestError('Google returned an unexpected image format or an original larger than 50 MiB.', taskId);
  }
  const bytes = Buffer.from(part.data, 'base64');
  const input = sharp(bytes, { failOn: 'error', limitInputPixels: MAX_PIXELS });
  const m = await input.metadata();
  const canvas = nanoBanana3Canvas(req.imageResolution);
  if (!m.width || !m.height || (m.pages ?? 1) !== 1 || `image/${m.format}` !== mimeType
    || (canvas && (m.width !== canvas.width || m.height !== canvas.height))
    || (req.imageResolution === '8K' && m.width * m.height < 62_000_000)) {
    throw new NanoBanana3RequestError('Google did not return the requested canvas or image format.', taskId);
  }
  const isOpaque = m.hasAlpha ? (await input.stats()).isOpaque : true;
  if (!m.hasAlpha) await input.resize(1, 1).toBuffer();
  if ((req.background === 'transparent' && isOpaque) || (req.background === 'opaque' && !isOpaque)) {
    throw new NanoBanana3RequestError('Google did not return the requested transparency.', taskId);
  }
  return { url: `data:${mimeType};base64,${part.data}`, width: m.width, height: m.height, isOpaque };
}

export const nanoBanana3Backend: ModelBackend = {
  id: NANO_BANANA_3_ID,
  canHandle: () => Boolean(process.env.GOOGLE_API_KEY?.trim()),
  async generate(req) {
    const key = process.env.GOOGLE_API_KEY?.trim();
    if (!key) throw new NanoBanana3RequestError('Google API credentials are unavailable.');
    const started = Date.now();
    const deadline = Math.min(req.deadlineMs ?? Infinity, started + 310_000);
    const signal = AbortSignal.any([AbortSignal.timeout(Math.max(0, deadline - started)), ...(req.signal ? [req.signal] : [])]);
    signal.throwIfAborted();
    const body = await buildNanoBanana3Request(req, signal);
    signal.throwIfAborted();
    const taskId = randomUUID();
    await req.nanoBanana3Journal?.claim({ endpoint: ENDPOINT, body });
    await req.nanoBanana3Journal?.save({ taskId, status: 'submitting' });
    let phase: 'request' | 'response_body' | 'result' = 'request';
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST', headers: { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20', 'Content-Type': 'application/json' },
        body: JSON.stringify(body), redirect: 'error', signal,
      });
      if (!response.ok) {
        if (response.status === 400) {
          const diagnostic = await response.json().catch(() => undefined) as { error?: { message?: unknown } } | undefined;
          if (diagnostic?.error?.message === 'User location is not supported for the API use.') {
            throw new NanoBanana3RequestError('Google Gemini API does not support the server’s network location (HTTP 400).', taskId);
          }
        } else {
          await response.body?.cancel();
        }
        throw new NanoBanana3RequestError(`Google returned HTTP ${response.status}.`, taskId);
      }
      phase = 'response_body';
      const data = await response.json() as {
        status?: string; steps?: { type: string; content?: ImageOutput[] }[]; usage?: Usage;
      };
      phase = 'result';
      if (data.status !== 'completed') throw new NanoBanana3RequestError('Google did not complete this generation.', taskId);
      const parts = (data.steps ?? []).filter(step => step.type === 'model_output').flatMap(step => step.content ?? []).filter(part => part.type === 'image');
      if (req.outputFormat === 'svg') {
        const svg = parts.find(part => part.mime_type === 'image/svg+xml');
        const previewData = parts.find(part => part.mime_type === 'image/png')?.data;
        if (!svg?.data) {
          const hasPreview = Boolean(previewData);
          console.warn('[nano-banana-3] No editable SVG in completed provider result', { taskId, hasPreview });
          throw new NanoBanana3RequestError(hasPreview
            ? 'Google returned a flattened PNG preview only. No editable SVG canvas was created.'
            : 'Google completed the request without returning a layered SVG or a PNG preview.', taskId);
        }
        if (!isImageBase64(svg.data)) throw new NanoBanana3RequestError('Google returned invalid SVG image encoding.', taskId);
        if (Buffer.byteLength(svg.data, 'base64') > NANO_BANANA_3_SVG_MAX_BYTES) throw new NanoBanana3RequestError('Google returned an SVG larger than 50 MiB.', taskId);
        let safe: string;
        try {
          safe = validateGeneratedSvg(Buffer.from(svg.data, 'base64'), { embeddedRaster: true, maxBytes: NANO_BANANA_3_SVG_MAX_BYTES });
        } catch (error) {
          const diagnostic = error instanceof GeneratedSvgValidationError ? { reason: error.reason, element: error.element } : { reason: 'SVG parser failed' };
          console.warn('[nano-banana-3] SVG validation failed', { taskId, ...diagnostic });
          throw new NanoBanana3RequestError('Google returned an SVG that could not pass Makaron’s SVG validation.', taskId);
        }
        const usage = nanoBanana3Usage(data.usage, taskId, /<(?:[\w.-]+:)?image[\s/>]/.test(safe) ? 'layered' : 'vector');
        const svgPreview = previewData && isImageBase64(previewData) && Buffer.byteLength(previewData, 'base64') <= MAX_BYTES
          ? Buffer.from(previewData, 'base64') : undefined;
        await req.nanoBanana3Journal?.save({ taskId, status: 'completed' });
        return { image: `data:image/svg+xml;base64,${Buffer.from(safe).toString('base64')}`, svgPreview, provider: PROVIDER, usage, taskId };
      }
      const usage = nanoBanana3Usage(data.usage, taskId);
      if (req.nanoBananaTask === 'layers') {
        if (parts.length < 2 || parts.length > 6) throw new NanoBanana3RequestError('Google did not return 2–6 raster layers.', taskId);
        const layers = [];
        for (const part of parts) layers.push(await prepareRaster(part, req, 'image/png', taskId));
        const [base] = layers;
        if (!base.isOpaque || layers.slice(1).some(layer => layer.isOpaque || layer.width !== base.width || layer.height !== base.height)) {
          throw new NanoBanana3RequestError('Google returned layers with inconsistent canvas sizes or alpha.', taskId);
        }
        await req.nanoBanana3Journal?.save({ taskId, status: 'completed' });
        return { image: base.url, images: layers.map(layer => layer.url), provider: PROVIDER, usage, taskId };
      }
      const final = parts.at(-1);
      if (!final) throw new NanoBanana3RequestError('Google returned no image.', taskId);
      const image = await prepareRaster(final, req, body.response_format.mime_type!, taskId);
      await req.nanoBanana3Journal?.save({ taskId, status: 'completed' });
      return { image: image.url, provider: PROVIDER, usage, taskId };
    } catch (error) {
      if (error instanceof NanoBanana3RequestError) throw error;
      const reason = error instanceof SyntaxError ? 'invalid_json' : signal.aborted ? 'aborted' : 'unexpected_error';
      console.warn('[nano-banana-3] Could not verify provider result', { taskId, phase, reason });
      throw new NanoBanana3RequestError(phase === 'response_body'
        ? 'Google responded, but its response could not be read. The provider may have processed the request.'
        : 'The response could not be verified. The provider may have processed the request.', taskId);
    }
  },
};
