import { generateImage } from '../model-router';
import type { GenerateImageRequest, ImageBackground, ImageGenerationOptions } from '../models/types';
import { ImageProviderRefusalError } from '../models/image-provider-refusal';
import type { SkillContext, SkillResult } from './index';
import { ProviderImageInputError } from '../provider-image-preflight';
import { FalImage25RequestError } from '../models/fal-image25';
import { NanoBanana21RequestError } from '../models/nano-banana-21';
import { KlingImage4RequestError } from '../models/kling-image4';
import { MioQwenImageRequestError } from '../models/miorouter-qwen-image';
import { Seedream55RequestError } from '../models/seedream55';
import { ZImageTurboRequestError } from '../models/fal-z-image-turbo';
import { WanImageRequestError } from '../models/wan-image';
import { MidjourneyRequestError, type MidjourneyRequest, type MidjourneyTask } from '../midjourney';
import { ImageCapabilityError, planImageGeneration } from '../image-model-capabilities';

export interface EditImageInput extends ImageGenerationOptions {
  editPrompt: string;
  midjourney?: Omit<MidjourneyRequest, 'prompt' | 'aspectRatio' | 'imageUrls'>;
  beforeKlingImage4Submit?: GenerateImageRequest['beforeKlingImage4Submit'];
  onKlingImage4Receipt?: GenerateImageRequest['onKlingImage4Receipt'];
  onMioQwenImageReceipt?: GenerateImageRequest['onMioQwenImageReceipt'];
  onSeedream55Receipt?: import('../models/types').GenerateImageRequest['onSeedream55Receipt'];
  onMidjourneyReceipt?: (task: MidjourneyTask, request: MidjourneyRequest) => Promise<void>;
  skill?: 'enhance' | 'creative' | 'wild' | 'captions';
  aspectRatio?: string;
  imageResolution?: string;
  /** Explicit output background. Transparent requests default to Flare and preserve selected Sunburst. */
  background?: ImageBackground;
  /** Explicit model preference, normalized and planned against capabilities. */
  preferredModel?: string;
  /** Main Agent assessment selects the default NSFW image route. */
  isNsfw?: boolean;
  benignCharacterContent?: boolean;
  beforeImageRecovery?: (request: GenerateImageRequest) => Promise<boolean>;
  signal?: AbortSignal;
  deadlineMs?: number;
}

export async function editImage(
  input: EditImageInput,
  ctx: SkillContext,
): Promise<SkillResult> {
  const { editPrompt, skill, aspectRatio, imageResolution, background, preferredModel, isNsfw } = input;
  const requestedModel = preferredModel;
  const hasReference = !!ctx.referenceImages?.length;

  // Agent reads skill templates via read_file and internalizes rules into editPrompt.
  // No template injection here — keeps the prompt short for the image generation model.
  const finalPrompt = editPrompt;

  const t0 = Date.now();
  console.log(`\n🎨 [edit_image] skill=${skill ?? 'none'} hasReference=${hasReference} model=${requestedModel ?? 'auto'} background=${background ?? 'default'}`);

  // Build references array for multi-image mode
  let references: { url: string; role: string }[] | undefined;
  if (hasReference && ctx.currentImage) {
    const refs = ctx.referenceImages!;
    console.log(`📸 Multi-image mode (${refs.length} user reference(s))`);
    references = [
      { url: ctx.currentImage, role: 'Image 1 = 当前编辑版本【编辑基础，保持此图的构图/场景】' },
      ...refs.map((r, i) => ({ url: r, role: `Image ${i + 2} = 用户上传的参考图${refs.length > 1 ? `（第${i + 1}张）` : ''}【按用户指令使用，例如将此人物/物体合成到 Image 1 中】` })),
    ];
  } else if (hasReference) {
    const refs = ctx.referenceImages!;
    console.log(`📸 Text-to-image with ${refs.length} reference(s)`);
    references = refs.map((r, i) => ({ url: r, role: `Image ${i + 1} = reference image` }));
  } else {
    console.log('📸 Single-image mode');
  }

  const request = {
    image: references ? undefined : ctx.currentImage,
    references, prompt: finalPrompt, model: requestedModel, category: skill,
    aspectRatio, imageResolution, background, isNsfw,
    benignCharacterContent: input.benignCharacterContent, beforeImageRecovery: input.beforeImageRecovery, signal: input.signal, deadlineMs: input.deadlineMs,
    imageQuality: input.imageQuality, imageReasoningEffort: input.imageReasoningEffort, outputFormat: input.outputFormat, frameCount: input.frameCount, frameDurationMs: input.frameDurationMs, gifFrameSize: input.gifFrameSize,
    beforeKlingImage4Submit: input.beforeKlingImage4Submit, onKlingImage4Receipt: input.onKlingImage4Receipt,
    onMioQwenImageReceipt: input.onMioQwenImageReceipt, onSeedream55Receipt: input.onSeedream55Receipt, midjourney: input.midjourney, onMidjourneyReceipt: input.onMidjourneyReceipt,
    thinkingEffort: 'minimal' as const,
  };
  try {
    // Validate before a supplier call; the same resolver is used by billing preflight.
    const plan = planImageGeneration(request);
    const result = await generateImage(plan.request);
    if (!result.image) return { success: false, message: 'Image generation returned no image. Do not retry automatically.' };
    console.log(`✅ [edit_image] done in ${((Date.now() - t0) / 1000).toFixed(1)}s model=${result.model} provider=${result.provider ?? 'default'}`);
    let message = result.images?.length ? `${result.images.length} candidate images generated successfully; keep all candidates in the timeline. Task: ${result.taskId}.` : 'Image generated successfully.';
    const adjustments = [...new Set([...plan.adjustments, ...(result.adjustments ?? [])])];
    if (adjustments.length) message += ` ${adjustments.join(' ')}`;
    if (result.fallbackUsed) message += ` Generated with ${result.model} after a completed provider refusal; do not repeat the generation.`;
    return { success: true, message, image: result.image, images: result.images, taskId: result.taskId, usedModel: result.model, provider: result.provider, contentBlocked: result.contentBlocked, usage: result.usage, recovery: result.recovery };
  } catch (error) {
    if (error instanceof MioQwenImageRequestError) return { success: false, taskId: error.taskId, message: error.message };
    if (error instanceof KlingImage4RequestError || error instanceof MidjourneyRequestError || error instanceof Seedream55RequestError) return { success: false, taskId: error.taskId, message: `${error.message}${error.taskId ? ` Task: ${error.taskId}. Query this accepted task; do not submit again.` : ''}` };
    if (error instanceof ZImageTurboRequestError) return { success: false, message: error.message };
    if (error instanceof ImageProviderRefusalError || error instanceof ImageCapabilityError || error instanceof NanoBanana21RequestError || error instanceof ProviderImageInputError || error instanceof WanImageRequestError || error instanceof FalImage25RequestError) {

      return {
        success: false,
        ...(error instanceof NanoBanana21RequestError && error.payment ? { errorCode: 'image_provider_payment_required' as const } : {}),
        message: `${error.message} Do not bypass a failed required image edit by sending the unedited original into dependent video generation.`,
      };
    }
    // A paid outcome can be unknown: preserve a durable failure, never fan out or resubmit.
    return { success: false, message: 'Image generation did not complete. The provider outcome may be unknown. Do not retry automatically or silently switch models; explain the failure to the user. Do not bypass a failed required image edit by sending the unedited original into dependent video generation.' };
  }
}
