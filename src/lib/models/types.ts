import type { NanoBanana3Task } from '../nano-banana-3-options';

/** Models offered to new Agent and MCP requests. */
export const IMAGE_MODEL_IDS = ['gemini', 'gemini-3', 'gemini-2.1', 'gemini-lite', 'qwen-spicy', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'wan2.7-image', 'mj-v8.2', 'seedream-5.5', 'kling-image-4.0', 'flux-3.1-image'] as const;
/** Accept the old Qwen ID at API/tool boundaries; it is normalized before routing and billing. */
export const IMAGE_MODEL_INPUT_IDS = [...IMAGE_MODEL_IDS, 'openai', 'qwen', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'] as const;
/** Keep old IDs at the input boundary so existing clients get a capability-aware migration. */
export type ModelId = typeof IMAGE_MODEL_IDS[number] | 'openai' | 'qwen' | 'pony' | 'wai' | 'gpt-image-2.5-flare' | 'gpt-image-2.5-sunburst';
/** Default for ordinary photo edits and image generation; legacy gemini remains selectable. */
export { DEFAULT_IMAGE_MODEL, resolveImageModel } from '../image-model-capabilities';
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';
export type ImageQuality = 'auto' | 'low' | 'medium' | 'high';
export type ImageReasoningEffort = 'low' | 'medium' | 'high';
export type ImageOutputFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
export type ImageGenerationOptions = { imageQuality?: ImageQuality; imageReasoningEffort?: ImageReasoningEffort; outputFormat?: ImageOutputFormat; nanoBananaTask?: NanoBanana3Task; frameCount?: number; frameDurationMs?: number; gifFrameSize?: GifFrameSize };
/** GIF frame canvas: sticker = ~512px frames (about half the cost and faster), full = largest native sheet size. */
export type GifFrameSize = 'sticker' | 'full';
export type ImageBackground = 'auto' | 'opaque' | 'transparent';

export interface GenerateImageRequest extends ImageGenerationOptions {
  image?: string;           // input image (URL/base64). Missing = text-to-image
  prompt: string;           // model contract owns scene/context/edit preparation
  model?: string;          // explicit model preference; unknown IDs use Auto
  maskImage?: string;        // Binary PNG paired with image for Nano Banana 3.
  nanoBanana3Journal?: {
    claim(request: { endpoint: string; body: unknown }): Promise<void>;
    save(receipt: { taskId: string; status: string }): Promise<void>;
  };
  category?: string;        // tip category (for auto-routing)
  aspectRatio?: string;
  /** Native resolution preference, planned against each image model's canvas limits. */
  imageResolution?: string;
  /** Output background contract. Transparent output defaults to GPT Image 2.6 Flare. */
  background?: ImageBackground;
  thinkingEffort?: ReasoningEffort;
  references?: { url: string; role: string }[];  // multi-image references (Gemini + Qwen)
  midjourney?: Omit<import('../midjourney').MidjourneyRequest, 'prompt' | 'aspectRatio' | 'imageUrls'>;
  /** Persist accepted MJ receipt before polling; server-side only. */
  onMidjourneyReceipt?: (task: import('../midjourney').MidjourneyTask, request: import('../midjourney').MidjourneyRequest) => Promise<void>;
  /** Server-only durable gate and receipt for one Kling Image 4.0 submission. */
  beforeKlingImage4Submit?: (request: ReturnType<typeof import('./kling-image4').buildKlingImage4Request>) => Promise<void>;
  onKlingImage4Receipt?: (receipt: import('./kling-image4').KlingImage4Receipt) => Promise<void>;
  flux31BoundingBoxes?: import('../flux31-layout').Flux31BoundingBoxes;
  /** Server-only request claim and receipt for FLUX 3.1 Image. */
  flux31Journal?: {
    claim(request: ReturnType<typeof import('./flux31-image').buildFlux31ImageRequest>): Promise<void>;
    save(receipt: import('./flux31-image').Flux31ImageReceipt): Promise<void>;
  };
  /** Persist accepted EvoLink receipt before polling; server-side only. */
  onSeedream55Receipt?: (receipt: import('./seedream55').Seedream55Receipt) => Promise<void>;
  isNsfw?: boolean;         // project-level NSFW flag — skip Gemini entirely when true
  /** Independent caller assessment: harmless nonsexual fictional-character artwork.
   * Omit for harmful/uncertain content or a user requiring only one model.
   * Never inferred from a provider error; never changes isNsfw.
   */
  benignCharacterContent?: boolean;
  /** Server-only preflight for the separately priced recovery. */
  beforeImageRecovery?: (request: GenerateImageRequest) => Promise<boolean>;
  /** Server-only cancellation and absolute deadline shared by both submissions. */
  signal?: AbortSignal;
  deadlineMs?: number;

}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  modelId: string;          // full model ID for billing (e.g. 'gemini-3.1-flash-image-preview')
  /** Provider-reported exact routed cost when available (for example OpenRouter). */
  providerCostUsd?: number;
  /** Actual provider used. Codex subscription usage is not billed as Makaron API usage. */
  provider?: string;
}

export interface GenerateImageResult {
  image: string | null;
  images?: string[];          // complete batch, includes image at index 0
  svgPreview?: Buffer;        // flattened provider preview for the SVG canvas poster
  taskId?: string;
  model: ModelId;           // model that actually produced the image
  fallbackUsed: boolean;
  adjustments?: string[];  // capability preferences relaxed before submission
  contentBlocked?: boolean; // Gemini refused content (NSFW) — caller should set isNsfw flag
  usage?: TokenUsage;       // token usage for billing (available for Gemini/OpenRouter)
  provider?: string;        // provider that actually produced the image
  recovery?: { fromModel: ModelId; provider: string; providerCode: string; rejectedRequestId?: string };
}

export interface ModelBackend {
  id: ModelId;
  canHandle(req: GenerateImageRequest): boolean;
  generate(req: GenerateImageRequest): Promise<{ image: string | null; images?: string[]; svgPreview?: Buffer; taskId?: string; adjustments?: string[]; usage?: TokenUsage; provider?: string }>;
}

export const FAL_IMAGE25_IDS = ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'] as const;
export type FalImage25Id = typeof FAL_IMAGE25_IDS[number];
export function isFalImage25(model?: string | null): model is FalImage25Id {
  return FAL_IMAGE25_IDS.some(id => id === model);
}

export const FAL_IMAGE26_IDS = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'] as const;
export type FalImage26Id = typeof FAL_IMAGE26_IDS[number];
export type FalGptImageId = FalImage25Id | FalImage26Id;
export function isFalGptImage(model?: string | null): model is FalGptImageId {
  return isFalImage25(model) || FAL_IMAGE26_IDS.some(id => id === model);
}
