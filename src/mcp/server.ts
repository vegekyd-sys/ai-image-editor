import { SEEDANCE_SELECTION, SEEDANCE_FILTER_GUIDANCE, SEEDANCE_RETAKE_FILTER_GUIDANCE } from '../lib/seedance-selection';
import { randomUUID } from 'node:crypto';
import { NANO_BANANA_3_ID, NANO_BANANA_3_MODEL, NANO_BANANA_3_TASKS } from '../lib/nano-banana-3-options';
import { describeIndependentSvgParts, independentSvgPartsSchema } from '../lib/nano-banana-3-layer-options';
import type { DirectNanoBananaLayersInput, deliverDirectNanoBananaLayers } from '../lib/nano-banana-3-direct-layers';
import { NanoBanana3RequestError } from '../lib/models/nano-banana-3';
import { flux31BoundingBoxesSchema } from '../lib/flux31-layout';
import { Flux31ImageError, flux31Endpoint, type Flux31ImageReceipt } from '../lib/models/flux31-image';
import { createImageSubmissionJournal } from '../lib/models/image-submission-journal';
import { imagePricingInput, type ImagePricingInput } from '../lib/billing/image-pricing-policy';
import { createKlingImage4Journal } from '../lib/models/kling-image4-journal';
import { isImageBase64 } from '../lib/models/image-data-url';
import { formatImageCapabilitiesForAgent, getImageModelCapability, normalizeImageModelId, planImageGeneration } from '../lib/image-model-capabilities';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { editImage } from '../lib/skills/edit-image';
import { rotateCamera } from '../lib/skills/rotate-camera';
import { writeVideoScript } from '../lib/skills/write-video-script';
import { createVideo, type CreateVideoInput, type CreateVideoResult } from '../lib/skills/create-video';
import { quoteVideo } from '../lib/billing/media-pricing';
import { native4kQuoteResult, native4kNeedsDisclosure } from '../lib/billing/seedance25-native4k';
import { isSeedance25Native4k, getDefaultVideoModelId, isKling4FamilyModel, resolveProductVideoModelId, resolveRequestedVideoGeneration } from '../lib/video-model-capabilities';
import { getVideoStatus } from '../lib/skills/get-video-status';
import { isSeedance26Retake, RETAKE_MODELS, DEFAULT_RETAKE_MODEL } from '../lib/video-retake-contract';
import { analyzeVideo } from '../lib/skills/analyze-video';
import { createAudio, type CreateAudioResult } from '../lib/skills/create-audio';
import { resolveAudioRoute } from '../lib/audio-model-capabilities';
import type { AudioBillingUsage } from '../lib/billing/audio';
import { getMusicStatus } from '../lib/skills/get-music-status';

/** Resolve image input to data URL or HTTP URL for AI APIs. */
function resolveImage(input: string, allowBareBase64 = false): string {
  if (input.startsWith('data:') || input.startsWith('http')) return input;
  // Local file path — only works in stdio mode (not serverless)
  try {
    const filePath = input.startsWith('file://') ? input.slice(7) : input;
    if (!existsSync(filePath)) {
      if (allowBareBase64 && isImageBase64(input)) return input;
      throw new Error(`File not found: ${filePath}`);
    }
    const buf = readFileSync(filePath);
    const lower = filePath.toLowerCase();
    const mimeType = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : lower.endsWith('.avif')
          ? 'image/avif'
          : 'image/jpeg';
    return `data:${mimeType};base64,${buf.toString('base64')}`;
  } catch (e: unknown) {
    if (e instanceof Error && e.message.startsWith('File not found')) throw e;
    throw new Error(`Cannot resolve image: ${input.slice(0, 100)}. Use a URL or base64 data URL.`);
  }
}

/** In stdio mode, save result to disk. In serverless mode, return base64 in MCP response. */
function formatResult(image: string, message: string, prefix: string, saveToDisk = true) {
  const mimeType = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(image)?.[1] ?? 'image/jpeg';
  const extensions: Record<string, string> = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg' };
  const extension = extensions[mimeType];
  if (!extension) throw new Error('Unsupported generated image MIME type');
  if (!saveToDisk) return { content: [{ type: 'text' as const, text: message }, { type: 'image' as const, data: image.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, ''), mimeType }] };
  // Try to save to disk (stdio mode). If fs is unavailable or cwd is read-only (serverless), return base64.
  try {
    const outDir = join(process.cwd(), 'mcp-output');
    if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
    const raw = image.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    const filename = `${prefix}-${Date.now()}.${extension}`;
    const filePath = join(outDir, filename);
    writeFileSync(filePath, Buffer.from(raw, 'base64'));
    return {
      content: [{ type: 'text' as const, text: `${message}\nSaved to: ${filePath}` }],
    };
  } catch {
    // Serverless: return base64 image in MCP content
    const raw = image.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    return {
      content: [
        { type: 'text' as const, text: message },
        { type: 'image' as const, data: raw, mimeType },
      ],
    };
  }
}

export interface McpServerOptions {
  authenticateStdioAudio?: () => Promise<{ userId: string; keyId: string }>;
  /** Store hosted originals before billing, keeping large base64 payloads out of JSON responses. */
  publishImageOriginal?: (image: string, taskId: string, model: 'kling-image-4.0' | 'seedream-5.5' | 'flux-3.1-image' | typeof NANO_BANANA_3_ID) => Promise<string>;
  canPublishImageLayers?: (projectId: string) => Promise<boolean>;
  deliverImageLayers?: (input: DirectNanoBananaLayersInput) => ReturnType<typeof deliverDirectNanoBananaLayers>;
  /** HTTP user workspace receipt; saved before polling an accepted Seedream task. */
  onSeedream55Receipt?: import('../lib/models/types').GenerateImageRequest['onSeedream55Receipt'];
  /** HTTP clients receive original media bytes; stdio may save to disk. */
  returnImageContent?: boolean;
  submitVideo?: (input: CreateVideoInput, toolName: string) => Promise<CreateVideoResult>;
  storedVideo?: (taskId: string) => Promise<{ videoUrl: string; message: string } | undefined>;
  onVideoStatus?: (taskId: string, status: string, queryFailed?: boolean, videoUrl?: string) => Promise<void>;
  /** Authenticated Makaron owner for private subscription relay routing. */
  userId?: string;
  imageSignal?: AbortSignal;
  /** Called after each tool completes successfully. Used for billing. */
  onToolComplete?: (
    toolName: string,
    model?: string,
    durationMs?: number,
    usage?: { inputTokens: number; outputTokens: number; modelId: string; cacheReadTokens?: number; providerCostUsd?: number; provider?: string },
    meta?: {
      videoDurationSec?: number
      imageCount?: number
      videoModel?: string
      videoResolution?: string
      referenceVideoDurationSec?: number
      videoOperation?: 'generate' | 'edit' | 'extend'
      contentFilter?: boolean
      provider?: string
      /** Provider-neutral audio settlement returned by createAudio. */
      audioUsage?: AudioBillingUsage
      imagePricing?: ImagePricingInput
    },
  ) => void | Promise<void>;
  /** Called before each tool executes. Return false to reject (insufficient credits). */
  onToolStart?: (toolName: string, model?: string, meta?: Partial<ImagePricingInput>) => Promise<{ allowed: boolean; message?: string }>;
  /** Called only before a Grok personal-plan request safely falls back to the paid API. */
  onBeforeGrokApiFallback?: (toolName: string, model?: string) => Promise<void>;
}

export function createMakaronMcpServer(options?: McpServerOptions) {
  // Hosted calls own reservation/idempotency. Local stdio still must disclose
  // the live configured total before a native 4K supplier POST.
  const submitVideoWithQuote = async (input: CreateVideoInput, toolName: string): Promise<CreateVideoResult> => {
    if (options?.submitVideo) return options.submitVideo(input, toolName);
    if (!isSeedance25Native4k(input.videoModel, input.videoResolution)) return createVideo(input);
    let disclosure: ReturnType<typeof native4kQuoteResult> | undefined;
    const result = await createVideo({ ...input, onBeforeProviderSubmit: async usage => {
      const quote = await quoteVideo(usage);
      if (native4kNeedsDisclosure(quote, input.maxCredits)) {
        disclosure = native4kQuoteResult(quote);
        throw new Error(disclosure.message);
      }
    } });
    return disclosure ?? result;
  };
  const server = new McpServer({
    name: 'makaron',
    version: '1.0.0',
  });

  server.tool(
    'makaron_edit_image',
    `Edit or generate an image using AI. Supports skill templates for different editing styles.

${formatImageCapabilitiesForAgent()}

When skill is set, the caller reads the skill prompt and supplies its instructions in editPrompt.
Input image can be a local file path (stdio), URL, or base64 data URL. Kling Image 4.0, Seedream 5.5 and FLUX 3.1 Image require uploaded public HTTPS originals (the CLI uploads local files automatically). Omit image for text-to-image generation.
Nano Banana 3 layer requests return structuredContent plus the original media links. Use nanoBananaTask=layers for a PNG stack or outputFormat=svg for an SVG document. Pass projectId to also save an editable canvas. Generation timing varies; report actual completion. Unknown submissions are never repeated. An independently assessed benign-character request may use one compatible alternate after a terminal provider refusal; callers must not add retries.`,
    {
      image: z.string().nullish().describe('Input image: local file path, URL, or base64 data URL. Omit for text-to-image generation.'),
      editPrompt: z.string().describe('For design/product/layout tasks, pass the user request verbatim in its original language with concise prior feedback. For ordinary edits, use specific English editing instructions'),
      skill: z.enum(['enhance', 'creative', 'wild', 'captions']).nullish().describe('Activate a skill template for structured editing'),
      model: z.string().nullish().describe('Explicit image model preference; otherwise omit for Auto. Unknown IDs use Auto, Flare first. See the generated Image Model Capability table.'),
      isNsfw: z.boolean().nullish().describe('Caller/Agent-assessed NSFW input; routes directly to Qwen Spicy.'),
      benignCharacterContent: z.boolean().nullish().describe('True only for independently assessed harmless nonsexual fictional-character artwork, including all supplied images. Enables one compatible alternate after a terminal refusal. Omit for unsafe/uncertain content, NSFW or a user requiring only one model. A refusal does not establish copyright or NSFW.'),
      referenceImages: z.array(z.string()).nullish().describe('Additional reference images (GPT Image 2.6 support up to 16 total inputs including the base). Put the original photo here when restoring face/color/details from it.'),
      imageQuality: z.enum(['auto', 'low', 'medium', 'high']).nullish().describe('GPT Image 2.6 rendering quality (default low). For explicit FLUX 3.1 Image, low or omission selects Fast; high selects Quality.'),
      imageReasoningEffort: z.enum(['low', 'medium', 'high']).nullish().describe('GPT Image 2.6 fal reasoning effort, separate from rendering quality. Default high.'),
      outputFormat: z.enum(['png', 'jpeg', 'webp', 'gif', 'svg']).nullish().describe('GPT Image 2.6 defaults to JPEG for fully opaque images and PNG for images with any transparency. FLUX 3.1 Image defaults to JPEG and also supports PNG. Seedream 5.5 supports PNG (default) and JPEG, with transparency in PNG only. GIF preserves animation. Nano Banana 3 SVG preserves editable text and layers, including for source edits. GPT Image 2.6 SVG is vector text-to-image only.'),
      frameCount: z.number().int().min(2).max(16).nullish().describe('GIF frames 2–16, default 9. Square frames are 960px up to 9 frames, 816px for 10–12, 720px for 13–16.'),
      frameDurationMs: z.number().int().min(20).max(2000).multipleOf(10).nullish().describe('GIF milliseconds per frame, default 200, in steps of 10.'),
      gifFrameSize: z.enum(['sticker', 'full']).nullish().describe('GIF frame canvas: sticker ~512px frames (about half cost, for chat stickers/memes), full largest frames (default).'),
      imageResolution: z.string().nullish().describe('Output resolution preference; Nano Banana 3 uses 1K/2K/4K/8K or WIDTHxHEIGHT. Kling Image 4.0 uses 2K/4K/8K (default 2K), or Seedream 5.5 1K/1.5K/2K/3K; other models commonly use 1K/2K/4K. GPT Image 2.6 and Nano Banana 2.1 support native high resolution; the capability table governs ratio/size limits and priority. Unsupported preferences relax before submission, including NSFW Spicy requests.'),
      midjourney: z.object({
        speed: z.enum(['fast', 'draft']).optional(), quality: z.enum(['standard', 'hd']).optional(),
        styleReferences: z.array(z.string()).max(20).optional(), styleWeight: z.number().int().min(0).max(1000).optional(),
        stylize: z.number().int().min(0).max(1000).optional(), chaos: z.number().int().min(0).max(100).optional(),
        seed: z.number().int().min(0).max(4294967295).optional(), raw: z.boolean().optional(),
      }).nullish().describe('Only for explicit mj-v8.2. Fast 4 / Draft 24 / HD 4 candidates. Style references require public HTTPS URLs. HD regenerates, not lossless upscaling. The natural-language brief is converted automatically.'),
      aspectRatio: z.string().nullish().describe('Target aspect ratio e.g. "4:5", "1:1", "16:9"'),
      flux31BoundingBoxes: flux31BoundingBoxesSchema.optional().describe('FLUX 3.1 Image layout for explicit model flux-3.1-image. Add at most 32 boxes with normalized 0–1 edges. Use box for placement. To move or remove a reference object use its zero-based source_image_index, source_box and optional target_box. Refer to a labeled object as <label> in editPrompt.'),
      nanoBananaTask: z.enum(NANO_BANANA_3_TASKS).optional().describe('Nano Banana 3, one source image. Use upscale, ordered PNG layers, depth (estimated metric rainbow) or normal (camera-space RGB). Maps default to 2K PNG and high reasoning. Omit masks, references and aspect ratio.'),
      projectId: z.string().uuid().optional().describe('Optional owned Makaron project for a Nano Banana 3 PNG stack or SVG editable canvas. Omit for standalone assets.'),
      independentSvgParts: independentSvgPartsSchema.optional().describe('Nano Banana 3 SVG only. Give exact layer-... group IDs and display labels for children that must move independently inside a parent.'),
      maskImage: z.string().optional().describe('Nano Banana 3 binary PNG mask, same dimensions as the opaque base. White is edited and black is preserved.'),
      imageRequestId: z.string().uuid().optional().describe('Required for hosted Nano Banana 3, Kling Image 4.0 and FLUX 3.1 Image: stable UUID per generation. Reuse on retry; the server never repeats an accepted or uncertain paid POST.'),
      background: z.enum(['auto', 'opaque', 'transparent']).nullish().describe('Output background preference. Set transparent for cutout/alpha assets. Explicit Kling Image 4.0 rejects transparent backgrounds and unsupported resolutions without fallback; see the capability table.'),
    },
    async (params) => {
      try {
        const plan = planImageGeneration({ image: params.image ?? undefined, references: params.referenceImages?.map(url => ({ url, role: 'reference' })), prompt: params.editPrompt, model: params.model ?? undefined, background: params.background ?? undefined, category: params.skill ?? undefined, aspectRatio: params.aspectRatio ?? undefined, imageResolution: params.imageResolution ?? undefined, imageQuality: params.imageQuality ?? undefined, imageReasoningEffort: params.imageReasoningEffort ?? undefined, outputFormat: params.outputFormat ?? undefined, frameCount: params.frameCount ?? undefined, frameDurationMs: params.frameDurationMs ?? undefined, gifFrameSize: params.gifFrameSize ?? undefined, flux31BoundingBoxes: params.flux31BoundingBoxes, maskImage: params.maskImage, nanoBananaTask: params.nanoBananaTask, isNsfw: params.isNsfw ?? undefined, midjourney: params.midjourney ?? undefined });
        const layerFormat = plan.model === NANO_BANANA_3_ID
          ? plan.request.outputFormat === 'svg' ? 'svg' : plan.request.nanoBananaTask === 'layers' ? 'png' : undefined
          : undefined;
        if (params.projectId && (!layerFormat || !options?.deliverImageLayers || !await options.canPublishImageLayers?.(params.projectId))) {
          return { isError: true, content: [{ type: 'text' as const, text: 'Layer publication requires an owned project and Nano Banana 3 SVG or PNG layers. Nothing was submitted.' }] };
        }
        if (params.independentSvgParts?.length && layerFormat !== 'svg') {
          return { isError: true, content: [{ type: 'text' as const, text: 'Independent SVG parts require Nano Banana 3 SVG output.' }] };
        }
        const imageInputCount = (plan.request.image ? 1 : 0) + (plan.request.references?.length ?? 0);
        const imagePricing = imagePricingInput(plan.request);
        // Credit check before execution
        if (options?.onToolStart) {
          const check = await options.onToolStart('makaron_edit_image', plan.model, imagePricing);
          if (!check.allowed) return { isError: true, content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
        }
        if (plan.model === 'kling-image-4.0' && (!options?.userId || !params.imageRequestId || !options.publishImageOriginal)) return { isError: true, content: [{ type: 'text' as const, text: 'Kling Image 4.0 requires an authenticated hosted user and a stable imageRequestId UUID. Nothing was submitted.' }] };
        const klingJournal = plan.model === 'kling-image-4.0'
          ? createKlingImage4Journal(options!.userId!, params.imageRequestId!) : undefined;
        if (plan.model === 'flux-3.1-image' && (!options?.userId || !params.imageRequestId || !options.publishImageOriginal)) {
          return { isError: true, content: [{ type: 'text' as const, text: 'FLUX 3.1 Image requires an authenticated hosted user and a stable imageRequestId UUID.' }] };
        }
        const flux31Journal = plan.model === 'flux-3.1-image'
          ? createImageSubmissionJournal<Flux31ImageReceipt>('flux31-image', options!.userId!, params.imageRequestId!,
            (message, taskId) => new Flux31ImageError(message, taskId)) : undefined;
        // Older hosted clients let Auto pick the model and may omit a submission ID.
        const nanoRequestId = params.imageRequestId ?? (plan.model === NANO_BANANA_3_ID
          && !layerFormat && !params.nanoBananaTask && !params.maskImage
          && normalizeImageModelId(params.model) !== NANO_BANANA_3_ID ? randomUUID() : undefined);
        if (plan.model === NANO_BANANA_3_ID && (!options?.userId || !nanoRequestId || !options.publishImageOriginal)) {
          return { isError: true, content: [{ type: 'text' as const, text: 'Nano Banana 3 requires an authenticated hosted user and a stable imageRequestId UUID.' }] };
        }
        const nanoBanana3Journal = plan.model === NANO_BANANA_3_ID
          ? createImageSubmissionJournal('nano-banana-3', options!.userId!, nanoRequestId!,
            (message, taskId) => new NanoBanana3RequestError(message, taskId)) : undefined;
        const t0 = Date.now();
        const allowBareBase64 = plan.model === 'gemini-2.1' || plan.model === NANO_BANANA_3_ID;
        const image = params.image ? resolveImage(params.image, allowBareBase64) : undefined;
        const wrappedPrompt = getImageModelCapability(plan.model).promptMode !== 'edit' ? params.editPrompt : `Directly GENERATE the edited image based on this request. Do NOT output text descriptions — output ONLY the image.\n\nRequest: ${params.editPrompt}`;

        const ctx = {
          currentImage: image,
          referenceImages: params.referenceImages?.map(reference => resolveImage(reference, allowBareBase64)),
        };

        const artworkInstructions = describeIndependentSvgParts(params.independentSvgParts ?? []);
        const result = await editImage(
          {
            editPrompt: artworkInstructions ? `${wrappedPrompt}\n\n${artworkInstructions}` : wrappedPrompt,
            ...klingJournal,
            flux31Journal, flux31BoundingBoxes: params.flux31BoundingBoxes,
            nanoBanana3Journal, nanoBananaTask: params.nanoBananaTask,
            maskImage: params.maskImage ? resolveImage(params.maskImage, allowBareBase64) : undefined,
            midjourney: params.midjourney ?? undefined,
            skill: params.skill ?? undefined,
            preferredModel: params.model ?? undefined,
            isNsfw: params.isNsfw ?? undefined,
            benignCharacterContent: params.benignCharacterContent ?? undefined,
            signal: options?.imageSignal,
            onSeedream55Receipt: options?.onSeedream55Receipt,
            beforeImageRecovery: async request => !options?.onToolStart || (await options.onToolStart('makaron_edit_image', request.model, imagePricingInput(request))).allowed,
            aspectRatio: params.aspectRatio ?? undefined,
            imageQuality: params.imageQuality ?? undefined, imageReasoningEffort: params.imageReasoningEffort ?? undefined, outputFormat: params.outputFormat ?? undefined, frameCount: params.frameCount ?? undefined, frameDurationMs: params.frameDurationMs ?? undefined, gifFrameSize: params.gifFrameSize ?? undefined,
            imageResolution: params.imageResolution ?? undefined,
            background: params.background ?? undefined,
          },
          ctx,
        );

        if (!result.success || !result.image) {
          return { isError: true, content: [{ type: 'text' as const, text: result.message }] };
        }
        if (layerFormat && result.usedModel === NANO_BANANA_3_ID && result.taskId && options?.deliverImageLayers) {
          const delivery = await options.deliverImageLayers({
            taskId: result.taskId, requestId: params.imageRequestId!, format: layerFormat,
            images: result.images ?? [result.image], svgPreview: result.svgPreview, sourceImage: image,
            supplierCostUsd: result.usage?.providerCostUsd, projectId: params.projectId, independentParts: params.independentSvgParts,
          });
          await options.onToolComplete?.('makaron_edit_image', result.usedModel, Date.now() - t0, result.usage, { imagePricing });
          const detail = delivery.project?.status === 'published' ? ` Edit in Makaron: ${delivery.project.url}`
            : delivery.project?.status === 'failed' ? ` ${delivery.project.message}` : '';
          return {
            structuredContent: delivery,
            content: [
              { type: 'text' as const, text: `Nano Banana 3 returned ${layerFormat.toUpperCase()} layers. Google request: ${result.taskId}.${detail}` },
              ...delivery.assets.map(({ name, url, mimeType }) => ({ type: 'resource_link' as const, name, uri: url, mimeType })),
            ],
          };
        }
        if (result.usedModel === NANO_BANANA_3_ID && result.taskId && options?.publishImageOriginal) {
          const publish = options.publishImageOriginal;
          const images = result.images ?? [result.image];
          const resources = await Promise.all(images.map(async (data, index) => {
            const mimeType = /^data:(image\/[a-z+]+);/.exec(data)?.[1];
            if (!mimeType) throw new Error('Nano Banana 3 returned an unsupported image format.');
            const extension = mimeType === 'image/svg+xml' ? 'svg' : mimeType === 'image/jpeg' ? 'jpg' : 'png';
            const name = `${result.taskId}${images.length > 1 ? `-layer-${index + 1}` : ''}`;
            return { type: 'resource_link' as const, name: `nano-banana-3-${name}.${extension}`,
              uri: await publish(data, name, NANO_BANANA_3_ID), mimeType };
          }));
          await options.onToolComplete?.('makaron_edit_image', result.usedModel, Date.now() - t0, result.usage, { imagePricing });
          return { content: [{ type: 'text' as const, text: `${result.message} (model: ${result.usedModel}). Provider: Google; model: ${NANO_BANANA_3_MODEL}; request: ${result.taskId}.` }, ...resources] };
        }
        // Leave headroom for the MCP envelope under the 4.5 MB hosted response limit.
        const originalModel = result.usedModel;
        const publishOriginal = originalModel === 'kling-image-4.0'
          || ((originalModel === 'flux-3.1-image' || originalModel === 'seedream-5.5') && result.image.length > 4_000_000);
        const originalUrl = publishOriginal && options?.publishImageOriginal && result.taskId
          ? await options.publishImageOriginal(result.image, result.taskId, originalModel)
          : undefined;
        await options?.onToolComplete?.('makaron_edit_image', result.usedModel, Date.now() - t0, result.usage, { imagePricing });
        const receiptInfo = result.usedModel === 'flux-3.1-image' && result.taskId
          ? ` Provider: bfl; provider model: ${flux31Endpoint(plan.request.imageQuality)}; task: ${result.taskId}.`
          : result.usedModel === 'kling-image-4.0' && result.taskId ? ` Provider: fal; provider model: kling/v4/${imageInputCount ? 'image-to-image' : 'text-to-image'}; task: ${result.taskId}.` : result.usedModel === 'seedream-5.5' && result.taskId ? ` Provider: evolink; provider model: doubao-seedream-5.5; task: ${result.taskId}.` : '';
        const msg = (result.usedModel
          ? `${result.message} (model: ${result.usedModel})`
          : result.message) + receiptInfo;
        if (originalUrl) {
          const jpeg = result.image.startsWith('data:image/jpeg;');
          const prefix = result.usedModel === 'kling-image-4.0' ? 'kling-image4' : result.usedModel === 'flux-3.1-image' ? 'flux31-image' : 'seedream55';
          return { content: [
            { type: 'text' as const, text: msg },
            { type: 'resource_link' as const, name: `${prefix}-${result.taskId}.${jpeg ? 'jpg' : 'png'}`, uri: originalUrl, mimeType: jpeg ? 'image/jpeg' : 'image/png' },
          ] };
        }
        const images = result.images ?? [result.image];
        if (images.length === 1) return formatResult(result.image, msg, 'edit', !options?.returnImageContent);
        // Preserve every candidate; one onToolComplete call bills the whole batch once.
        return { content: images.flatMap((image, index) => formatResult(image, `${msg} Candidate ${index + 1}/${images.length}.`, `edit-${index + 1}`, !options?.returnImageContent).content) };

      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP edit_image error]', msg);
        return { isError: true, content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_rotate_camera',
    `Rotate the virtual camera around the subject to show a different perspective.

Parameters:
- azimuth: horizontal rotation (0=front, 45=front-right, 90=right, 135=back-right, 180=back, 225=back-left, 270=left, 315=front-left)
- elevation: vertical angle (-30=low angle, 0=eye level, 30=elevated, 60=high angle)
- distance: zoom level (0.6=close-up, 1.0=medium, 1.4=wide shot)

Uses fal's Qwen Image Edit 2511 Multiple-Angles LoRA to regenerate the image from the requested camera angle.`,
    {
      image: z.string().describe('Input image: local file path, URL, or base64 data URL'),
      azimuth: z.number().min(0).max(360).describe('Horizontal rotation degrees'),
      elevation: z.number().min(-30).max(60).describe('Vertical angle degrees'),
      distance: z.number().min(0.6).max(1.4).describe('Zoom distance'),
    },
    async (params) => {
      try {
        if (options?.onToolStart) {
          const check = await options.onToolStart('makaron_rotate_camera');
          if (!check.allowed) return { content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
        }
        const t0 = Date.now();
        const image = resolveImage(params.image);
        const result = await rotateCamera(
          { azimuth: params.azimuth, elevation: params.elevation, distance: params.distance },
          { currentImage: image },
        );

        if (!result.success || !result.image) {
          return { content: [{ type: 'text' as const, text: result.message }] };
        }
        await options?.onToolComplete?.('makaron_rotate_camera', undefined, Date.now() - t0);
        return formatResult(result.image, result.message, 'rotate');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP rotate_camera error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_write_video_script',
    `Analyze 1-7 images and write a cinematic video script optimized for Kling VIDEO 3.0 Omni.

Returns a shot-by-shot script with <<<media_N>>> references, camera directions, sound cues, and timing.
The script follows Kling prompt format and can be passed directly to makaron_create_video.

Tips:
- Provide 3-7 images for best results (more variety = better story)
- Images are referenced as <<<media_1>>>, <<<media_2>>> etc. in order
- Optional userRequest lets you guide the style/mood/story direction
- Script generation takes ~30-60s (AI analyzes all images)
- Images can be URLs or base64 data URLs`,
    {
      images: z.array(z.string()).min(1).max(7).describe('Images: URLs or base64 data URLs (1-7)'),
      userRequest: z.string().nullish().describe('Optional style/mood/story direction'),
      language: z.enum(['en', 'zh']).nullish().describe('Script language (default: en)'),
    },
    async (params) => {
      try {
        if (options?.onToolStart) {
          const check = await options.onToolStart('makaron_write_video_script');
          if (!check.allowed) return { content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
        }
        const t0 = Date.now();
        const resolvedImages = params.images.map((img) => resolveImage(img));
        const result = await writeVideoScript({
          images: resolvedImages,
          userRequest: params.userRequest ?? undefined,
          language: params.language ?? 'en',
        });

        if (result.success) {
          await options?.onToolComplete?.('makaron_write_video_script', result.usage?.modelId, Date.now() - t0, result.usage);
        }
        return { content: [{ type: 'text' as const, text: result.success
          ? `${result.message}\n\nTitle: ${result.title}\n\n${result.script}`
          : result.message }] };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP write_video_script error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_retake_video',
    SEEDANCE_SELECTION + ' Replace a numeric interval in one video and automatically return the complete video. Grok edits selections <=8.5s with source video only, Google Omni edits selections <=15s, and MiniMax H3 rebuilds via video references. These models have no native endpoint locks in Retake. Wan 3.0 Standard/Prime can rebuild the interval via reference-guided generation, without native endpoint locks. HappyWan Standard uses native Alibaba Model Studio edit at 480p/720p/1080p, with at least 2s of source and context and no exact frame locks. Explicit seedance-2.6 and seedance-2.6-flash use native EvoLink video editing with a source and context of at least 4s, 720p by default, 1080p or standard-only 4k. Preserve original sound by default or generate sound inside the selection. Use up to six creative reference images. No exact final or middle frame lock. Seedance 2.5 Flash: source >=4s, 480p/720p, original or generated selected audio; no exact final/middle-frame locks. Default Kling 4.0 at 720p, source >=3s, original audio only (kling-4-flash: same rules, 720p, lower cost, explicit opt-in); choose another supported model explicitly for generated audio. Original audio and total duration are preserved. Poll makaron_get_video_status with the root taskId; do not submit again to retry delivery. Seconds use the original source timebase.',
    {
      video_url: z.string().url(),
      start: z.number().nonnegative(),
      end: z.number().positive(),
      prompt: z.string().min(1),
      model: z.enum(RETAKE_MODELS).default(DEFAULT_RETAKE_MODEL),
      video_resolution: z.enum(['480p','720p','768p','1080p','4k']).optional().describe('Retake output quality. Seedance 2.6 supports 720p/1080p plus 4k on standard only. HappyWan supports 480p/720p/1080p, Seedance 2.5 Flash supports 480p/720p.'),
      reference_images: z.array(z.string().url()).max(6).optional().describe('Creative image URLs for Seedance 2.6 Retake, referenced in the prompt as @image1, @image2, etc. The original video is @video1.'),
      content_filter: z.boolean().optional().describe(SEEDANCE_RETAKE_FILTER_GUIDANCE),
      max_credits: z.number().int().positive().optional().describe('Optional approved HappyWan or Seedance 2.6 charge ceiling covering both the source context and output.'),
      audio_mode: z.enum(['original','generated']).default('original').describe('original keeps the complete source soundtrack; generated replaces only selected sound with synchronized generated audio.'),
      project_id: z.string().uuid().optional(),
      request_id: z.string().uuid().optional(),
    },
    async ({ video_url, start, end, prompt, model, video_resolution, reference_images, content_filter, max_credits, audio_mode, project_id, request_id }) => {
      try {
        if (!options?.userId || !options.submitVideo) throw new Error('Retake requires authenticated hosted video submission.');
        if (video_resolution === '4k' && model !== 'seedance-2.6') throw new Error('4k Retake requires standard Seedance 2.6.');
        if (reference_images?.length && !isSeedance26Retake(model)) throw new Error('Retake reference_images requires Seedance 2.6 or Flash.');
        if (content_filter === false && model !== 'seedance-2.6') throw new Error('Mature Mode for Retake requires Seedance 2.6 Standard.')
        const result = await options.submitVideo({ contentFilter: content_filter, images: reference_images ?? [], script: prompt, videoUrl: video_url,
          retake: { start, end, ...(audio_mode === 'generated' ? {audioMode:audio_mode} : {}) }, videoModel: model, videoResolution: video_resolution, maxCredits: max_credits, projectId: project_id, billingRequestId: request_id,
        }, 'makaron_retake_video');
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: !result.success };
      } catch (e) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ success: false, message: e instanceof Error ? e.message : String(e) }) }], isError: true };
      }
    },
  );

  server.tool(
    'makaron_create_video',
    `Submit a video rendering task. Returns a taskId for polling.

IMPORTANT:
- SeeDance, Wan 3.0, Gemini Omni 1.2, MiniMax H3, and MiniMax H3 Max support native text-to-video with no images. fal H3 Turbo (minimax-h3-max) accepts at most one start image for image-to-video. fal H3 Max (fal-h3-max) uses reference-to-video for any image/video/audio input: up to 9 images + 3 videos + 3 audios, 12 total; audio-only input is not supported.
- EvoLink Seedance reference images must be JPEG/PNG/WebP, width and height each 300-6000px, aspect ratio 0.4-2.5, and <=30MB each. Input errors distinguish too_small, too_large, invalid_aspect_ratio, unsupported_format, and unreadable. NON_RETRYABLE means the same URL must not be resubmitted; prepare a new compliant URL or replace the source first.
- Explicit redberry-1.0 and redberry-1.0-turbo (MioRouter): generate 2–15 whole seconds, 720p (default) or 1080p. Text, image-to-video with one or two frames alone, or references (7 images, 10 videos and 10 audios, 2–45s per clip and per type total). Turbo also supports native 4k SDR and 4k-hdr. Disclose the full 4K quote before submitting.
- happywan — Alibaba Model Studio Standard, 480p/720p/1080p, integer 2–45s. Text or up to 50 images, 10 videos and 10 audio references. Use generate, source-length edit, or forward extend (only video inputs, returns the new segment). The first video is the edit/extend source. Optional native audio.
- Explicit magi-2.5 via EvoLink generates 1080p, 4–30 whole seconds (default 5), synced audio by default. Require a nonblank prompt (≤20,000 characters and 60,000 UTF-8 bytes). Omit media for text. Default feature references allow 50 images, 10 videos, 10 WAV/MP3 clips, each video/audio 2–30s and ≤30s combined per kind. Video input seconds add credits. For continuation or changes generate a new shot from feature references, without typed edit/extend, base or automatic stitching. Never substitute another model.
- Explicit magi-2 uses Sand AI via EvoLink at 1080p, integer 4–30s (default 5s). Omit media for text-to-video, or combine up to 10 images, 5 videos and 5 audio clips as feature references. Videos and WAV/MP3 audio are 2–30s each and ≤30s combined per media kind. Use <<<audio_N>>> to assign audio references. Use generate and always provide a non-blank script of at most 15,000 characters.
- When images are provided, script should use <<<media_N>>> format (from makaron_write_video_script output). Text-to-video scripts should not invent media markers.
- ${SEEDANCE_SELECTION}
- Default model is kling-4-flash (Kling 4.0 Flash, 720p, integer 3-20s). Kling 4.0 / Flash scripts must be 2500 characters or fewer, markers included; reference videos may be written as <<<video_N>>>. Without an explicit model, use seedance-2.5 for 21-30s and kling-4 for 1080p.
- Video timing depends on the selected model: Kling 4.0 Flash usually finishes in about 1-2 minutes; fal H3 Turbo and fal H3 Max usually finish in tens of seconds; Max with video references may take around 1-2 minutes. Queue and saving time can vary; other providers may take 3-5 minutes; Grok is optimized for substantially faster generation; Gemini Omni is usually around 30-70 seconds plus Storage handoff. Use makaron_get_video_status to poll and measure the actual elapsed time.
- Duration: omit for smart mode. fal H3 Max supports integer 5-15s; fal H3 Turbo supports exactly 5/10/15s. Both default to 5s. Seedance 2.5 supports 4-30s; Wan 3.0 supports 2-30s; SeeDance 2.0 and MiniMax H3 support 4-15s; Kling 4.0 supports integer 3-30s in one call (Flash 3-20s); Grok 1.5 supports 1-15s; Gemini Omni supports 3-15s.
- Resolution: omit or use "auto" for the selected model default. wan-3.0 and wan-3.0-prime expose 480p/720p/1080p/2k/4k; 2k/4k automatically use the matching FlashVSR/Pro endpoint. fal-h3-max supports 480p/768p/1080p, default 768p; 1080p uses latent refinement from 768p. minimax-h3-max uses the Turbo route and supports only 480p/768p; minimax-h3 supports 768p/2k and defaults to 768p. Gemini Omni supports 360p/720p/1080p/4k; Seedance 2.5 supports 480p/720p; Grok text-to-video supports 480p/720p/1080p and caps image/voice references at 720p.
- Seedance 2.5 accepts up to 30 image, 10 video, and 10 audio references, plus dedicated edit/extend modes. Gemini Omni accepts one timeline/external video and can extend it forward for 3-10 seconds (10 seconds by default).

Models:
- seedance-fast — SeeDance 2.0 Fast via Evolink, 480p/720p, default 720p
- seedance-mini — SeeDance 2.0 Mini via Evolink, lower-cost 480p/720p route for drafts and multi-size tests
- seedance — SeeDance 2.0 standard via Evolink, supports 480p/720p/1080p
- seedance-2.5-eco — Seedance 2.5 480p then automatic ByteDance Fast enhancement to 720p, 1080p (API default), 2K or 4K, one root task; lower cost than native HD.
- seedance-2.5-flash — EvoLink 4–30s, 480p/720p (default720p), 10 images/5 videos/5 audios, reference generation or edit (source 4–30s). No extend, draft, MOV or web search. First/last-frame mode requires imageWorkflow=image-to-video with1–2 images.
- seedance-2.5 — public default remains Eco; use seedance-2.5-native explicitly for native480p(default)/720p/1080p/4k EvoLink generation, edit and extend. Native4K is not enhancement; native1080p/4k MP4 uses10bit HEVC and requires compatible playback.
- wan-3.0 — Wan 3.0 via MioRouter, 2-30s, 480p/720p/1080p/2k/4k, native audio, up to 10 image + 5 video + 5 audio feature references; 2k/4k use FlashVSR automatically
- wan-3.0-prime — Wan 3.0 Prime fast tier via MioRouter with the same duration, resolutions, and reference limits; 2k/4k use Prime FlashVSR automatically
- grok — one Makaron selector with split xAI routing: Grok Imagine Video 1.5 for text generation (up to 1080p) or feature/reference generation (1-7 images or preset voices, up to 720p, native audio), and Grok Imagine Video for one-video edit/extend (up to 720p)
- google-omni — Gemini Omni 1.2 Flash via Google, fast 3-15s text/image/video generation, editing, and forward extension with multi-speaker dialogue, 360p/720p/upscaled 1080p/4k, up to 6 image references without a video reference, one video reference for edit/extend, native generated audio, no uploaded audio references
- minimax-h3 — MiniMax H3 direct API, native text-to-video plus up to 9 image / 3 video / 3 audio references, 4-15s, public 768p/2K, default 768P
- seedance-2.6-flash via EvoLink supports 720p/1080p, 10 images, 5 videos and 5 audios, edit with one video, extend with one video alone. Otherwise same as standard. Explicit seedance-2.6 via EvoLink supports 4–30 whole seconds, 720p/1080p/4k, optional sound, up to 30 images, 10 MP4 and 10 MP3/WAV references (30s total per time-based modality). Edit follows the first video, extend adds new footage.
- muse-video-2 — Meta, 720p with sound, 4–30 whole seconds. Up to 20 images, 5 audio clips and 5 videos (each ≥4s, total ≤30s). Use @Image1, @Audio1, @Video1. Edit or continue one source with extend (new clip only).
- kling-4.5 — Kling 4.5 Preview, 3–45s, 480p draft or 1080p. Text, JPG/PNG start or ordered start/end pair. For 1–9 reference images set imageWorkflow=reference-to-video and use @Image1, @Image2 etc. in images array order.
- kling-4 — Kling 4.0 via EvoLink: text or image/video references, integer 3–30s, 720p/1080p; editing preserves source audio.
- kling-4-flash (default) — Kling 4.0 Flash via EvoLink: faster Kling 4.0; same inputs (text, up to 10 images / 5 videos, typed edit), integer 3–20s, 720p only, reference/source video <=20s total. Never substitute it for kling-4 or vice versa.
- fal-h3-max — FAL H3 Max, native T2V or image/video/audio R2V, integer 5–15s, 480p/768p/1080p default 768p. Up to 9 images + 3 videos + 3 audios, 12 total. Video/audio each 2–15s and modality total <=15s. Use generate plus feature references for video modifications.
- minimax-h3-max — fal H3 Turbo faster-than-real-time route, native text-to-video or exactly one start-image image-to-video, exactly 5/10/15s, 480p/768p, default native 768p; no reference video/audio yet
- sync-lipsync-v3 — exact replacement-audio lip sync; requires exactly one source video and one audio URL, preserves source framing and the supplied audio

Example script format:
Shot 1 (2s): Wide shot, <<<media_1>>> ...
Shot 2 (3s): Close-up, <<<media_2>>> ...
Style: Cinematic, warm golden light.`,
    {
      draftTaskId: z.string().min(1).optional().describe('Kling 4.5 only. Promote your completed Makaron 480p task before its reported expiration. Choose 1080p and no images. Separate charge.'),
      endFrameOnly: z.literal(false).optional().describe('Omit. A last frame requires a first frame.'),
      script: z.string().describe('Video script using <<<media_N>>> markers. Required and non-blank on every MAGI-2 route.'),
      maxCredits: z.number().int().positive().optional().describe('MAGI-2.5 and HappyWan accept an optional preflight credit ceiling. For Native 4K, omit first for a no-charge total quote. Disclose the total Makaron credits before setting this ceiling. Only explicit native 4K or explicit Native + 4K selection qualifies, never ordinary/HD requests or automatic failure recovery.'),
      billingRequestId: z.string().uuid().optional().describe('Optional stable request UUID. Reuse when retrying the same billed submission to avoid duplicate charges/jobs.'),
      images: z.array(z.string().url()).max(50).default([]).describe('Optional public image URLs. HappyWan accepts up to 50; Seedance 2.5 accepts up to 30.'),
      videoUrls: z.array(z.string().url()).max(10).optional().describe('Public reference video URLs. Sync Lipsync v3 requires exactly one; Seedance 2.5 accepts up to 10 with 30 seconds combined.'),
      audioUrls: z.array(z.string().url()).max(10).optional().describe('Public reference audio URLs. Sync Lipsync v3 requires exactly one replacement track; Seedance 2.5 accepts up to 10.'),
      referenceVoiceIds: z.array(z.string()).max(3).optional().describe('Grok Imagine Video 1.5 preset voice ids (up to 3), such as eve or leo. These are provider voice names, not uploaded audio URLs.'),
      referenceVideoDuration: z.number().positive().optional().describe('Known source-video duration in seconds. Pass this for Grok edit/extend so duration validation and input-video billing match the actual source.'),
      duration: z.number().optional().describe('Requested output seconds. Auto generation uses Kling 4 Flash through 20s, Seedance 2.5 Eco at 21–30s, and HappyWan at 31–45s. HappyWan accepts whole 2–45s. fal H3 Max accepts integer 5-15s; fal H3 Turbo accepts exactly 5/10/15s. Both default to 5s. Seedance 2.5 accepts 4-30s; Wan 3.0 accepts 2-30s; SeeDance 2.0 and MiniMax H3 accept 4-15s; Kling 4.0 accepts integer 3-30s; Kling 4.0 Flash accepts integer 3-20s.'),
      aspectRatio: z.enum(['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '3:2', '2:3']).optional().describe('Aspect ratio. Use auto/adaptive or a provider-supported ratio. Seedance supports 21:9. Grok reference-to-video supports fixed provider ratios.'),
      videoModel: z.enum(['auto', 'seedance-2.6', 'seedance-2.6-flash', 'muse-video-2', 'kling-4.5', 'seedance-fast', 'seedance-mini', 'seedance', 'seedance-2.5', 'seedance-2.5-flash', 'seedance-2.5-eco', 'seedance-2.5-native', 'wan-3.0', 'wan-3.0-prime', 'redberry-1.0', 'redberry-1.0-turbo', 'kling-4', 'kling-4-flash', 'magi-2.5', 'magi-2', 'happywan', 'grok', 'google-omni', 'minimax-h3', 'minimax-h3-max', 'fal-h3-max', 'sync-lipsync-v3']).optional().describe('Video model. Omit or use auto to choose by requested generation duration. Explicit IDs use their own limits. FAL H3 Max supports image/video/audio reference-to-video at 768p. Wan exposes wan-3.0 and wan-3.0-prime; minimax-h3-max is the near-real-time T2V/single-image I2V route and does not accept reference video or audio.'),
      videoResolution: z.enum(['auto', '360p', '480p', '720p', '768p', '1080p', '2k', '4k', '4k-hdr']).optional().describe('Shared output-resolution control for every video model. Seedance2.5-native supports480p/720p/1080p/4k without enhancement; native1080p/4k MP4 requires HEVC playback. fal H3 Turbo supports 480p/768p and defaults to native 768p; MiniMax H3 supports 768p/2k; other capabilities follow the selected model.'),
      operation: z.enum(['generate', 'edit', 'extend']).optional().describe('Typed operation. Seedance 2.6, Muse Video 2, Grok, Gemini Omni, and Seedance 2.5 support edit/extend; both require videoUrls. Grok and Omni extend forward only.'),
      imageWorkflow: z.enum(['reference-to-video', 'image-to-video']).optional().describe('Kling 4.5 uses reference-to-video for 1–9 ordered images, otherwise boundary frames. With multiple references, an opening collage may take up part of the video duration. Seedance 2.6 defaults to references. For locked first and optional last frames use image-to-video with images alone and auto aspect. Muse Video 2 supports one explicit first frame alone or multimodal references. Seedance 2.5 Flash images default to feature references. Select image-to-video for 1–2 first/last frames. MAGI-2.5 uses image-to-video for one first and optional last frame alone. For MAGI-2, omit this field and pass media references directly.'),
      extendDirection: z.enum(['forward', 'backward']).optional().describe('Seedance 2.5 extension direction. Omit or use forward for Gemini Omni.'),
      generateAudio: z.boolean().optional().describe('Generate synchronized model-native audio. Supported providers default to true. Set false only when the user explicitly requests a silent video; otherwise describe the desired sound naturally in the script.'),
      contentFilter: z.boolean().optional().describe(SEEDANCE_FILTER_GUIDANCE),
      outputFormat: z.enum(['mp4', 'mov']).optional().describe('MP4 for playback (Seedance2.5 native1080p/4k is10bit HEVC; lower resolutions H264), or MOV for grading.'),
      webSearch: z.boolean().optional().describe('Enable Seedance 2.5 text-to-video web search grounding.'),
    },
    async (params) => {
      try {
        const selection = resolveRequestedVideoGeneration({ model: params.videoModel, duration: params.duration, operation: params.operation });
        if (selection.model === undefined) {
          return { content: [{ type: 'text' as const, text: `[NON_RETRYABLE:invalid_duration] ${selection.error}` }] };
        }
        const videoModel = selection.model;
        if (options?.onToolStart) {
          const check = await options.onToolStart('makaron_create_video', videoModel);
          if (!check.allowed) return { content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
        }
        const t0 = Date.now();
        const result = await submitVideoWithQuote({
          script: params.script,
          draftTaskId: params.draftTaskId, endFrameOnly: params.endFrameOnly,
          billingRequestId: params.billingRequestId,
          maxCredits: params.maxCredits,
          images: params.images,
          videoUrls: params.videoUrls,
          audioUrls: params.audioUrls,
          referenceVoiceIds: params.referenceVoiceIds,
          referenceVideoDuration: params.referenceVideoDuration,
          duration: params.duration,
          aspectRatio: params.aspectRatio,
          videoModel,
          videoResolution: params.videoResolution,
          videoOperation: params.operation,
          imageWorkflow: params.imageWorkflow,
          videoExtendDirection: params.extendDirection,
          generateAudio: params.generateAudio,
          contentFilter: params.contentFilter,
          outputFormat: params.outputFormat,
          webSearch: params.webSearch,
          userId: options?.userId,
          onBeforeGrokApiFallback: options?.onBeforeGrokApiFallback
            ? () => options.onBeforeGrokApiFallback!('makaron_create_video', videoModel)
            : undefined,
        }, 'makaron_create_video');

        if (result.success) {
          await options?.onToolComplete?.('makaron_create_video', videoModel, Date.now() - t0, undefined, {
            videoDurationSec: videoModel === 'magi-2.5' || (videoModel === 'seedance-2.6' || videoModel === 'seedance-2.6-flash') || videoModel === 'kling-4.5' ? result.outputDuration ?? params.duration ?? 5 : videoModel === 'grok' && params.operation === 'edit'
              ? (params.referenceVideoDuration ?? params.duration ?? 10)
              : (params.duration ?? (['muse-video-2', 'kling-4.5', 'happywan', 'redberry-1.0', 'redberry-1.0-turbo', 'minimax-h3-max', 'kling-4-flash', 'kling-4'].includes(videoModel) ? 5 : 10)),
            imageCount: params.images.length,
            videoModel,
            videoResolution: params.videoResolution,
            videoOperation: params.operation,
            referenceVideoDurationSec: params.referenceVideoDuration,
            contentFilter: params.contentFilter,
            provider: result.provider,
          });
        }
        if (result.costQuote) return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        return { content: [{ type: 'text' as const, text: result.success
          ? `${result.message}\n\nTask ID: ${result.taskId}${result.videoUrl ? `\n\nProvider Video URL: ${result.videoUrl}` : ''}`
          : result.retryable === false
            ? `[NON_RETRYABLE:${result.errorCode || 'invalid_input'}] ${result.message}`
            : result.message }] };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP create_video error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_edit_video',
    `Edit an existing video using AI video-to-video/reference-video generation. Returns a taskId for polling.

Kling 4.0 supports direct video editing for a 3-30s source (Kling 4.0 Flash: 3-20s, 720p), preserving its audio and canvas. SeeDance supports video-reference editing for short clips.

IMPORTANT:
- videoUrl must be publicly accessible and meet the selected model limits. Kling 4.0: MP4/MOV, 3-30s, <=200MB, 720-2160px per side, 24-60fps. Kling 4.0 Flash: same, but 3-20s.
- For unversioned Seedance use makaron_create_video with videoModel seedance-2.6-flash, videoResolution 720p by default and operation edit.
- SeeDance 2.0 video editing requires target ≤15s and ≤1080p input video, matching the normal frontend upload flow.
- When referType is "base": the video is the starting point for editing. Images serve as additional references only (no first_frame).
- When referType is "feature": the video provides style/motion reference. Images define the actual content.
- For videoModel "seedance-fast", "seedance-mini", or "seedance", use referType "feature" (default for SeeDance). For Kling 4.0 and Kling 4.0 Flash, base maps to the typed edit route.
- images (if any) must be publicly accessible URLs
- Video timing depends on the selected model: Kling 4.0 Flash usually finishes in about 1-2 minutes; fal H3 Turbo and fal H3 Max usually finish in tens of seconds; Max with video references may take around 1-2 minutes. Queue and saving time can vary; other providers may take 3-5 minutes; Grok is optimized for substantially faster generation; Gemini Omni is usually around 30-70 seconds plus Storage handoff. Use makaron_get_video_status to poll and measure actual elapsed time.

Example: Edit a video to add cinematic color grading:
  videoUrl: "https://...", editPrompt: "Apply warm cinematic color grading with film grain", videoModel: "seedance-fast"`,
    {
      videoUrl: z.string().url().describe('Public source video URL. Kling 4.0: MP4/MOV, 3-30s, <=200MB, 720-2160px per side, 24-60fps (Flash: 3-20s); other limits depend on selected model.'),
      editPrompt: z.string().describe('Editing instructions describing what to change'),
      maxCredits: z.number().int().positive().optional().describe('Native 4K only: omit first for a no-charge total quote. Disclose the total Makaron credits before setting this ceiling. Only explicit native 4K or explicit Native + 4K selection qualifies, never ordinary/HD requests or automatic failure recovery.'),
      billingRequestId: z.string().uuid().optional().describe('Optional stable request UUID; reuse only for an identical submission retry.'),
      images: z.array(z.string().url()).max(7).optional().describe('Optional reference images (public URLs)'),
      duration: z.number().optional().describe('Output duration in seconds. SeeDance accepts integer output duration 4-15s (default 5s); Kling 4.0 supports integer 3-30s in one call (Flash 3-20s); Grok edit retains a source up to 8.7s and Grok extend adds 2-10s to a 2-15s source; Gemini Omni supports 3-15s video editing in Makaron. Omit for smart mode.'),
      aspectRatio: z.enum(['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '3:2', '2:3']).optional().describe('Aspect ratio. Use auto/adaptive or a provider-supported ratio.'),
      videoModel: z.enum(['seedance-fast', 'seedance-mini', 'seedance', 'seedance-2.5', 'seedance-2.5-flash', 'seedance-2.5-eco', 'seedance-2.5-native', 'kling-4', 'kling-4-flash', 'grok', 'google-omni', 'minimax-h3', 'fal-h3-max']).optional().describe('Video model. Seedance 2.5, Grok, and Google Omni use dedicated typed edit routes; MiniMax H3 supports feature/reference video.'),
      videoResolution: z.enum(['auto', '360p', '480p', '720p', '768p', '1080p', '2k', '4k']).optional().describe('Output resolution. Seedance2.5-native supports480p/720p/1080p/4k; explicit Native required for native4K. Grok edit retains the source shape up to 720p. Use auto to follow the selected model default; Gemini Omni 1.2 supports 360p/720p/1080p/4k, and MiniMax H3 supports 768p/2k.'),
      referType: z.enum(['base', 'feature']).optional().describe('Video role: "base" (edit this video, default) or "feature" (use as style/motion reference)'),
      keepOriginalSound: z.boolean().optional().describe('Provider-native source-sound toggle. Use only when the selected route explicitly supports it, Kling 4.0 / Flash edit always retains source audio; otherwise describe the desired sound naturally in editPrompt.'),
    },
    async (params) => {
      try {
        if (options?.onToolStart) {
          const check = await options.onToolStart('makaron_edit_video', params.videoModel);
          if (!check.allowed) return { content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
        }
        const t0 = Date.now();
        const resolvedModel = resolveProductVideoModelId(params.videoModel ?? getDefaultVideoModelId());
        const resolvedReferType = params.referType ?? (resolvedModel === 'seedance' || resolvedModel === 'seedance-fast' || resolvedModel === 'seedance-mini' || resolvedModel === 'minimax-h3' || resolvedModel === 'fal-h3-max' ? 'feature' : 'base');
        const result = await submitVideoWithQuote({
          script: params.editPrompt,
          billingRequestId: params.billingRequestId,
          maxCredits: params.maxCredits,
          images: params.images ?? [],
          duration: params.duration,
          aspectRatio: params.aspectRatio,
          videoModel: resolvedModel,
          videoResolution: params.videoResolution,
          videoUrl: params.videoUrl,
          videoReferType: resolvedReferType,
          keepOriginalSound: params.keepOriginalSound ?? isKling4FamilyModel(resolvedModel),
          videoOperation: resolvedModel === 'seedance-2.5' || resolvedModel === 'seedance-2.5-flash' || isKling4FamilyModel(resolvedModel) || resolvedModel === 'grok' || resolvedModel === 'google-omni' ? 'edit' : 'generate',
          userId: options?.userId,
          onBeforeGrokApiFallback: options?.onBeforeGrokApiFallback
            ? () => options.onBeforeGrokApiFallback!('makaron_edit_video', params.videoModel)
            : undefined,
        }, 'makaron_edit_video');

        if (result.success) {
          await options?.onToolComplete?.('makaron_edit_video', resolvedModel, Date.now() - t0, undefined, {
            videoDurationSec: params.duration ?? 10,
            imageCount: params.images?.length ?? 0,
            videoModel: resolvedModel,
            videoResolution: params.videoResolution,
            referenceVideoDurationSec: resolvedModel === 'minimax-h3' ? (params.duration ?? 10) : undefined,
            videoOperation: resolvedModel === 'seedance-2.5' || resolvedModel === 'seedance-2.5-flash' || isKling4FamilyModel(resolvedModel) || resolvedModel === 'grok' || resolvedModel === 'google-omni' ? 'edit' : 'generate',
            provider: result.provider,
          });
        }
        if (result.costQuote) return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        return { content: [{ type: 'text' as const, text: result.success
          ? `${result.message}\n\nTask ID: ${result.taskId}${result.videoUrl ? `\n\nProvider Video URL: ${result.videoUrl}` : ''}`
          : result.message }] };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP edit_video error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_analyze_video',
    `Analyze a video and return scene/action/pacing/audio observations.

Use this as the standalone equivalent of the Agent's analyze_video tool.

IMPORTANT:
- videoUrl must be publicly accessible and downloadable.
- Downloadable MP4/MOV/WebM videos must be ≤38.5 MB. Public YouTube URLs and uploaded Google File URLs can be passed directly.
- This tool only analyzes; it does not create or update a project timeline.`,
    {
      videoUrl: z.string().url().describe('Publicly accessible video URL to analyze'),
      question: z.string().optional().describe('Optional focus question, e.g. "describe pacing" or "what happens at 5s?"'),
    },
    async (params) => {
      try {
        if (options?.onToolStart) {
          const check = await options.onToolStart('makaron_analyze_video');
          if (!check.allowed) return { content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
        }
        const t0 = Date.now();
        const result = await analyzeVideo({
          videoUrl: params.videoUrl,
          question: params.question,
          userId: options?.userId,
        });

        if (result.success) {
          await options?.onToolComplete?.('makaron_analyze_video', result.usedModel, Date.now() - t0, result.usage);
        }
        return { content: [{ type: 'text' as const, text: result.success
          ? `${result.message}\n\n${result.analysis}`
          : result.message }] };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP analyze_video error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_get_video_status',
    `Poll the status of a video rendering task. Returns status + videoUrl when complete.

Status values:
- pending: task queued
- processing: provider rendering in progress (fal usually takes tens of seconds; Max with video references may take 1-2 minutes; other models can take several minutes)
- completed: done, videoUrl available
- failed: error occurred

Poll every 10-15 seconds. Do NOT poll in a tight loop.`,
    {
      taskId: z.string().describe('Task ID from makaron_create_video'),
    },
    async (params) => {
      try {
        const stored = await options?.storedVideo?.(params.taskId);
        if (stored) return { content: [{ type: 'text' as const, text: stored.message + '\n\nVideo URL: ' + stored.videoUrl }] };
        const result = await getVideoStatus({ taskId: params.taskId, userId: options?.userId });
        await options?.onVideoStatus?.(params.taskId, result.status, result.queryFailed, result.videoUrl);

        let response = result.message;
        if (result.status === 'completed' && result.videoUrl) {
          response += `\n\nVideo URL: ${result.videoUrl}`;
        }
        if (result.status === 'failed' && result.error && !response.includes(result.error)) {
          response += `\n\nError: ${result.error}`;
        }

        return { content: [{ type: 'text' as const, text: response }] };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP get_video_status error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  server.tool(
    'makaron_upscale_video',
    'Upscale one existing video using ByteDance Fast; no video regeneration. Preserves source motion, frame rate and original audio. Default 1080p; supports 720p, 2K and 4K, up to 60 seconds. Higher tiers are not priced yet. Returns a durable root task ID; poll makaron_get_video_status until the permanent file is ready. Never submit another upscale while this task is processing.',
    {
      videoUrl: z.string().url().describe('Hosted source video URL.'),
      resolution: z.enum(['720p', '1080p', '2k', '4k']).default('1080p'),
      billingRequestId: z.string().uuid().optional().describe('Reuse this ID on a transport retry; do not create a second paid job.'),
    },
    async params => {
      try {
        const input: CreateVideoInput = { script: 'ByteDance Fast video enhancement', images: [], videoModel: 'bytedance-video-upscale',
          videoResolution: params.resolution, videoUrl: params.videoUrl, userId: options?.userId, billingRequestId: params.billingRequestId };
        const result = options?.submitVideo ? await options.submitVideo(input, 'makaron_upscale_video') : await createVideo(input);
        return { content: [{ type: 'text' as const, text: `${result.message}${result.taskId ? `\nTask ID: ${result.taskId}` : ''}` }] };
      } catch {
        return { content: [{ type: 'text' as const, text: 'Cannot submit video enhancement. Check the source and configured pricing; retain any existing task ID.' }], isError: true };
      }
    },
  );

  // ── Unified audio generation ─────────────────────────────────────────────
  // Both tools call the shared router: instrumental BGM -> Suno V6, everything else -> Seed Audio.

  const formatAudioResultForMcp = (result: CreateAudioResult): string => {
    if (!result.success) return result.message;
    const takes = result.takes?.length ? result.takes : [];
    const lines = takes.length > 1
      ? takes.map((take, index) => `${index === 0 ? 'Default take' : `Alternate take ${index + 1}`}: ${take.audioUrl} (${Math.round(take.duration)}s)`)
      : [`Audio URL: ${result.audioUrl || 'not returned'}`];
    return [
      result.message,
      '',
      ...lines,
      `Model: ${result.model || 'n/a'}`,
      `Task ID: ${result.taskId || 'n/a'}`,
      ...(result.requestId ? [`Request ID: ${result.requestId}`, `Task credits: ${result.chargedCredits ?? 0}`] : []),
      `Format: ${result.format || 'n/a'}${result.sampleRate ? ` / ${result.sampleRate} Hz` : ''}`,
    ].join('\n');
  };

  const runAudioTool = async (label: string, input: Parameters<typeof createAudio>[0]) => {
    try {
      const route = resolveAudioRoute({
        kind: input.kind,
        model: input.model,
        instrumental: input.instrumental,
        audioReferenceCount: input.audioReferences?.length,
        imageReferenceCount: input.imageUrls?.length,
      });
      if ('error' in route) return { content: [{ type: 'text' as const, text: route.error }] };
      if (options?.onToolStart) {
        const check = await options.onToolStart('makaron_create_audio', route.modelId);
        if (!check.allowed) return { content: [{ type: 'text' as const, text: check.message || 'Insufficient credits' }] };
      }
      const t0 = Date.now();
      const localOwner = route.modelId === 'evolink-seed-audio-1.5' ? await options?.authenticateStdioAudio?.() : undefined;
      const result = localOwner
        ? await (await import('../lib/billing/attribution')).runWithBillingAttribution(
          { source: 'mcp', apiKeyId: localOwner.keyId }, () => createAudio({ ...input, userId: localOwner.userId }))
        : await createAudio(input);
      if (result.success && result.billing) {
        await options?.onToolComplete?.('makaron_create_audio', result.model, Date.now() - t0, undefined, {
          audioUsage: result.billing,
        });
      }
      return { content: [{ type: 'text' as const, text: formatAudioResultForMcp(result) }] };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[MCP ${label} error]`, msg);
      return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
    }
  };

  server.tool(
    'makaron_create_audio',
    `Generate one complete standalone soundtrack.

Mixing: when one deliverable needs speech together with music, one call with kind=mixed (Seed Audio) that directs the music inside it is paid once and keeps voice and music balanced together.

Routing is automatic. kind=music instrumental background music (no audio or image references) uses Suno V6: 10-360 seconds, one generation returns 2 takes (the first is the default). Narration, dialogue and speech-led mixes default to Seed Audio 1.5, up to 360 seconds. Audio translation and songs with sung lyrics also use 1.5. Standalone effects and ambience use 1.0, up to 120 seconds.

For Seed Audio, use a compact playback-order timeline. Use kind=translation with exactly one MP3/WAV audio reference and target_language to translate speech while retaining the speaker's voice and performance. 1.0 prompts are limited to 1,250 characters (1,000 for Suno music). Select evolink-seed-audio-1.5 for narration, dialogue, translated voice, sung lyrics or a speech-led mix up to 360 seconds with six voices. On 1.0 you may provide up to 3 audio references or 1 image reference, but never both. Bind ordinary audio references in prompt order as @audio1, @audio2, and @audio3. WAV/48 kHz is the Seed Audio production-master default; Suno returns MP3.`,
    {
      project_id: z.string().uuid().optional().describe('For Seed Audio 1.5, save into this owned project.'),
      request_id: z.string().uuid().optional().describe('For Seed Audio 1.5, reuse this UUID with identical inputs to recover the task.'),
      kind: z.enum(['voiceover', 'dialogue', 'music', 'sound_design', 'mixed', 'translation']).optional(),
      instrumental: z.boolean().optional().describe('kind=music only. Default true (Suno V6 BGM); false requests sung vocals on Seed Audio.'),
      prompt: z.string().optional().describe('Complete timeline-directed production brief. For Suno music: genre, mood, instruments, tempo, energy arc, ending (max 1,000 characters). Optional only for kind=translation.'),
      target_language: z.string().optional().describe('Required for kind=translation.'),
      translated_script: z.string().optional().describe('Optional exact target-language script. Omit to transcribe and translate the source recording before synthesis.'),
      duration_seconds: z.number().positive().max(360).optional().describe('Target duration in seconds: 10-360 for Suno music, up to 120 for Seed Audio 1.0 or 360 for Seed Audio 1.5.'),
      audio_references: z.array(z.string()).max(6).optional().describe('Public HTTPS audio URLs or provider preset voice IDs, bound to numbered roles in prompt order (up to six for 1.5 or three for 1.0).'),
      image_urls: z.array(z.string().url()).max(1).optional().describe('At most one public HTTPS image URL; mutually exclusive with audio_references.'),
      speech_rate: z.number().min(0.5).max(2).optional(),
      loudness_rate: z.number().min(0.5).max(2).optional(),
      pitch_rate: z.number().int().min(-12).max(12).optional(),
      format: z.enum(['wav', 'mp3', 'ogg_opus', 'pcm']).optional(),
      sample_rate: z.union([z.literal(8000), z.literal(16000), z.literal(24000), z.literal(32000), z.literal(44100), z.literal(48000)]).optional(),
      callback_url: z.string().url().optional().describe('Optional HTTPS callback URL (Seed Audio only).'),
      title: z.string().optional(),
      model: z.enum(['auto', 'evolink-seed-audio', 'evolink-seed-audio-1.5', 'suno-v6']).optional().describe('Omit for automatic routing.'),
    },
    async (params) => runAudioTool('create_audio', {
      userId: options?.userId, projectId: params.project_id, requestId: params.request_id,
      prompt: params.prompt,
      kind: params.kind,
      instrumental: params.instrumental,
      targetLanguage: params.target_language,
      translatedScript: params.translated_script,
      durationSeconds: params.duration_seconds,
      audioReferences: params.audio_references,
      imageUrls: params.image_urls,
      speechRate: params.speech_rate,
      loudnessRate: params.loudness_rate,
      pitchRate: params.pitch_rate,
      format: params.format,
      sampleRate: params.sample_rate,
      callbackUrl: params.callback_url,
      title: params.title,
      model: params.model,
    }),
  );

  server.tool('makaron_get_audio_status', 'Recover an existing Seed Audio 1.5 request and its saved outputs.', {
    project_id: z.string().uuid().optional(), request_id: z.string().uuid(),
  }, async ({ project_id, request_id }) => {
    const userId = options?.userId ?? (await options?.authenticateStdioAudio?.())?.userId
    if (!userId) throw new Error('An authenticated account is required.')
    const { getSeed15 } = await import('../lib/seed-audio15-jobs')
    const job = await getSeed15({ userId, projectId: project_id }, request_id)
    return { content: [{ type: 'text', text: JSON.stringify(job) }] }
  })

  // ── Music generation (makaron_create_audio with kind=music) ──────────────

  server.tool(
    'makaron_create_music',
    `Generate background music. Shortcut for makaron_create_audio with kind=music; waits for the provider and returns completed audio URLs.

- Default: instrumental background music via Suno V6, 10-360 seconds, 2 takes per generation (the first is the default).
- instrumental=false (sung vocals) uses Seed Audio 1.5, up to 360 seconds. Include the lyrics.
- Best for a deliverable whose soundtrack is music alone. When the same piece also needs narration or dialogue, makaron_create_audio with kind=mixed generates voice and music together in one call.
- Prompt: genre, mood, instruments, tempo, energy arc, and ending (e.g. "gentle piano, warm strings, cinematic, slow build, soft ending"). No artist names.
- Style: optional extra genre/mood tags (e.g. "lo-fi, ambient, chill").`,
    {
      prompt: z.string().max(1000).describe('Music description: genre, mood, instruments, tempo, energy arc, mix role, and ending.'),
      instrumental: z.boolean().optional().describe('Instrumental only, no vocals (default: true)'),
      style: z.string().optional().describe('Extra genre/mood tags (e.g. "lo-fi, ambient")'),
      duration_seconds: z.number().positive().max(360).optional().describe('Target length: 10-360 seconds for instrumental music, up to 360 with lyrics.'),
      format: z.enum(['wav', 'mp3', 'ogg_opus', 'pcm']).optional().describe('Seed Audio only; Suno returns MP3.'),
      sample_rate: z.union([z.literal(8000), z.literal(16000), z.literal(24000), z.literal(32000), z.literal(44100), z.literal(48000)]).optional().describe('Seed Audio only.'),
    },
    async (params) => runAudioTool('create_music', {
      userId: options?.userId,
      kind: 'music',
      prompt: params.prompt,
      instrumental: params.instrumental,
      style: params.style,
      durationSeconds: params.duration_seconds,
      format: params.format,
      sampleRate: params.sample_rate,
    }),
  );

  server.tool(
    'makaron_get_music_status',
    `Re-read a Suno music task by ID. makaron_create_music already waits and returns final URLs, so this is only needed to recover URLs for an earlier Suno task ID.`,
    {
      taskId: z.string().describe('Task ID from makaron_create_music'),
    },
    async (params) => {
      try {
        const result = await getMusicStatus({ taskId: params.taskId });
        const lines = [result.message];
        result.tracks.forEach((track, index) => {
          lines.push(`${index === 0 ? 'Audio URL' : `Track ${index + 1}`}: ${track.audioUrl || track.streamAudioUrl}${track.duration ? ` (${Math.round(track.duration)}s)` : ''}`);
        });
        if (result.status === 'failed' && result.error) lines.push(`Error: ${result.error}`);
        return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[MCP get_music_status error]', msg);
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }] };
      }
    },
  );

  return server;
}
