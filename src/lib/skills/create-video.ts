import { isRedberry } from '../redberry-contract'
import { VideoProviderRejection } from '../video-provider-error'
import { GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS, GOOGLE_OMNI_MAX_EXTEND_SECONDS, getVideoModelRetirementError, isSeedance25Native4k, RETIRED_KLING_MESSAGE } from '../video-model-capabilities';
import { filterAndRemapImages, parseTotalDuration } from '../kling';
import type { VideoQuoteInput } from '../billing/media-pricing';
import { getVideoModelCapability, isKling4FamilyModel, normalizeVideoModelId, resolveClosestSupportedAspectRatio, resolveVideoGenerationRoute, resolveVideoImageWorkflow, resolveVideoOutputDuration, resolveVideoProviderAspectRatio, resolveVideoProviderModel, supportsNativeTextToVideo, validateVideoModelRequest, validateVideoPricingInputCounts, type VideoAspectRatioInput, type VideoGenerationOperation, type VideoImageWorkflow, type VideoReferenceMeta, type VideoResolutionInput } from '@/lib/video-model-capabilities';

const MAX_REFERENCE_VIDEO_PROBE_BYTES = 55 * 1024 * 1024;

export interface CreateVideoInput {
  draftTaskId?: string;
  endFrameOnly?: boolean;
  /** Product Retake interval, in source-video seconds. */
  retake?: { start: number; end: number; audioMode?: 'original' | 'generated'; middleFrame?: {imageUrl:string;time:number}; endFrame?: {imageUrl:string}; correctedBoundaries?: {startUrl:string;endUrl:string}; cameraChange?: boolean; boundaryMode?: 'exact' | 'scene'; editMode?: 'modify' | 'replace' };
  /** Internal only, generated from the authenticated Retake source. */
  h3RetakeBoundaryFrames?: { startUrl: string; endUrl: string; lockEndpoints?: boolean; middle?: {imageUrl:string;time:number} };
  /** Native 4K: omitted returns a no-charge quote; set only after disclosing it. */
  maxCredits?: number;
  script: string;
  images: string[];          // public URLs only (no base64)
  duration?: number;         // Seconds within the selected model limits. Omit for smart mode
  aspectRatio?: VideoAspectRatioInput;
  videoModel?: string;       // video provider/model id, e.g. 'kling-4' or 'seedance'
  videoResolution?: VideoResolutionInput;
  // Video reference / edit / extend
  videoUrl?: string;                    // Reference video URL (explicit from agent)
  videoReferType?: 'base' | 'feature';  // default: 'base'
  videoUrls?: string[];                 // Auto-detected video references from timeline
  timelineVideoIndices?: number[]; // Internal media marker indices, in videoUrls order.
  audioUrls?: string[];                 // SeeDance reference audios (0-3)
  referenceVoiceIds?: string[];         // xAI preset voice ids (0-3)
  referenceVideoDuration?: number;       // Timeline video duration; output should match when editing video
  referenceVideoMetas?: VideoReferenceMeta[];
  keepOriginalSound?: boolean;          // default: false
  // Legacy input retained only to reject stale clients before submission.
  motionControl?: boolean;              // Use /v1/videos/motion-control endpoint
  characterOrientation?: 'image' | 'video';  // default: 'image'
  videoOperation?: VideoGenerationOperation; // Typed edit/extend for providers that expose it
  // Images are feature references unless a model explicitly opts into and the
  // caller explicitly requests a first-frame/image-to-video workflow.
  imageWorkflow?: VideoImageWorkflow;
  previousInteractionId?: string;            // Google Omni stateful extension lineage
  videoExtendDirection?: 'forward' | 'backward';
  generateAudio?: boolean;
  contentFilter?: boolean;
  outputFormat?: 'mp4' | 'mov';
  webSearch?: boolean;
  /** Authenticated owner used only for the private Grok subscription relay. */
  userId?: string;
  /** Called before a safe subscription-to-API fallback creates a paid task. */
  onBeforeGrokApiFallback?: () => Promise<void>;
  /** Hosted billing receives the resolved, selected provider inputs before submission. */
  onBeforeProviderSubmit?: (usage: VideoQuoteInput) => Promise<void | { reservedUpscaleCredits: number }>;
  billingRequestId?: string;
  /** Internal authenticated billing information; never accepted from a client payload. */
  reservedUpscaleCredits?: number;
  billingToolName?: string;
  billingSource?: 'app' | 'mcp';
  projectId?: string;
}

export interface CreateVideoResult {
  snapshotId?: string;
  sourceDuration?: number;
  outputDuration?: number;
  billingQuote?: import('../billing/media-pricing').MediaQuote;
  costQuote?: ReturnType<typeof import('../billing/seedance25-native4k').native4kQuoteResult>['costQuote'];
  success: boolean;
  taskId?: string;
  videoModel?: string;
  providerModel?: string;
  provider?: string;
  videoUrl?: string;
  status?: 'completed' | 'processing' | 'pending' | 'failed';
  message: string;
  retryable?: boolean;
  repairable?: boolean;
  terminal?: boolean;
  errorCode?: string;
  errorReason?: string;
  errorDetails?: Record<string, unknown>;
  suggestedAction?: string;
  userMessage?: { en: string; zh: string };
  invalidMediaUrls?: string[];
  submissionUncertain?: boolean;
}

async function probeReferenceVideoMeta(url: string, isMagi2 = false): Promise<VideoReferenceMeta | null> {
  try {
    if (isMagi2) {
      const { readProviderImage } = await import('../provider-image-preflight');
      const buffer = await readProviderImage(url, 200_000_000, { mediaType: 'video', evolinkAsset: true });
      const { probeMP4Dimensions, probeMP4Duration } = await import('../mp4-probe');
      return { ...(probeMP4Dimensions(buffer) || {}), durationSec: probeMP4Duration(buffer), fileSizeBytes: buffer.length };
    }
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_REFERENCE_VIDEO_PROBE_BYTES) return { fileSizeBytes: contentLength };

    const buffer = new Uint8Array(await res.arrayBuffer());
    const { probeMP4Dimensions, probeMP4Duration } = await import('../mp4-probe');
    const dims = probeMP4Dimensions(buffer);
    return {
      ...(dims || {}),
      durationSec: probeMP4Duration(buffer),
      fileSizeBytes: contentLength || buffer.length,
    };
  } catch {
    return null;
  }
}

async function fillReferenceVideoMetas(urls: string[], metas?: VideoReferenceMeta[], requireDuration = false, isMagi2 = false): Promise<VideoReferenceMeta[] | undefined> {
  if (!urls.length && !metas?.length) return metas;
  const next = [...(metas || [])];
  for (let i = 0; i < urls.length; i++) {
    const current = next[i] || {};
    const hasDimensions = Number(current.width) > 0 && Number(current.height) > 0;
    const hasSize = Number(current.fileSizeBytes) > 0;
    if (hasDimensions && hasSize && (!requireDuration || Number(current.durationSec) > 0)) continue;
    const probed = await probeReferenceVideoMeta(urls[i], isMagi2);
    next[i] = probed ? { ...current, ...probed } : current;
  }
  return next.length ? next : undefined;
}

function resolveReferenceAspectRatio(
  provider: string,
  aspectRatio: VideoAspectRatioInput,
  hasVideoReference: boolean,
  metas?: VideoReferenceMeta[],
): string | undefined {
  if (aspectRatio && aspectRatio !== 'auto') return resolveVideoProviderAspectRatio(provider, aspectRatio);
  if (hasVideoReference) {
    const firstWithDimensions = metas?.find(meta => Number(meta.width) > 0 && Number(meta.height) > 0);
    const inferred = resolveClosestSupportedAspectRatio(provider, firstWithDimensions?.width, firstWithDimensions?.height);
    if (inferred) return inferred;
  }
  return resolveVideoProviderAspectRatio(provider, aspectRatio);
}

function findAudioMarkers(prompt: string): Set<number> {
  return new Set([
    ...Array.from(prompt.matchAll(/<<<audio_(\d+)>>>/gi), match => Number(match[1])),
    ...Array.from(prompt.matchAll(/@audio(\d+)/gi), match => Number(match[1])),
  ].filter(n => Number.isInteger(n) && n > 0));
}

export function prepareSeedance20References(options: {
  prompt: string;
  images: string[];
  videoUrls: string[];
}): { prompt: string; images: string[] } {
  const refs = [...new Set(
    Array.from(options.prompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), match => Number(match[1]))
  )];
  const mediaTags = new Map<number, string>();
  const referencedImages: string[] = [];
  let videoIndex = 0;

  for (const ref of refs) {
    const image = options.images[ref - 1];
    if (image?.startsWith('http')) {
      referencedImages.push(image);
      mediaTags.set(ref, `@image${referencedImages.length}`);
    } else if (videoIndex < options.videoUrls.length) {
      videoIndex += 1;
      mediaTags.set(ref, `@video${videoIndex}`);
    }
  }

  let prompt = options.prompt.replace(/<<<(?:image|media)_(\d+)>>>/g, (marker, rawIndex) => {
    return mediaTags.get(Number(rawIndex)) || marker;
  });
  prompt = prompt
    .replace(/<<<video_(\d+)>>>/gi, (_marker, rawIndex) => `@video${Number(rawIndex)}`)
    .replace(/<<<audio_(\d+)>>>/gi, (_marker, rawIndex) => `@audio${Number(rawIndex)}`);

  if (videoIndex < options.videoUrls.length) {
    const remaining = options.videoUrls
      .slice(videoIndex)
      .map((_, index) => `@video${videoIndex + index + 1}`)
      .join(', ');
    prompt = `${prompt}\nUse ${remaining} as motion, camera, and visual-style references.`;
  }

  return { prompt, images: referencedImages };
}

function prepareSeedance25References(options: {
  prompt: string;
  images: string[];
  videoUrls: string[];
  audioUrls: string[];
  operation: VideoGenerationOperation;
  extendDirection?: 'forward' | 'backward';
}): { prompt: string; images: string[] } {
  const refs = [...new Set(
    Array.from(options.prompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), match => Number(match[1]))
  )];
  const mediaTags = new Map<number, string>();
  const referencedImages: string[] = [];
  let videoIndex = 0;

  for (const ref of refs) {
    const image = options.images[ref - 1];
    if (image?.startsWith('http')) {
      referencedImages.push(image);
      mediaTags.set(ref, `@image${referencedImages.length}`);
    } else if (videoIndex < options.videoUrls.length) {
      videoIndex += 1;
      mediaTags.set(ref, `@video${videoIndex}`);
    }
  }

  let prompt = options.prompt.replace(/<<<(?:image|media)_(\d+)>>>/g, (marker, rawIndex) => {
    return mediaTags.get(Number(rawIndex)) || marker;
  });
  prompt = prompt.replace(/<<<video_(\d+)>>>/gi, (_marker, rawIndex) => `@video${Number(rawIndex)}`);
  prompt = prompt.replace(/<<<audio_(\d+)>>>/gi, (_marker, rawIndex) => `@audio${Number(rawIndex)}`);

  if (options.operation === 'edit') {
    prompt = `Edit @video1: ${prompt}`;
  } else if (options.operation === 'extend') {
    prompt = `Extend @video1 ${options.extendDirection || 'forward'}: ${prompt}`;
  } else if (videoIndex < options.videoUrls.length) {
    const remaining = options.videoUrls
      .slice(videoIndex)
      .map((_, index) => `@video${videoIndex + index + 1}`)
      .join(', ');
    prompt = `${prompt}\nUse ${remaining} as motion, camera, and visual-style references.`;
  }

  return { prompt, images: referencedImages };
}

function prepareWan30References(options: {
  prompt: string;
  images: string[];
  videoUrls: string[];
}): { prompt: string; images: string[] } {
  const refs = [...new Set(
    Array.from(options.prompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), match => Number(match[1]))
  )];
  const mediaTags = new Map<number, string>();
  const referencedImages: string[] = [];
  let videoIndex = 0;

  for (const ref of refs) {
    const image = options.images[ref - 1];
    if (image?.startsWith('http')) {
      referencedImages.push(image);
      mediaTags.set(ref, `Image ${referencedImages.length}`);
    } else if (videoIndex < options.videoUrls.length) {
      videoIndex += 1;
      mediaTags.set(ref, `Video ${videoIndex}`);
    }
  }

  let prompt = options.prompt.replace(/<<<(?:image|media)_(\d+)>>>/g, (marker, rawIndex) => {
    return mediaTags.get(Number(rawIndex)) || marker;
  });
  prompt = prompt.replace(/<<<audio_(\d+)>>>/gi, (_marker, rawIndex) => `Audio ${Number(rawIndex)}`);

  if (videoIndex < options.videoUrls.length) {
    const remaining = options.videoUrls
      .slice(videoIndex)
      .map((_, index) => `Video ${videoIndex + index + 1}`)
      .join(', ');
    prompt = `${prompt}\nUse ${remaining} as motion, camera, and visual-style references.`;
  }

  return { prompt, images: referencedImages };
}

/**
 * Kling 4 reads `<<<image_N>>>` and `<<<video_N>>>` as two separate input lists.
 * Timeline markers are one shared `<<<media_N>>>` namespace, so a marker that
 * points at a video snapshot must become a video marker, not an image marker.
 */
export function prepareKling4References(options: {
  prompt: string;
  images: string[];
  videoUrls: string[];
  operation?: VideoGenerationOperation;
}): { prompt: string; images: string[] } {
  const refs = [...new Set(
    Array.from(options.prompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), match => Number(match[1]))
  )];
  const mediaTags = new Map<number, string>();
  const referencedImages: string[] = [];
  const usedVideos = new Set<number>(
    Array.from(options.prompt.matchAll(/<<<video_(\d+)>>>/gi), match => Number(match[1])),
  );
  let videoIndex = 0;

  for (const ref of refs) {
    const image = options.images[ref - 1];
    if (image?.startsWith('http')) {
      referencedImages.push(image);
      mediaTags.set(ref, `<<<image_${referencedImages.length}>>>`);
    } else if (videoIndex < options.videoUrls.length) {
      while (usedVideos.has(videoIndex + 1) && videoIndex < options.videoUrls.length) videoIndex += 1;
      if (videoIndex >= options.videoUrls.length) continue;
      videoIndex += 1;
      usedVideos.add(videoIndex);
      mediaTags.set(ref, `<<<video_${videoIndex}>>>`);
    }
  }

  let prompt = options.prompt.replace(/<<<(?:image|media)_(\d+)>>>/g, (marker, rawIndex) => {
    return mediaTags.get(Number(rawIndex)) || marker;
  });
  const unreferenced = options.videoUrls
    .map((_, index) => index + 1)
    .filter(index => !usedVideos.has(index));
  if (unreferenced.length) {
    prompt = options.operation === 'edit'
      ? `Edit ${unreferenced.map(index => `<<<video_${index}>>>`).join(', ')}: ${prompt}`
      : `${prompt}\nUse ${unreferenced.map(index => `<<<video_${index}>>>`).join(', ')} as motion, camera, and visual-style references.`;
  }

  return { prompt, images: referencedImages };
}

/** Pick Kling's closest supported ratio from the first referenced image. */
async function inferKling4ImageAspectRatio(provider: string, images: string[]): Promise<string | undefined> {
  const first = images.find(image => image?.startsWith('http'));
  if (!first) return undefined;
  try {
    const [{ default: sharp }, { readProviderImage }] = await Promise.all([
      import('sharp'),
      import('../provider-image-preflight'),
    ]);
    const meta = await sharp(await readProviderImage(first, 30 * 1024 * 1024), { limitInputPixels: 64_000_000 }).metadata();
    const width = meta.orientation && meta.orientation >= 5 ? meta.height : meta.width;
    const height = meta.orientation && meta.orientation >= 5 ? meta.width : meta.height;
    return resolveClosestSupportedAspectRatio(provider, width, height);
  } catch (error) {
    console.warn(`[create_video] could not infer ${provider} aspect ratio from the first image:`, error instanceof Error ? error.message : error);
    return undefined;
  }
}

export async function createVideo(input: CreateVideoInput): Promise<CreateVideoResult> {
  const retirementError = getVideoModelRetirementError(input.videoModel);
  if (retirementError || input.motionControl) return { success: false, retryable: false, message: retirementError || RETIRED_KLING_MESSAGE };
  const redberry = normalizeVideoModelId(input.videoModel);
  if (isRedberry(redberry)) return (await import('../miorouter-redberry')).createRedberryVideo(redberry, input);
  if (normalizeVideoModelId(input.videoModel) === 'happywan' && !input.retake) return (await import('../modelstudio-happywan')).createHappyWanVideo(input);
  if (!input.retake && (normalizeVideoModelId(input.videoModel) === 'seedance-2.6' || normalizeVideoModelId(input.videoModel) === 'seedance-2.6-flash')) return (await import('../evolink-seedance26')).submitSeedance26(input);
  if (normalizeVideoModelId(input.videoModel) === 'muse-video-2') return (await import('../fal-muse')).submitMuse(input);
  if (normalizeVideoModelId(input.videoModel) === 'kling-4.5') return (await import('../kling45')).submitKling45(input);
  if (input.draftTaskId || input.endFrameOnly) return { success: false, retryable: false, message: 'Select Kling 4.5 Preview explicitly.' };
  if (normalizeVideoModelId(input.videoModel) === 'magi-2.5' && input.retake)
    return { success: false, retryable: false, message: 'MAGI-2.5 supports generation only.' };
  if (input.retake) return (await import('../video-retake')).createVideoRetake(input);
  const selected = normalizeVideoModelId(input.videoModel);
  if (selected === 'seedance-2.5-eco' || selected === 'bytedance-video-upscale') {
    const { createVideoPipeline } = await import('../video-upscale-pipeline');
    return createVideoPipeline(input);
  }
  const { script, images, duration, aspectRatio, videoModel, videoResolution, videoUrl, videoReferType, videoUrls, audioUrls, referenceVoiceIds, referenceVideoDuration, referenceVideoMetas, keepOriginalSound, motionControl, videoOperation = 'generate', imageWorkflow, previousInteractionId, videoExtendDirection, generateAudio, contentFilter, outputFormat, webSearch } = input;
  const hasVideoReference = !!videoUrl || !!videoUrls?.length || !!previousInteractionId;
  const hasAudioReference = !!audioUrls?.length;
  const hasVoiceReference = !!referenceVoiceIds?.length;
  const provider = normalizeVideoModelId(videoModel);
  const isFlash = provider === 'seedance-2.5-flash';
  const isMagi25 = provider === 'magi-2.5';
  const isMagi2 = isMagi25 || provider === 'magi-2';
  const isWan30 = provider === 'wan-3.0' || provider === 'wan-3.0-prime';
  const route = resolveVideoGenerationRoute({ model: provider, resolution: videoResolution });
  const native4k = isSeedance25Native4k(provider, route.resolution);
  // Variable-length generation cannot have a reliable fixed charge without
  // duration settlement. Keep this candidate on explicit output lengths.
  if (native4k && duration === -1 && videoOperation !== 'edit') return {
    success: false, submissionUncertain: false, retryable: false,
    message: 'Native 4K generation/extension requires a fixed 4–30 second output duration for an accurate total quote. Automatic duration is not enabled on this high-cost route; no fallback submitted.',
  };
  if (native4k && webSearch) return {
    success: false, submissionUncertain: false, retryable: false,
    message: 'Native 4K web-search add-on pricing is not configured. Disable web_search for a complete video quote; no fallback submitted.',
  };
  const isKling4Family = isKling4FamilyModel(provider);
  if (isKling4Family && motionControl) return { success: false, message: `${route.label} does not expose motion control through this adapter. No fallback submitted.` };
  if (isKling4Family && videoOperation === 'edit' && (generateAudio === true || keepOriginalSound === false)) return { success: false, message: `${route.label} video edit preserves source audio; generated replacement audio is not supported.` };
  const capability = getVideoModelCapability(provider);
  const providerVideoUrls = [...(videoUrl ? [videoUrl] : []), ...(videoUrls || [])].filter(Boolean);
  const modelError = validateVideoModelRequest({
    model: provider,
    resolution: isMagi25 ? videoResolution : route.resolution,
    aspectRatio,
    outputDuration: provider === 'seedance-2.5' && videoOperation === 'edit' ? -1 : duration,
    referenceVideoDuration: isMagi25 ? undefined : previousInteractionId && videoOperation === 'extend' ? Math.min(referenceVideoDuration ?? 10, 10) : referenceVideoDuration,
    referenceVideoMetas: isMagi25 ? undefined : referenceVideoMetas,
    hasVideoReference,
    videoReferenceCount: previousInteractionId ? 1 : providerVideoUrls.length,
    audioReferenceCount: audioUrls?.length || 0,
    imageWorkflow,
    operation: videoOperation,
  });

  if (modelError) return { success: false, message: modelError, ...(isMagi2 ? { retryable: false, submissionUncertain: false } : {}) };
  const magi = isMagi2 ? await import('../magi2') : undefined;
  if (magi) {
    const promptError = magi.validateMagi2Prompt(script, provider);
    if (promptError) return { success: false, retryable: false, submissionUncertain: false, message: promptError };
    if (isMagi25 && (motionControl || videoUrls?.some(url => !url) || videoReferType === 'base' || imageWorkflow && !['reference-to-video', 'image-to-video'].includes(imageWorkflow)))
      return { success: false, retryable: false, message: 'MAGI-2.5 accepts feature references or first/last frames only.' };
    if (videoExtendDirection || outputFormat === 'mov' || webSearch || contentFilter === false || previousInteractionId || keepOriginalSound) {
      return { success: false, retryable: false, message: `${capability.label} supports 1080p generation with optional feature references and native audio.` };
    }
    if ([...providerVideoUrls, ...(audioUrls || [])].some(url => !magi.isMagi2MediaUrl(url))) {
      return { success: false, retryable: false, message: `${capability.label} reference audio and video require public HTTPS download URLs.` };
    }
    try {
      (await import('../evolink')).getEvolinkVideoApiKey();
    } catch (error) {
      return { success: false, retryable: false, submissionUncertain: false, message: (error as Error).message };
    }
  }
  // Agent runtimes may serialize optional booleans as either true or false even
  // when the selected model does not own that option. Wan has no Makaron
  // content-filter toggle, and its MioRouter request builder never forwards
  // this field, so both values are harmless no-ops. Seedance 2.5 and 2.6 Standard use it for Mature Mode.
  if ((videoOperation === 'edit' || videoOperation === 'extend') && !hasVideoReference) {
    return {
      success: false,
      message: `${capability.label} ${videoOperation} requires at least one video reference.`,
    };
  }
  if (provider === 'google-omni' && videoOperation === 'extend' && videoExtendDirection === 'backward') {
    return {
      success: false,
      message: 'Google Omni can only extend forward from the end of the source video.',
    };
  }
  if (provider === 'google-omni' && previousInteractionId && videoOperation === 'extend' && (referenceVideoDuration ?? 0) + (duration ?? GOOGLE_OMNI_MAX_EXTEND_SECONDS) > GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS) {
    return {
      success: false,
      message: `Google Omni stateful extension supports a maximum cumulative duration of ${GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS} seconds.`,
    };
  }
  if (hasAudioReference && route.provider !== 'seedance' && route.provider !== 'miorouter' && route.provider !== 'minimax' && route.provider !== 'fal-sync' && provider !== 'fal-h3-max' && !isMagi2) {
    return {
      success: false,
      message: route.provider === 'google-omni'
        ? 'Google Omni generates native audio from the prompt, but uploaded reference audio is not enabled in the current API. Use Seedance for audio_refs, or describe the soundtrack in the prompt for Omni.'
        : 'Reference audio is only supported by Seedance, Wan 3.0, MiniMax H3, MAGI-2, and Sync Lipsync v3.',
    };
  }
  if (hasVoiceReference && route.provider !== 'grok') {
    return {
      success: false,
      message: 'Preset reference voices are currently supported only by Grok Imagine Video 1.5.',
    };
  }
  if ((referenceVoiceIds?.length || 0) > 3) {
    return {
      success: false,
      message: 'Grok Imagine Video 1.5 supports at most 3 preset reference voices per request.',
    };
  }
  if ((audioUrls?.length || 0) > (capability.maxAudioReferences ?? 3)) {
    return {
      success: false,
      message: `${capability.label} supports at most ${capability.maxAudioReferences ?? 3} reference audio files per generation.`,
    };
  }
  // Never bill MAGI-2.5 from caller-supplied durations, even for fully populated metadata.
  const resolvedReferenceVideoMetas = isMagi25
    ? await (await import('../magi25-preflight')).measureMagi25Videos(providerVideoUrls)
    : await fillReferenceVideoMetas(providerVideoUrls, referenceVideoMetas, Boolean(input.onBeforeProviderSubmit) || isFlash || isMagi2, isMagi2);

  if (images.length === 0 && !hasVideoReference) {
    if (hasAudioReference && provider !== 'seedance-2.5' && !isFlash && !isWan30 && !isMagi2) {
      return {
        success: false,
        message: 'Reference audio cannot be used alone. Provide an image or video reference for the video generation.',
      };
    }
    if (!supportsNativeTextToVideo(provider)) {
      return {
        success: false,
        message: `${capability.label} requires an image or video reference. Native text-to-video is currently available through SeeDance, Wan 3.0, Grok Imagine Video 1.5, Gemini Omni, MiniMax H3, and MiniMax H3 Max.`,
      };
    }
  }

  try {
    // Filter to only referenced images and remap indices (preserves index alignment)
    // Preserve the historical seven-image baseline while allowing providers
    // such as MiniMax H3 and Seedance 2.5 to expose larger documented limits.
    const initialFiltered = filterAndRemapImages(script, images, Math.max(7, capability.maxImageReferences ?? 7));
    let filteredImages = initialFiltered.filteredImages;
    let finalPrompt = initialFiltered.finalPrompt;
    if (provider === 'seedance-2.5' || isFlash) {
      const prepared = prepareSeedance25References({
        prompt: script,
        images,
        videoUrls: providerVideoUrls,
        audioUrls: audioUrls || [],
        operation: videoOperation,
        extendDirection: videoExtendDirection,
      });
      filteredImages = prepared.images;
      finalPrompt = prepared.prompt;
    } else if (route.provider === 'seedance') {
      const prepared = prepareSeedance20References({
        prompt: script,
        images,
        videoUrls: providerVideoUrls,
      });
      filteredImages = prepared.images;
      finalPrompt = prepared.prompt;
    } else if (isKling4Family) {
      const prepared = prepareKling4References({
        prompt: script,
        images,
        videoUrls: providerVideoUrls,
        operation: videoOperation,
      });
      filteredImages = prepared.images;
      finalPrompt = prepared.prompt;
    } else if (magi) {
      try {
        const prepared = magi.prepareMagi2References(script, images, providerVideoUrls, audioUrls?.length ?? 0, Boolean(videoUrl), isMagi25 && imageWorkflow === 'image-to-video');
        finalPrompt = prepared.prompt;
        filteredImages = prepared.images;
      } catch (error) {
        return { success: false, retryable: false, message: error instanceof Error ? error.message : 'Invalid MAGI-2 references.' };
      }
    } else if (isWan30 || provider === 'fal-h3-max') {
      const prepared = prepareWan30References({
        prompt: script,
        images,
        videoUrls: providerVideoUrls,
      });
      filteredImages = prepared.images;
      finalPrompt = prepared.prompt;
    }

    // Retake has already compiled its final prompt after inspecting the pixels.
    // Keep measured boundary inputs and avoid generic reference prompt expansion.
    if (provider === 'fal-h3-max' && input.h3RetakeBoundaryFrames) {
      filteredImages = images;
      finalPrompt = script;
    }

    // Sync takes an explicit replacement track and does not send the script to fal.
    if (hasAudioReference && !isMagi2 && route.provider !== 'fal-sync') {
      const audioMarkers = findAudioMarkers(script);
      const missing = (audioUrls || [])
        .map((_, index) => index + 1)
        .filter(index => !audioMarkers.has(index));
      if (missing.length > 0) {
        return {
          success: false,
          message: `Reference audio was passed but not referenced in story_prompt. Add ${missing.map(index => `<<<audio_${index}>>>`).join(', ')} to the story_prompt near the soundtrack/rhythm instruction, and keep audio_refs set.`,
        };
      }
    }

    const usableImageCount = images.filter(image => image?.startsWith('http')).length;
    if (filteredImages.length === 0 && usableImageCount > 0 && !hasVideoReference) {
      return {
        success: false,
        message: `No images referenced in the script but ${usableImageCount} images were provided. Use <<<media_1>>> etc. to reference them in your prompt.`,
      };
    }

    // Validate only referenced images are URLs (unreferenced positions may be empty/base64 — that's fine)
    for (let i = 0; i < filteredImages.length; i++) {
      if (!filteredImages[i]?.startsWith('http')) {
        return {
          success: false,
          message: `Referenced image ${i + 1} is not a publicly accessible URL — it may still be uploading to storage. Please wait a moment and try again.`,
        };
      }
    }

    // Resolve duration: explicit user choice > video edit source duration > parsed script > smart mode.
    // This prevents accidental 5s edits, while still allowing requests like "turn this 10s video into 8s".
    const klingAutoDuration = isKling4Family && videoOperation === 'edit' && duration == null;
    let resolvedDuration = klingAutoDuration ? undefined : resolveVideoOutputDuration({
      requestedDuration: duration,
      referenceVideoDuration,
      model: provider,
      operation: videoOperation,
    }) ?? parseTotalDuration(finalPrompt);

    if (isMagi2) resolvedDuration ??= 5;
    const measuredVideoSeconds = resolvedReferenceVideoMetas?.slice(0, providerVideoUrls.length).map(meta => meta.durationSec) ?? [];
    if (isMagi2 && (measuredVideoSeconds.length !== providerVideoUrls.length
      || measuredVideoSeconds.some(seconds => seconds == null || !Number.isFinite(seconds) || seconds < 2 || seconds > 30)
      || measuredVideoSeconds.reduce<number>((sum, seconds) => sum + (seconds ?? 0), 0) > 30)) {
      return { success: false, retryable: false, message: `${capability.label} needs readable 2–30 second MP4/MOV references, up to 30 seconds combined.` };
    }

    const h3References = provider === 'fal-h3-max'
      ? await (await import('../h3-reference-preflight')).prepareH3ReferenceMedia(filteredImages, providerVideoUrls, audioUrls || [])
      : undefined;
    let billingUsage: VideoQuoteInput | undefined;
    if (input.onBeforeProviderSubmit) {
      // Resolve smart defaults before billing, but preserve Seedance's -1
      // source-following provider contract and quote measured seconds separately.
      const durations = h3References?.videos.map(clip => clip.durationSec) ?? resolvedReferenceVideoMetas?.map(meta => meta.durationSec);
      if (providerVideoUrls.length && (!durations || durations.length !== providerVideoUrls.length || durations.some(n => !n || !Number.isFinite(n)))) {
        return { success: false, retryable: false, message: 'Cannot measure reference-video duration for billing. Use a readable MP4/MOV before submitting.' };
      }
      const sourceSeconds = durations?.reduce<number>((sum, value) => sum + (value ?? 0), 0) ?? 0;
      const retainsSource = route.provider === 'fal-sync' || (videoOperation === 'edit' && (provider === 'grok' || provider === 'seedance-2.5' || isFlash));
      const adaptiveSourceDuration = provider === 'seedance-2.5' && providerVideoUrls.length > 0 && resolvedDuration === -1;
      const billsSourceDuration = retainsSource || adaptiveSourceDuration || klingAutoDuration;
      if (billsSourceDuration && !sourceSeconds) return { success: false, message: 'A measured source duration is required for video editing.' };
      if ((resolvedDuration == null || resolvedDuration === -1) && !adaptiveSourceDuration && !klingAutoDuration) {
        resolvedDuration = retainsSource ? sourceSeconds : Math.min(5, capability.maxOutputDuration);
      }
      billingUsage = {
        model: provider, resolution: route.resolution, operation: videoOperation,
        durationSec: billsSourceDuration ? (native4k ? Math.ceil(sourceSeconds * 10 - 1e-9) / 10 : sourceSeconds) : (resolvedDuration ?? Math.min(5, capability.maxOutputDuration)),
        imageCount: filteredImages.length, referenceVideoDurationSec: sourceSeconds,
        contentFilter,
        ...(h3References ? { referenceImagePixels: h3References.referenceImagePixels, referenceVideoDurationSec: h3References.referenceVideoDurationSec, referenceAudioDurationSec: h3References.referenceAudioDurationSec } : {}),
      };
    }

    const filteredModelError = validateVideoModelRequest({
      model: provider,
      resolution: route.resolution,
      aspectRatio,
      outputDuration: provider === 'seedance-2.5' && videoOperation === 'edit' ? -1 : resolvedDuration,
      referenceVideoDuration: billingUsage?.referenceVideoDurationSec ?? (previousInteractionId && videoOperation === 'extend' ? Math.min(referenceVideoDuration ?? 10, 10) : referenceVideoDuration),
      referenceVideoMetas: resolvedReferenceVideoMetas,
      hasVideoReference,
      imageReferenceCount: filteredImages.length,
      videoReferenceCount: providerVideoUrls.length,
      audioReferenceCount: audioUrls?.length || 0,
      voiceReferenceCount: referenceVoiceIds?.length || 0,
      imageWorkflow,
      operation: videoOperation,
    });
    if (filteredModelError) return { success: false, message: filteredModelError, ...(isMagi2 ? { retryable: false, submissionUncertain: false } : {}) };

    const resolvedImageWorkflow = resolveVideoImageWorkflow({
      model: provider,
      imageReferenceCount: filteredImages.length,
      requestedWorkflow: imageWorkflow,
    });

    const loggedVideoRefType = videoUrl ? (videoReferType ?? 'base') : (videoUrls?.length ? 'feature' : undefined);
    let providerAspectRatio = isMagi25 ? aspectRatio ?? 'auto' : resolveReferenceAspectRatio(provider, aspectRatio, providerVideoUrls.length > 0, resolvedReferenceVideoMetas);
    if (provider === 'seedance-2.5' && (videoOperation !== 'generate' || resolvedDuration === -1)) {
      providerAspectRatio = 'adaptive';
    }
    if (route.provider === 'fal-sync' || isFlash && (videoOperation === 'edit' || resolvedImageWorkflow === 'image-to-video')) providerAspectRatio = undefined;
    // EvoLink Kling defaults to 16:9 when aspect_ratio is omitted. Follow the
    // first reference image instead, so a portrait photo stays portrait.
    if (isKling4Family && !providerAspectRatio && videoOperation !== 'edit' && filteredImages.length > 0) {
      providerAspectRatio = await inferKling4ImageAspectRatio(provider, filteredImages);
    }
    console.log(`\n🎬 [create_video] provider=${provider}, resolution=${route.resolution}, ${filteredImages.length}/${images.length} images${resolvedImageWorkflow ? `, imageWorkflow=${resolvedImageWorkflow}` : ''}, duration=${resolvedDuration ?? 'smart'}, aspectRatio=${providerAspectRatio ?? 'auto'}${hasVideoReference ? `, video=${loggedVideoRefType}` : ''}${hasAudioReference ? `, audio=${audioUrls?.length}` : ''}`);
    console.log(`Script (${finalPrompt.length} chars): ${finalPrompt.slice(0, 150)}...`);

    let taskId: string;

    if (videoUrl && videoReferType === 'base' && !capability.supportsBaseVideoEdit) {
      return {
        success: false,
        message: `Video editing (base mode) is not supported by ${capability.label}. Use video_ref_type="feature" or choose a model that supports base video editing.`,
      };
    }
    if (videoUrl && provider === 'piapi') {
      return {
        success: false,
        message: 'Video reference is not supported by PiAPI provider.',
      };
    }

    if (isKling4Family) {
      try {
        (await import('../kling4')).buildKling4Payload({ model: provider as 'kling-4' | 'kling-4-flash', prompt: finalPrompt, images: filteredImages, videos: providerVideoUrls,
          duration: resolvedDuration, resolution: route.resolution as '720p' | '1080p', aspectRatio: providerAspectRatio,
          operation: videoOperation as 'generate' | 'edit' });
      } catch (error) { return { success: false, submissionUncertain: false, message: error instanceof Error ? error.message : `Invalid ${route.label} request.` }; }
    }
    if (isFlash) {
      try {
        const measured = resolvedReferenceVideoMetas?.map(m => m.durationSec) ?? [];
        if (providerVideoUrls.length && (measured.length !== providerVideoUrls.length || measured.some(n => !n || !Number.isFinite(n)))) throw new Error('Flash reference videos require measurable duration before submission.');
        if (measured.reduce<number>((s,n) => s + (n ?? 0), 0) > 30) throw new Error('Flash reference videos must total 30 seconds or less.');
        if (audioUrls?.length) await (await import('../seedance25-flash-preflight')).validateFlashAudioReferences(audioUrls);
        (await import('../seedance25-flash')).buildSeedance25FlashPayload({
          model: resolveVideoProviderModel({ model: provider, imageReferenceCount: filteredImages.length, hasVideoReference, hasAudioReference, operation: videoOperation, imageWorkflow: resolvedImageWorkflow }),
          prompt: finalPrompt, images: filteredImages, videoUrls: providerVideoUrls, audioUrls,
          duration: videoOperation === 'edit' ? undefined : resolvedDuration, aspectRatio: providerAspectRatio,
          quality: route.resolution, contentFilter, outputFormat, webSearch, generateAudio,
        });
      } catch (error) { return { success: false, submissionUncertain: false, message: error instanceof Error ? error.message : 'Invalid Flash input.' }; }
    }
    let magiRequest: import('../evolink').EvolinkTaskInput | undefined;
    if (magi) {
      try {
        const providerModel = resolveVideoProviderModel({
          model: provider, imageReferenceCount: filteredImages.length, hasVideoReference, hasAudioReference,
          imageWorkflow: resolvedImageWorkflow,
        })!;
        magiRequest = {
          model: providerModel, prompt: finalPrompt, images: filteredImages, videoUrls: providerVideoUrls,
          audioUrls, duration: resolvedDuration, quality: route.resolution, aspectRatio: providerAspectRatio,
          generateAudio,
        };
        magi.buildMagi2Payload({ ...magiRequest, model: providerModel });
        if (isMagi25 && filteredImages.length) await (await import('../magi25-preflight')).validateMagi25Images(filteredImages);
        if (audioUrls?.length) {
          const { validateVideoAudioReferences } = await import('../video-audio-reference-preflight');
          await validateVideoAudioReferences(audioUrls, { model: capability.label, maxBytes: 15_000_000, minSeconds: 2, evolinkAsset: true, formats: ['wav', 'mp3'] });
        }
      } catch (error) {
        return { success: false, retryable: false, submissionUncertain: false, message: error instanceof Error ? error.message : 'Invalid MAGI-2 input.' };
      }
    }
    // H3 validates the actual first-frame bytes before reserving credits.
    if (billingUsage && route.provider !== 'fal-h3-max') {
      try {
        await input.onBeforeProviderSubmit!(billingUsage);
      } catch (error) {
        // The provider POST has not started. A rejected admission (including
        // insufficient credits) must not be reported as an unknown submission.
        return {
          success: false,
          submissionUncertain: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    if (magiRequest) {
      const { createEvolinkTask } = await import('../evolink');
      taskId = await createEvolinkTask(magiRequest);
      return { success: true, taskId, videoModel: provider, providerModel: magiRequest.model, provider: route.provider,
        outputDuration: resolvedDuration,
        message: `${capability.label} task accepted by EvoLink. Task ID: ${taskId}. Poll the existing task for the result.` };
    } else if (route.provider === 'evolink-kling4') {
      const { createKling4Task } = await import('../kling4');
      taskId = await createKling4Task({ model: provider as 'kling-4' | 'kling-4-flash', prompt: finalPrompt, images: filteredImages, videos: providerVideoUrls,
        duration: resolvedDuration, resolution: route.resolution as '720p' | '1080p',
        aspectRatio: providerAspectRatio, operation: videoOperation as 'generate' | 'edit' });
      return { success: true, taskId, videoModel: provider,
        providerModel: resolveVideoProviderModel({ model: provider, imageReferenceCount: filteredImages.length, hasVideoReference, operation: videoOperation }),
        message: `${route.label} submitted. Poll task ${taskId}; no fallback was used.` };
    } else if (route.provider === 'fal-sync') {
      if (filteredImages.length > 0) {
        return { success: false, message: 'Sync Lipsync v3 accepts one source video and one replacement audio file, not image references.' };
      }
      const invalidInputs = validateVideoPricingInputCounts(capability, providerVideoUrls.length, audioUrls?.length ?? 0);
      if (invalidInputs) {
        return { success: false, message: 'Sync Lipsync v3 requires exactly one source video and exactly one reference audio file.' };
      }
      const { createSyncLipsyncTask } = await import('../sync-lipsync');
      taskId = await createSyncLipsyncTask({
        videoUrl: providerVideoUrls[0],
        audioUrl: audioUrls![0],
      });
      console.log(`✅ [create_video] Sync Lipsync v3 task created: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel: route.providerModel,
        message: `Lip-sync task created. Task ID: ${taskId}. Use makaron_get_video_status to poll.`,
      };
    } else if (route.provider === 'seedance') {
      const { createEvolinkTask } = await import('../evolink');
      const providerModel = resolveVideoProviderModel({
        model: provider,
        resolution: route.resolution,
        aspectRatio,
        imageReferenceCount: filteredImages.length,
        hasVideoReference: providerVideoUrls.length > 0,
        hasAudioReference,
        operation: videoOperation,
        imageWorkflow: resolvedImageWorkflow,
      });
      const providerDuration = isFlash && videoOperation === 'edit' ? undefined : provider === 'seedance-2.5' && videoOperation === 'edit'
        ? -1
        : resolvedDuration != null ? resolvedDuration : undefined;
      const providerPrompt = finalPrompt;
      taskId = await createEvolinkTask({
        prompt: providerPrompt,
        images: filteredImages,
        duration: providerDuration,
        aspectRatio: providerAspectRatio,
        quality: route.resolution,
        model: providerModel,
        videoUrls: providerVideoUrls.length ? providerVideoUrls : undefined,
        audioUrls: audioUrls?.length ? audioUrls : undefined,
        generateAudio,
        contentFilter,
        outputFormat,
        webSearch,
      });
      console.log(`✅ [create_video] ${capability.label} (Evolink) task created: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel,
        message: `Video rendering task created. Task ID: ${taskId}. Rendering time depends on the selected model. Use makaron_get_video_status to poll.`,
      };
    } else if (route.provider === 'miorouter') {
      const { createMuleRouterVideoTask } = await import('../mulerouter-video');
      const usesProResolution = route.resolution === '2k' || route.resolution === '4k';
      taskId = await createMuleRouterVideoTask({
        model: provider === 'wan-3.0-prime'
          ? usesProResolution ? 'prime-pro' : 'prime'
          : usesProResolution ? 'pro' : 'standard',
        prompt: finalPrompt,
        images: filteredImages,
        videoUrls: providerVideoUrls.length ? providerVideoUrls : undefined,
        audioUrls: audioUrls?.length ? audioUrls : undefined,
        duration: resolvedDuration != null ? resolvedDuration : -1,
        aspectRatio: providerAspectRatio,
        resolution: route.resolution as '480p' | '720p' | '1080p' | '2k' | '4k',
        generateAudio,
      });
      console.log(`✅ [create_video] ${capability.label} (MioRouter) task created: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel: route.providerModel,
        message: `MioRouter video task created. Task ID: ${taskId}. Use makaron_get_video_status to poll.`,
      };
    } else if (route.provider === 'minimax') {
      const { createMinimaxVideoTask } = await import('../minimax-video');
      taskId = await createMinimaxVideoTask({
        prompt: finalPrompt,
        images: filteredImages,
        videoUrls: providerVideoUrls.length ? providerVideoUrls : undefined,
        audioUrls: audioUrls?.length ? audioUrls : undefined,
        duration: resolvedDuration ?? 5,
        aspectRatio: providerAspectRatio,
        resolution: route.resolution as '768p' | '2k',
      });
      console.log(`✅ [create_video] MiniMax H3 task created: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel: route.providerModel,
        message: `MiniMax H3 video task created. Task ID: ${taskId}. Use makaron_get_video_status to poll.`,
      };
    } else if (provider === 'fal-h3-max' && h3References) {
      const { createFalH3MaxReferenceVideoTask } = await import('../fal-h3-max-reference-video');
      taskId = await createFalH3MaxReferenceVideoTask({
        prompt: finalPrompt, images: filteredImages, videos: h3References.videos, audios: h3References.audios,
        duration: resolvedDuration ?? 5, aspectRatio: providerAspectRatio,
        resolution: route.resolution as '480p' | '768p' | '1080p', imagesVerified: true,
        boundaryFrames: input.h3RetakeBoundaryFrames,
        onBeforeSubmit: billingUsage ? async () => { await input.onBeforeProviderSubmit!(billingUsage!); } : undefined,
      });
      return { success: true, taskId, videoModel: provider,
        providerModel: resolveVideoProviderModel({ model: provider, imageReferenceCount: filteredImages.length, hasVideoReference }),
        message: `FAL H3 Max task created. Task ID: ${taskId}. Use makaron_get_video_status to poll.` };
    } else if (route.provider === 'fal-h3-max') {
      if (providerVideoUrls.length > 0 || (audioUrls?.length || 0) > 0) {
        return {
          success: false,
          message: 'MiniMax H3 Max Turbo currently supports text-to-video or one-image-to-video only. Reference video and audio inputs are not available yet.',
        };
      }
      const { createFalH3MaxVideoTask } = await import('../fal-h3-max-video');
      const providerModel = resolveVideoProviderModel({
        model: provider,
        resolution: route.resolution,
        aspectRatio,
        imageReferenceCount: filteredImages.length,
        operation: videoOperation,
      });
      taskId = await createFalH3MaxVideoTask({
        prompt: finalPrompt,
        images: filteredImages,
        duration: resolvedDuration ?? 5,
        aspectRatio: providerAspectRatio,
        resolution: route.resolution as '480p' | '768p',
        onBeforeSubmit: billingUsage ? async () => { await input.onBeforeProviderSubmit!(billingUsage!); } : undefined,
      });
      console.log(`✅ [create_video] MiniMax H3 Max Turbo task created: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel,
        message: `MiniMax H3 Max Turbo ${filteredImages.length ? 'image-to-video' : 'text-to-video'} task created. Task ID: ${taskId}. Use makaron_get_video_status to poll.`,
      };
    } else if (route.provider === 'grok') {
      const { createXaiVideoTask } = await import('../xai-video');
      const xaiSubmission = await createXaiVideoTask({
        prompt: finalPrompt,
        images: filteredImages,
        videoUrl: providerVideoUrls[0],
        operation: videoOperation,
        duration: resolvedDuration != null ? resolvedDuration : undefined,
        aspectRatio: providerAspectRatio,
        resolution: route.resolution as '480p' | '720p' | '1080p',
        generateAudio,
        referenceVoiceIds,
      }, {
        userId: input.userId,
        onBeforeApiFallback: input.onBeforeGrokApiFallback,
      });
      taskId = xaiSubmission.taskId;
      console.log(`✅ [create_video] Grok Video task created: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel: xaiSubmission.providerModel,
        provider: xaiSubmission.provider,
        message: `Grok ${xaiSubmission.mode} task created through ${xaiSubmission.provider === 'grok-subscription' ? 'the personal Grok plan' : 'the xAI API'}. Task ID: ${taskId}. Use makaron_get_video_status to poll.`,
      };
    } else if (route.provider === 'google-omni') {
      const { createGoogleOmniVideoTask } = await import('../google-omni-video');
      if ((videoUrls?.length || 0) > 1 || (videoUrl && (videoUrls?.length || 0) > 0)) {
        return {
          success: false,
          message: 'Google Omni supports one reference video per request in Makaron. Split multi-video workflows into separate tasks.',
        };
      }
      const omniResult = await createGoogleOmniVideoTask({
        prompt: finalPrompt,
        images: filteredImages,
        duration: resolvedDuration != null ? resolvedDuration : undefined,
        aspectRatio: providerAspectRatio,
        resolution: route.resolution as '360p' | '720p' | '1080p' | '4k',
        operation: videoOperation,
        previousInteractionId,
        videoUrl,
        videoUrls,
      });
      taskId = omniResult.taskId;
      console.log(`✅ [create_video] Google Omni video completed: ${taskId}`);
      return {
        success: true,
        taskId,
        videoModel: provider,
        providerModel: route.providerModel,
        videoUrl: omniResult.videoUrl,
        status: omniResult.status,
        message: `Google Omni video generated. Task ID: ${taskId}. Use makaron_get_video_status to persist and retrieve the final URL.`,
      };
    } else if (route.provider === 'piapi') {
      const { createKlingTask: createKlingTaskPiAPI } = await import('../piapi');
      taskId = await createKlingTaskPiAPI({
        prompt: finalPrompt.replace(/<<<(?:image|media)_(\d+)>>>/g, '@image_$1'), // PiAPI format
        images: filteredImages,
        duration: resolvedDuration ?? 10,
        aspect_ratio: providerAspectRatio ?? '9:16',
        enable_audio: true,
        version: '3.0',
      });
      console.log(`✅ [create_video] PiAPI task created: ${taskId}`);
    } else {
      return {
        success: false,
        message: `No video provider adapter is registered for "${provider}". Add its API adapter and model capability before using this model.`,
      };
    }

    return {
      success: true,
      taskId,
      videoModel: provider,
      providerModel: route.providerModel,
      message: `Video rendering task created. Task ID: ${taskId}. Rendering time depends on the selected model. Use makaron_get_video_status to poll.`,
    };
  } catch (e) {
    const { H3ReferenceInputError } = await import('../h3-reference-preflight');
    if (e instanceof H3ReferenceInputError) return { success: false, message: e.message, retryable: false, repairable: true, errorCode: e.code, submissionUncertain: false };
    const { ProviderImageInputError } = await import('../provider-image-preflight');
    if (e instanceof ProviderImageInputError) {
      return { success: false, message: e.message, retryable: false, repairable: true, terminal: false, errorCode: e.code, submissionUncertain: false };
    }
    const { EvolinkInputError, EvolinkSubmissionError } = await import('../evolink');
    if (e instanceof EvolinkSubmissionError) return { success: false, message: e.message, retryable: false, repairable: true, errorCode: e.code, submissionUncertain: false };
    if (e instanceof EvolinkInputError) {
      console.warn('[create_video input rejected]', e.message);
      return {
        success: false,
        message: e.message,
        retryable: false,
        repairable: e.repairable,
        terminal: e.terminal,
        errorCode: e.code,
        errorReason: e.reason,
        errorDetails: e.details,
        suggestedAction: e.suggestedAction,
        userMessage: e.userMessage,
        invalidMediaUrls: e.invalidMediaUrls,
      };
    }
    if (e instanceof VideoProviderRejection) return { success:false, retryable:false, submissionUncertain:false, errorCode:e.code, message:e.message };
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[create_video error]', msg);
    return {
      success: false,
      message: `Video creation error: ${msg}`,
      submissionUncertain: true,
      ...(isMagi2 ? { retryable: false, errorCode: 'SUBMISSION_UNCERTAIN' } : {}),
    };
  }
}
