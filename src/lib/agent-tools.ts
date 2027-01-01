import { isRedberry, isRedberry4k } from '@/lib/redberry-contract'
import { SEEDANCE_SELECTION, SEEDANCE_FILTER_GUIDANCE, seedanceContentFilter } from './seedance-selection';
import { createHash } from 'node:crypto';
import { NANO_BANANA_3_ID, NANO_BANANA_3_MODEL, NANO_BANANA_3_TASKS } from './nano-banana-3-options';
import { describeIndependentSvgParts, independentSvgPartsSchema } from './nano-banana-3-layer-options';
import { NanoBanana3RequestError } from './models/nano-banana-3';
import { flux31BoundingBoxesSchema } from './flux31-layout';
import { Flux31ImageError, flux31Endpoint, type Flux31ImageReceipt } from './models/flux31-image';
import { createImageSubmissionJournal } from './models/image-submission-journal';
import { createKlingImage4Journal } from './models/kling-image4-journal';
import { createModelPriceTool } from './model-price-tool';
import { validatePrimaryVideoFraming } from './composition-video-framing';
import { mediaContentTypeOrBinary } from './media-content-type';
import { tool } from 'ai';
import { after } from 'next/server';
import { z } from 'zod';
import sharp from 'sharp';
import { validateDesign } from './design-harness';
import { remotionFontWarningText, remotionFontWarnings } from './remotion-font-diagnostics';
import type { ImageBackground, ModelId } from './models/types';
import { editImage } from './skills/edit-image';
import { authorizeImageRecovery } from './billing/image-recovery';
import { fixedImageBillingSku, imageAdmissionCredits } from './billing/image-pricing';
import { imagePricingInput } from './billing/image-pricing-policy';
import { rotateCamera } from './skills/rotate-camera';
import { createVideo } from './skills/create-video';
import { submitMcpVideo } from './billing/mcp-video';
import { createInspectedRetakeVideoTool } from './agent-retake-tool';
import { RETAKE_MODELS, DEFAULT_RETAKE_MODEL, planRetake, validateRetakeRange } from './video-retake-contract';
import { signRetakeInspection, verifyRetakeInspection, resolveRetakeInspectionReceipt, retakeInspectionScope, retakeOutputTime, retakeInspectionProofPath } from './video-retake-inspection';
import { RETAKE_SCENE_READING, retakePromptPlanning } from './video-retake-prompt-planning';
import { applyTemplateVideoModel, resolveTemplateSkillVideoModel, skillNameFromSkillPath } from './template-skill-video-model';
import { GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS, GOOGLE_OMNI_MAX_EXTEND_SECONDS, getVideoModelRetirementError, getVideoModelCapability, isKling4FamilyModel, normalizeVideoModelId, resolveAgentVideoSelection, resolvePersistedVideoDuration, resolveVideoGenerationRoute, resolveVideoOutputDuration, resolveVideoReplicationModelId, resolveVideoReplicationResolution, supportsNativeTextToVideo, validateVideoModelRequest } from './video-model-capabilities';
import { native4kQuoteResult, native4kNeedsDisclosure } from './billing/seedance25-native4k';
import { isSeedance25Native4k } from './video-model-capabilities';
import { quoteVideo } from './billing/media-pricing';
import {
  deductCredits,
  deductFixedCredits,
  isBillingEnabled,
  isInsufficientCreditsError,
  recordSubscriptionUsage,
  refundCredits,
  requireCredits,
} from './billing/credits';
import { FAL_ROTATE_CAMERA_TOOL, getToolPrice } from './billing/pricing';
import { deductAudioCredits } from './billing/audio';
import { createAudio, SEED_AUDIO_AGENT_PROMPT_MAX_CHARS } from './skills/create-audio';
import { formatAudioCapabilitiesForAgent } from './audio-model-capabilities';
import {
  isAsrTranscriptCacheCompatible,
  transcribeWithVolcengineAsr,
  type VolcengineAsrTranscript,
} from './volcengine-asr';
import {
  formatInlineWordTimingCoverageNotice,
  formatTranscriptForModel,
} from './transcript-inline';
import {
  buildNarrationCueSheet,
  normalizeExpectedNarrationSections,
  type ExpectedNarrationSection,
} from './narration-cues';
import { prepareVisualAsset, resolvePreparedVisualAssetById } from './visual-assets/bridge';
import generateImageToolPrompt from './prompts/generate_image_tool.md';
import { formatImageCapabilitiesForAgent, ImageCapabilityError, normalizeImageModelId, planImageGeneration, type ImageGenerationPlan } from './image-model-capabilities';
import { normalizeGenerateImageMediaIndex } from './generate-image-input';
import type { DesignPayload, VideoMeta, VideoModel, VideoSourceRange } from '@/types';
import { isPermanentUrl, toPublicStorageUrl, uploadVideo } from '@/lib/supabase/storage';
import { formatAspectRatio } from './media-aspect';
import { filterWorkspaceFilesForAgentScope } from './agent-workspace-scope';
import { normalizeCompositionAnimation } from './composition-duration';
import { prepareRemotionExportJob } from '@/lib/remotion-export';
import { materializeAgentExport, type AgentExportState } from './agent-export';
import {
  rebuildAgentSnapshotUrls,
  type AgentSnapshotIndexRow,
  partitionCompositionMediaRefs,
} from './agent-media-index';
import { mergePatchProps } from './patch-props';
import { parseSelectedElement, applyElementEdit, rebaseElementEdit, elementLayoutReceipt, type SelectedElement } from './editor/element-edit';
import { loadSelectedElement, prepareElementImage, finishElementImage } from './selected-element';
import { persistCompositionDraft } from './composition-draft';
import {
  assembleCompositionParts,
  COMPOSITION_PART_FILENAME_PATTERN,
  COMPOSITION_PART_MAX_CHARS,
  compositionPartsPrefix,
} from './composition-parts';
import { compileSavedCompositionPart } from './composition-workspace-runner';
import { resolveMediaMarkersInString, resolveMediaMarkersInValue } from './media-markers';
import { isDirectRemotionCompositionSource } from './remotion-code-normalization';
import { applyTextEdits, resolveCompositionPatchBase, storageUrlPatchError } from './composition-patch-base';
import {
  getAgentProviderTools,
  type AgentModelRuntime,
} from './agent-model-runtime';
import { resolveAnalyzeImageProvider } from './agent-image-analysis';
import {
  AgentExecutionStore,
  normalizeExecutionSnapshot,
  type DurableExecutionRef,
} from './agent-execution';
import {
  buildStudioCreativeArtifacts,
  studioCreativePacketSchema,
} from './studio-run/creative-packet';
import {
  normalizeLocale,
  translate,
} from './locales';
import { stableDraftPromotionSnapshotId } from './draft-promotion';
import { layerizeModelOutput } from './layerize-delivery';
import { sourceRangeFromVideoMeta } from './media-source-range';
import { materializeSeedAudioReference } from './seed-audio-reference';
import { resolveAudioRefs, resolveCompositionAudioProps } from './audio-reference-resolver';
import { bindCompositionAudioMarkers } from './composition-audio-markers';
import { isGrokSubscriptionAllowedUser } from './grok-subscription';
import { compileVideoReplicationPrompt } from './video-replication-prompt';
import { preserveOptionalToolFields } from './agent-tool-schema';
import { createVideoValidationReporter } from './video-submission-validation';
import { bundleAgentPrompt } from './agent-prompt-bundles';
import type { CorePromptMode } from './core-prompt-mode';
import legacyVideoTool from './prompts/legacy/video-tool.md';
import legacyCodingTool from './prompts/legacy/coding-tool.md';

const MAX_VIDEO_DIMENSION_PROBE_BYTES = 220 * 1024 * 1024;

function runGoogleOmniVideoSnapshotAfterResponse(options: {
  userId: string;
  projectId: string;
  snapshotId: string;
  taskId: string;
  videoMeta: VideoMeta;
  createVideoInput: Parameters<typeof createVideo>[0];
}) {
  after(async () => {
    const { getSupabaseAdmin } = await import('@/lib/supabase/service');
    const admin = getSupabaseAdmin();
    console.log(`[google-omni] snapshot job started: ${options.snapshotId} (${options.taskId})`);
    try {
      const result = await createVideo(options.createVideoInput);
      if (!result.success || !result.videoUrl) {
        const { handleVideoFailure } = await import('@/lib/video-lifecycle');
        console.error(`[google-omni] snapshot job failed before output: ${options.snapshotId}: ${result.message || 'missing video URL'}`);
        await handleVideoFailure(
          options.snapshotId,
          result.message || 'Google Omni video generation failed',
        );
        return;
      }

      const { probeMP4Dimensions } = await import('@/lib/mp4-probe');
      const providerVideoUrl = result.videoUrl;
      const buffer = providerVideoUrl.startsWith('https://generativelanguage.googleapis.com/') || providerVideoUrl.startsWith('data:')
        ? await (await import('@/lib/google-omni-video')).fetchGoogleOmniVideoBytes(providerVideoUrl)
        : new Uint8Array(await (await fetch(providerVideoUrl)).arrayBuffer());
      const dims = probeMP4Dimensions(buffer);
      const permanentUrl = await uploadVideo(admin, options.userId, options.projectId, options.snapshotId, buffer);
      const finalUrl = permanentUrl || providerVideoUrl;
      const finalMeta: VideoMeta = {
        ...options.videoMeta,
        taskId: result.taskId || options.taskId,
        status: 'completed',
        videoUrl: finalUrl,
        providerUrl: providerVideoUrl,
        videoPath: permanentUrl ? `${options.userId}/${options.projectId}/videos/${options.snapshotId}.mp4` : options.videoMeta.videoPath,
        ...(dims?.width ? { width: dims.width } : {}),
        ...(dims?.height ? { height: dims.height } : {}),
      };
      await admin.from('snapshots').update({ video_meta: finalMeta }).eq('id', options.snapshotId);
      console.log(`[google-omni] snapshot job completed: ${options.snapshotId} (${result.taskId || options.taskId})`);

      if (permanentUrl) {
        try {
          const { extractVideoPoster } = await import('@/lib/video-poster');
          const posterBuffer = await extractVideoPoster(permanentUrl);
          const posterPath = `${options.userId}/${options.projectId}/posters/${options.snapshotId}.jpg`;
          const { error: posterErr } = await admin.storage.from('images').upload(posterPath, posterBuffer, { contentType: 'image/jpeg', upsert: true });
          if (!posterErr) {
            const { data: urlData } = admin.storage.from('images').getPublicUrl(posterPath);
            if (urlData?.publicUrl) {
              await admin.from('snapshots').update({ image_url: urlData.publicUrl }).eq('id', options.snapshotId);
            }
          }
        } catch (posterErr) {
          console.warn('[google-omni] poster extraction failed:', posterErr);
        }
      }
    } catch (error) {
      console.error(`[google-omni] snapshot job crashed: ${options.snapshotId}:`, error);
      const { handleVideoFailure } = await import('@/lib/video-lifecycle');
      try {
        await handleVideoFailure(
          options.snapshotId,
          error instanceof Error ? error.message : String(error),
        );
      } catch (lifecycleError) {
        console.error(`[google-omni] failed to persist terminal state: ${options.snapshotId}:`, lifecycleError);
        throw lifecycleError;
      }
    }
  });
}

function modelFileContent(base64Data: string, mediaType: string) {
  return {
    type: 'file' as const,
    data: { type: 'data' as const, data: base64Data },
    mediaType,
  };
}

// Agent tool registry and tool-side execution dependencies.
// The public runner remains in agent.ts.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AgentContext {
  deliverySurface?: 'app' | 'external';
  abortSignal?: AbortSignal;
  studioResumeAuthorized?: boolean;
  /** Pinned with the system prompt for this invocation, including model retries. */
  corePromptMode?: CorePromptMode;
  currentImage: string;       // base64 data URL – updated after each generation
  referenceImages?: string[]; // base64 data URLs – user-uploaded references (up to 3)
  projectId: string;

  supabase?: any;             // Supabase client for workspace operations
  userId?: string;            // Current user ID for workspace
  /** Images generated during this run (base64). Streamed to frontend out-of-band. */
  generatedImages: string[];
  generatedImageMetadata?: Map<number, import('@/types').PhotoMetadata>;
  /** Background contract for the most recently generated image. */
  lastImageBackground?: ImageBackground;
  /** Which model was used for the last image generation */
  lastUsedModel?: ModelId;
  /** User's preferred model override */
  preferredModel?: ModelId;
  /** Supabase Storage URLs for animation (set when in animation mode) */
  animationImageUrls?: string[];
  /** User/app selected video model. Defaults to kling-4-flash when absent. */
  videoModel?: VideoModel;
  /** User/app selected video resolution. Defaults to auto. */
  videoResolution?: import('@/types').VideoResolution;
  /** Template Skill named by a verified home template launch. */
  skillLaunchSkillName?: string;
  /** Skill named by a `[Active skill: NAME]` prefix on the current request. */
  activeSkillName?: string;
  /** Skills whose SKILL.md was read in this run, in read order. */
  readSkillNames?: string[];
  /** True when the app video selector is in automatic mode. */
  videoAuto?: boolean;
  /** Project-scoped audio references imported through CLI/app music infrastructure. Not Timeline Media Index. */
  audioAttachments?: AudioAttachment[];
  /** Task ID + prompt set by generate_animation tool, emitted as animation_task event (v1) */
  // Legacy v1 fields — no longer set by generate_animation, but kept for SSE event type compat
  animationTaskId?: string;
  animationPrompt?: string;
  animationImageUrls_?: string[];
  animationModel?: string;
  /** Video snapshot pending emit (v2) */
  pendingVideoSnapshot?: { snapshotId: string; taskId: string; videoMeta: import('@/types').VideoMeta };
  pendingVideoSnapshots?: { snapshotId: string; taskId: string; videoMeta: import('@/types').VideoMeta }[];
  /** Workspace image snapshots already inserted into DB; emit so live timeline matches refresh state. */
  pendingImageSnapshots?: { snapshotId: string; imageUrl: string; description?: string }[];
  /** All snapshot images (URL preferred, base64 fallback). index 0 = <<<media_1>>> */
  snapshotImages: string[];
  /** Media Index entries explicitly introduced or referenced by the current user turn. */
  explicitMediaIndices: number[];
  /** 0-based index of the snapshot the user is currently viewing */
  currentSnapshotIndex: number;
  /** NSFW flag — assessed by the main Agent before image submission and retained during the session. */
  isNsfw?: boolean;
  /** Timeline version: 1 = legacy (project_animations), 2 = video-in-timeline (snapshots) */
  timelineVersion?: number;
  /** Published or autosaved composition used as the source for this turn. */
  currentDesignPath?: string;
  selectedElement?: SelectedElement;
  exportState?: AgentExportState;
  mediaRepair?: import('./agent-media-repair').MediaRepair;
  /** Seedance image URLs rejected during this turn; unchanged resubmission is blocked. */
  invalidVideoImageUrls?: Set<string>;
  execution?: DurableExecutionRef;
  /** The sole model-facing Agent Run that owns nested workflow invocations. */
  agentRunId?: string;
}

interface StudioRunCheckpoint {
  studioRunId?: string;
  studioRunStage?: string;
  studioRunStatePath?: string;
  deliveryPromise?: { width: number; height: number };
}

function studioCompositionPromiseError(
  checkpoint: StudioRunCheckpoint,
  design: { width?: unknown; height?: unknown },
): string | undefined {
  if (!['composition', 'review'].includes(checkpoint.studioRunStage || '') || !checkpoint.deliveryPromise) return;
  const width = Number(design.width);
  const height = Number(design.height);
  if (width === checkpoint.deliveryPromise.width && height === checkpoint.deliveryPromise.height) return;
  return `Studio Composition must keep the locked delivery resolution ${checkpoint.deliveryPromise.width}x${checkpoint.deliveryPromise.height}; received ${width || 'missing'}x${height || 'missing'}. Reuse the Brief/Proposal delivery promise before previewing or publishing.`;
}

export interface StreamedCodeCheckpoint {
  streamedCodePath?: string;
  streamedCodeChars?: number;
  streamedCodeTargetPath?: string;
}

export async function getStudioRunCheckpoint(ctx: AgentContext): Promise<StudioRunCheckpoint> {
  if (!ctx.supabase || !ctx.userId || !ctx.projectId || !ctx.agentRunId) return {};
  try {
    const studio = await import('./studio-run');
    const store = new studio.WorkspaceStudioRunStore(ctx.supabase, ctx.userId);
    const run = (await store.listRuns(ctx.projectId)).find(candidate => (
      candidate.agentRunId === ctx.agentRunId
    ));
    if (!run || !run.currentStage || run.status !== 'running') return {};
    return {
      studioRunId: run.id,
      studioRunStage: run.currentStage,
      studioRunStatePath: studio.studioRunStatePath(run.projectId, run.id),
      deliveryPromise: {
        width: run.deliveryPromise.width,
        height: run.deliveryPromise.height,
      },
    };
  } catch (error) {
    console.warn('[agent] failed to resolve Studio Run recovery checkpoint:', error);
    return {};
  }
}

export interface AudioAttachment {
  audioUrl: string;
  compositionAudioId?: string;
  title?: string;
  duration?: number;
  trackIndex?: number;
  /** Generated audio intent (voiceover, music, mixed, ...), shown in the Audio Index. */
  kind?: string;
}

interface WorkspaceMediaOutputDraft {
  path?: string;
  storageUrl: string;
  contentType: string;
  description?: string;
  duration?: number | null;
  width?: number;
  height?: number;
  updatedAt?: string;
}

export type AgentStreamEvent =
  | { type: 'status'; text: string }
  | { type: 'content'; text: string }
  | { type: 'source'; sourceType: 'url'; id: string; url: string; title?: string }
  | { type: 'new_turn' }  // signals start of a new assistant response (after tool result)
  | { type: 'image'; image: string; usedModel?: string; snapshotId?: string; imageUrl?: string; description?: string; metadata?: import('@/types').PhotoMetadata }
  | { type: 'tool_call'; tool: string; input: Record<string, unknown>; displayInput?: Record<string, unknown>; images?: string[]; toolCallId?: string; step?: number }
  | { type: 'tool_result'; tool: string; toolCallId?: string; step?: number; output?: unknown }
  | { type: 'animation_task'; taskId: string; prompt: string; imageUrls?: string[]; model?: string }
  | { type: 'video_snapshot'; snapshotId: string; taskId: string; videoMeta: import('@/types').VideoMeta }
  | { type: 'image_analyzed'; imageIndex: number }  // emitted after analyze_image completes (1-based)
  | { type: 'capture_frame'; frame: number; uploadPath: string; captureId: string }  // request frontend to capture a frame via renderStillOnWeb
  | { type: 'preview_frame_captured'; workspaceUrl: string }  // emitted after preview_frame completes — CUI shows inline
  | { type: 'nsfw_detected' }  // main Agent assessment persists in the client session
  | { type: 'reasoning_start' }           // new thinking round started
  | { type: 'reasoning'; text: string }  // extended thinking delta
  | { type: 'coding'; text: string }  // tool-input-delta heartbeat — Agent writing code params
  | { type: 'code_stream'; text: string; done?: boolean }  // run_code code streamed in chunks (avoids large SSE events on iOS)
  | { type: 'focus_snapshot'; snapshotId: string }
  | { type: 'render' | 'composition'; code: string; width: number; height: number; props?: Record<string, unknown>; animation?: { fps: number; durationInSeconds: number; format?: string }; editables?: import('@/types').EditableField[]; fontSubstitutions?: Record<string, string>; elementEdit?: import('./editor/element-edit').ElementEditReceipt; __makaronEditableRevision?: number; description?: string; snapshotId?: string; sourceDesignPath?: string; published?: boolean; previewUrl?: string; prePublished?: boolean }  // Agent React composition for browser rendering
  | { type: 'design'; code: string; width: number; height: number; props?: Record<string, unknown>; animation?: { fps: number; durationInSeconds: number; format?: string }; editables?: import('@/types').EditableField[]; fontSubstitutions?: Record<string, string>; published?: boolean }  // @deprecated — backward compat alias for 'render'
  | {
      type: 'context_compaction';
      provider: 'anthropic' | 'openai';
      originProvider?: import('./agent-models').AgentModelProvider;
      modelId?: string;
      compactedThrough?: string;
      summary?: string;
      appliedEdits?: Array<Record<string, unknown>>;
      item?: {
        kind: 'openai.compaction';
        providerKey: string;
        itemId: string;
        encryptedContent: string;
      };
      inputTokens?: number;
    }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; cacheWriteTelemetryComplete?: boolean; providerCostUsd?: number; webSearchCalls?: number; model: string; provider: string }  // token usage for billing (inputTokens = noCache only)
  | { type: 'done' }
  | {
      type: 'error';
      message: string;
      code?: string;
      recoverable?: boolean;
      checkpoint?: {
        draftPath?: string;
        previewUrl?: string;
        lastTool?: string;
        finishReason?: string;
        rawFinishReason?: string;
        studioRunId?: string;
        studioRunStage?: string;
        studioRunStatePath?: string;
        streamedCodePath?: string;
        streamedCodeChars?: number;
        compositionPartPaths?: string[];
        errorDetail?: string;
      };
    };

// Skill types (workspace replaces hardcoded SKILL_PROMPTS map)
// Workspace service — unified access to skills, memory, assets
import * as workspace from './workspace';
import { evolvingSkillBundlePaths, recordEvolvingSkillUsage } from './skill-evolution';

// ---------------------------------------------------------------------------
// Shared image reference utilities
// ---------------------------------------------------------------------------

/** Validate a 1-based snapshot index. Returns 0-based index or error. */
function validateImageIndex(snapshotImages: string[], index: number): { idx: number; error?: string } {
  const idx = index - 1;
  if (idx < 0 || idx >= snapshotImages.length) {
    return { idx: -1, error: `Invalid index ${index}. Available: 1-${snapshotImages.length}` };
  }
  if (!snapshotImages[idx]) return { idx: -1, error: 'No image at this index' };
  return { idx };
}

function resolveSeedAudioReferences(
  audioAttachments: AudioAttachment[] | undefined,
  refs: string[] | undefined,
): { references: string[]; error?: string } {
  if (!refs?.length) return { references: [] };
  const attachments = audioAttachments || [];
  const references: string[] = [];
  const invalid: string[] = [];
  for (const rawRef of refs) {
    const ref = String(rawRef).trim();
    const match = ref.match(/^audio_(\d+)$/i);
    if (match) {
      const audio = attachments[Number(match[1]) - 1];
      if (!audio?.audioUrl) {
        invalid.push(ref);
      } else {
        references.push(audio.audioUrl);
      }
      continue;
    }
    if (/^https:\/\//i.test(ref) || /^[a-z0-9][a-z0-9._:/-]{2,}$/i.test(ref)) {
      references.push(ref);
    } else {
      invalid.push(ref);
    }
  }
  if (invalid.length) {
    const available = attachments.map((audio, i) => `audio_${i + 1}${audio.title ? ` (${audio.title})` : ''}`).join(', ') || 'none';
    return {
      references,
      error: `Invalid reference_voices: ${invalid.join(', ')}. Use Audio Index labels (${available}) or a provider preset voice ID.`,
    };
  }
  return { references };
}

// Newly generated audio has not passed through the next turn's project context yet.
async function generatedTrackIds(ctx: AgentContext, urls: string[]) {
  const { supabase, projectId, userId } = ctx;
  if (!supabase || !projectId || !userId || !urls.length) return;
  try {
    const { readProjectAudioIds } = await import('./composition-audio.server');
    return await readProjectAudioIds({ supabase, projectId, userId }, urls);
  } catch {
    // A lookup failure must never turn a completed, billable generation into a retry.
    console.warn('[audio] Project track lookup unavailable after generation');
  }
}

function addAudioAttachment(ctx: AgentContext, audio: AudioAttachment | null | undefined): number {
  if (!audio?.audioUrl || !/^https?:\/\//.test(audio.audioUrl)) {
    return ctx.audioAttachments?.length || 0;
  }

  const next = [...(ctx.audioAttachments || [])];
  const existing = next.findIndex(item => item.audioUrl === audio.audioUrl);
  if (existing >= 0) {
    next[existing] = { ...next[existing], ...audio };
    ctx.audioAttachments = next;
    return existing + 1;
  }

  next.push(audio);
  ctx.audioAttachments = next;
  return next.length;
}

function cleanMusicField(value: unknown, fallback = ''): string {
  return String(value ?? fallback).replace(/[|\n\r]/g, ' ').trim();
}

function getPlayableAudioUrl(record: Record<string, unknown>): string {
  return typeof record.audioUrl === 'string' && /^https?:\/\//.test(record.audioUrl)
    ? record.audioUrl
    : typeof record.streamAudioUrl === 'string' && /^https?:\/\//.test(record.streamAudioUrl)
      ? record.streamAudioUrl
      : typeof record.url === 'string' && /^https?:\/\//.test(record.url)
        ? record.url
        : '';
}

/** Takes of one audio result. `tracks` is the legacy field name kept for older tool history. */
function getAudioTakeList(record: Record<string, unknown>): Record<string, unknown>[] {
  const list = Array.isArray(record.takes) ? record.takes : Array.isArray(record.tracks) ? record.tracks : [];
  return list.filter((take): take is Record<string, unknown> => !!take && typeof take === 'object');
}

function formatMusicLine(record: Record<string, unknown>, fallbackTrackIndex = 0): string | null {
  const audioUrl = getPlayableAudioUrl(record);
  if (!audioUrl) return null;

  const title = cleanMusicField(record.title, 'Generated audio');
  const duration = Number(record.duration);
  const safeDuration = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0;
  const trackIndex = Number(record.trackIndex);
  const safeTrackIndex = Number.isInteger(trackIndex) && trackIndex >= 0 ? trackIndex : fallbackTrackIndex;
  const tags = cleanMusicField(record.tags, 'audio,generated');
  // Generation is synchronous and persisted before the tool returns, so the
  // permanent audioUrl is both the playable and the final URL.
  const playUrl = audioUrl;
  const finalUrl = audioUrl;

  return `music:${safeTrackIndex}|${title}|${safeDuration}|${tags}|${playUrl}|${finalUrl}`;
}

export function formatGeneratedAudioForCui(toolName: string | undefined, output: unknown, locale = normalizeLocale('en')): string | null {
  if (!toolName || !['generate_voiceover', 'generate_audio', 'generate_music', 'get_audio_status'].includes(toolName)) return null;
  if (!output || typeof output !== 'object') return null;
  const record = output as Record<string, unknown>;
  if (record.success === false) return null;

  // Multi-take results (e.g. Suno's 2 takes) render one selectable card per take.
  const takeList = getAudioTakeList(record);
  const tracks = takeList.length > 1
    ? takeList
        .map((track, index) => formatMusicLine(track, index))
        .filter((line): line is string => !!line)
    : [];
  if (tracks.length) {
    return `\n\n🎵 ${translate(locale, 'agent.audio.generated')}\n${tracks.join('\n')}\n`;
  }

  const audioUrl = getPlayableAudioUrl(record);
  if (!audioUrl) return null;
  const title = cleanMusicField(
    record.title,
    toolName === 'generate_voiceover' ? 'Generated voiceover' : 'Generated audio',
  );
  const line = formatMusicLine({
    ...record,
    title,
    tags: cleanMusicField(record.tags, toolName === 'generate_voiceover' ? 'voiceover,tts' : 'audio,generated'),
    audioUrl,
  });
  if (!line) return null;

  return `\n\n🎵 ${translate(locale, 'agent.audio.generatedNamed', title)}\n${line}\n`;
}

function formatGeneratedAudioForModel(toolName: string, output: unknown): string {
  if (!output || typeof output !== 'object') return 'Audio tool completed.';
  const record = output as Record<string, unknown>;
  if (record.status === 'processing' || record.status === 'submitting') {
    return `Audio request ${record.requestId} is ${record.status}. Call get_audio_status using this request ID; do not generate again.`;
  }
  if (record.success === false) {
    return `Audio generation failed: ${String(record.message || 'unknown error')}`;
  }
  const takeList = getAudioTakeList(record);
  if (takeList.length > 1) {
    const trackLines = takeList
      .map((item, index) => {
        const audioUrl = getPlayableAudioUrl(item);
        if (!audioUrl) return '';
        const title = cleanMusicField(item.title, `Generated music ${index + 1}`);
        const duration = typeof item.duration === 'number' && Number.isFinite(item.duration)
          ? `${Math.round(item.duration)}s`
          : 'unknown duration';
        const audioIndex = typeof item.audioIndex === 'number' && Number.isFinite(item.audioIndex)
          ? item.audioIndex
          : index + 1;
        const providerFinal = typeof item.providerAudioUrl === 'string' && item.providerAudioUrl !== audioUrl
          ? `\n  Provider final URL, if already available: ${item.providerAudioUrl}`
          : '';
        return `- ${index === 0 ? 'Default take' : `Alternate take ${index + 1}`}: <<<audio_${audioIndex}>>> ${title} (${duration})\n  Resolved public audioUrl: ${audioUrl}${providerFinal}`;
      })
      .filter(Boolean);
    if (trackLines.length) {
      const provider = cleanMusicField(record.model || record.provider, '');
      return [
        `${trackLines.length} takes are ready from one generation${provider ? ` (${provider})` : ''}. All are in the Audio Index.`,
        'Use the default take unless the user picks an alternate; the user sees every take as a selectable card, so do not regenerate just to offer options.',
        'For Remotion, put the chosen Audio Index marker in a composition prop and pass that prop to <Audio src={...}>.',
        ...trackLines,
        record.fallbackFrom ? `Note: ${String(record.fallbackFrom)} was unavailable; this result came from the Seed Audio fallback.` : '',
      ].filter(Boolean).join('\n');
    }
  }
  const title = cleanMusicField(record.title, toolName === 'generate_voiceover' ? 'Generated voiceover' : 'Generated audio');
  const audioUrl = getPlayableAudioUrl(record);
  const duration = typeof record.duration === 'number' && Number.isFinite(record.duration)
    ? `${Math.round(record.duration)}s`
    : 'unknown duration';
  const trackIndex = typeof record.trackIndex === 'number' && Number.isFinite(record.trackIndex)
    ? record.trackIndex
    : undefined;
  const takeAudioIndex = takeList[0]?.audioIndex;
  const audioIndex = typeof takeAudioIndex === 'number' && takeAudioIndex > 0 ? takeAudioIndex
    : trackIndex != null ? trackIndex + 1 : null;
  const marker = audioIndex != null ? `<<<audio_${audioIndex}>>>` : 'Audio Index';
  const provider = cleanMusicField(record.provider || record.model, '');
  const resolved = audioUrl
    ? `Resolved public audioUrl: ${audioUrl}\nFor Remotion, put the Audio Index marker in a composition prop and pass that prop to <Audio src={...}>. Do not regenerate this audio unless the duration or style is wrong.`
    : 'No public audioUrl was returned; do not use this result as playable audio.';
  return [
    `${title} generated successfully (${duration}${provider ? `, ${provider}` : ''}).`,
    `Added to Audio Index as ${marker}.`,
    resolved,
    typeof record.message === 'string' ? `Tool message: ${record.message}` : '',
  ].filter(Boolean).join('\n');
}

function formatGeneratedImageForModel(output: unknown): string {
  if (!output || typeof output !== 'object') return 'Image tool completed.';
  const record = output as Record<string, unknown>;
  if (record.success === false) {
    return `Image generation failed: ${String(record.message || 'unknown error')}`;
  }
  const mediaIndex = typeof record.mediaIndex === 'number' && Number.isFinite(record.mediaIndex)
    ? record.mediaIndex
    : undefined;
  const marker = mediaIndex ? `<<<media_${mediaIndex}>>>` : 'the new Media Index item';
  const imageUrl = typeof record.imageUrl === 'string' && /^https?:\/\//.test(record.imageUrl)
    ? record.imageUrl
    : '';
  const urlLine = imageUrl
    ? `Resolved image URL: ${imageUrl}`
    : `A public image URL may not be available in this same tool result yet because upload happens asynchronously.`;
  return [
    `Image generated successfully and added to the timeline as ${marker}.`,
    ...(typeof record.usedModel === 'string' ? [`Actual image model: ${record.usedModel}; provider: ${String(record.provider ?? 'unknown')}${record.providerModel ? `; provider model: ${String(record.providerModel)}` : ''}. Report this actual route.`] : []),
    ...(typeof record.taskId === 'string' ? [`Provider request/task: ${record.taskId}.`] : []),
    urlLine,
    `For Remotion composition run_code, use ${imageUrl ? 'the resolved URL' : marker} directly in props/code; run_code resolves Media Index markers before rendering.`,
    `Do not call list_files or write_file(fromWorkspaceOutputs) to find this generated image. It is timeline media, not a workspace file output.`,
    typeof record.message === 'string' ? `Tool message: ${record.message}` : '',
  ].filter(Boolean).join('\n');
}

async function createNarrationCueArtifact(input: {
  ctx: AgentContext;
  transcript: VolcengineAsrTranscript;
  expectedSections?: ExpectedNarrationSection[];
  fps?: number;
}): Promise<{
  narrationCueSheet?: ReturnType<typeof buildNarrationCueSheet>;
  narrationCuePath?: string;
}> {
  if (!input.expectedSections?.length) return {};
  const narrationCueSheet = buildNarrationCueSheet({
    transcript: input.transcript,
    sections: input.expectedSections,
    fps: input.fps,
  });
  if (!input.ctx.supabase || !input.ctx.userId) return { narrationCueSheet };
  const narrationCuePath = `${input.ctx.projectId}/audio/narration-cues-${input.transcript.requestId}.json`;
  const saved = await workspace.writeFile(
    narrationCuePath,
    JSON.stringify(narrationCueSheet, null, 2),
    input.ctx.supabase,
    input.ctx.userId,
    'application/json',
  );
  if (!saved.success) {
    throw new Error(saved.error || 'Failed to persist narration cue sheet.')
  }
  return { narrationCueSheet, narrationCuePath };
}

async function createOptionalNarrationCueArtifact(input: {
  ctx: AgentContext;
  transcript: VolcengineAsrTranscript;
  expectedSections?: ExpectedNarrationSection[];
  fps?: number;
}): Promise<{
  narrationCueSheet?: ReturnType<typeof buildNarrationCueSheet>;
  narrationCuePath?: string;
  narrationWarning?: string;
}> {
  try {
    return await createNarrationCueArtifact(input);
  } catch (error) {
    const narrationWarning = `Optional narration alignment was skipped: ${error instanceof Error ? error.message : String(error)}`;
    console.warn('[transcribe_audio] optional narration alignment failed:', narrationWarning);
    return { narrationWarning };
  }
}

async function createTranscriptArtifact(input: {
  ctx: AgentContext;
  transcript: VolcengineAsrTranscript;
}): Promise<{ transcriptPath?: string; transcriptWarning?: string }> {
  if (!input.ctx.supabase || !input.ctx.userId) return {};
  const transcriptPath = `${input.ctx.projectId}/transcripts/asr-${input.transcript.requestId}.json`;
  const artifactTranscript = { ...input.transcript };
  delete artifactTranscript.sourceUrl;
  const saved = await workspace.writeFile(
    transcriptPath,
    JSON.stringify(artifactTranscript, null, 2),
    input.ctx.supabase,
    input.ctx.userId,
    'application/json',
  );
  if (!saved.success) {
    const transcriptWarning = saved.error || 'Failed to persist the full ASR transcript artifact.';
    console.warn('[transcribe_audio] transcript artifact persistence failed:', transcriptWarning);
    return { transcriptWarning };
  }
  return { transcriptPath };
}

async function validateCompositionMediaAspect(
  ctx: AgentContext,
  result: { code: string; props?: Record<string, unknown>; width?: number; height?: number },
  targetAspectRatio?: string,
  videoLayout?: 'primary' | 'inset',
): Promise<string | null> {
  const outputWidth = Number(result.width || 1080);
  const outputHeight = Number(result.height || 1350);
  if (!Number.isFinite(outputWidth) || !Number.isFinite(outputHeight) || outputWidth <= 0 || outputHeight <= 0) {
    return null;
  }
  // An explicit output target owns the canvas, independently of source shape.
  // This is a semantic tool argument, not a keyword guess from the user prompt.
  if (targetAspectRatio !== undefined) {
    const parts = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(targetAspectRatio);
    const targetRatio = parts ? Number(parts[1]) / Number(parts[2]) : NaN;
    if (!Number.isFinite(targetRatio) || targetRatio <= 0) {
      return 'Invalid target_aspect_ratio. Use a positive width:height ratio such as "9:16".';
    }
    if (Math.abs((outputWidth / outputHeight) / targetRatio - 1) > 0.01) return `Composition rejected: returned canvas ${Math.round(outputWidth)}x${Math.round(outputHeight)} does not match the requested target_aspect_ratio ${targetAspectRatio}. Keep the requested target, preserve source pixels with proportional scaling and contain/background (crop only when authorized), and repair the saved composition; do not switch to Node/FFmpeg.`;
  }
  if (!ctx.supabase || !ctx.projectId) return null;

  try {
    const { data: rows } = await ctx.supabase
      .from('snapshots')
      .select('id, video_meta')
      .eq('project_id', ctx.projectId)
      .eq('type', 'video');

    const haystack = JSON.stringify({ code: result.code, props: result.props ?? {} });
    const videoRows = (rows ?? []) as Array<{ id?: string; video_meta?: Record<string, unknown> | null }>;
    const matched: Array<{ url: string; width: number; height: number }> = [];

    for (const row of videoRows) {
      const meta = row.video_meta;
      if (!meta) continue;
      const url = typeof meta.videoUrl === 'string' ? meta.videoUrl : '';
      if (!url || !haystack.includes(url)) continue;

      let width = Number(meta.width);
      let height = Number(meta.height);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        const probed = await probeTimelineVideoDimensions(url);
        if (probed) {
          width = probed.width;
          height = probed.height;
          if (row.id) {
            const nextMeta = { ...meta, width, height };
            const { error } = await ctx.supabase
              .from('snapshots')
              .update({ video_meta: nextMeta })
              .eq('id', row.id).eq('video_meta->>videoUrl', url);
            if (error) console.warn('[composition-aspect] failed to cache probed dimensions:', error.message);
          }
        }
      }

      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        matched.push({ url, width, height });
      }
    }

    if (!matched.length) return null;

    const sourceRatios = matched.map(item => item.width / item.height);
    const minRatio = Math.min(...sourceRatios);
    const maxRatio = Math.max(...sourceRatios);
    const sourceRatio = sourceRatios.reduce((sum, ratio) => sum + ratio, 0) / sourceRatios.length;
    const outputRatio = outputWidth / outputHeight;

    // Only hard-reject when selected videos clearly share one aspect. Mixed-ratio
    // timelines may intentionally use a platform canvas with contain/background.
    if ((maxRatio - minRatio) / sourceRatio > 0.03) return null;
    if (Math.abs(outputRatio / sourceRatio - 1) <= 0.05) {
      return videoLayout === 'inset' ? null : validatePrimaryVideoFraming(result.code, outputWidth, outputHeight);
    }
    if (targetAspectRatio !== undefined) return null;

    const first = matched[0];
    const sourceAspect = formatAspectRatio(first.width, first.height) || `${first.width}:${first.height}`;
    const outputAspect = formatAspectRatio(outputWidth, outputHeight) || `${outputWidth}:${outputHeight}`;
    const dims = matched.map(item => `${Math.round(item.width)}x${Math.round(item.height)}`).join(', ');
    const recommended = first.width < first.height
      ? '1080x1920'
      : first.width > first.height
        ? '1920x1080'
        : '1080x1080';

    return `Composition rejected: selected timeline video(s) are ${dims} (${sourceAspect}), but the returned canvas is ${Math.round(outputWidth)}x${Math.round(outputHeight)} (${outputAspect}). Preserve the selected video aspect ratio; use a proportional canvas such as ${recommended}, then rerun runtime:"composition". If the user explicitly requested a different output aspect, keep that canvas and pass target_aspect_ratio (for example "9:16"); fit the source proportionally with contain/background or authorized cropping. Repair the saved composition, not a Node/FFmpeg replacement.`;
  } catch {
    return null;
  }
}

async function probeTimelineVideoDimensions(url: string): Promise<{ width: number; height: number } | null> {
  const { probeVideoDimensionsFromUrl } = await import('./video-dimensions');
  return probeVideoDimensionsFromUrl(url);
}

/** Fetch an image source (URL or base64 data URL) into a JPEG Buffer.
 *  Always normalizes to JPEG to avoid MIME type mismatches (e.g. PNG labeled as JPEG). */
async function fetchImageBuffer(
  source: string,
  opts?: { maxBytes?: number; maxPx?: number; quality?: number },
): Promise<Buffer> {
  let buf: Buffer;
  if (source.startsWith('http')) {
    buf = Buffer.from(await (await fetch(source)).arrayBuffer());
  } else {
    buf = Buffer.from(source.replace(/^data:image\/\w+;base64,/, ''), 'base64');
  }
  // Always convert to JPEG so every vision-capable Agent model gets a consistent MIME type.
  const maxPx = opts?.maxPx ?? 2048;
  const quality = opts?.quality ?? 90;
  buf = Buffer.from(await sharp(buf)
    .resize(maxPx, maxPx, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer());
  return buf;
}

async function readSnapshotIndex(ctx: AgentContext): Promise<AgentSnapshotIndexRow[]> {
  if (!ctx.supabase || !ctx.projectId) return [];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { data: dbSnaps, error } = await ctx.supabase
        .from('snapshots')
        .select('id, image_url, sort_order, type, video_meta, design_path')
        .eq('project_id', ctx.projectId)
        .order('sort_order');
      if (error) throw error;
      if (!dbSnaps?.length) return [];
      return dbSnaps as AgentSnapshotIndexRow[];
    } catch (error) {
      if (attempt === 2) {
        console.warn('[agent] failed to refresh timeline Media Index after 3 attempts:', error);
      } else {
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
  }
  return [];
}

/** Refresh ctx.snapshotImages from DB — replaces base64 entries with Storage URLs, video snapshots with video URLs. */
async function refreshSnapshotUrls(ctx: AgentContext): Promise<AgentSnapshotIndexRow[]> {
  const rows = await readSnapshotIndex(ctx);
  if (rows.length) {
    const nextUrls = rebuildAgentSnapshotUrls(rows, ctx.snapshotImages);
    ctx.snapshotImages.splice(0, ctx.snapshotImages.length, ...nextUrls);
  }
  return rows;
}

/**
 * Validate a Media Index, refreshing the timeline from the database once when
 * it is missing. Server-side tasks (Retake, upscale pipelines) publish new
 * snapshots without touching this run's in-memory list.
 */
async function validateFreshMediaIndex(ctx: AgentContext, index: number): Promise<{ idx: number; error?: string }> {
  const first = validateImageIndex(ctx.snapshotImages, index);
  if (!first.error || !ctx.supabase || !ctx.projectId || !Number.isInteger(index) || index < 1) return first;
  await refreshSnapshotUrls(ctx);
  return validateImageIndex(ctx.snapshotImages, index);
}

function isVideoUrl(url?: string | null): boolean {
  return /\.(mp4|mov|webm)(?:\?|$)/i.test(url || '');
}

async function resolveVideoUrlForMediaIndex(ctx: AgentContext, mediaIndex: number): Promise<{
  idx: number;
  videoUrl?: string;
  duration?: number;
  fps?: number;
  sourceRange?: VideoSourceRange;
  error?: string;
}> {
  const v = await validateFreshMediaIndex(ctx, mediaIndex);
  if (v.error) return { idx: -1, error: v.error };

  const directUrl = ctx.snapshotImages[v.idx];
  if (!ctx.supabase || !ctx.userId) {
    if (isVideoUrl(directUrl)) return { idx: v.idx, videoUrl: directUrl };
    return { idx: v.idx, error: `No video file found at <<<media_${mediaIndex}>>>. Use analyze_image for still images/posters, or preview_frame for Remotion compositions.` };
  }

  try {
    const { data: snaps, error: snapErr } = await ctx.supabase
      .from('snapshots')
      .select('type, image_url, video_meta')
      .eq('project_id', ctx.projectId)
      .order('sort_order', { ascending: true });
    if (snapErr) console.error('[resolveVideoUrlForMediaIndex] DB query error:', snapErr.message);

    const snap = snaps?.[v.idx] as { type?: string; image_url?: string; video_meta?: Record<string, unknown> } | undefined;
    const meta = snap?.video_meta;
    const videoUrl = typeof meta?.videoUrl === 'string' ? meta.videoUrl : '';
    const posterOrFallback = typeof snap?.image_url === 'string' ? snap.image_url : directUrl;
    const fallbackVideoUrl = isVideoUrl(posterOrFallback) ? posterOrFallback : '';
    const duration = Number(meta?.duration);
    const fps = Number(meta?.fps);
    const sourceRange = sourceRangeFromVideoMeta(meta);

    if (videoUrl || fallbackVideoUrl) {
      return {
        idx: v.idx,
        videoUrl: videoUrl || fallbackVideoUrl,
        duration: Number.isFinite(duration) ? duration : undefined,
        fps: Number.isFinite(fps) ? fps : undefined,
        sourceRange,
      };
    }
  } catch (e) {
    console.error('[resolveVideoUrlForMediaIndex] exception:', e);
  }

  if (isVideoUrl(directUrl)) return { idx: v.idx, videoUrl: directUrl };
  return { idx: v.idx, error: `No real video file found at <<<media_${mediaIndex}>>>. Use preview_frame only for Remotion compositions with design_path.` };
}

function scopeVideoQuestionToSourceRange(question: string | undefined, range: VideoSourceRange | undefined): string | undefined {
  if (!range) return question;
  const directive = `Analyze only the bounded original-source interval from ${range.start_sec}s through ${range.end_sec}s. Ignore content outside it. Report any timestamps in the original source timebase, not relative to zero.`;
  return question ? `${directive}\nFocus request: ${question}` : directive;
}

async function resolveCompositionSource(ctx: AgentContext, input: {
  media_index?: number;
  snapshot_id?: string;
  design_path?: string;
}): Promise<{
  mediaIndex?: number;
  snapshotId?: string;
  designPath?: string;
  design?: DesignPayload;
  error?: string;
}> {
  if (input.design_path) {
    // An exact workspace design path is the strongest source identity. Models
    // sometimes include a display index or guessed snapshot label alongside it;
    // forwarding that weaker identity makes the exporter look up a snapshot that
    // may not exist even though the editable composition is already available.
    return { designPath: input.design_path };
  }
  if (input.snapshot_id && !input.media_index) {
    if (!ctx.supabase) return { snapshotId: input.snapshot_id };
    const { data: snapshot, error } = await ctx.supabase
      .from('snapshots')
      .select('design_path')
      .eq('project_id', ctx.projectId)
      .eq('id', input.snapshot_id)
      .maybeSingle();
    if (error) return { error: `Snapshot lookup failed: ${error.message}` };
    return {
      snapshotId: input.snapshot_id,
      designPath: typeof snapshot?.design_path === 'string' ? snapshot.design_path : undefined,
    };
  }
  if (input.media_index !== undefined) {
    if (!ctx.supabase) return { error: 'Timeline lookup requires workspace access.' };

    const { data: snaps, error } = await ctx.supabase
      .from('snapshots')
      .select('id, type, design_path')
      .eq('project_id', ctx.projectId)
      .order('sort_order', { ascending: true });
    if (error) return { error: `Snapshot lookup failed: ${error.message}` };

    const idx = input.media_index - 1;
    const available = snaps?.length || 0;
    if (!Number.isInteger(input.media_index) || idx < 0 || idx >= available) {
      return { error: `Invalid index ${input.media_index}. Available: 1-${available}.` };
    }

    const snap = snaps?.[idx] as { id?: string; type?: string; design_path?: string | null } | undefined;
    if (!snap) return { error: `No snapshot found for <<<media_${input.media_index}>>>.` };
    if (!snap.design_path) {
      return { error: `<<<media_${input.media_index}>>> is ${snap.type || 'media'}, not an editable Remotion composition.` };
    }
    return { mediaIndex: input.media_index, snapshotId: snap.id, designPath: snap.design_path };
  }

  const design = (ctx as any).__lastDesignPayload as DesignPayload | undefined;
  if (design?.code) return { design };
  return { error: 'No composition source found. Use run_code first, or pass media_index/snapshot_id/design_path.' };
}

async function resolveImageForAnalysis(ctx: AgentContext, options: {
  imageUrl?: string;
  imageMediaIndex?: number;
  workspacePath?: string;
}): Promise<{ image?: string; source?: string; error?: string }> {
  if (options.imageUrl) {
    if (/^(https?:\/\/|data:image\/)/i.test(options.imageUrl)) {
      return { image: options.imageUrl, source: options.imageUrl.startsWith('data:') ? 'data-url' : 'image_url' };
    }
    return { error: 'image_url must be an http(s) URL or data:image URL.' };
  }

  if (options.workspacePath) {
    const result = await workspace.readFile(options.workspacePath, ctx.supabase, ctx.userId);
    if (!result) return { error: `Workspace image not found: ${options.workspacePath}` };
    if (!result.contentType.startsWith('image/')) return { error: `Workspace file is not an image: ${options.workspacePath}` };
    return { image: result.storageUrl || result.content, source: options.workspacePath };
  }

  if (options.imageMediaIndex !== undefined) {
    const v = await validateFreshMediaIndex(ctx, options.imageMediaIndex);
    if (v.error) return { error: v.error };
    const image = ctx.snapshotImages[v.idx];
    if (isVideoUrl(image)) return { error: `<<<media_${options.imageMediaIndex}>>> is a video. Use an image snapshot, screenshot URL, or workspace_path as the frame anchor.` };
    return { image, source: `<<<media_${options.imageMediaIndex}>>>` };
  }

  return { error: 'locate_frame requires image_url, image_media_index, or workspace_path.' };
}

function isImageContentType(contentType?: string): boolean {
  return !!contentType?.startsWith('image/');
}

function isVideoContentType(contentType?: string): boolean {
  return !!contentType?.startsWith('video/');
}

function mediaKindMatches(contentType: string | undefined, mediaType: 'image' | 'video' | 'all'): boolean {
  if (mediaType === 'all') return isImageContentType(contentType) || isVideoContentType(contentType);
  if (mediaType === 'image') return isImageContentType(contentType);
  return isVideoContentType(contentType);
}

function inferWorkspaceContentType(filePathOrUrl: string): string {
  return mediaContentTypeOrBinary(filePathOrUrl);
}

async function ensureWorkspaceFileIndex(ctx: AgentContext, output: WorkspaceMediaOutputDraft): Promise<void> {
  if (!ctx.supabase || !ctx.userId || !output.path || !output.storageUrl) return;
  const { data: existing, error: lookupError } = await ctx.supabase
    .from('workspace_files')
    .select('path')
    .eq('user_id', ctx.userId)
    .eq('path', output.path)
    .maybeSingle();
  if (!lookupError && existing?.path) return;

  const { error } = await ctx.supabase.from('workspace_files').upsert({
    user_id: ctx.userId,
    path: output.path,
    content_type: output.contentType || inferWorkspaceContentType(output.path || output.storageUrl),
    size_bytes: null,
    storage_url: toPublicStorageUrl(output.storageUrl),
    updated_at: output.updatedAt || new Date().toISOString(),
  }, { onConflict: 'user_id,path' });
  if (error) {
    console.warn('[agent] failed to ensure workspace file index:', output.path, error.message);
    return;
  }
  workspace.clearWorkspaceCache();
}

async function recoverWorkspaceMediaPath(ctx: AgentContext, filePath: string): Promise<WorkspaceMediaOutputDraft | null> {
  if (!ctx.supabase || !ctx.userId || /^https?:\/\//i.test(filePath)) return null;
  const contentType = inferWorkspaceContentType(filePath);
  if (!mediaKindMatches(contentType, 'all')) return null;

  const storagePath = `${ctx.userId}/workspace/${filePath}`;
  const { data } = ctx.supabase.storage.from('images').getPublicUrl(storagePath);
  const storageUrl = toPublicStorageUrl(data?.publicUrl || '');
  if (!storageUrl) return null;

  const recovered: WorkspaceMediaOutputDraft = {
    path: filePath,
    storageUrl,
    contentType,
    updatedAt: new Date().toISOString(),
  };
  const validationError = await validatePublishableMediaUrl(recovered);
  if (validationError) return null;

  await ensureWorkspaceFileIndex(ctx, recovered);
  return recovered;
}

// A real MP4 needs ftyp/moov boxes plus at least one frame; anything this small is a text
// placeholder or a failed export, and publishing it surfaces as "video link expired" in the canvas.
const MIN_PUBLISHABLE_VIDEO_BYTES = 1024;
const BINARY_MEDIA_PATH_PATTERN = /\.(mp4|mov|webm|m4v|jpg|jpeg|png|webp|gif|heic|mp3|wav|m4a|aac|ogg|flac)$/i;

async function validatePublishableMediaUrl(output: WorkspaceMediaOutputDraft): Promise<string | null> {
  if (!output.storageUrl) return 'Missing storage URL.';
  try {
    const res = await fetch(output.storageUrl, { method: 'HEAD', cache: 'no-store' });
    if (!res.ok) {
      return `URL is not reachable (${res.status}): ${output.storageUrl}`;
    }
    const actualType = res.headers.get('content-type') || '';
    if (isImageContentType(output.contentType) && actualType && !actualType.startsWith('image/')) {
      return `Expected image but URL returned ${actualType}: ${output.storageUrl}`;
    }
    if (isVideoContentType(output.contentType) && actualType && !actualType.startsWith('video/') && !actualType.includes('octet-stream')) {
      return `Expected video but URL returned ${actualType}: ${output.storageUrl}`;
    }
    const contentLength = Number(res.headers.get('content-length'));
    if (isVideoContentType(output.contentType) && Number.isFinite(contentLength) && contentLength > 0 && contentLength < MIN_PUBLISHABLE_VIDEO_BYTES) {
      return `Expected a video file but it is only ${contentLength} bytes, so it is not playable: ${output.storageUrl}`;
    }
  } catch (err) {
    return `URL validation failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  return null;
}

function getWorkspaceMediaOutputs(ctx: AgentContext): WorkspaceMediaOutputDraft[] {
  return ((ctx as any).__workspaceMediaOutputs || []) as WorkspaceMediaOutputDraft[];
}

function rememberWorkspaceMediaOutputs(ctx: AgentContext, outputs: WorkspaceMediaOutputDraft[]): void {
  if (!outputs.length) return;
  const existing = getWorkspaceMediaOutputs(ctx);
  const seen = new Set(existing.map(o => o.path || o.storageUrl));
  const merged = [...existing];
  for (const output of outputs) {
    const key = output.path || output.storageUrl;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(output);
  }
  (ctx as any).__workspaceMediaOutputs = merged.slice(-30);
}

function cleanMediaDescription(description: string): string {
  return description
    .replace(/\s*:\s*(?:undefined|null|NaN)s?\s*$/i, '')
    .replace(/\b(?:undefined|null|NaN)s?\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function outputDisplayName(output: WorkspaceMediaOutputDraft, fallback: string): string {
  if (output.description) {
    const cleaned = cleanMediaDescription(output.description);
    if (cleaned) return cleaned;
  }
  const path = output.path || output.storageUrl;
  const file = path.split('/').pop()?.replace(/\.[a-z0-9]+$/i, '') || fallback;
  return file.replace(/[-_]+/g, ' ').trim() || fallback;
}

function normalizeMediaIdentity(value?: string | null): string | null {
  if (!value) return null;
  return value.split('#')[0].split('?')[0];
}

async function publishWorkspaceMediaOutputs(ctx: AgentContext, options: {
  workspacePaths?: string[];
  limit?: number;
  mediaType?: 'image' | 'video' | 'all';
  name?: string;
}): Promise<{ success: boolean; message: string; published: Array<{ snapshotId: string; type: 'image' | 'video'; url: string; path?: string; mediaIndex: number; ref: string }> }> {
  if (!ctx.supabase || !ctx.userId) {
    return { success: false, message: 'Workspace not available (no Supabase connection).', published: [] };
  }

  const mediaType = options.mediaType || 'all';
  const requestedPaths = (options.workspacePaths || []).filter(Boolean);
  const limit = Math.max(1, Math.min(options.limit || requestedPaths.length || 10, 20));
  const remembered = getWorkspaceMediaOutputs(ctx);
  const rememberedByPath = new Map(remembered.filter(o => o.path).map(o => [o.path!, o]));
  const rememberedByUrl = new Map(remembered.map(o => [o.storageUrl, o]));

  const candidates: WorkspaceMediaOutputDraft[] = [];

  if (requestedPaths.length > 0) {
    const pathSet = new Set(requestedPaths);
    candidates.push(...remembered.filter(o => (o.path && pathSet.has(o.path)) || pathSet.has(o.storageUrl)));

    const workspaceOnlyPaths = requestedPaths.filter(p => !/^https?:\/\//i.test(p));
    if (workspaceOnlyPaths.length > 0) {
      const { data, error } = await ctx.supabase
        .from('workspace_files')
        .select('path, content_type, storage_url, updated_at')
        .eq('user_id', ctx.userId)
        .in('path', workspaceOnlyPaths);
      if (error) return { success: false, message: `Workspace lookup failed: ${error.message}`, published: [] };
      candidates.push(...(data || []).map((row: Record<string, string>) => ({
        path: row.path,
        storageUrl: toPublicStorageUrl(row.storage_url),
        contentType: row.content_type,
        updatedAt: row.updated_at,
        ...rememberedByPath.get(row.path),
      })));

      const foundPaths = new Set((data || []).map((row: Record<string, string>) => row.path));
      const missingPaths = workspaceOnlyPaths.filter(p => !foundPaths.has(p));
      for (const missingPath of missingPaths) {
        const recovered = await recoverWorkspaceMediaPath(ctx, missingPath);
        if (recovered) candidates.push(recovered);
      }
    }

    candidates.push(...requestedPaths
      .filter(p => /^https?:\/\//i.test(p))
      .map(url => rememberedByUrl.get(url) || {
        storageUrl: toPublicStorageUrl(url),
        contentType: /\.(mp4|mov|webm)(?:\?|$)/i.test(url) ? 'video/mp4' : 'image/jpeg',
      } satisfies WorkspaceMediaOutputDraft));

    const order = new Map(requestedPaths.map((p, i) => [p, i]));
    candidates.sort((a, b) => (order.get(a.path || a.storageUrl) ?? 999) - (order.get(b.path || b.storageUrl) ?? 999));
  } else {
    candidates.push(...remembered.filter(o => mediaKindMatches(o.contentType, mediaType)).slice(-limit));

    const lookupPrefixes = [
      `${ctx.projectId}/media/%`,
      ...(mediaType !== 'video' ? [`${ctx.projectId}/drafts/%`] : []),
    ];
    const workspaceRows: Array<Record<string, string>> = [];
    for (const prefix of lookupPrefixes) {
      const { data, error } = await ctx.supabase
        .from('workspace_files')
        .select('path, content_type, storage_url, updated_at')
        .eq('user_id', ctx.userId)
        .like('path', prefix)
        .order('updated_at', { ascending: false })
        .limit(Math.max(limit * 3, 20));
      if (error) return { success: false, message: `Workspace lookup failed: ${error.message}`, published: [] };
      workspaceRows.push(...((data || []) as Array<Record<string, string>>));
    }

    const rows: WorkspaceMediaOutputDraft[] = workspaceRows
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
      .map((row: Record<string, string>) => ({
        path: row.path,
        storageUrl: toPublicStorageUrl(row.storage_url),
        contentType: row.content_type,
        updatedAt: row.updated_at,
        ...rememberedByPath.get(row.path),
      }))
      .filter((o: WorkspaceMediaOutputDraft) => mediaKindMatches(o.contentType, mediaType))
      .slice(0, limit)
      .reverse();
    candidates.push(...rows);
  }

  const unique = new Map<string, WorkspaceMediaOutputDraft>();
  for (const candidate of candidates) {
    if (!candidate.storageUrl || !mediaKindMatches(candidate.contentType, mediaType)) continue;
    unique.set(candidate.path || candidate.storageUrl, candidate);
  }
  const outputs = [...unique.values()].slice(-limit);
  if (!outputs.length) {
    const typeLabel = mediaType === 'all' ? 'image/video' : mediaType;
    if (requestedPaths.length > 0) {
      return {
        success: false,
        message: `No publishable workspace ${typeLabel} outputs found for requested path(s): ${requestedPaths.join(', ')}. The file must exist in workspace_files or at storage path {userId}/workspace/{path}.`,
        published: [],
      };
    }
    return { success: false, message: `No recent workspace ${typeLabel} outputs found for this project.`, published: [] };
  }

  for (const output of outputs) {
    const validationError = await validatePublishableMediaUrl(output);
    if (validationError) {
      return {
        success: false,
        message: `Cannot publish workspace media: ${validationError}\nUse a real workspace output returned by run_code/list_files, or re-run the media export so the file is saved before publishing.`,
        published: [],
      };
    }
  }

  const { VIDEO_PLACEHOLDER_IMAGE } = await import('@/lib/editor/timeline-derivations');
  const published: Array<{ snapshotId: string; type: 'image' | 'video'; url: string; path?: string; mediaIndex: number; ref: string }> = [];
  const ensureMediaIndex = (url: string) => {
    const identity = normalizeMediaIdentity(url);
    let index = ctx.snapshotImages.findIndex(existing => normalizeMediaIdentity(existing) === identity);
    if (index < 0) {
      ctx.snapshotImages.push(url);
      index = ctx.snapshotImages.length - 1;
    }
    ctx.currentSnapshotIndex = index;
    const mediaIndex = index + 1;
    return { mediaIndex, ref: `<<<media_${mediaIndex}>>>` };
  };
  const { data: existingVideoSnaps } = await ctx.supabase
    .from('snapshots')
    .select('id, video_meta')
    .eq('project_id', ctx.projectId)
    .eq('type', 'video');
  const existingVideoIdentities = new Map<string, string>();
  for (const snap of existingVideoSnaps || []) {
    const meta = (snap as { id: string; video_meta?: { videoUrl?: string; videoPath?: string } }).video_meta;
    const urlKey = normalizeMediaIdentity(meta?.videoUrl);
    const pathKey = normalizeMediaIdentity(meta?.videoPath);
    if (urlKey) existingVideoIdentities.set(`url:${urlKey}`, (snap as { id: string }).id);
    if (pathKey) existingVideoIdentities.set(`path:${pathKey}`, (snap as { id: string }).id);
  }

  for (const [index, output] of outputs.entries()) {
    const snapshotId = crypto.randomUUID();
    const sortResult = await ctx.supabase.rpc('next_sort_order', { p_project_id: ctx.projectId });
    const sortOrder = sortResult.data ?? Date.now();
    const description = outputDisplayName(output, `${options.name || 'workspace output'} ${index + 1}`);

    if (isVideoContentType(output.contentType)) {
      const urlKey = normalizeMediaIdentity(output.storageUrl);
      const pathKey = normalizeMediaIdentity(output.path);
      const duplicateSnapshotId = (urlKey && existingVideoIdentities.get(`url:${urlKey}`)) || (pathKey && existingVideoIdentities.get(`path:${pathKey}`));
      if (duplicateSnapshotId) {
        published.push({
          snapshotId: duplicateSnapshotId,
          type: 'video',
          url: output.storageUrl,
          path: output.path,
          ...ensureMediaIndex(output.storageUrl),
        });
        continue;
      }

      const taskId = `workspace-${snapshotId}`;
      const videoMeta: VideoMeta = {
        taskId,
        videoUrl: output.storageUrl,
        providerUrl: output.storageUrl,
        videoPath: output.path,
        prompt: description,
        sourceSnapshotIds: [],
        sourceUrls: [output.storageUrl],
        status: 'completed',
        duration: typeof output.duration === 'number' ? output.duration : null,
        model: 'upload',
        createdAt: new Date().toISOString(),
        width: output.width,
        height: output.height,
      };
      const { error } = await ctx.supabase.from('snapshots').insert({
        id: snapshotId,
        project_id: ctx.projectId,
        image_url: VIDEO_PLACEHOLDER_IMAGE,
        tips: [],
        message_id: '',
        sort_order: sortOrder,
        type: 'video',
        video_meta: videoMeta,
        description,
      });
      if (error) return { success: false, message: `Video publish failed: ${error.message}`, published };

      if (!ctx.pendingVideoSnapshots) ctx.pendingVideoSnapshots = [];
      ctx.pendingVideoSnapshots.push({ snapshotId, taskId, videoMeta });
      published.push({
        snapshotId,
        type: 'video',
        url: output.storageUrl,
        path: output.path,
        ...ensureMediaIndex(output.storageUrl),
      });
      if (urlKey) existingVideoIdentities.set(`url:${urlKey}`, snapshotId);
      if (pathKey) existingVideoIdentities.set(`path:${pathKey}`, snapshotId);
    } else if (isImageContentType(output.contentType)) {
      const { error } = await ctx.supabase.from('snapshots').insert({
        id: snapshotId,
        project_id: ctx.projectId,
        image_url: output.storageUrl,
        tips: [],
        message_id: '',
        sort_order: sortOrder,
        description,
      });
      if (error) return { success: false, message: `Image publish failed: ${error.message}`, published };

      if (!ctx.pendingImageSnapshots) ctx.pendingImageSnapshots = [];
      ctx.pendingImageSnapshots.push({ snapshotId, imageUrl: output.storageUrl, description });
      published.push({
        snapshotId,
        type: 'image',
        url: output.storageUrl,
        path: output.path,
        ...ensureMediaIndex(output.storageUrl),
      });
    }
  }

  return {
    success: true,
    message: `Published ${published.length} workspace media output${published.length === 1 ? '' : 's'} to timeline and current Media List:\n${published.map((p, i) => `${i + 1}. ${p.ref} ${p.type}: ${p.url}`).join('\n')}\nThese refs are available immediately to later tools in this Agent session.`,
    published,
  };
}

// ---------------------------------------------------------------------------
// Tools (Vercel AI SDK style, closure over AgentContext)
// ---------------------------------------------------------------------------

type SerializeVideoSubmission = <T>(operation: () => Promise<T>) => Promise<T>;

interface AgentToolFactoryScope {
  ctx: AgentContext;
  runtime: AgentModelRuntime;
  locale?: string;
  durableVisionBridge: boolean;
  serializeVideoSubmission: SerializeVideoSubmission;
  compositionSourcesWrittenInRun: Map<string, string>;
}

function stagePublishedLayerDesign(ctx: AgentContext, result: {
  design: import('@/types').DesignPayload;
  snapshotId?: string;
  designPath?: string;
  posterUrl?: string;
}) {
  // This is the same already-persisted result path as other layerize designs.
  const state = ctx as any;
  state.__pendingDesign = result.design;
  state.__pendingDesignPublished = true;
  state.__pendingDesignSnapshotId = result.snapshotId;
  state.__pendingDesignSourcePath = result.designPath;
  state.__pendingDesignAlreadyPersisted = true;
  state.__runCodeDrafts = [{ previewUrl: result.posterUrl }];
  state.__lastDesignPayload = result.design;
  state.__lastSavedDraftPath = result.designPath;
}

function createSeparateSvgLayerTool({ ctx }: AgentToolFactoryScope) {
  return tool({
    description: 'Find and separate an existing named object in the current editable image canvas (e.g. “海豚也分出来”). Call with no part_id to list existing groups; then pass the exact part_id and a short label in the user’s language. An editable child can already move independently of its parent, and still follows when the parent moves. Do not separate it again just because it has a parent. When a part is newly separated, the app opens the saved version. No image generation, re-segmentation, run_code, or publish_draft is needed. If the canvas has no matching separate artwork, report that limit or ask which object they mean; do not switch to a paid image route on your own.',
    inputSchema: z.object({
      part_id: z.string().min(1).max(200).optional().describe('Exact ID returned by this tool. Omit to list available parts.'),
      label: z.string().trim().min(1).max(100).optional().describe('Layer label in the user’s language.'),
      media_index: z.number().int().positive().optional().describe('Use only when the user explicitly references a different canvas in the Media Index.'),
    }),
    execute: async ({ part_id, label, media_index }, { abortSignal }) => {
      const { supabase, userId, projectId } = ctx;
      if (!supabase || !userId || !projectId) return { success: false, error: 'An authenticated project is required.' };

      try {
        const { data: project, error: projectError } = await supabase.from('projects')
          .select('id').eq('id', projectId).eq('user_id', userId).maybeSingle();
        if (projectError || !project) return { success: false, error: 'The current project is unavailable.' };
        const { data: snapshotRows, error } = await supabase.from('snapshots')
          .select('id,design_path,image_url').eq('project_id', projectId).order('sort_order');
        if (error) throw error;
        const snapshots = (snapshotRows ?? []) as { id: string; design_path: string | null; image_url: string | null }[];
        const source = media_index
          ? snapshots[media_index - 1]
          : ctx.selectedElement
            ? snapshots.find(row => row.id === ctx.selectedElement?.snapshotId)
            : ctx.currentDesignPath
              ? snapshots.find(row => row.design_path === ctx.currentDesignPath)
              : snapshots[ctx.currentSnapshotIndex];
        if (!source?.design_path) return { success: false, error: 'Open or reference a saved editable canvas before separating an existing part.' };
        const file = await workspace.readFile(source.design_path, supabase, userId, { fresh: true });
        if (!file) return { success: false, error: 'Could not load the saved canvas.' };

        const { listSvgSublayers, separateSvgSublayer } = await import('./editor/svg-sublayers.server');
        const design = JSON.parse(file.content) as import('@/types').DesignPayload;
        if (!part_id) return { success: true, parts: listSvgSublayers(design) };
        const result = separateSvgSublayer(design, part_id, label);
        if (!result) return { success: false, error: 'This part is unavailable on the saved canvas. List its parts before choosing a target.' };
        if (result.alreadyEditable) {
          return { success: true, alreadyEditable: true, fieldId: result.fieldId, label: result.label, snapshotId: source.id };
        }

        const { publishDesignSnapshot } = await import('./publish-design');
        const { SVG_CANVAS_DESCRIPTION } = await import('./editor/svg-canvas-design');
        const sourceVersion = createHash('sha256').update(file.content).digest('hex');
        const snapshotId = stableDraftPromotionSnapshotId({
          projectId,
          designPath: `${source.design_path}#svg-part/${part_id}/${sourceVersion}`,
          agentRunId: ctx.agentRunId ?? ctx.execution?.runId,
        });
        abortSignal?.throwIfAborted();
        ctx.abortSignal?.throwIfAborted();
        const published = await publishDesignSnapshot({
          supabase, userId, projectId, snapshotId, design: { ...result.design },
          description: SVG_CANVAS_DESCRIPTION, posterUrl: source.image_url ?? undefined, preserveExisting: true,
        });
        stagePublishedLayerDesign(ctx, { ...published, design: result.design });
        const origin = process.env.MAKARON_APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://www.makaron.app';
        const editUrl = new URL(`/projects/${encodeURIComponent(projectId)}?snapshot=${published.snapshotId}`, origin).toString();
        return { success: true, status: 'completed', snapshotId: published.snapshotId, fieldId: result.fieldId, label: result.label, editUrl };
      } catch (error) {
        if (abortSignal?.aborted || ctx.abortSignal?.aborted) throw error;
        console.warn('[agent] separate_svg_layer failed:', error);
        return { success: false, error: 'The saved canvas could not be updated.' };
      }
    },
  });
}

function createDecomposeImageTool({ ctx }: AgentToolFactoryScope, statusOnly = false) {
  const schema = statusOnly
    ? z.object({ job_id: z.string().uuid().describe('The existing Layerize job ID. Query it instead of creating another paid task.') })
    : z.object({
      media_index: z.number().int().positive().describe('Image in the current Media Index to split into layers.'),
      prompt: z.string().optional().describe('A short scope based on the user’s request and the actual image. For automatic decomposition, use one short phrase per group, at most max_outputs minus one foreground groups. Prioritize main content and combine minor related details to fit this limit. Preserve complete objects with their printed lettering; keep standalone text and interface components separately movable.'),
      max_outputs: z.number().int().min(2).max(100).default(8).describe('Maximum output images including one background. Default 8. For automatic decomposition, choose the smallest limit that fits the image-informed foreground groups plus the background. Respect an explicit user layer limit.'),
      quality: z.enum(['auto', '1K', '1.5K', '2K']).default('1K').describe('Default 1K for faster layer decomposition. Quality applies to the entire task, not individual elements. Use auto, 1.5K or 2K only when the user requests source-resolution preservation or higher detail.'),
      editable_text: z.boolean().default(false).describe('Set true when the user asks for native editable text. Edited wording uses an approximate font.'),
      request_id: z.string().uuid().optional().describe('Reuse the original job ID after interruption; never make another provider submission to recover a result.'),
    });
  return tool({
    description: statusOnly
      ? 'Query/recover an existing image layer decomposition. Downloads/publishes the original task, never generates another image or charges twice.'
      : 'Split an existing image into editable design layers using Seedream 5.5 Layerize. For 拆图/拆层/分离背景或元素, use this tool unless Nano Banana 3 was explicitly requested or selected; in that case use generate_image with nanoBananaTask=layers. For automatic decomposition, first inspect the attached image or its existing visual evidence, then pass a short prompt naming the main editable elements. Use analyze_image only if the relevant pixels or usable visual evidence are missing. Choose groups from visual boundaries and editing intent across photos, illustrations, posters and screenshots. Keep distinct objects independently movable even when touching or overlapping. It preserves transparent PNGs, coordinates and ordering, then publishes ONE normal Makaron design using the existing GUI editor. The App displays the result directly; external clients receive a Makaron edit URL. No additional run_code/publish_draft is required. Actual outputs are billed once; each layer and the background have a supplier fee. Never automatically repeat a failed or uncertain submission.',
    inputSchema: schema,
    execute: async (raw: any) => {
      if (!ctx.userId || !ctx.supabase) return { success: false, error: 'An authenticated project is required.' };
      try {
        const layerize = await import('./layerize');
        const owner = { userId: ctx.userId, projectId: ctx.projectId,
          origin: process.env.MAKARON_APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://www.makaron.app' };
        let id = raw.job_id;
        if (!statusOnly) {
          if (!ctx.snapshotImages[raw.media_index - 1]) await refreshSnapshotUrls(ctx);
          const index = validateImageIndex(ctx.snapshotImages, raw.media_index);
          if (index.error) return { success: false, error: index.error };
          const input = { imageUrl: ctx.snapshotImages[index.idx], prompt: raw.prompt,
            maxOutputs: raw.max_outputs, quality: raw.quality, editableText: raw.editable_text };
          id = raw.request_id || stableDraftPromotionSnapshotId({ projectId: ctx.projectId,
            agentRunId: ctx.agentRunId || ctx.execution?.runId, designPath: 'layerize:' + JSON.stringify(input) });
          const started = await layerize.startLayerize(owner, id, input);
          if (['failed', 'uncertain'].includes(started.status)) return { success: false, ...started };
        }
        const result = await layerize.waitLayerize(owner, id);
        if (result.status === 'completed' && result.design && result.newlyPublished) {
          stagePublishedLayerDesign(ctx, { ...result, design: result.design });
        }
        const { design: _design, ...publicResult } = result;
        return { success: result.status === 'completed', ...publicResult };
      } catch (error) { return { success: false, error: error instanceof Error ? error.message : 'Layer decomposition did not complete. Query the same job.' }; }
    },
    toModelOutput: ({ output }: { output: any }) => ({ type: 'content' as const, value: [{ type: 'text' as const, text: layerizeModelOutput(output, ctx.deliverySurface) }] }),
  });
}

function createGenerateImageTool(
  { ctx, runtime }: AgentToolFactoryScope,
  elementInput?: { source: string; reference: string },
) {
  return tool({
      description: `${generateImageToolPrompt}\n\n${formatImageCapabilitiesForAgent()}` + '\nRetake camera/content keyframes: use retake_source after inspect_retake to edit an actual source frame, rather than a video poster or contact sheet. The returned image is a visual checkpoint for H3 middle-frame control or an explicitly requested boundary-attribute correction. For a boundary correction use the corresponding inspected selected opening/closing source time; retain that exact composition and action phase except the requested correction. Read its actual pixels and verify the requested camera/content and action phase before passing its mediaIndex to retake_video.',
      inputSchema: z.object({
        retake_source: z.object({media_index:z.number().int().positive(),start:z.number().nonnegative(),end:z.number().positive(),source_time:z.number().nonnegative(),inspection_id:z.string(),model:z.enum(RETAKE_MODELS).default(DEFAULT_RETAKE_MODEL)}).optional().describe('Generate a Retake keyframe from a real inspected video frame inside start/end, in original-source seconds. Use the exact inspect_retake receipt. Omit ordinary media_index/reference_media_indices; the actual video frame supplies identity, pose, environment and motion phase. Write editPrompt as the requested new view/content while retaining that phase.'),
        editPrompt: z.string().describe('For mj-v8.2, pass the original natural-language user brief verbatim; its adapter handles MJ scene conversion, so do not append source-preservation instructions. For design/product/layout tasks, pass the user request verbatim in its original language with concise prior feedback, without inventing layout or colors. For ordinary edits, write specific English instructions. When replacing lettering, keep the target strings verbatim in their requested language. Preserve requested fictional-character names and identity; do not disguise them as unnamed lookalikes. When skill is set, you must have read and internalized that skill prompt once in this conversation; write an editPrompt that follows those rules.'),
        skill: z.string().optional().describe('Activate a skill template (e.g. enhance, creative, wild, captions). See tool description and available skills.'),
        model: z.string().optional().describe('Explicit user/active Skill image model preference. Otherwise omit for capability-aware Auto; unknown IDs use Auto. See the generated Image Model Capability table.'),
        isNsfw: z.boolean().optional().describe('The main Agent assesses NSFW from the request and supplied media. Set true for NSFW; routes directly to Qwen Spicy and keeps NSFW context active. Do not probe a different provider first.'),
        benignCharacterContent: z.boolean().describe('Required assessment before generation: true only for harmless nonsexual fictional-character artwork (e.g. an ordinary cartoon-character scene). Enables at most one compatible model recovery after a terminal provider refusal. Set false for other content, unsafe/uncertain content, NSFW, or when the user requires only the selected model. Never infer this assessment from a refusal, and never change isNsfw because of copyright or a provider error.'),
        imageQuality: z.enum(['auto', 'low', 'medium', 'high']).optional().describe('Rendering quality for GPT Image 2.6 (default low), or explicit FLUX 3.1 Image: low or omission selects Fast; high selects Quality. Omit for other image models.'),
      imageReasoningEffort: z.enum(['low', 'medium', 'high']).optional().describe('Reasoning effort for GPT Image 2.6 or Nano Banana 3. Separate from rendering quality. Omit unless the selected workflow requires it.'),
      outputFormat: z.enum(['auto', 'png', 'jpeg', 'webp', 'gif', 'svg']).optional().describe('Use auto or omit unless the user explicitly requests a file format or the selected workflow requires one. Static images, solid backgrounds, and 1K/2K/4K are not PNG requests. Auto delivers JPEG for opaque GPT Image 2.6 output and PNG with transparency. FLUX 3.1 Image defaults to JPEG and also supports PNG. Seedream 5.5 supports PNG (default) and JPEG, with transparency in PNG only. GIF preserves animation. For SVG with editable lettering or layers, use Nano Banana 3 with or without a source. The app publishes a supported SVG as an editable canvas and keeps the SVG original. GPT Image 2.6 SVG is a vector trace for text-to-image only. Preserve any requested format.'),
      frameCount: z.number().int().min(2).max(16).optional().describe('GIF frames 2–16, default 9. Frames share one native sheet: square frames are 960px up to 9 frames, 816px for 10–12, 720px for 13–16. Plan holds by repeating poses; see skills/gif-maker/SKILL.md.'),
      frameDurationMs: z.number().int().min(20).max(2000).multipleOf(10).optional().describe('GIF milliseconds per frame, default 200, in steps of 10.'),
      gifFrameSize: z.enum(['sticker', 'full']).optional().describe('GIF frame canvas. sticker = ~512px frames, about half the cost and faster: use for chat stickers, 表情包, emoji/reaction memes. full (default) = largest native frames for GIFs viewed large.'),
      imageResolution: z.string().optional().describe('Output resolution preference; Nano Banana 3 supports 1K/2K/4K/8K or exact WIDTHxHEIGHT. Kling Image 4.0 uses 2K/4K/8K (default 2K), 1K/2K/4K for other models, or Seedream 5.5 1K/1.5K/2K/3K. GPT Image 2.6 and Nano Banana 2.1 support native high resolution; the capability table governs ratio/size limits and priority. Use larger tiers only when requested. Unsupported preferences relax before submission, including NSFW Spicy requests.'),
        aspectRatio: z.string().optional().describe('Target aspect ratio e.g. "4:5", "1:1", "16:9". For a pure existing-image cutout, omit this field to preserve the source canvas. If the user explicitly requests a new transparent layout/canvas ratio, pass it.'),
        background: z.enum(['auto', 'opaque', 'transparent']).optional().describe('Output background preference. Set "transparent" for transparent/no background, background removal, 抠图/抠像/去背景 or reusable alpha assets. Also pass media_index for source-image cutout. Conflicts are resolved to deliver an image; see the capability table.'),
        nanoBananaTask: z.enum(NANO_BANANA_3_TASKS).optional().describe('Nano Banana 3. Supply one source media_index. depth = estimated metric rainbow map, normal = camera-space RGB surface normals. Maps use 2K PNG and high reasoning by default. Omit aspect ratio, masks and references. Use editPrompt for scene interpretation only. For both maps make two calls from the same original. Upscale uses 2K by default or 4K/8K when requested. Layers returns PNG assets in stack order, published as an editable Makaron canvas. For layered SVG, set outputFormat to svg and omit nanoBananaTask.'),
        independent_svg_parts: independentSvgPartsSchema.optional().describe('Only for Nano Banana 3 SVG. Name any artwork the user explicitly wants to move independently while it still follows a parent group. Use a unique English group ID such as layer-dolphin and a display label in the user’s language. The same requested groups will be opened on the delivered canvas. Omit for plain text fields or effects that only need to follow their subject.'),
        mask_media_index: z.number().int().positive().optional().describe('User-provided binary PNG mask for Nano Banana 3. Requires a separate base media_index. White is edited; black is retained. Only pass when the user supplied a mask.'),
        flux31BoundingBoxes: flux31BoundingBoxesSchema.optional().describe('FLUX 3.1 Image layout for explicit model flux-3.1-image. Add at most 32 boxes with normalized 0–1 edges. Use box for placement. To move or remove a reference object use its zero-based source_image_index, source_box and optional target_box. Refer to a labeled object as <label> in editPrompt.'),
        midjourney: z.object({
          speed: z.enum(['fast', 'draft']).optional(),
          quality: z.enum(['standard', 'hd']).optional(),
          stylize: z.number().int().min(0).max(1000).optional(),
          chaos: z.number().int().min(0).max(100).optional(),
          seed: z.number().int().min(0).max(4294967295).optional(),
          raw: z.boolean().optional(),
          styleWeight: z.number().int().min(0).max(1000).optional(),
        }).optional().describe('Only for explicit mj-v8.2: defaults Fast 4 candidates; Draft 24 small drafts; HD 4 regenerated candidates (not upscaling). Draft+HD is invalid. Use only when requested. No source-image edits.'),
        style_reference_media_indices: z.array(z.number().int().positive()).max(20).optional().describe('Only for mj-v8.2: timeline images whose appearance (palette, material, lighting) should guide a NEW scene. Not identity or exact layout. Omit media_index and do not add style references to reference_media_indices.'),
        media_index: z.number().optional().describe('1-based index of the snapshot to edit (<<<media_1>>> = 1, <<<media_2>>> = 2, ...). Omit the field entirely for text-to-image (no photo sent); never send 0. For most edits, pass the current snapshot index.'),
        reference_media_indices: z.array(z.number()).optional().describe('1-based indices of snapshots to use as reference images (e.g. [1, 3] to reference <<<media_1>>> and <<<media_3>>>). Use when combining elements from multiple snapshots — e.g. "use the person from media_1 and the background from media_2". The editPrompt should describe how to combine them (e.g. "Place the person from Media 2 into the scene of Media 1").'),
      }),
      execute: async ({ editPrompt, skill, model, isNsfw, benignCharacterContent, aspectRatio, imageResolution, background, imageQuality, imageReasoningEffort, outputFormat: requestedFormat, frameCount, frameDurationMs, gifFrameSize, flux31BoundingBoxes, nanoBananaTask: requestedNanoBananaTask, independent_svg_parts, mask_media_index, midjourney, style_reference_media_indices, media_index, reference_media_indices, retake_source }, executionOptions) => {
        const outputFormat = requestedFormat === 'auto' ? undefined : requestedFormat;
        if (isNsfw) ctx.isNsfw = true;
        // GPT-5.6 currently fills omitted optional numeric tool fields with 0.
        // Treat that provider sentinel exactly like omission so empty projects
        // can still use pure text-to-image. Positive indices remain validated.
        const resolvedMediaIndex = normalizeGenerateImageMediaIndex(media_index);
        // Resolve which image to edit — agent must pass media_index to include a photo
        let editTarget: string | undefined;
        let retakeSourcePreviewBase64: string | undefined;
        if (resolvedMediaIndex !== undefined) {
          const v = await validateFreshMediaIndex(ctx, resolvedMediaIndex);
          if (v.error) return { success: false as const, message: v.error };
          editTarget = ctx.snapshotImages[v.idx];
        } else if (ctx.currentImage && !ctx.snapshotImages.includes(ctx.currentImage)) {
          // Draft/preview mode: currentImage not in snapshotImages (e.g. tip preview)
          editTarget = ctx.currentImage;
        }

        if (elementInput) editTarget = elementInput.source;

        if (retake_source) {
          const r = retake_source;
          if (!ctx.userId || !ctx.projectId || media_index || reference_media_indices?.length || r.source_time < r.start || r.source_time >= r.end) return {success:false,message:'Retake keyframe requires an inspected in-selection source frame and no competing image target.'};
          const source = await resolveVideoUrlForMediaIndex(ctx,r.media_index);
          if (!source.videoUrl || !verifyRetakeInspection(await resolveRetakeInspectionReceipt(r.inspection_id,ctx,retakeInspectionScope(ctx,source.videoUrl,r.start,r.end,r.model)),retakeInspectionScope(ctx,source.videoUrl,r.start,r.end,r.model),process.env.SUPABASE_SERVICE_ROLE_KEY || '')) return {success:false,message:'Re-inspect this exact source/range/model before generating a Retake keyframe. No image provider submitted.'};
          const {readProviderImage} = await import('./provider-image-preflight');
          const {extractRetakeSourceFrame} = await import('./video-retake-media');
          const frame = await extractRetakeSourceFrame(await readProviderImage(source.videoUrl,512*1024*1024,{mediaType:'video'}),r.source_time);
          retakeSourcePreviewBase64 = frame.toString('base64');
          editTarget = `data:image/jpeg;base64,${retakeSourcePreviewBase64}`;
        }

        // Resolve reference images: user-uploaded + snapshot indices
        const resolvedRefs = elementInput ? [elementInput.reference] : !retake_source && ctx.referenceImages ? [...ctx.referenceImages] : [];
        console.log(`🎯 [generate_image] skill="${skill || 'none'}" refs=${resolvedRefs.length}`);
        if (reference_media_indices?.length) {
          for (const refIdx of reference_media_indices) {
            const v = await validateFreshMediaIndex(ctx, refIdx);
            if (!v.error) resolvedRefs.push(ctx.snapshotImages[v.idx]);
          }
        }

        // Priority: UI selector > agent tool param > auto-route
        const requestedLayeredSvg = requestedNanoBananaTask === 'layers' && outputFormat === 'svg';
        const defaultModel = retake_source ? 'gpt-image-2.6-flare' : requestedLayeredSvg ? NANO_BANANA_3_ID : undefined;
        const resolvedModel = (ctx.preferredModel || model || defaultModel) as ModelId | undefined;
        // An explicit SVG format replaces the bitmap task on Nano Banana 3.
        const nanoBananaTask = requestedLayeredSvg && normalizeImageModelId(resolvedModel) === NANO_BANANA_3_ID
          ? undefined
          : requestedNanoBananaTask;
        let maskImage: string | undefined;
        if (mask_media_index != null && mask_media_index !== 0) {
          const v = await validateFreshMediaIndex(ctx, mask_media_index);
          if (v.error) return { success: false, message: v.error };
          maskImage = ctx.snapshotImages[v.idx];
        }
        const styleReferences: string[] = [];
        for (const index of style_reference_media_indices ?? []) {
          const v = await validateFreshMediaIndex(ctx, index);
          if (v.error) return { success: false, message: v.error };
          styleReferences.push(ctx.snapshotImages[v.idx]);
        }
        if ((midjourney || styleReferences.length) && resolvedModel !== 'mj-v8.2') return { success: false, message: 'Midjourney parameters require model mj-v8.2. No generation submitted.' };
        const mjOptions = midjourney || styleReferences.length ? { ...midjourney, ...(styleReferences.length ? { styleReferences } : {}) } : undefined;
        let billingModel: ImageGenerationPlan['model'];
        let imagePlan: ImageGenerationPlan;
        try {
          imagePlan = planImageGeneration({ image: editTarget, references: resolvedRefs.map(url => ({ url, role: 'reference' })), prompt: editPrompt, model: resolvedModel, category: skill, aspectRatio, imageResolution, background, imageQuality, imageReasoningEffort, outputFormat, frameCount, frameDurationMs, gifFrameSize, flux31BoundingBoxes, maskImage, nanoBananaTask, midjourney: mjOptions, isNsfw: ctx.isNsfw });
          billingModel = imagePlan.model;
        } catch (error) {
          return { success: false, message: error instanceof Error ? error.message : 'The selected image model is unavailable.', error: error instanceof ImageCapabilityError ? error.code : 'model_retired', ...(error instanceof ImageCapabilityError ? { conflicts: error.conflicts, compatibleModels: error.compatibleModels } : {}) };
        }
        const imageInputCount = (imagePlan.request.image ? 1 : 0) + (imagePlan.request.references?.length ?? 0);
        const pricingInput = imagePricingInput(imagePlan.request);
        if (ctx.userId && await isBillingEnabled()) {
          let requiredCredits: number;
          try {
            requiredCredits = await imageAdmissionCredits(billingModel, pricingInput);
          } catch {
            return { success: false, message: 'Makaron pricing is not available for the selected image model.', error: 'pricing_unavailable' };
          }
          if (requiredCredits > 0) {
            const check = await requireCredits(ctx.userId, requiredCredits);
            if (!check.ok) return { success: false, message: `Insufficient credits. Need ${requiredCredits}, have ${check.balance}.`, error: 'insufficient_credits' };
          }
        }
        let receiptPath: string | undefined;
        let mjGeneration: import('@/types').PhotoMetadata['midjourneyGeneration'];
        const onMidjourneyReceipt = billingModel === 'mj-v8.2' && ctx.supabase && ctx.userId
          ? async (task: import('./midjourney').MidjourneyTask, request: import('./midjourney').MidjourneyRequest) => {
              const { buildMidjourneyRequest } = await import('./midjourney');
              const payload = buildMidjourneyRequest(request);
              mjGeneration = { prompt: payload.prompt, taskId: task.taskId, quality: payload.quality, speed: payload.model_params.speed };
              const { writeFile } = await import('./workspace');
              receiptPath = `${ctx.projectId}/midjourney/${task.taskId}.json`;
              const saved = await writeFile(receiptPath, JSON.stringify({ model: task.model, taskId: task.taskId, status: task.status, brief: editPrompt, request, createdAt: new Date().toISOString() }), ctx.supabase, ctx.userId!, 'application/json');
              if (!saved.success) throw new Error('Receipt persistence failed');
            } : undefined;
        const onSeedream55Receipt = billingModel === 'seedream-5.5' && ctx.supabase && ctx.userId
          ? async (receipt: import('./models/seedream55').Seedream55Receipt) => {
              const { writeFile } = await import('./workspace');
              receiptPath = `${ctx.projectId}/seedream55/${receipt.taskId}.json`;
              const saved = await writeFile(receiptPath, JSON.stringify({ ...receipt, createdAt: new Date().toISOString(), resolution: imagePlan.request.imageResolution ?? '1K', inputCount: imageInputCount }), ctx.supabase!, ctx.userId!, 'application/json');
              if (!saved.success) throw new Error('Receipt persistence failed');
            } : undefined;
        if (billingModel === 'kling-image-4.0' && (!ctx.supabase || !ctx.userId || !executionOptions?.toolCallId)) return { success: false, terminal: true, message: 'Kling Image 4.0 needs an authenticated durable request before submission.' };
        const klingJournal = billingModel === 'kling-image-4.0'
          ? createKlingImage4Journal(ctx.userId!, `${ctx.projectId}:${executionOptions!.toolCallId}`) : undefined;
        if (billingModel === 'flux-3.1-image' && (!ctx.supabase || !ctx.userId || !executionOptions?.toolCallId)) {
          return { success: false, terminal: true, message: 'FLUX 3.1 Image requires an authenticated durable request.' };
        }
        const flux31Journal = billingModel === 'flux-3.1-image'
          ? createImageSubmissionJournal<Flux31ImageReceipt>('flux31-image', ctx.userId!, `${ctx.projectId}:${executionOptions!.toolCallId}`,
            (message, taskId) => new Flux31ImageError(message, taskId)) : undefined;
        if (billingModel === NANO_BANANA_3_ID && (!ctx.userId || !executionOptions?.toolCallId)) {
          return { success: false, terminal: true, message: 'Nano Banana 3 requires an authenticated image request.' };
        }
        const nanoBanana3Journal = billingModel === NANO_BANANA_3_ID
          ? createImageSubmissionJournal('nano-banana-3', ctx.userId!, `${ctx.projectId}:${executionOptions!.toolCallId}`,
            (message, taskId) => new NanoBanana3RequestError(message, taskId)) : undefined;
        const requestedParts = billingModel === NANO_BANANA_3_ID && outputFormat === 'svg'
          ? independent_svg_parts ?? []
          : [];
        const artworkInstructions = describeIndependentSvgParts(requestedParts);
        const imageStartedAt = Date.now();
        const skillResult = await editImage(
          { editPrompt: artworkInstructions ? `${editPrompt}\n\n${artworkInstructions}` : editPrompt, ...klingJournal, flux31Journal, flux31BoundingBoxes, nanoBanana3Journal, maskImage, nanoBananaTask, onSeedream55Receipt, midjourney: mjOptions, onMidjourneyReceipt, skill: skill as 'enhance' | 'creative' | 'wild' | 'captions' | undefined, aspectRatio, imageResolution, background, imageQuality, imageReasoningEffort, outputFormat, frameCount, frameDurationMs, gifFrameSize, preferredModel: resolvedModel, isNsfw: ctx.isNsfw,
            benignCharacterContent, signal: executionOptions?.abortSignal,
            beforeImageRecovery: request => authorizeImageRecovery(ctx.userId, request),
          },

          {
            currentImage: editTarget,
            referenceImages: resolvedRefs.length ? resolvedRefs : undefined,
          },
        );
        if (skillResult.errorCode === 'image_provider_payment_required') return {
          success: false, terminal: true, errorCode: skillResult.errorCode, message: skillResult.message,
          userMessage: {
            zh: 'Nano Banana 2.1 的图片服务返回了计费错误（402），这次未返回图片。',
            'zh-Hant': 'Nano Banana 2.1 的圖片服務傳回計費錯誤（402），這次未傳回圖片。',
            en: 'The Nano Banana 2.1 image service returned a billing error (402). No image was returned for this request.',
            ja: 'Nano Banana 2.1 の画像サービスで課金エラー（402）が発生し、今回は画像が返されませんでした。',
          },
        };
        if (billingModel === 'flux-3.1-image' && !skillResult.success) return {
          success: false, terminal: true, taskId: skillResult.taskId, message: skillResult.message,
          userMessage: {
            zh: 'FLUX 3.1 Image 这次未交付图片。若已有任务编号，请先查该任务。',
            'zh-Hant': 'FLUX 3.1 Image 這次未交付圖片。若已有任務編號，請先查詢該任務。',
            en: 'FLUX 3.1 Image did not deliver an image. Check the existing task if you have a task ID.',
            ja: '今回は FLUX 3.1 Image の画像を取得できませんでした。タスク ID がある場合は、そのタスクを確認してください。',
          },
        };
        if ((billingModel === 'kling-image-4.0' || billingModel === NANO_BANANA_3_ID) && !skillResult.success) return {
          success: false, terminal: true, taskId: skillResult.taskId, message: skillResult.message,
          ...(billingModel === NANO_BANANA_3_ID && outputFormat === 'svg' ? { errorCode: 'nano_banana_svg_not_delivered' } : {}),
        };
        // Reuse the existing terminal-tool contract: the model must not start
        // another paid workflow after the bounded character attempt fails.
        // This is a result for this input, not a project/NSFW state mutation.
        if (!skillResult.success && benignCharacterContent === true && !ctx.isNsfw) return {
          success: false, terminal: true, errorCode: 'image_character_recovery_exhausted',
          message: skillResult.message,
          userMessage: {
            zh: '这次没能生成这张图片。可以调整描述后再试。',
            'zh-Hant': '這次未能產生這張圖片。可以調整描述後再試。',
            en: 'This image could not be generated. You can adjust the description and try again.',
            ja: '今回は画像を生成できませんでした。説明を調整して、もう一度お試しください。',
          },
        };
        let batchImages = skillResult.images ?? (skillResult.image ? [skillResult.image] : []);
        if (billingModel === NANO_BANANA_3_ID && !elementInput && ctx.supabase && ctx.userId
          && batchImages.length && skillResult.taskId && nanoBananaTask !== 'layers') {
          const { uploadImage } = await import('./supabase/storage');
          const original = await uploadImage(ctx.supabase, ctx.userId, ctx.projectId, `nano-banana-3-${skillResult.taskId}`, batchImages[0]);
          if (!original) return { success: false, terminal: true, taskId: skillResult.taskId, message: 'The generated original could not be stored. Do not resubmit automatically.' };
          batchImages = [original];
        }
        // Bill for image generation (separate from Agent LLM tokens)
        if (skillResult.usage) {
          const { deductByTokens } = await import('./billing/credits');
          await deductByTokens(
              ctx.userId ?? '',
              'generate_image',
              skillResult.usage!.modelId,
              skillResult.usage!.inputTokens,
              skillResult.usage!.outputTokens,
              undefined,
              undefined,
              undefined,
              skillResult.usage!.providerCostUsd,
          );
        } else if (
          skillResult.success
          && skillResult.image
          && skillResult.usedModel
          && skillResult.usedModel !== 'gemini'
        ) {
          // Fixed-price image backends share one awaited debit + usage-log transaction.
          if (ctx.userId && await isBillingEnabled()) {
            const actualModel = normalizeImageModelId(skillResult.usedModel);
            if (!actualModel) throw new Error('Unknown image model at settlement.');
            const billingTool = fixedImageBillingSku(actualModel, pricingInput);
            await deductCredits(ctx.userId, null, billingTool, skillResult.usedModel, Date.now() - imageStartedAt);
          }
        }
        // Preserve compatibility with older tool results that reported a content block.
        if (skillResult.contentBlocked) ctx.isNsfw = true;
        if (nanoBananaTask === 'layers' && ctx.userId && editTarget && skillResult.taskId && skillResult.usage?.providerCostUsd && !elementInput) {
          try {
            const { publishNanoBanana3Layers } = await import('./nano-banana-3-layer-design');
            const published = await publishNanoBanana3Layers({ userId: ctx.userId, projectId: ctx.projectId, taskId: skillResult.taskId,
              images: batchImages, supplierCostUsd: skillResult.usage.providerCostUsd, sourceImage: editTarget });
            stagePublishedLayerDesign(ctx, published);
            await refreshSnapshotUrls(ctx);
            const origin = process.env.MAKARON_APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://www.makaron.app';
            const editUrl = new URL(`/projects/${encodeURIComponent(ctx.projectId)}`, origin).toString();
            return { success: true, status: 'completed', snapshotId: published.snapshotId, imageUrl: published.posterUrl, editUrl,
              usedModel: skillResult.usedModel, provider: skillResult.provider, taskId: skillResult.taskId, layerCount: batchImages.length,
              message: `Published ${batchImages.length} independently editable image layers on one Makaron canvas.${ctx.deliverySurface === 'external' ? ` Link to the edited project: ${editUrl}` : ''}` };
          } catch {
            return { success: false, terminal: true, taskId: skillResult.taskId, message: 'The layers could not be published to the canvas. Do not resubmit automatically.' };
          }
        }
        if (billingModel === NANO_BANANA_3_ID && outputFormat === 'svg' && !elementInput && ctx.supabase && ctx.userId
          && skillResult.taskId && skillResult.image?.startsWith('data:image/svg+xml;base64,') && batchImages[0]) {
          try {
            const { prepareProviderNanoBananaSvg, publishNanoBananaSvg } = await import('./publish-nano-banana-3-svg');
            const raw = Buffer.from(skillResult.image.slice('data:image/svg+xml;base64,'.length), 'base64');
            const prepared = await prepareProviderNanoBananaSvg(raw, skillResult.svgPreview, requestedParts);
            const published = await publishNanoBananaSvg({ supabase: ctx.supabase, userId: ctx.userId,
              projectId: ctx.projectId, snapshotId: skillResult.taskId, originalUrl: batchImages[0], prepared });
            stagePublishedLayerDesign(ctx, published);
            ctx.currentDesignPath = published.designPath;
            await refreshSnapshotUrls(ctx);
            const origin = process.env.MAKARON_APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://www.makaron.app';
            const editUrl = new URL(`/projects/${encodeURIComponent(ctx.projectId)}?snapshot=${published.snapshotId}`, origin).toString();
            const editableText = published.design.editables?.filter(field => field.type === 'text').map(field => field.label) ?? [];
            const editableArtwork = published.design.editables?.filter(field => field.type === 'image').map(field => field.label) ?? [];
            return { success: true, status: 'completed', snapshotId: published.snapshotId, imageUrl: published.posterUrl,
              originalUrl: published.originalUrl, editUrl, usedModel: skillResult.usedModel, taskId: skillResult.taskId,
              editableText, editableArtwork, separatedParts: prepared.separatedParts, missingParts: prepared.missingParts,
              message: `Published the SVG as an editable Makaron canvas. Use the actual editable field inventory in this result. If a requested child is missing, list the published canvas with separate_svg_layer and try the existing part before reporting it as editable. Downloadable SVG original: ${published.originalUrl}.${ctx.deliverySurface === 'external' ? ` Edit: ${editUrl}` : ''}` };
          } catch {
            return { success: false, terminal: true, errorCode: 'nano_banana_svg_not_delivered', taskId: skillResult.taskId,
              originalUrl: batchImages[0], message: `The original SVG was saved, but it could not be opened as an editable canvas. Downloadable SVG: ${batchImages[0]}` };
          }
        }
        const imageGeneration: import('@/types').PhotoMetadata['imageGeneration'] = {
          id: skillResult.taskId || crypto.randomUUID(),
          prompt: mjGeneration?.prompt || editPrompt,
          model: skillResult.usedModel || billingModel,
          provider: skillResult.provider,
          ...(billingModel === NANO_BANANA_3_ID ? { providerModel: NANO_BANANA_3_MODEL } : {}),
          ...(billingModel === 'seedream-5.5' ? { providerModel: 'doubao-seedream-5.5' } : {}),
          ...(billingModel === 'flux-3.1-image' ? { providerModel: flux31Endpoint(imagePlan.request.imageQuality) } : {}),
          ...(billingModel === 'kling-image-4.0' ? { providerModel: `kling/v4/${imageInputCount ? 'image-to-image' : 'text-to-image'}` } : {}),
          imageResolution: imagePlan.request.imageResolution ?? (billingModel === NANO_BANANA_3_ID ? (nanoBananaTask === 'upscale' ? '2K' : '1K') : undefined) ?? (billingModel === 'kling-image-4.0' ? '2K' : billingModel === 'flux-3.1-image' ? '1K' : undefined),
          aspectRatio: imagePlan.request.aspectRatio,
          background: imagePlan.request.background,
          // Recovery uses Nano native tuning, not the refused GPT tuning.
          imageQuality: skillResult.recovery ? undefined : imagePlan.request.imageQuality, imageReasoningEffort: skillResult.recovery ? undefined : imagePlan.request.imageReasoningEffort, outputFormat: imagePlan.request.outputFormat, frameCount: imagePlan.request.frameCount, frameDurationMs: imagePlan.request.frameDurationMs, gifFrameSize: imagePlan.request.gifFrameSize,
          inputImages: [editTarget, ...resolvedRefs, maskImage].filter((url): url is string => Boolean(url?.startsWith('http'))),
        };
        if (elementInput) return { success: skillResult.success, image: batchImages[0], message: skillResult.message, usedModel: skillResult.usedModel, provider: skillResult.provider, inputImages: imageGeneration.inputImages };
        const mediaIndices: number[] = [];
        for (const image of batchImages) {
          ctx.snapshotImages.push(image);
          ctx.generatedImageMetadata ??= new Map();
          ctx.generatedImageMetadata.set(ctx.generatedImages.length, { imageGeneration, ...(mjGeneration ? { midjourneyGeneration: mjGeneration } : {}) });
          ctx.generatedImages.push(image);
          mediaIndices.push(ctx.snapshotImages.length);
        }
        if (batchImages.length) {
          ctx.currentImage = batchImages[0];
          ctx.lastImageBackground = imagePlan.request.background;
          if (skillResult.usedModel) ctx.lastUsedModel = skillResult.usedModel;
          await refreshSnapshotUrls(ctx);
        }
        const mediaIndex = mediaIndices[0];
        const imageUrl = mediaIndex ? ctx.snapshotImages[mediaIndex - 1] : undefined;
        const urlInfo = imageUrl?.startsWith('http')
          ? ` Resolved image URL: ${imageUrl}. Use this URL directly in Remotion composition props/code; do not use the <<<media_${mediaIndex}>>> marker inside composition code.`
          : '';
        const indexInfo = mediaIndex ? ` Now <<<media_${mediaIndex}>>>.${urlInfo}` : '';
        let retakePreviewBase64: string | undefined;
        let retakePreviewAnalysis: string | undefined;
        if (retake_source && imageUrl) {
          const {readProviderImage} = await import('./provider-image-preflight');
          const raw = await readProviderImage(imageUrl,25*1024*1024);
          const {default:sharp} = await import('sharp');
          const bytes = await sharp(raw).jpeg({quality:90}).toBuffer();
          if (runtime.spec.supportsImageInput) retakePreviewBase64 = bytes.toString('base64');
          else {
            const {analyzeImageContent} = await import('./gemini');
            const {createContactSheet} = await import('./contact-sheet');
            const sourceFrame = Buffer.from(retakeSourcePreviewBase64!, 'base64');
            const sourceMeta = await sharp(sourceFrame).metadata();
            const comparison = await createContactSheet([{image:sourceFrame,label:'frame 1 source'}, {image:bytes,label:'frame 2 edit'}],sourceMeta.width!,sourceMeta.height!,{columns:2});
            retakePreviewAnalysis = await analyzeImageContent(`data:image/jpeg;base64,${comparison.toString('base64')}`,`Compare frame 1 (actual source at ${retake_source.source_time}s) with frame 2 (generated control). Requested edit: ${editPrompt}. Check both requested changes and retained composition, identity, positions, pose, action phase, object relationships and occlusion. Identify unintended changes or missing requirements; do not infer motion from a still. A requested new view may change framing, but an attribute-only correction must retain it.`,ctx.userId);
          }
        }
        return {
          retakePreviewBase64, retakePreviewAnalysis,
          ...(runtime.spec.supportsImageInput && retakePreviewBase64 ? {retakeSourcePreviewBase64, retakeSourceTime:retake_source?.source_time} : {}),
          success: skillResult.success as true,
          message: skillResult.message + indexInfo + (nanoBananaTask === 'layers'
            ? ` Layers from back to front: ${mediaIndices.map(i => `<<<media_${i}>>>`).join(', ')}.` : mediaIndices.length > 1 ? ` Candidates: ${mediaIndices.map(i => `<<<media_${i}>>>`).join(', ')}. User can choose any candidate for further editing with an edit-capable model.` : '') + (receiptPath ? ` Provider receipt saved at ${receiptPath}.` : ''),
          ...(mediaIndices.length > 1 ? { mediaIndices, ...(nanoBananaTask === 'layers' ? { layerCount: mediaIndices.length } : { candidateCount: mediaIndices.length }) } : {}),
          ...(skillResult.taskId ? { taskId: skillResult.taskId } : {}),
          ...(mediaIndex ? { mediaIndex } : {}),
          ...(imageUrl?.startsWith('http') ? { imageUrl } : {}),
          provider: skillResult.provider,
          usedModel: skillResult.usedModel,
          ...(skillResult.usedModel === NANO_BANANA_3_ID ? { providerModel: NANO_BANANA_3_MODEL } : {}),
          ...(skillResult.usedModel === 'seedream-5.5' ? { providerModel: 'doubao-seedream-5.5' } : {}),
          ...(skillResult.usedModel === 'flux-3.1-image' ? { providerModel: flux31Endpoint(imagePlan.request.imageQuality) } : {}),
          ...(skillResult.usedModel === 'kling-image-4.0' ? { providerModel: `kling/v4/${imageInputCount ? 'image-to-image' : 'text-to-image'}` } : {}),
          contentBlocked: skillResult.contentBlocked,
        };
      },
      toModelOutput({ output }: { output: any }) {
        return {
          type: 'content' as const,
          value: [...(output.retakeSourcePreviewBase64 ? [{type:'text' as const,text:`ACTUAL SOURCE at ${output.retakeSourceTime}s. Compare this with the generated control below, including retained composition, pose/action phase and object relationships.`},modelFileContent(output.retakeSourcePreviewBase64,'image/jpeg')] : []),...(output.retakePreviewBase64 ? [{type:'text' as const,text:'GENERATED CONTROL. Verify the requested difference AND retained attributes against the source. If a required attribute drifted, do not submit this control; repair and compare again. An attribute-only correction must not silently reframe or simplify the scene.'},modelFileContent(output.retakePreviewBase64,'image/jpeg')] : []),{ type: 'text' as const, text: formatGeneratedImageForModel(output) + (output.retakePreviewAnalysis ? '\nRetake keyframe visual evidence: '+output.retakePreviewAnalysis : '') }],
        };
      },
    });
}

function createGenerateAnimationTool(
  { ctx, serializeVideoSubmission }: AgentToolFactoryScope,
  forceUpscale = false,
) {
  const invalidRequest = createVideoValidationReporter();
  const native4kDisclosures = new Set<string>();
  const protectedVideoReceipts = new Map<string, Record<string, unknown>>();
  return tool({
      description: "Submit one complete video script for rendering. Before writing the script or calling this tool, read prompts/animate.md once; it returns the full workflow, creative guide, and submission contract. Submit only after visible script confirmation, explicit direct-submit authorization in the current request, or a trusted Skill template launch supplied by the system. A skill name alone is not authorization. Native audio belongs in story_prompt, not separate audio calls. Timeline images/videos use <<<media_N>>>; external workspace assets use URL parameters. Ordinary generation/edits/extensions omit replication_contract; exact source-led replication reads skills/video-edit/SKILL.md and supplies video_intent=\"replicate\" plus measured mappings. Use the schema for arguments and the loaded submission contract for model-specific preparation, full-script submission, reference limits, variants, and continuation.",
      inputSchema: z.object({
        max_credits: z.number().int().positive().optional().describe('HappyWan: use the approved total Makaron credit ceiling when explicitly provided. The measured quote must fit before submission. For Seedance native 4K: first omit this field to obtain the complete no-charge quote. Show the returned total Makaron credits before submitting the same request with this ceiling. Use only if the user explicitly requested native 4K or explicitly selected Native + 4K. Never infer authorization from ordinary/HD/high-quality requests or a failed job. A higher fresh quote stops before charging.'),
        story_prompt: z.string().describe('The complete video script. First line = short title, then the body. Native SeeDance, Wan 3.0, or MiniMax H3 text-to-video uses no media markers. Gemini Omni 1.2, Kling 4.0 / Flash and H3 Max text-to-video follow the same no-marker rule; fal H3 Turbo image-to-video uses exactly one media marker; FAL H3 Max accepts image/video/audio references. Kling 4.0 / Flash story_prompt must be 2500 characters or fewer, markers included. Makaron translates <<<media_N>>> / <<<audio_N>>> into each provider family\'s markers.'),
        video_intent: z.enum(['generate', 'replicate']).nullish().describe('Default generate: ordinary new videos, photo animation, lookbooks, loose references, edits and extensions. Set replicate ONLY when the user wants to reproduce a supplied video\'s measured timing, action and camera with replaced content; requires replication_contract and an actual source video. Never select replicate merely to preserve a face.'),
        draft_task_id: z.string().min(1).optional().describe('kling-4.5: promote your completed Makaron 480p task to 1080p before the reported expiry. Separate charge on the original channel. Match duration, omit media.'),
        end_frame_only: z.literal(false).optional().describe('Omit. A last frame requires a first frame.'),
        image_workflow: z.enum(['reference-to-video', 'image-to-video']).optional().describe('Kling 4.5: reference-to-video for 1–9 images, use <<<media_N>>> timeline markers. Otherwise images are boundary frames. With multiple references, an opening collage may take up part of the video duration. Seedance 2.6 defaults to references. For locked first and optional last frames use image-to-video with images alone and auto aspect. Muse Video 2 supports one explicit first frame alone or multimodal references. Seedance 2.5 Flash images default to feature references. Select image-to-video for 1–2 explicit first/last frames. MAGI-2.5: use image-to-video only to lock the first and optional last frame with 1–2 images alone. MAGI-2 routes by input: omit this field and include media for reference-to-video, or omit media for text-to-video.'),
        duration: z.number().optional().describe('Seedance2.5Flash generation uses4–30s integers; edit follows source duration and ignores output duration. Duration in seconds. Sync Lipsync v3 follows a 2-60s source; fal H3 Turbo accepts exactly 5, 10, or 15 seconds; FAL H3 Max accepts integer 5–15 seconds. Seedance 2.5 accepts 4-30s; pass -1 for Seedance 2.5 provider-managed source duration, including reference-to-video requests that repaint the full source clip and dedicated video_operation="edit". Wan 3.0 accepts 2-30s; SeeDance/SeeDance Mini and MiniMax H3 accept 4-15s; Kling 4.0 accepts integer 3-30s in one call; Kling 4.0 Flash accepts integer 3-20s; Grok accepts 1-15s; Google Omni accepts 3-15s (extend adds 3-10s).'),
        aspect_ratio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '3:2', '2:3']).optional().describe('Output aspect ratio. Pass it only when the user asks for a specific shape and the selected model can honor it. Kling 4.0 / Flash support 16:9/9:16/1:1/21:9; when omitted they follow the first reference image, or 16:9 for text-only. Seedance supports 16:9/9:16/1:1/4:3/3:4/21:9/adaptive. Grok reference-to-video accepts supported fixed ratios.'),
        model: z.string().optional().describe(SEEDANCE_SELECTION + ' Video model/provider id. Explicit redberry-1.0 and redberry-1.0-turbo (MioRouter): generate 2–15 whole seconds, 720p (default) or 1080p. Text, image-to-video with one or two frames alone, or references (7 images, 10 videos and 10 audios, 2–45s per clip and per type total). Turbo also supports native 4k SDR and 4k-hdr. Disclose the full 4K quote before submitting. seedance-2.6-flash via EvoLink supports 720p/1080p, 10 images, 5 videos and 5 audios, edit with one video, extend with one video alone. Otherwise same as standard. Explicit seedance-2.6 via EvoLink supports 4–30 whole seconds, 720p/1080p/4k, optional sound, up to 30 images, 10 MP4 and 10 MP3/WAV references (30s total per time-based modality). Edit follows the first video, extend adds new footage. muse-video-2 supports 4–30 whole seconds at 720p with sound, 20 images, 5 audio and 5 video references. Explicit kling-4.5 Preview: 1–9 ordered image references with image_workflow=reference-to-video, text or a JPG/PNG first frame with optional last frame, 3–45s, 480p draft or 1080p. Explicit happywan (Alibaba Model Studio Standard): 480p/720p/1080p, whole 2–45s, up to 50 images + 10 videos + 10 audios (45 seconds combined per time-based input kind), native audio toggle. A single image is a subject reference. Edit follows Video 1 length; forward extend accepts video inputs only and returns the new segment. Defaults to kling-4-flash (Kling 4.0 Flash, 720p, 3-20s). Explicit magi-2.5 via EvoLink generates 1080p, 4–30 whole seconds (default 5), synced audio by default. Require a nonblank prompt (≤20,000 characters and 60,000 UTF-8 bytes). Omit media for text. Default feature references allow 50 images, 10 videos, 10 WAV/MP3 clips, each video/audio 2–30s and ≤30s combined per kind. Video input seconds add credits. For continuation or changes generate a new shot from feature references, without typed edit/extend, base or automatic stitching. Never substitute another model. Use magi-2 only when explicitly selected (Sand AI via EvoLink; 1080p, integer 4–30s; pure text or up to 10 image, 5 video and 5 audio feature references, including mixed inputs; generate only; every mode requires a non-blank story_prompt up to 15,000 characters). Supported ids include seedance-2.5-flash (EvoLink; 4–30s integers at480p/720p, default720p; up to10images/5videos/5audios; reference or explicit first/last frame generation; edit follows4–30s source; no extend/draft/MOV/web search; no fallback), seedance-fast, seedance-mini, seedance, seedance-2.5-eco (the default for Seedance 2.5), seedance-2.5-native (explicit native only:480p/720p/1080p/4k; 4K is high-cost supplier generation, not Eco enhancement; only explicit native 4K requests or explicit Native + 4K selection qualify. Ordinary/HD/high-quality requests and failures never upgrade to native 4K. First omit max_credits for a complete quote, disclose it, then submit with the quoted ceiling), wan-3.0, wan-3.0-prime, kling-4 (Kling 4.0; 3–30s, 720p/1080p; text/image/video references; edit preserves source audio), kling-4-flash (Kling 4.0 Flash, the default; faster/lower-cost, same inputs, 3–20s, 720p only, video inputs <=20s total), grok, google-omni, minimax-h3, minimax-h3-max, fal-h3-max, and sync-lipsync-v3. Never substitute kling-4-flash and kling-4 for each other; an explicit choice stays on that model. Only video_intent="replicate" with a valid replication_contract defaults to wan-3.0-prime at 720p when neither the user nor app selector chose a model. Omit model or use auto for ordinary duration-based selection. Pass the exact whole-second target output in duration: Auto uses kling-4-flash through 20s, seedance-2.5-eco at 21–30s, and happywan at 31–45s. Use explicit kling-4 for compatible shorter 1080p requests, and wan-3.0-prime for the existing NSFW semantic route. Edits, extensions, replication and selected Skill models have their own routing. fal H3 Turbo supports only native T2V or one-image I2V at 480p/768p for exactly 5/10/15s. Use sync-lipsync-v3 only with exactly one source video and one replacement audio ref. For google-omni, write story_prompt in English even when the user writes another language (Google validates English only); keep only quoted spoken lines in the language to be heard.'),
        video_resolution: z.enum(['360p', '480p', '720p', '768p', '1080p', '2k', '4k', '4k-hdr', 'auto']).optional().describe('Shared output-resolution control for every video model. Seedance2.5 Native supports480p/720p/1080p/4k; select seedance-2.5-native explicitly for native4K, while seedance-2.5/Eco remains480p plus enhancement. Native1080p/4k MP4 is10bit HEVC; playback depends on codec support. Infer it from the complete user intent, choose a value supported by the selected model, or use auto/default when unspecified. Kling 4.0 Flash is 720p only; Kling 4.0 supports 720p/1080p. fal H3 Max supports 480p/768p/1080p (1080p uses latent refinement from 768p), default 768p. fal H3 Turbo supports 480p/768p and defaults to native 768p. Grok 1.5 supports 480p/720p/native 1080p for text-to-video; any image/voice reference and video edit/extend are capped at 720p. Gemini Omni 1.2 supports 360p drafts, 720p native/default, and upscaled 1080p/4k.'),
        media_refs: z.array(z.string()).optional().describe('Additional image URLs NOT already in Media Index (e.g. workspace files from list_files). Images in Media Index are auto-available — just use <<<media_N>>> in script. Passing Media Index URLs here will be rejected.'),
        audio_refs: z.array(z.string()).optional().describe('Reference audio labels from the Audio Index block, e.g. ["audio_1"], or HTTPS provider URLs returned by run_code Node media preparation. Use for voice identity, beat sync, pacing, or music reference. Mention each one as <<<audio_N>>> in story_prompt. Supported by HappyWan, SeeDance, Wan 3.0, MiniMax H3, FAL H3 Max, MAGI-2.5 and MAGI-2.'),
        reference_voice_ids: z.array(z.string()).max(3).optional().describe('Grok Imagine Video 1.5 preset xAI voice ids, e.g. ["eve"] or ["eve","leo"]. Reference them as <AUDIO_0>, <AUDIO_1> in story_prompt. Do not use Audio Index labels or uploaded URLs here.'),
        video_ref_url: z.string().optional().describe('External reference video URL (from workspace/skill assets via list_files). For timeline videos, just use <<<media_N>>> — they are auto-routed. Only use this for external URLs not in Media Index. SeeDance 2.0 video references must be <=50MB, width/height 300-6000px, aspect ratio 0.4-2.5, frame pixels 409,600-2,086,876. Seedance 2.5 accepts .mp4/.mov <=200MB, width/height 300-6000px, frame pixels 409,600-8,295,044, 4-30s each and <=30s total. MiniMax H3 video references must be <=50MB, width/height 256-5760px, aspect ratio 0.4-2.5, with at most 3 videos totaling <=15s. Kling 4.0 video references: each >=3s, <=30s combined (Flash <=20s), <=200MB each, 720-2160px per side, 24-60fps; max 5 videos for generation or exactly one for editing. Google Omni accepts one reference video in Makaron. Grok edit accepts one MP4 up to 8.7 seconds; Grok extend accepts one MP4 from 2 to 15 seconds.'),
        video_ref_type: z.enum(['base', 'feature']).optional().describe('How to use an external reference video. feature (default): reference motion/style. base: direct edit. For Gemini Omni or Seedance 2.5 continuation, also set video_operation="extend". Timeline videos are auto-routed from <<<media_N>>>.'),
        keep_original_sound: z.boolean().optional().describe('Provider-native source-sound toggle. Use only when the selected model explicitly supports it, Kling 4.0 / Flash edit (always preserves original audio). For other models, describe the sound request naturally in story_prompt.'),
        video_operation: z.enum(['generate', 'edit', 'extend']).optional().describe('Typed video operation. Seedance 2.6, Muse Video 2, HappyWan, Grok, Gemini Omni and Seedance 2.5 support edit/extend and need a source video. HappyWan uses the first video as the source. Grok edit preserves source duration/aspect and caps output at 720p; Grok extend adds 2-10s.'),
        extend_direction: z.enum(['forward', 'backward']).optional().describe('Direction for Seedance 2.5 video extension. Gemini Omni only extends forward.'),
        generate_audio: z.boolean().optional().describe('Generate synchronized model-native audio. Supported providers default to true. Set false only when the user explicitly requests a silent video; otherwise describe the desired sound naturally in story_prompt and let the video model render it.'),
        content_filter: z.boolean().optional().describe(SEEDANCE_FILTER_GUIDANCE),
        output_format: z.enum(['mp4', 'mov']).optional().describe('MP4 for playback or MOV for grading.'),
        web_search: z.boolean().optional().describe('Enable Seedance 2.5 text-to-video web grounding.'),
        replication_contract: z.object({
          reference_video_media_index: z.number().int().positive().describe('Timeline Media Index of the complete source video that controls time, action, editing, and camera.'),
          source_duration_seconds: z.number().positive().max(30).describe('Measured source duration from media metadata, not the last timestamp in a visual summary or the requested output duration.'),
          characters: z.array(z.object({
            replacement_media_index: z.number().int().positive().describe('Timeline Media Index of the replacement character image.'),
            source_actor_anchor: z.string().min(12).describe('Stable source performer evidence: appearance/costume plus an opening or distinctive action. Left/right alone is invalid.'),
            replacement_identity: z.string().min(8).describe('Exact replacement face, hair, body, clothing, colors, footwear, and accessories. Whole-person replacement includes clothing unless the user explicitly narrows it.'),
          })).max(8).optional().describe('Character replacements only. Omit or use [] for object-only or environment-only replication; never put an object in a character role.'),
          objects: z.array(z.object({
            replacement_media_index: z.number().int().positive().describe('Timeline Media Index of the replacement object image.'),
            source_object_anchor: z.string().min(8).describe('Stable source object evidence, including who handles it and its initial/final state or distinctive motion.'),
            replacement_object: z.string().min(8).describe('Exact replacement object shape, material, color, construction, surface details, and distinctive features.'),
          })).max(12).optional(),
          environment: z.object({
            replacement_media_index: z.number().int().positive().describe('Timeline Media Index of the replacement environment image.'),
            source_environment_anchor: z.string().min(8).describe('Visible source environment features to remove.'),
            replacement_environment: z.string().min(8).describe('Replacement environment and its required stable details.'),
          }).optional().describe('Use only when replacing the environment with a separate image. Omit it to preserve the source environment; never pass the reference video itself as replacement_media_index.'),
          style_direction: z.string().optional(),
          additional_exclusions: z.array(z.string()).max(12).optional(),
        }).nullish().describe('Only used with video_intent="replicate" after complete source-video understanding. Omit or pass null in every other scene; never fabricate placeholder values. Runtime compiles the invariant-heavy provider prompt. Sound remains natural language in story_prompt.'),
        completion_actions: z.array(z.object({
          label: z.string().describe('Short button label shown when the video finishes, e.g. "合入原视频" or "加入剪辑".'),
          prompt: z.string().describe('Natural-language instruction to send back to the agent if the user chooses this action. Include concrete media refs/timing when known. For video segment replacement, include replaceStart, replaceEnd, replacementDuration, and require trimming/fitting the patch before FFmpeg merge so the final duration matches the original.'),
          description: z.string().optional().describe('One short line explaining what this action will do.'),
          policy: z.enum(['confirm', 'auto']).optional().describe('confirm = show an action for the user to click. auto is reserved for explicitly authorized end-to-end workflows. Default confirm.'),
        })).optional().describe('Optional next-step actions to show when this async video finishes. Use this for intermediate artifacts such as a generated segment that should later be merged, or generated clips that can be assembled. Do not use it for ordinary final videos.'),
      }),
      execute: async ({ draft_task_id, end_frame_only, max_credits, story_prompt, video_intent, duration, aspect_ratio, model, video_resolution, media_refs, audio_refs, reference_voice_ids, video_ref_url, video_ref_type, keep_original_sound, video_operation, extend_direction, generate_audio, image_workflow, content_filter, output_format, web_search, replication_contract: suppliedReplicationContract, completion_actions }) => serializeVideoSubmission(async () => {
        // Refresh base64 → URL from DB before video submission
        await refreshSnapshotUrls(ctx);
        // GUI animation mode: use animationImageUrls; CUI mode: use full snapshotImages (no filter — preserve index alignment)
        let imageUrls = ctx.animationImageUrls;
        if (!imageUrls?.length) {
          imageUrls = [...ctx.snapshotImages];
        }
        if (media_refs?.length) {
          imageUrls = [...(imageUrls || []), ...media_refs.filter(u => u.startsWith('http'))];
        }
        // Intent is explicit, never inferred from an optional object's presence.
        // This also makes old all-fields/placeholder calls safe for ordinary I2V.
        const replication_contract = video_intent === 'replicate' ? suppliedReplicationContract : undefined;
        let measuredSourceDuration: number | undefined;
        if (video_intent === 'replicate' && !replication_contract) {
          return invalidRequest(model, 'video_intent="replicate" requires replication_contract with a real source video. For ordinary generation use video_intent="generate" and omit the contract.');
        }
        if (replication_contract && video_operation && video_operation !== 'generate') {
          return invalidRequest(model, 'replication_contract uses reference-to-video generation. Do not combine it with typed video edit or extend.');
        }
        if (replication_contract) {
          // A poster/photo cannot become a temporal video authority just because
          // an Agent filled reference_video_media_index. Verify project metadata.
          const sourceResult = ctx.supabase && await ctx.supabase.from('snapshots')
            .select('id, type, video_meta').eq('project_id', ctx.projectId).order('sort_order');
          if (!sourceResult || sourceResult.error) {
            return invalidRequest(model, 'Could not verify the source video for replication. Resolve the project source video before submitting; do not invent a contract.');
          }
          const source = sourceResult.data?.[replication_contract.reference_video_media_index - 1];
          if (source?.type !== 'video' || !source.video_meta?.videoUrl) {
            return invalidRequest(model, 'replication_contract.reference_video_media_index must point to a real, ready video, not an image or poster. For photo animation use video_intent="generate" and omit replication_contract.');
          }
          const { probeVideoMetadataFromUrl } = await import('./video-metadata');
          const measured = await probeVideoMetadataFromUrl(source.video_meta.videoUrl);
          if (!measured?.duration) {
            return invalidRequest(model, 'Could not measure the source video duration. Provide a readable MP4/MOV source before replication; do not estimate seconds from a visual description.');
          }
          // Accept normal container/frame rounding, not a different measured timeline.
          if (Math.abs(replication_contract.source_duration_seconds - measured.duration) > 0.25) {
            return invalidRequest(model, `Source duration is ${measured.duration}s from the media container, not ${replication_contract.source_duration_seconds}s. Correct source_duration_seconds and any conflicting shot timing, then resubmit once. Keep the requested output duration separate.`);
          }
          measuredSourceDuration = measured.duration;
        }
        const effectiveStoryPrompt = replication_contract
          ? compileVideoReplicationPrompt(story_prompt || 'Exact Video Replication', {
              referenceVideoMediaIndex: replication_contract.reference_video_media_index,
              sourceDurationSeconds: measuredSourceDuration!,
              characters: (replication_contract.characters || []).map(character => ({
                replacementMediaIndex: character.replacement_media_index,
                sourceActorAnchor: character.source_actor_anchor,
                replacementIdentity: character.replacement_identity,
              })),
              objects: replication_contract.objects?.map(object => ({
                replacementMediaIndex: object.replacement_media_index,
                sourceObjectAnchor: object.source_object_anchor,
                replacementObject: object.replacement_object,
              })),
              environment: replication_contract.environment
                ? {
                    replacementMediaIndex: replication_contract.environment.replacement_media_index,
                    sourceEnvironmentAnchor: replication_contract.environment.source_environment_anchor,
                    replacementEnvironment: replication_contract.environment.replacement_environment,
                  }
                : undefined,
              styleDirection: replication_contract.style_direction,
              additionalExclusions: replication_contract.additional_exclusions,
            })
          : story_prompt;
        const requestedModel = normalizeVideoModelId(model);
        // Template Skills that never named a video model stay on FAL H3 Max.
        const templateVideo = replication_contract || forceUpscale || requestedModel === 'sync-lipsync-v3'
          ? undefined
          : await resolveTemplateSkillVideoModel({
            supabase: ctx.supabase,
            userId: ctx.userId,
            candidateSkillNames: [ctx.skillLaunchSkillName, ctx.activeSkillName, ...(ctx.readSkillNames || [])].filter((name): name is string => !!name),
          }).catch(() => undefined);
        if (templateVideo) console.log(`[generate_animation] template skill ${templateVideo.skillName} video model ${templateVideo.model}${templateVideo.explicit ? ' (skill-specified)' : ' (template default)'}`);
        const replicationAwareToolModel = replication_contract
          ? resolveVideoReplicationModelId(model)
          : applyTemplateVideoModel(model, templateVideo?.model);
        const templateSwitchedModel = !replication_contract && replicationAwareToolModel !== model;
        const replicationAwareToolResolution = replication_contract
          ? resolveVideoReplicationResolution(video_resolution)
          : templateSwitchedModel && video_resolution && video_resolution !== 'auto'
            && !(getVideoModelCapability(replicationAwareToolModel).supportedResolutions as string[] | undefined)?.includes(video_resolution)
            ? 'auto'
            : video_resolution;
        const selectedVideoRoute = forceUpscale || requestedModel === 'sync-lipsync-v3'
          ? { model: requestedModel, resolution: video_resolution ?? 'auto', locked: false }
          : resolveAgentVideoSelection({
            appModel: (ctx as any).videoModel,
            appResolution: (ctx as any).videoResolution,
            appAuto: (ctx as any).videoAuto,
            toolModel: replicationAwareToolModel,
            toolResolution: replicationAwareToolResolution,
            duration,
            operation: video_operation,
          });
        if ('error' in selectedVideoRoute && selectedVideoRoute.error) {
          return invalidRequest(model, selectedVideoRoute.error);
        }
        const videoSelection = replication_contract
          ? {
              ...selectedVideoRoute,
              resolution: resolveVideoReplicationResolution(selectedVideoRoute.resolution),
            }
          : selectedVideoRoute;
        const videoModel = videoSelection.model;
        const native4k = isSeedance25Native4k(videoModel, videoSelection.resolution);
        const isMagi2 = videoModel === 'magi-2';
        const isMagi25 = videoModel === 'magi-2.5';
        const usesMeasuredReferences = isMagi25 || videoModel === 'happywan' || isRedberry(videoModel);
        const isSeed26 = (videoModel === 'seedance-2.6' || videoModel === 'seedance-2.6-flash');
        const isMuseOrSeed26 = isSeed26 || videoModel === 'muse-video-2';
        const usesReservation = isMuseOrSeed26 || usesMeasuredReferences || videoModel === 'kling-4.5';
        if ((requestedModel === 'kling-4.5' || draft_task_id || end_frame_only) && videoModel !== 'kling-4.5') return invalidRequest(videoModel, 'Select Kling 4.5 Preview.');
        if (requestedModel === 'magi-2.5' && !isMagi25) return invalidRequest(videoModel, 'Select MAGI-2.5 explicitly. No fallback submitted.');
        const protectedSubmission = native4k || isMagi2 || usesReservation;
        const referencedVideoMedia = usesReservation ? [...new Set(
          Array.from(effectiveStoryPrompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), match => Number(match[1]))
        )] : [];
        const protectedVideoRequestKey = JSON.stringify({ draft_task_id, end_frame_only, story_prompt, model: videoModel, resolution: videoSelection.resolution, duration, aspect_ratio, media_refs, audio_refs, video_ref_url, video_ref_type, video_operation, extend_direction, generate_audio, image_workflow, content_filter, output_format, web_search, snapshots: usesReservation ? referencedVideoMedia.map(index => imageUrls[index - 1]) : ctx.snapshotImages });
        if (protectedSubmission && protectedVideoReceipts.has(protectedVideoRequestKey)) return protectedVideoReceipts.get(protectedVideoRequestKey)!;
        if (native4k && !ctx.userId) return invalidRequest(videoModel, 'Native 4K requires an authenticated workspace for complete cost disclosure and billing.');
        const videoReservationRun = ctx.agentRunId ?? ctx.execution?.runId;
        if (usesReservation && (!videoReservationRun || !ctx.userId || !ctx.projectId)) {
          return invalidRequest(videoModel, 'Video submission requires an authenticated project and Agent run.');
        }
        const videoReservationId = usesReservation ? createHash('sha256').update(videoReservationRun + protectedVideoRequestKey).digest('hex')
          .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5') : undefined;
        let disclosureQuote: Awaited<ReturnType<typeof quoteVideo>> | undefined;
        const retirementError = getVideoModelRetirementError(videoModel);
        if (retirementError) return invalidRequest(videoModel, retirementError);
        const isSeedance25Edit = ['seedance-2.5', 'seedance-2.5-eco'].includes(videoModel) && video_operation === 'edit';
        const videoRoute = resolveVideoGenerationRoute({
          model: videoModel,
          imageWorkflow: image_workflow, draftTaskId: draft_task_id,
          resolution: videoSelection.resolution,
        });
        if (replication_contract && !getVideoModelCapability(videoModel).supportsVideoReference) {
          return invalidRequest(videoModel, `${videoRoute.label} cannot replicate a source video. Keep the user's selected model; request a compatible model or use ordinary generation without replication constraints.`);
        }
        if (!imageUrls?.length && !video_ref_url && !supportsNativeTextToVideo(videoModel)) {
          return { success: false as const, message: `${videoRoute.label} requires an image or video reference. Use SeeDance, Wan 3.0, Grok Imagine Video, Gemini Omni, MiniMax H3, or MiniMax H3 Max for native text-to-video.` };
        }
        let reservedVideoCredits = 0;
        let acceptedProtectedTaskId: string | undefined;
        const reservationToolName = videoModel === 'grok' ? 'create_video_grok' : 'create_video';
        try {
          const selectedAspectRatio = aspect_ratio;
          const resolvedAudioRefs = resolveAudioRefs(ctx.audioAttachments, audio_refs);
          if (resolvedAudioRefs.error) {
            return { success: false as const, message: resolvedAudioRefs.error };
          }
          if (resolvedAudioRefs.audioUrls.length > 0 && videoRoute.provider !== 'seedance' && videoRoute.provider !== 'miorouter' && videoRoute.provider !== 'minimax' && videoRoute.provider !== 'fal-sync' && videoModel !== 'fal-h3-max' && !isMagi2 && !usesMeasuredReferences && !isMuseOrSeed26) {
            return {
              success: false as const,
              message: videoRoute.provider === 'google-omni'
                ? 'Google Omni can generate native audio from the prompt, but uploaded audio_refs are not enabled in the current API. Choose seedance-fast, seedance-mini, or seedance for audio_refs, or remove audio_refs and describe the soundtrack for Omni.'
                : 'Reference audio is only supported by Seedance video models, Wan 3.0, MiniMax H3, FAL H3 Max, or MAGI-2 and MAGI-2.5, except exact replacement audio with Sync Lipsync v3. Choose a compatible model or remove audio_refs.',
            };
          }

          // Video harness: validate before calling API
          const { validateVideoScript } = await import('./video-harness');
          const harnessError = validateVideoScript({
            prompt: effectiveStoryPrompt,
            imageCount: imageUrls.length,
            availableMediaIndices: imageUrls.flatMap((url, index) =>
              url && url !== '/video-placeholder.png' ? [index + 1] : [],
            ),
            imageUrls,
            imageRefs: media_refs,
            videoRefUrl: video_ref_url,
            videoRefType: video_ref_type,
            model: videoModel,
            aspectRatio: selectedAspectRatio,
            duration,
            operation: video_operation,
          });
          if (harnessError) {
            return invalidRequest(videoModel, harnessError, {
              mediaIndices: [...new Set(Array.from(effectiveStoryPrompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), match => Number(match[1])))],
              videoIntent: video_intent || 'generate',
              replicationEnabled: Boolean(replication_contract),
              repair: 'Change the conflicting arguments, not just the prose. For H3 Max use exactly one chosen media marker. Never switch to the original image or a different model merely to bypass validation.',
            });
          }

          // Save first valid image URL (not video) for poster
          const originalFirstUrl = imageUrls.find((u: string) => u?.startsWith('http') && !u.endsWith('.mp4')) || '';

          // Auto-route video references: query DB for snapshot types
          const originalImageUrlsByIndex = [...imageUrls];
          const scriptRefs = [...new Set(
            Array.from(effectiveStoryPrompt.matchAll(/<<<(?:image|media)_(\d+)>>>/g), m => Number(m[1]))
          )];
          const autoVideoUrls: string[] = [];
          const sourceVideoSnapshotIds: string[] = [];
          let googleOmniPreviousInteractionId: string | undefined;
          const videoRefIndices = new Set<number>();
          let totalVideoRefDuration = 0;
          const referenceVideoMetas: Array<{ durationSec?: number | null; width?: number | null; height?: number | null; fileSizeBytes?: number | null }> = [];
          if (ctx.supabase && ctx.projectId) {
            const { data: dbSnaps } = await ctx.supabase
              .from('snapshots')
              .select('id, type, video_meta')
              .eq('project_id', ctx.projectId)
              .order('sort_order');
            if (dbSnaps?.length) {
              for (const ref of scriptRefs) {
                const snap = dbSnaps[ref - 1];
                const meta = snap?.video_meta as Record<string, unknown> | null;
                const videoUrl = meta?.videoUrl as string | undefined;
                if (snap?.type === 'video' && videoUrl) {
                  autoVideoUrls.push(videoUrl);
                  videoRefIndices.add(ref);
                  if (snap.id) sourceVideoSnapshotIds.push(snap.id);
                  const sourceTaskId = typeof meta?.taskId === 'string' ? meta.taskId : '';
                  if (
                    videoModel === 'google-omni'
                    && (video_operation === 'extend' || video_operation === 'edit')
                    && sourceTaskId.startsWith('google-omni-')
                    && !sourceTaskId.startsWith('google-omni-job-')
                  ) {
                    googleOmniPreviousInteractionId = sourceTaskId.slice('google-omni-'.length);
                  }
                  referenceVideoMetas.push({
                    durationSec: Number(meta?.duration) > 0 ? Number(meta?.duration) : null,
                    width: Number.isFinite(Number(meta?.width)) ? Number(meta?.width) : null,
                    height: Number.isFinite(Number(meta?.height)) ? Number(meta?.height) : null,
                    fileSizeBytes: Number.isFinite(Number(meta?.fileSizeBytes)) ? Number(meta?.fileSizeBytes) : null,
                  });
                  totalVideoRefDuration += (meta?.duration as number) || 0;
                  imageUrls[ref - 1] = '';
                }
              }
            }
          }
          const referencedImageUrlsForRetry = scriptRefs
            .map(ref => imageUrls[ref - 1])
            .filter((url): url is string => !!url && url.startsWith('http') && !url.endsWith('.mp4'));
          const repeatedInvalidUrl = referencedImageUrlsForRetry.find(url => ctx.invalidVideoImageUrls?.has(url));
          if (repeatedInvalidUrl) {
            return {
              success: false as const,
              retryable: false as const,
              repairable: false as const,
              terminal: true as const,
              errorCode: 'seedance_reference_image_unchanged_retry_blocked',
              errorReason: 'unchanged_invalid_input',
              message: 'The same Seedance reference image URL was already rejected in this turn. Do not submit it again. Use a newly resized/converted URL or ask the user for a better source.',
              userMessage: {
                en: 'The same invalid reference image was submitted again, so Makaron stopped the retry loop. Use a newly prepared image URL or replace the source.',
                zh: '同一张不合格参考图再次被提交，Makaron 已停止重试。请先生成新的合规图片 URL，或让用户更换原图。',
              },
            };
          }
          const allVideoUrls = [...(video_ref_url ? [video_ref_url] : []), ...autoVideoUrls];
          if (video_ref_url && autoVideoUrls.length > 0 && videoModel !== 'seedance-2.5' && videoModel !== 'seedance-2.5-eco' && videoModel !== 'seedance-2.5-flash' && videoModel !== 'wan-3.0' && videoModel !== 'wan-3.0-prime' && !isMagi2 && !usesMeasuredReferences && !isMuseOrSeed26) {
            return {
              success: false as const,
              message: 'Do not mix video_ref_url with timeline video markers in one generation. For a local segment edit, pass only the extracted segment as video_ref_url and remove any <<<media_N>>> markers that point to timeline videos.',
            };
          }
          const referenceVideoDuration = totalVideoRefDuration > 0 ? totalVideoRefDuration : undefined;
          // Omni-generated sources continue in their Google interaction lineage
          // (no re-upload). 1.2 edits follow-up turns of clips up to 15s, and
          // 1.2 can continue lineage created by 1.1.
          const isGoogleOmniStatefulExtend = Boolean(
            videoModel === 'google-omni'
            && video_operation === 'extend'
            && googleOmniPreviousInteractionId
            && allVideoUrls.length === 1
          );
          const isGoogleOmniStatefulEdit = Boolean(
            videoModel === 'google-omni'
            && video_operation === 'edit'
            && googleOmniPreviousInteractionId
            && allVideoUrls.length === 1
            && (referenceVideoDuration ?? 0) <= getVideoModelCapability('google-omni').maxReferenceVideoDuration
          );
          const isGoogleOmniStateful = isGoogleOmniStatefulExtend || isGoogleOmniStatefulEdit;
          if (isGoogleOmniStateful) {
            console.log(`[generate_animation] using Google Omni stateful ${video_operation} lineage from ${sourceVideoSnapshotIds[0] || 'timeline video'}`);
          }
          if (isGoogleOmniStatefulExtend && (referenceVideoDuration ?? 0) + (duration ?? GOOGLE_OMNI_MAX_EXTEND_SECONDS) > GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS) {
            return {
              success: false as const,
              message: `Google Omni can extend a generated video up to ${GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS} seconds cumulatively.`,
            };
          }
          // Kling 4 rejects timeline videos under 720px per side (e.g. 540x1170
          // phone uploads). Upscale those once before validation instead of
          // failing the default model on an ordinary upload.
          const klingMinSide = getVideoModelCapability(videoModel).referenceVideoSize?.minWidth;
          if (isKling4FamilyModel(videoModel) && klingMinSide && autoVideoUrls.length && ctx.userId && ctx.projectId
            && referenceVideoMetas.some(meta => Number(meta.width) > 0 && Number(meta.height) > 0 && Math.min(Number(meta.width), Number(meta.height)) < klingMinSide)) {
            try {
              const { upscaleSmallProviderVideoReferences } = await import('@/lib/provider-video-reference');
              const upscaled = await upscaleSmallProviderVideoReferences({
                supabase: ctx.supabase || (await import('@/lib/supabase/service')).getSupabaseAdmin(),
                userId: ctx.userId,
                projectId: ctx.projectId,
                urls: autoVideoUrls,
                metas: referenceVideoMetas,
                minShortSide: klingMinSide,
                maxLongSide: getVideoModelCapability(videoModel).referenceVideoSize?.maxWidth ?? 2160,
              });
              autoVideoUrls.splice(0, autoVideoUrls.length, ...upscaled.urls);
              allVideoUrls.splice(video_ref_url ? 1 : 0, upscaled.urls.length, ...upscaled.urls);
              referenceVideoMetas.splice(0, referenceVideoMetas.length, ...upscaled.metas);
            } catch (error) {
              console.warn('[generate_animation] Kling reference upscale failed:', error instanceof Error ? error.message : error);
            }
          }
          const modelError = validateVideoModelRequest({
            model: videoModel,
            resolution: videoRoute.resolution,
            aspectRatio: selectedAspectRatio,
            outputDuration: isSeedance25Edit ? -1 : duration,
            ...(isSeed26 || isMagi25 || isRedberry(videoModel) || videoModel === 'kling-4.5' ? { imageReferenceCount: referencedImageUrlsForRetry.length } : {}),
            referenceVideoDuration: isMagi25 ? undefined : isGoogleOmniStatefulExtend
              ? Math.min(referenceVideoDuration ?? 10, 10)
              : referenceVideoDuration,
            referenceVideoMetas: !isMagi25 && referenceVideoMetas.length ? referenceVideoMetas : undefined,
            hasVideoReference: allVideoUrls.length > 0,
            videoReferenceCount: allVideoUrls.length,
            audioReferenceCount: resolvedAudioRefs.audioUrls.length,
            operation: video_operation,
            imageWorkflow: image_workflow,
          });
          if (modelError) {
            return invalidRequest(videoModel, modelError);
          }
          const effectiveDuration = resolveVideoOutputDuration({
            requestedDuration: isSeedance25Edit ? undefined : duration,
            referenceVideoDuration,
            model: videoModel,
            operation: video_operation,
          });
          let providerVideoRefUrl = video_ref_url;
          let providerAutoVideoUrls = autoVideoUrls;
          if (allVideoUrls.length > 0 && ctx.userId && ctx.projectId && !usesMeasuredReferences && !isMuseOrSeed26 && !isGoogleOmniStateful && !forceUpscale) {
            const { prepareProviderVideoReferences } = await import('@/lib/provider-video-reference');
            const referenceSupabase = ctx.supabase || (await import('@/lib/supabase/service')).getSupabaseAdmin();
            const prepared = await prepareProviderVideoReferences({
              supabase: referenceSupabase,
              userId: ctx.userId,
              projectId: ctx.projectId,
              urls: allVideoUrls,
              reason: videoRoute.provider,
            });
            if (prepared.normalized.length > 0) {
              console.log(`[generate_animation] normalized ${prepared.normalized.length} video reference(s) for provider input`);
            }
            providerVideoRefUrl = video_ref_url ? prepared.urls[0] : undefined;
            providerAutoVideoUrls = video_ref_url ? prepared.urls.slice(1) : prepared.urls;
          }
          if (isGoogleOmniStateful) {
            providerVideoRefUrl = undefined;
            providerAutoVideoUrls = [];
          }

          const providerImages = usesReservation
            ? imageUrls.slice(0, Math.max(0, ...scriptRefs)).map((url, index) => scriptRefs.includes(index + 1) ? url : '')
            : imageUrls;
          const createVideoInput: Parameters<typeof createVideo>[0] = {
            script: effectiveStoryPrompt, draftTaskId: draft_task_id, endFrameOnly: end_frame_only,
            images: forceUpscale ? [] : providerImages,
            duration: draft_task_id ? duration : effectiveDuration,
            aspectRatio: selectedAspectRatio,
            videoModel,
            videoResolution: videoRoute.resolution,
            projectId: ctx.projectId,
            billingToolName: reservationToolName,
            videoUrl: providerVideoRefUrl,
            videoReferType: video_ref_type,
            ...(isMuseOrSeed26 ? { timelineVideoIndices: [...videoRefIndices] } : {}),
            videoUrls: providerAutoVideoUrls.length ? providerAutoVideoUrls : undefined,
            referenceVideoDuration,
            referenceVideoMetas: isMagi2 && providerVideoRefUrl ? [{}, ...referenceVideoMetas] : referenceVideoMetas.length ? referenceVideoMetas : undefined,
            keepOriginalSound: keep_original_sound,
            audioUrls: resolvedAudioRefs.audioUrls.length ? resolvedAudioRefs.audioUrls : undefined,
            referenceVoiceIds: reference_voice_ids,
            videoOperation: video_operation,
            imageWorkflow: image_workflow,
            previousInteractionId: isGoogleOmniStateful ? googleOmniPreviousInteractionId : undefined,
            videoExtendDirection: extend_direction,
            generateAudio: generate_audio,
            contentFilter: content_filter,
            outputFormat: output_format,
            webSearch: web_search,
            userId: ctx.userId,
          };
          const isGoogleOmniAsync = videoRoute.provider === 'google-omni';
          if (isGoogleOmniAsync && !ctx.userId) {
            return { success: false as const, message: 'Google Omni video jobs require an authenticated workspace so the completed video can be saved to Storage.' };
          }

          const referencedImageUrls = (videoModel === 'kling-4.5' ? [...scriptRefs].sort((a, b) => a - b) : scriptRefs)
            .filter(ref => !videoRefIndices.has(ref))
            .map(ref => originalImageUrlsByIndex[ref - 1])
            .filter((u): u is string => !!u && u.startsWith('http') && !u.endsWith('.mp4'));
          const videoSec = effectiveDuration === -1
            ? referenceVideoDuration ?? 10
            : effectiveDuration || 10;
          // Seedance 2.6 quotes once the reservation adapter measures all sources.
          let billingQuote = isSeed26 || isMagi25 ? undefined : await quoteVideo({
            draftTaskId: draft_task_id, imageWorkflow: image_workflow,
            model: videoModel,
            resolution: videoRoute.resolution,
            durationSec: videoSec,
            imageCount: referencedImageUrls.length,
            referenceVideoDurationSec: isGoogleOmniStatefulExtend
              ? Math.min(referenceVideoDuration ?? 10, 10)
              : referenceVideoDuration,
            operation: video_operation,
            contentFilter: content_filter,
          });

          let creditsRequired = billingQuote?.credits ?? 0;
          const reserveGrokApiCredits = async () => {
            if (!ctx.userId || reservedVideoCredits > 0) return;
            const creditCheck = await requireCredits(ctx.userId, creditsRequired);
            if (!creditCheck.ok) {
              throw new Error(`Insufficient credits. This video needs ${creditsRequired} credits, but the current balance is ${creditCheck.balance}.`);
            }
            try {
              const reservation = await deductFixedCredits(
                ctx.userId,
                creditsRequired,
                reservationToolName,
                videoModel,
                undefined,
              );
              reservedVideoCredits = reservation.charged;
            } catch (error) {
              if (isInsufficientCreditsError(error)) {
                throw new Error(`Insufficient credits. This video needs ${error.required} credits, but the current balance is ${error.balance}.`);
              }
              throw error;
            }
          };
          const grokSubscriptionPreferred = videoModel === 'grok'
            && await isGrokSubscriptionAllowedUser(ctx.userId);
          if (usesReservation) {
            createVideoInput.billingRequestId = videoReservationId;
            createVideoInput.billingSource = 'app';
            createVideoInput.maxCredits = isRedberry4k(videoModel, videoRoute.resolution) && !native4kDisclosures.has(protectedVideoRequestKey)
              ? undefined : max_credits;
          } else if (grokSubscriptionPreferred) {
            createVideoInput.onBeforeGrokApiFallback = reserveGrokApiCredits;
          } else if ((videoRoute.provider === 'fal-h3-max' || videoModel === 'seedance-2.5-flash' || protectedSubmission || forceUpscale) && ctx.userId) {
            createVideoInput.onBeforeProviderSubmit = async usage => {
              billingQuote = await quoteVideo(usage);
              creditsRequired = billingQuote.credits;
              if (native4k && (!native4kDisclosures.has(protectedVideoRequestKey) || native4kNeedsDisclosure(billingQuote, max_credits))) {
                disclosureQuote = billingQuote;
                throw new Error('Native 4K cost disclosure required before submission.');
              }
              await reserveGrokApiCredits();
              return { reservedUpscaleCredits: reservedVideoCredits > 0 ? billingQuote?.upscaleCredits ?? 0 : 0 };
            };
          } else if (ctx.userId) {
            try {
              await reserveGrokApiCredits();
            } catch (error) {
              return { success: false as const, message: error instanceof Error ? error.message : String(error) };
            }
          }

          createVideoInput.reservedUpscaleCredits = reservedVideoCredits > 0 ? billingQuote?.upscaleCredits ?? 0 : 0;
          const skillResult = isGoogleOmniAsync
            ? {
              success: true as const,
              taskId: `google-omni-job-${crypto.randomUUID()}`,
              videoModel,
              providerModel: videoRoute.providerModel,
              status: 'processing' as const,
              message: 'Google Omni video job queued in Makaron.',
            }
            : usesReservation
              ? await submitMcpVideo(createVideoInput, { userId: ctx.userId!, apiKeyId: null, toolName: reservationToolName })
              : await createVideo(createVideoInput);
          if (usesReservation && skillResult.costQuote) {
            native4kDisclosures.add(protectedVideoRequestKey);
            return skillResult;
          }
          if (usesReservation && skillResult.billingQuote) billingQuote = skillResult.billingQuote;

          if (disclosureQuote) {
            native4kDisclosures.add(protectedVideoRequestKey);
            return native4kQuoteResult(disclosureQuote);
          }
          if (!skillResult.success || !skillResult.taskId) {
            console.error('[generate_animation] createVideo failed:', skillResult.message);
            if ((videoModel === 'seedance-2.5-flash' || protectedSubmission) && skillResult.submissionUncertain) {
              // A timeout is not a rejected POST. The durable Agent tool result
              // and usage row retain the original run and reservation for review.
              const receipt = { ...skillResult, success: false as const, retryable: false as const,
                errorCode: 'SUBMISSION_UNCERTAIN',
                message: `${skillResult.message}\nVideo submission is unconfirmed; credits remain reserved. Do not create another paid task. Reconcile this original Agent run before retrying.` };
              if (protectedSubmission) protectedVideoReceipts.set(protectedVideoRequestKey, receipt);
              return receipt;
            }
            if (reservedVideoCredits > 0 && ctx.userId) {
              await refundCredits(ctx.userId, reservedVideoCredits, reservationToolName);
              reservedVideoCredits = 0;
            }
            if (skillResult.invalidMediaUrls?.length) {
              ctx.invalidVideoImageUrls ??= new Set<string>();
              for (const url of skillResult.invalidMediaUrls) ctx.invalidVideoImageUrls.add(url);
            }
            return {
              success: false as const,
              message: skillResult.message,
              ...(skillResult.retryable === false ? { retryable: false as const } : {}),
              ...(skillResult.repairable != null ? { repairable: skillResult.repairable } : {}),
              ...(skillResult.terminal != null ? { terminal: skillResult.terminal } : {}),
              ...(skillResult.errorCode ? { errorCode: skillResult.errorCode } : {}),
              ...(skillResult.errorReason ? { errorReason: skillResult.errorReason } : {}),
              ...(skillResult.errorDetails ? { errorDetails: skillResult.errorDetails } : {}),
              ...(skillResult.suggestedAction ? { suggestedAction: skillResult.suggestedAction } : {}),
              ...(skillResult.userMessage ? { userMessage: skillResult.userMessage } : {}),
            };
          }

          const taskId = skillResult.taskId;
          if (videoModel === 'seedance-2.5-flash' || protectedSubmission) acceptedProtectedTaskId = taskId;
          const actualVideoModel = (skillResult.videoModel || videoModel) as string;
          const actualVideoRoute = resolveVideoGenerationRoute({
            model: actualVideoModel,
            imageWorkflow: image_workflow, draftTaskId: draft_task_id,
            resolution: videoRoute.resolution,
          });

          // Persist to DB as video snapshot (all new videos go here)
          // Store original prompt + full imageUrls so detail view shows correct @N indices
          // (createVideo already handles filterAndRemapImages internally for the model)
          const { getSupabaseAdmin } = await import('@/lib/supabase/service');
          const supabase = getSupabaseAdmin();
          const sourceUrls = [...referencedImageUrls, ...allVideoUrls].filter((u): u is string => !!u);

          const snapshotId = videoReservationId ?? crypto.randomUUID();
          const { VIDEO_PLACEHOLDER_IMAGE } = await import('@/lib/editor/timeline-derivations');
          const videoMeta: import('@/types').VideoMeta = {
            taskId,
            videoUrl: skillResult.videoUrl || null,
            prompt: effectiveStoryPrompt,
            sourceSnapshotIds: sourceVideoSnapshotIds,
            sourceUrls: videoModel === 'kling-4.5' || sourceUrls.length > 0 ? sourceUrls : (originalFirstUrl ? [originalFirstUrl] : []),
            status: skillResult.status === 'completed' && skillResult.videoUrl ? 'completed' : 'processing',
            duration: resolvePersistedVideoDuration({
              model: actualVideoModel,
              operation: video_operation,
              outputDuration: skillResult.outputDuration ?? (effectiveDuration === -1 ? referenceVideoDuration : effectiveDuration),
              referenceVideoDuration,
            }) || null,
            model: actualVideoModel as import('@/types').VideoModel,
            resolution: actualVideoRoute.resolution,
            aspectRatio: selectedAspectRatio,
            providerModel: skillResult.providerModel || actualVideoRoute.providerModel,
            providerMode: actualVideoRoute.providerMode,
            provider: skillResult.provider,
            operation: video_operation || 'generate',
            ...(videoModel === 'kling-4.5' ? { imageWorkflow: image_workflow, draftTaskId: draft_task_id } : {}),
            ...(isSeed26 || isMagi25 || isRedberry(videoModel) ? { generateAudio: generate_audio ?? true, imageWorkflow: image_workflow } : {}),
            contentFilter: seedanceContentFilter(actualVideoModel, content_filter),
            providerUrl: skillResult.videoUrl,
            createdAt: new Date().toISOString(),
            creditsCharged: reservedVideoCredits,
            ...(reservedVideoCredits > 0 || usesReservation ? { billingQuote } : {}),
            ...(completion_actions?.length ? {
              completionActions: completion_actions.slice(0, 4).map(action => ({
                label: action.label,
                prompt: action.prompt,
                ...(action.description ? { description: action.description } : {}),
                policy: action.policy || 'confirm',
              })),
            } : {}),
          };

          const { data: sortData } = await supabase.rpc('next_sort_order', { p_project_id: ctx.projectId });

          const { error: insertError } = await supabase.from('snapshots').insert({
            id: snapshotId,
            project_id: ctx.projectId,
            image_url: VIDEO_PLACEHOLDER_IMAGE,
            tips: [],
            message_id: '',
            sort_order: sortData ?? 0,
            type: 'video',
            video_meta: videoMeta,
          });
          if (insertError && !(usesReservation && insertError.code === '23505')) {
            console.error('[generate_animation] snapshot insert failed:', insertError.message);
            throw new Error(`DB insert failed: ${insertError.message}`);
          }
          reservedVideoCredits = 0;

          const providerCostUsd = skillResult.provider === 'grok-subscription' ? undefined : billingQuote?.supplierCostUsd;
          if (providerCostUsd != null) videoMeta.providerCostUsd = providerCostUsd;

          if (!isGoogleOmniAsync && skillResult.status === 'completed' && skillResult.videoUrl && ctx.userId && !isPermanentUrl(skillResult.videoUrl)) {
            try {
              const { probeMP4Dimensions } = await import('@/lib/mp4-probe');
              const buffer = skillResult.videoUrl.startsWith('https://generativelanguage.googleapis.com/') || skillResult.videoUrl.startsWith('data:')
                ? await (await import('@/lib/google-omni-video')).fetchGoogleOmniVideoBytes(skillResult.videoUrl)
                : new Uint8Array(await (await fetch(skillResult.videoUrl)).arrayBuffer());
              const permanentUrl = await uploadVideo(supabase, ctx.userId, ctx.projectId, snapshotId, buffer);
              if (permanentUrl) {
                const dims = probeMP4Dimensions(buffer);
                videoMeta.videoUrl = permanentUrl;
                videoMeta.providerUrl = skillResult.videoUrl;
                videoMeta.videoPath = `${ctx.userId}/${ctx.projectId}/videos/${snapshotId}.mp4`;
                if (dims?.width) videoMeta.width = dims.width;
                if (dims?.height) videoMeta.height = dims.height;
              }
            } catch (persistError) {
              console.warn('[generate_animation] provider video persistence failed:', persistError);
            }
          }
          await supabase.from('snapshots').update({ video_meta: videoMeta }).eq('id', snapshotId);

          if (skillResult.provider === 'grok-subscription' && ctx.userId) {
            try {
              await recordSubscriptionUsage(
                ctx.userId,
                'grok-subscription',
                reservationToolName,
                skillResult.providerModel || actualVideoRoute.providerModel || actualVideoModel,
              );
            } catch (error) {
              console.error('[billing] generate_animation subscription usage logging error:', error);
            }
          }

          if (isGoogleOmniAsync && ctx.userId) {
            runGoogleOmniVideoSnapshotAfterResponse({
              userId: ctx.userId,
              projectId: ctx.projectId,
              snapshotId,
              taskId,
              videoMeta,
              createVideoInput,
            });
          }

          ctx.pendingVideoSnapshot = { snapshotId, taskId, videoMeta };

          const renderTimeMessage = actualVideoModel === 'grok'
            ? 'Grok is usually around 30-40 seconds.'
            : actualVideoModel === 'google-omni'
              ? 'Google Omni is usually around 50-100 seconds, then a short Storage handoff.'
              : actualVideoModel === 'kling-4-flash'
                ? 'Kling 4.0 Flash usually finishes in about 1-2 minutes. Queue and saving time can vary.'
              : actualVideoModel === 'fal-h3-max'
                ? (createVideoInput.videoUrl || createVideoInput.videoUrls?.length
                  ? 'fal H3 Max with video references may take around 1-2 minutes; shorter references can finish in tens of seconds. Queue and saving time can vary.'
                  : 'fal H3 Max usually finishes in tens of seconds. Queue and saving time can vary.')
                : actualVideoModel === 'minimax-h3-max'
                  ? 'fal H3 Turbo usually finishes in tens of seconds. Queue and saving time can vary.'
                  : isMagi2 ? 'The rendering time depends on the EvoLink queue.' : 'Rendering usually takes 3-5 minutes.';
          const receipt = {
            success: true as const,
            taskId,
            snapshotId,
            message: `Video generation task created with ${actualVideoRoute.label} ${actualVideoRoute.resolution.toUpperCase()}. ${renderTimeMessage} The result will appear here when done.`,
          };
          if (protectedSubmission) protectedVideoReceipts.set(protectedVideoRequestKey, receipt);
          return receipt;
        } catch (e) {
          if (disclosureQuote) {
            native4kDisclosures.add(protectedVideoRequestKey);
            return native4kQuoteResult(disclosureQuote);
          }
          if (acceptedProtectedTaskId) {
            // Saving failed after provider acceptance: keep the task receipt
            // and debit, rather than refunding a job that may still complete.
            const receipt = { success: false as const, taskId: acceptedProtectedTaskId, retryable: false as const,
              errorCode: 'PERSISTENCE_RECONCILIATION_REQUIRED',
              message: `Video task ${acceptedProtectedTaskId} was accepted but saving failed: ${String(e)}. Query this task and restore its project result; do not submit another paid job.` };
            if (protectedSubmission) protectedVideoReceipts.set(protectedVideoRequestKey, receipt);
            return receipt;
          }
          if (reservedVideoCredits > 0 && ctx.userId) {
            try {
              await refundCredits(ctx.userId, reservedVideoCredits, reservationToolName);
            } catch (refundError) {
              console.error('[billing] generate_animation reservation refund failed:', refundError);
            }
          }
          return { success: false as const, message: String(e) };
        }
      }),
    });
}

function createInspectRetakeTool(scope: AgentToolFactoryScope) {
  const { ctx, runtime } = scope;
  return tool({
    description: 'Inspect the actual selected video interval BEFORE expanding a Retake prompt. Extracts labeled source and join frames, with optional extra source-time samples for short events or control-state comparisons and automatically transcribes source speech when an audio track exists, reusing the timeline ASR cache. Returns pixels (or verified vision analysis), selected speech with source/output word timecodes, separate adjacent speech, audio availability, a signed inspection_id, source/output mapping and a shot timing budget. Do not call transcribe_audio again for this same evidence. Use the same media_index/start/end/model for retake_video. ' + RETAKE_SCENE_READING + '\nIf visual inspection fails, do not generate blindly. If ASR is unavailable, do not claim speech understanding or precise synchronization.',
    inputSchema: z.object({
      media_index: z.number().int().positive(),
      start: z.number().nonnegative(),
      end: z.number().positive(),
      model: z.enum(RETAKE_MODELS).default(DEFAULT_RETAKE_MODEL).describe(SEEDANCE_SELECTION),
      sample_times: z.array(z.number().nonnegative()).min(1).max(8).optional().describe('Optional extra SOURCE times inside start/end, for brief events, cuts, controls or failed-result checks. Defaults still include selected endpoints and adjacent joins. Choose close samples when coarse frames cannot establish whether an event occurred.'),
    }),
    execute: async ({ media_index, start, end, model, sample_times }, options) => {
      if (!ctx.userId || !ctx.projectId) return { error: 'Retake inspection requires an authenticated project.' };
      try {
        validateRetakeRange({ start, end });
        const source = await resolveVideoUrlForMediaIndex(ctx, media_index);
        if (!source.videoUrl) return { error: source.error || 'Select a ready source video.' };
        if (source.sourceRange && (start < source.sourceRange.start_sec || end > source.sourceRange.end_sec)) {
          return { error: 'Inspect an interval within the visible original-source range.' };
        }
        const { readProviderImage } = await import('./provider-image-preflight');
        const { inspectRetakeSource, extractRetakeInspectionFrames } = await import('./video-retake-media');
        const { createContactSheet } = await import('./contact-sheet');
        const bytes = await readProviderImage(source.videoUrl, 512 * 1024 * 1024, {mediaType:'video'});
        const meta = await inspectRetakeSource(bytes);
        const plan = planRetake({ start, end }, meta.duration!, model);
        const { inspectRetakeAudio } = await import('./video-retake-audio');
        const [sampled, audioEvidence] = await Promise.all([
          extractRetakeInspectionFrames(bytes, plan, meta.fps!, sample_times),
          inspectRetakeAudio({ hasAudio: !!meta.audioCodec, plan,
            transcribe: async () => {
              const result = await createTranscribeAudioTool(scope).execute!({ media_index }, options);
              if (Symbol.asyncIterator in result) throw new Error('ASR did not return a final transcript.');
              return result;
            } }),
        ]);
        const sheet = await createContactSheet(sampled.frames.map((image, index) => ({ image,
          label: `#${index + 1} ${sampled.timestamps[index].toFixed(2)}s : ${sampled.timestamps[index] < start || sampled.timestamps[index] >= end ? 'JOIN CONTEXT' : retakeOutputTime(plan, sampled.timestamps[index]).toFixed(2) + 's'}`,
        })), meta.width!, meta.height!, { columns: 4 });
        // Separate the edited action from adjacent shots: a context frame is
        // evidence for the cut, never the selected closing pose.
        const selectedIndices = sampled.timestamps.flatMap((time,index)=>time >= start && time < end ? [index] : []);
        const contextIndices = sampled.timestamps.flatMap((time,index)=>time < start || time >= end ? [index] : []);
        const visualEvidence = await Promise.all([
          {role:'selection',indices:selectedIndices}, {role:'join_context',indices:contextIndices},
        ].filter(group=>group.indices.length).map(async group=>({
          role:group.role, timestamps:group.indices.map(index=>sampled.timestamps[index]),
          base64Data:(group.indices.length === 1 ? sampled.frames[group.indices[0]] : await createContactSheet(group.indices.map(index=>({image:sampled.frames[index],label:`#${index + 1} ${sampled.timestamps[index].toFixed(2)}s : ${group.role==='join_context'?'JOIN CONTEXT':retakeOutputTime(plan,sampled.timestamps[index]).toFixed(2)+'s'}`})),meta.width!,meta.height!,{columns:group.role==='selection'?3:2})).toString('base64'),
        })));
        let analysis: string | undefined;
        // A visual Agent reads the actual sheet itself. Only text-only models
        // need the separate analyzer; its failure must not permit blind editing.
        if (!runtime.spec.supportsImageInput) {
          const { analyzeImageContent } = await import('./gemini');
          analysis = await analyzeImageContent(`data:image/jpeg;base64,${sheet.toString('base64')}`,
            `${RETAKE_SCENE_READING}\nSelected source interval: ${start}–${end}s; context: ${plan.contextStart}–${plan.contextEnd}s.`, ctx.userId);
          if (!analysis?.trim()) return { error: 'Retake frame understanding failed. No video generation was submitted.' };
        }
        const workspacePath = `${ctx.projectId}/drafts/retake-inspection-${Date.now()}.jpg`;
        const write = await workspace.writeFile(workspacePath, sheet, ctx.supabase, ctx.userId, 'image/jpeg');
        const workspaceUrl = write.storageUrl ? toPublicStorageUrl(write.storageUrl) : '';
        const inspectionScope = retakeInspectionScope(ctx, source.videoUrl, start, end, model);
        const receipt = signRetakeInspection(inspectionScope, process.env.SUPABASE_SERVICE_ROLE_KEY || '', {
          outputSelection: { start: retakeOutputTime(plan, start), end: retakeOutputTime(plan, end) }, generationDuration: plan.generationDuration,
        });
        const proof = await workspace.writeFile(retakeInspectionProofPath(inspectionScope),JSON.stringify({receipt}),ctx.supabase,ctx.userId,'application/json');
        if (!proof.success) return {error:'Could not persist the Retake inspection receipt. No provider submitted.'};
        const inspection_id = 'retake-evidence.current';
        return { success: true, inspection_id, plan, timestamps: sampled.timestamps,
          outputSelection: { start: retakeOutputTime(plan, start), end: retakeOutputTime(plan, end) },
          sourceToOutputScale: plan.generationDuration / (plan.outputMode === 'selection' ? end - start : plan.contextEnd - plan.contextStart),
          promptPlanning: retakePromptPlanning(plan),
          audioEvidence, analysis, visualEvidence, base64Data: sheet.toString('base64'), mimeType: 'image/jpeg', workspacePath, workspaceUrl };
      } catch (error) {
        return { error: `Retake inspection failed: ${error instanceof Error ? error.message : String(error)}. No video generation was submitted.` };
      }
    },
    toModelOutput({ output }: { output: any }) {
      if (output.error) return { type: 'text' as const, value: output.error };
      const { base64Data, mimeType, visualEvidence, ...receipt } = output;
      return { type: 'content' as const, value: [
        ...(!output.analysis ? visualEvidence?.length ? visualEvidence.flatMap((group:{role:string;timestamps:number[];base64Data:string})=>[
          {type:'text' as const,text:`${group.role === 'selection' ? 'SELECTED ACTION ONLY' : 'ADJACENT JOIN CONTEXT ONLY — outside the replacement'}; SOURCE timestamps in image order: ${group.timestamps.join(', ')}s. Read every frame against its own label; do not attribute a neighboring shot to the selected endpoint.`},
          modelFileContent(group.base64Data,mimeType),
        ]) : [modelFileContent(base64Data, mimeType)] : []),
        { type: 'text' as const, text: `Retake visual evidence and time mapping:\n${JSON.stringify(receipt)}` },
      ] };
    },
  });
}

function createRetakeVideoTool(scope: AgentToolFactoryScope) {
  return createInspectedRetakeVideoTool({ ...scope, resolveSource: resolveVideoUrlForMediaIndex, submit: submitMcpVideo });
}

function createUpscaleVideoTool(scope: AgentToolFactoryScope) {
  const submit = createGenerateAnimationTool(scope, true);
  return tool({
    description: 'Enhance an existing video with ByteDance Fast. Use for requests such as upscale this video to 4K; this preserves source motion, frame rate and original audio and creates a separate timeline result. Never generate a new video or use a regeneration prompt to perform super resolution. Requires one ready source video (Media Index or hosted URL). Default 1080p; supports 720p/2K/4K, up to 60 seconds. 6K/8K are unavailable until pricing is verified. Poll the returned root task; do not submit again while it is processing.',
    inputSchema: z.object({
      media_index: z.number().int().positive().optional().describe('Media Index of the source video. Provide exactly one of media_index or video_url.'),
      video_url: z.string().url().optional().describe('Hosted source video outside the Media Index.'),
      resolution: z.enum(['720p', '1080p', '2k', '4k']).default('1080p'),
    }),
    execute: async ({ media_index, video_url, resolution }, options) => {
      if (Boolean(media_index) === Boolean(video_url)) return { success: false, message: 'Provide exactly one source video.' };
      let url = video_url;
      if (media_index) {
        const rows = await scope.ctx.supabase?.from('snapshots').select('type,video_meta').eq('project_id', scope.ctx.projectId).order('sort_order');
        const snap = rows?.data?.[media_index - 1];
        if (rows?.error || snap?.type !== 'video' || snap.video_meta?.status !== 'completed' || !snap.video_meta?.videoUrl) return { success: false, message: 'Select a ready source video, not a poster or processing task.' };
        url = snap.video_meta.videoUrl;
      }
      const { probeVideoMetadataFromUrl } = await import('./video-metadata');
      const meta = await probeVideoMetadataFromUrl(url!, 512 * 1024 * 1024);
      if (!meta?.duration || meta.duration > 60.5) return { success: false, message: 'Cannot measure the source, or it exceeds 60 seconds. Use a readable short clip.' };
      return submit.execute!({ story_prompt: 'ByteDance Fast video enhancement', model: 'bytedance-video-upscale',
        video_resolution: resolution, video_ref_url: url, video_ref_type: 'base', duration: meta.duration }, options);
    },
  });
}

function createAnalyzeImageTool(
  { ctx, runtime, locale }: AgentToolFactoryScope,
) {
  return tool({
      description: 'See and analyze one timeline photo that was not already attached to the current Agent request. Before calling, read that item\'s Media Index description and the current-request image markers. A multimodal Agent receives relevant current/uploaded images directly with the user text, so inspect those pixels without calling this tool. A text-only Agent receives verified Gemini bridge evidence for current upload batches. Use this tool only for a different Timeline image whose pixels were not attached and whose evidence is missing, generic, failed, uncertain, or insufficient for a concrete visual question. Do not call it before clear direct generate_image edits; generate_image already receives selected media. Use media_index to look at any snapshot in the timeline.',
      inputSchema: z.object({
        question: z.string().optional().describe('Optional focus area for the analysis'),
        media_index: z.number().optional().describe('1-based index of the snapshot to analyze (<<<media_1>>> = 1, etc.). Omit to analyze the current image.'),
      }),
      execute: async ({ question, media_index }) => {
        // Resolve which image to analyze
        let imageSource = ctx.currentImage;
        if (media_index !== undefined) {
          const v = await validateFreshMediaIndex(ctx, media_index);
          if (!v.error) imageSource = ctx.snapshotImages[v.idx];
        }

        if (!imageSource || imageSource.startsWith('__design_pending_')) {
          return { base64Data: '', mimeType: 'image/jpeg', question, error: 'No image available to analyze. Generate an image first using generate_image.' };
        }

        const buf = await fetchImageBuffer(imageSource, { maxBytes: 600_000, maxPx: 1024, quality: 75 });
        const analysisProvider = resolveAnalyzeImageProvider(runtime);
        if (analysisProvider === 'gemini-api') {
          const { analyzeImageContent } = await import('./gemini');
          const analysis = await analyzeImageContent(
            `data:image/jpeg;base64,${buf.toString('base64')}`,
            question,
            ctx.userId,
          );
          console.log(`[analyze_image] provider=gemini-api agentProvider=${runtime.spec.provider} mode=fallback`);
          return { analysis, question, analysisProvider };
        }
        console.log(`[analyze_image] provider=${runtime.spec.provider} model=${runtime.spec.providerModelId} mode=in-model`);
        return {
          base64Data: buf.toString('base64'),
          mimeType: 'image/jpeg',
          question,
          analysisProvider,
        };
      },

      toModelOutput({ output }: { output: any }) {
        if (output.analysis) {
          return {
            type: 'content' as const,
            value: [{
              type: 'text' as const,
              text: `${output.analysis}\n\nUse the analysis above as visual evidence.`,
            }],
          };
        }
        // No image available — return text-only error
        if (!output.base64Data || output.error) {
          return {
            type: 'content' as const,
            value: [{ type: 'text' as const, text: output.error || 'No image available to analyze.' }],
          };
        }
        return {
          type: 'content' as const,
          value: [
            modelFileContent(output.base64Data, output.mimeType),
            {
              type: 'text' as const,
              text: output.question
                ? `Analyze the image above, focusing on: ${output.question}`
                : 'Analyze this image in detail for photo editing purposes.',
            },
          ],
        };
      },
    });
}

function createAnalyzeVideoTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Analyze video content using Gemini vision.

Default mode describes scenes/actions/pacing/audio cues in a timeline video. Current upload batches are pre-analyzed in parallel into the Verified current upload batch block. If any video evidence is missing or failed, pass all affected video indices together in media_indices so one tool call covers the full batch. Otherwise do not call this before clear direct video edits such as adding glasses, changing outfit, or using Omni to edit a referenced video; generate_animation already receives selected video references. Use analyze_video only for inspection, comparison, diagnosis, ambiguous targets, or frame-location workflows.

Before calling describe mode, read each item's Media Index description. A specific description may already contain upstream video understanding such as summary, editorial purpose, scene evidence, and temporal bounds. Treat it as available evidence regardless of provider and do not call this tool merely to rediscover covered content. Call describe mode only when the description/evidence is missing, generic, failed, uncertain, or a concrete visual question required by the user remains uncovered.

Use mode="locate_frame" when the user provides a screenshot/frame and you need to find where that frame appears in a video. This is the primary locator for screenshot-based local video edits. Provide the video as media_index and the screenshot as image_url, image_media_index, or workspace_path. For checking a known timestamp visually, use preview_frame instead.`,
      inputSchema: z.object({
        media_index: z.number().optional().describe('1-based snapshot index of one video to analyze (<<<media_1>>> = 1).'),
        media_indices: z.array(z.number().int().positive()).max(20).optional().describe('For batch describe mode: all 1-based video Media Index entries to analyze in this one tool call.'),
        question: z.string().optional().describe('Specific aspect to focus on. In locate_frame mode, use this for the user note about what is wrong in the screenshot.'),
        mode: z.enum(['describe', 'locate_frame']).optional().describe('describe = normal video analysis. locate_frame = locate a screenshot inside this video. Default describe.'),
        image_url: z.string().optional().describe('For locate_frame: screenshot/frame image URL or data:image URL.'),
        image_media_index: z.number().optional().describe('For locate_frame: 1-based Media Index image snapshot to use as the screenshot/frame anchor.'),
        workspace_path: z.string().optional().describe('For locate_frame: workspace image path from preview_frame/read_file/list_files, e.g. project/drafts/frame.jpg.'),
      }),
      execute: async ({ media_index, media_indices, question, mode, image_url, image_media_index, workspace_path }) => {
        const requestedIndices = [...new Set([...(media_indices || []), ...(media_index ? [media_index] : [])])];
        if (!requestedIndices.length) return { error: 'Provide media_index or media_indices.' };
        if (mode === 'locate_frame' && requestedIndices.length !== 1) {
          return { error: 'locate_frame accepts exactly one video media_index.' };
        }

        if (mode !== 'locate_frame' && requestedIndices.length > 1) {
          const { analyzeVideoContent } = await import('./gemini');
          const analyze = async (index: number) => {
            try {
              const resolved = await resolveVideoUrlForMediaIndex(ctx, index);
              if (!resolved.videoUrl) return { media_index: index, error: resolved.error || 'Video not found.' };
              const analysis = await analyzeVideoContent(
                resolved.videoUrl,
                scopeVideoQuestionToSourceRange(question, resolved.sourceRange),
                ctx.userId,
              );
              return { media_index: index, analysis, videoUrl: resolved.videoUrl, source_range: resolved.sourceRange };
            } catch (err) {
              return { media_index: index, error: `Video analysis failed: ${err instanceof Error ? err.message : String(err)}` };
            }
          };

          // The provider can buffer the full video and additional copies for upload.
          // Keep the number of live inputs bounded without dropping batch entries.
          const maxConcurrentAnalyses = 4;
          const analyses = new Array<Awaited<ReturnType<typeof analyze>>>(requestedIndices.length);
          let nextIndex = 0;
          const workers = Array.from({ length: Math.min(maxConcurrentAnalyses, requestedIndices.length) }, async () => {
            while (nextIndex < requestedIndices.length) {
              const position = nextIndex++;
              analyses[position] = await analyze(requestedIndices[position]);
            }
          });
          await Promise.all(workers);
          return { mode: 'batch_describe', analyses };
        }

        const mediaIndex = requestedIndices[0];
        const resolved = await resolveVideoUrlForMediaIndex(ctx, mediaIndex);
        if (!resolved.videoUrl) return { error: resolved.error || `No video found at <<<media_${mediaIndex}>>>.` };
        const videoUrl = resolved.videoUrl;

        try {
          if (mode === 'locate_frame') {
            const image = await resolveImageForAnalysis(ctx, {
              imageUrl: image_url,
              imageMediaIndex: image_media_index,
              workspacePath: workspace_path,
            });
            if (image.error || !image.image) return { error: image.error || 'No screenshot image provided for locate_frame.' };

            const { locateFrameInVideoContent, verifyFrameImageMatch } = await import('./gemini');
            let location = await locateFrameInVideoContent(
              videoUrl,
              image.image,
              scopeVideoQuestionToSourceRange(question, resolved.sourceRange),
              ctx.userId,
            );
            let verification: Record<string, unknown> | undefined;

            if ((location.verdict === 'located' || location.verdict === 'multiple_candidates') && typeof location.timestamp === 'number') {
              try {
                const { extractVideoFrame } = await import('./video-frame');
                const frameBuffer = await extractVideoFrame(videoUrl, { timestamp: location.timestamp });
                const candidateImage = `data:image/jpeg;base64,${frameBuffer.toString('base64')}`;
                const match = await verifyFrameImageMatch(image.image, candidateImage, question, ctx.userId);

                let candidateFrameUrl = '';
                let candidateFramePath = '';
                if (ctx.supabase && ctx.userId) {
                  candidateFramePath = `${ctx.projectId}/drafts/locate-verify-media${mediaIndex}-t${location.timestamp.toFixed(2).replace('.', '-')}-${Date.now()}.jpg`;
                  const ws = await workspace.writeFile(candidateFramePath, frameBuffer, ctx.supabase, ctx.userId, 'image/jpeg');
                  if (ws.storageUrl) candidateFrameUrl = toPublicStorageUrl(ws.storageUrl);
                }

                const verificationDetails = {
                  ...match,
                  candidateFramePath,
                  candidateFrameUrl,
                };
                verification = verificationDetails;
                location = { ...location, verification: verificationDetails };

                if (match.verdict !== 'match' || match.confidence < 0.72) {
                  location = {
                    ...location,
                    verdict: 'uncertain',
                    confidence: Math.min(location.confidence, match.confidence),
                    concerns: [
                      ...location.concerns,
                      `Verification failed: candidate frame did not confidently match the screenshot (${match.verdict}, ${match.confidence.toFixed(2)}).`,
                      ...match.concerns,
                    ].slice(0, 8),
                  };
                }
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                location = {
                  ...location,
                  verdict: 'uncertain',
                  confidence: Math.min(location.confidence, 0.4),
                  concerns: [...location.concerns, `Verification could not run: ${msg}`].slice(0, 8),
                };
              }
            }
            return {
              mode: 'locate_frame',
              location,
              verification,
              media_index: mediaIndex,
              videoUrl,
              source_range: resolved.sourceRange,
              imageSource: image.source,
            };
          }

          const { analyzeVideoContent } = await import('./gemini');
          const analysis = await analyzeVideoContent(
            videoUrl,
            scopeVideoQuestionToSourceRange(question, resolved.sourceRange),
            ctx.userId,
          );
          return { mode: 'describe', analysis, media_index: mediaIndex, videoUrl, source_range: resolved.sourceRange };
        } catch (err) {
          return { error: `Video analysis failed: ${err instanceof Error ? err.message : String(err)}` };
        }
      },

      toModelOutput({ output }: { output: any }) {
        if (output.error) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: output.error }] };
        }
        if (output.mode === 'locate_frame') {
          return {
            type: 'content' as const,
            value: [{
              type: 'text' as const,
              text: `Frame location for <<<media_${output.media_index}>>> using ${output.imageSource || 'screenshot'}:\n\n${JSON.stringify(output.location, null, 2)}`,
            }],
          };
        }
        if (output.mode === 'batch_describe') {
          return {
            type: 'content' as const,
            value: [{
              type: 'text' as const,
              text: output.analyses.map((item: any) => item.error
                ? `Video Analysis (<<<media_${item.media_index}>>>): ERROR — ${item.error}`
                : `Video Analysis (<<<media_${item.media_index}>>>):\n\n${item.analysis}`
              ).join('\n\n'),
            }],
          };
        }
        return {
          type: 'content' as const,
          value: [{ type: 'text' as const, text: `Video Analysis (<<<media_${output.media_index}>>>):\n\n${output.analysis}` }],
        };
      },
    });
}

function createTranscribeAudioTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Transcribe audio or a timeline video with Volcengine ASR and return dialogue/subtitle timecodes.

Use this when the user asks for transcript, subtitles, dialogue, spoken words, lyrics-like speech timing, time-based editing such as "cut the part where they say X", or when \`prompts/audio.md\` requires verification of Seed Audio exact speech, brand names, numbers, multilingual lines, duration, or cue timing.

For narrated Remotion/Explainer work, pass expected_sections from the approved Script plus the Composition fps. The tool will align the measured speech to those section IDs, convert the same timebase to frames, and persist a narration cue sheet. That cue sheet is authoritative for Storyboard ranges, Remotion Sequences, subtitles, visual beats, and music ducking. Its verification score measures timing alignment, not exact pronunciation or factual accuracy; separately check names, numbers and omissions against the actual transcript. Narration alignment is optional: if it fails, the successful ASR transcript is still returned with a warning.

For timeline videos, pass media_index. For external audio/video URLs, pass media_url. Results are cached into the video snapshot's video_meta.transcript when media_index is used. Use analyze_video instead for visual scene/action understanding.`,
      inputSchema: z.object({
        media_index: z.number().optional().describe('1-based Media Index index of the video to transcribe (<<<media_1>>> = 1). Preferred for timeline videos.'),
        media_url: z.string().optional().describe('External public audio/video URL to transcribe. Use only when the media is not in Media Index.'),
        language: z.string().optional().describe('Optional spoken language code, e.g. zh-CN, en-US, ja-JP, ar-AE or ar. Voice locale aliases are normalized to the provider recognition locale (Arabic: ar-SA). Omit for multilingual automatic detection.'),
        force_refresh: z.boolean().optional().describe('Set true to ignore cached transcript and call ASR again. Default false.'),
        expected_sections: z.array(z.object({
          id: z.string().min(1).describe('Stable Script section ID.'),
          text: z.string().min(1).describe('Exact approved narration text for this Script section.'),
        })).min(1).max(100).optional().describe('Narrated Script sections in playback order. Pass these for Remotion/Explainer synchronization.'),
        fps: z.number().positive().max(120).optional().describe('Composition FPS used to convert measured speech seconds to frame ranges. Default 30.'),
      }),
      execute: async ({ media_index, media_url, language, force_refresh, expected_sections, fps }) => {
        const effectiveExpectedSections = normalizeExpectedNarrationSections(expected_sections);
        let resolvedUrl = media_url;
        let localMediaPath: string | undefined;
        let snapshotId: string | undefined;
        let videoMeta: Record<string, unknown> | undefined;
        let sourceRange: VideoSourceRange | undefined;
        if (!resolvedUrl && media_index !== undefined) {
          const v = await validateFreshMediaIndex(ctx, media_index);
          if (v.error) return { error: v.error };

          const mediaUrl = ctx.snapshotImages[v.idx];
          if (mediaUrl && /\.(mp4|webm|mov|mp3|wav|ogg|opus)(?:\?|$)/i.test(mediaUrl)) {
            resolvedUrl = mediaUrl;
          }

          if (ctx.supabase && ctx.userId) {
            const { data: snaps, error: snapErr } = await ctx.supabase
              .from('snapshots')
              .select('id, video_meta')
              .eq('project_id', ctx.projectId)
              .order('sort_order', { ascending: true });
            if (snapErr) console.error('[transcribe_audio] DB query error:', snapErr.message);
            const snap = snaps?.[v.idx];
            snapshotId = snap?.id as string | undefined;
            videoMeta = snap?.video_meta as Record<string, unknown> | undefined;
            sourceRange = sourceRangeFromVideoMeta(videoMeta);
            const cached = videoMeta?.transcript as VolcengineAsrTranscript | undefined;
            if (
              cached && typeof cached.text === 'string' && Array.isArray(cached.utterances)
              && (!cached.sourceUrl || cached.sourceUrl === resolvedUrl || cached.sourceUrl === videoMeta?.videoUrl)
              && !force_refresh
              && isAsrTranscriptCacheCompatible(cached, language)
            ) {
              const transcriptArtifact = await createTranscriptArtifact({ ctx, transcript: cached });
              const cueArtifact = await createOptionalNarrationCueArtifact({
                ctx,
                transcript: cached,
                expectedSections: effectiveExpectedSections,
                fps,
              });
              return {
                transcript: cached,
                ...transcriptArtifact,
                ...cueArtifact,
                cached: true,
                media_index,
                videoUrl: cached.sourceUrl || resolvedUrl,
                source_range: sourceRange,
              };
            }
            resolvedUrl = resolvedUrl || (videoMeta?.videoUrl as string | undefined);
            const videoPath = typeof videoMeta?.videoPath === 'string' ? videoMeta.videoPath : '';
            if (videoPath) {
              try {
                const handle = await workspace.resolveWorkspaceFile(videoPath, ctx.supabase, ctx.userId, { hydrate: true });
                if (handle?.localAvailable && handle.localPath) localMediaPath = handle.localPath;
              } catch (error) {
                console.warn('[transcribe_audio] local workspace media unavailable; falling back to URL', error);
              }
            }
          }
        }

        if (!resolvedUrl || !/^https?:\/\//i.test(resolvedUrl)) {
          return { error: 'transcribe_audio requires a public audio/video URL or a valid video media_index.' };
        }

        try {
          const transcript = await transcribeWithVolcengineAsr({
            mediaUrl: resolvedUrl,
            localMediaPath,
            sourceRange: sourceRange ? { startSec: sourceRange.start_sec, endSec: sourceRange.end_sec } : undefined,
            uid: ctx.userId || 'makaron-agent',
            language,
          });
          const transcriptArtifact = await createTranscriptArtifact({ ctx, transcript });
          const cueArtifact = await createOptionalNarrationCueArtifact({
            ctx,
            transcript,
            expectedSections: effectiveExpectedSections,
            fps,
          });

          if (ctx.supabase && snapshotId && videoMeta) {
            const nextMeta = { ...videoMeta, transcript };
            const cache = ctx.supabase.from('snapshots').update({ video_meta: nextMeta }).eq('id', snapshotId);
            // Transcription can outlive a transfer. Never roll the card back to the provider URL.
            if (typeof videoMeta.videoUrl === 'string') cache.eq('video_meta->>videoUrl', videoMeta.videoUrl);
            else cache.is('video_meta->>videoUrl', null);
            const { error: updateError } = await cache;
            if (updateError) console.error('[transcribe_audio] transcript cache update failed:', updateError.message);
          }

          return {
            transcript,
            ...transcriptArtifact,
            ...cueArtifact,
            cached: false,
            media_index,
            videoUrl: transcript.sourceUrl || resolvedUrl,
            source_range: sourceRange,
          };
        } catch (err) {
          return { error: `ASR transcription failed: ${err instanceof Error ? err.message : String(err)}` };
        }
      },

      toModelOutput({ output }: { output: any }) {
        if (output.error) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: output.error }] };
        }
        const transcript = output.transcript as VolcengineAsrTranscript | undefined;
        if (!transcript) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: 'No transcript returned.' }] };
        }
        const cueText = output.narrationCueSheet
          ? [
              '',
              `Authoritative narration cue sheet${output.narrationCuePath ? `: ${output.narrationCuePath}` : ''}:`,
              JSON.stringify(output.narrationCueSheet, null, 2),
              '',
              'Use these measured cue ranges and frame ranges for Storyboard, Remotion Sequences, subtitles, visual beats, and music ducking. Do not revert to planned Script timing.',
            ].join('\n')
          : '';
        const inlineTranscript = formatTranscriptForModel(transcript);
        const inlineCoverageText = formatInlineWordTimingCoverageNotice(
          inlineTranscript,
          output.transcriptPath,
        );
        const transcriptArtifactText = output.transcriptPath
          ? `\n\nFull word/utterance transcript artifact: ${output.transcriptPath}\nRead this file when the inline transcript is truncated or when later source-time ranges are needed. Reuse its existing startMs/endMs values; do not retranscribe or invent replacement timecodes.`
          : output.transcriptWarning
            ? `\n\nTranscript artifact warning: ${output.transcriptWarning}`
            : '';
        const narrationWarningText = output.narrationWarning
          ? `\n\nNarration alignment warning: ${output.narrationWarning}\nThe ASR transcript above succeeded and remains usable. Do not retranscribe unless the transcript itself is wrong.`
          : '';
        return {
          type: 'content' as const,
          value: [{
            type: 'text' as const,
            text: `${output.cached ? 'Cached ' : ''}ASR result${output.media_index ? ` for <<<media_${output.media_index}>>>` : ''}:\n\n${inlineTranscript.text}${inlineCoverageText}${cueText}${transcriptArtifactText}${narrationWarningText}`,
          }],
        };
      },
    });
}

function createPrepareVisualAssetTool(
  { ctx, runtime }: AgentToolFactoryScope,
) {
  return tool({
      description: `Prepare generated or supplied media for visual compositing without choosing the final layout.

Use mode "cutout" for a native transparent PNG/WebP or a controlled chroma-background image that should become a transparent PNG. Native alpha is preserved without re-keying; otherwise the deterministic bridge removes border-connected chroma plus sizeable enclosed high-confidence chroma pockets, despills semi-transparent edges, preserves only tiny isolated same-color subject details, computes subject/safe boxes, and renders a five-background QA sheet.

Use mode "edge-video" for an ordinary opaque clip generated with quiet edges close to the intended Remotion background. The bridge samples the clip over time, measures edge color/detail/drift, preserves a cached workspace copy, and returns target background, edge palette, feather guidance, and a QA contact sheet. It never creates transparent video or a fixed renderer.

Call this during the Studio Assets stage after reading skills/_shared/visual-asset-bridge/SKILL.md. On a resumed run, call it with mode + asset_id and no media source first; the bridge resolves the latest cached prepared record by semantic id. Use the returned preparedUrl in Composition. If quality is revise/fail, inspect the contact sheet and regenerate or reprepare the source instead of hiding the problem by shrinking it.`,
      inputSchema: z.object({
        mode: z.enum(['cutout', 'edge-video']),
        media_index: z.number().int().positive().optional().describe('Literal 1-based Media Index item to prepare.'),
        source_url: z.string().optional().describe('Public media URL or data URL. Use when the source is not in Media Index.'),
        asset_id: z.string().optional().describe('Stable semantic id used by Storyboard and Asset Manifest. With no media source, resolves the latest cached prepared asset after recovery.'),
        role: z.enum(['hero', 'support', 'decoration']).optional(),
        key_color: z.string().regex(/^#[0-9a-f]{6}$/i).optional().describe('Explicit chroma key color for cutout, e.g. #00ff00. Omit for border auto-detection.'),
        target_background: z.string().regex(/^#[0-9a-f]{6}$/i).optional().describe('Intended Remotion background for edge-video analysis.'),
        force_refresh: z.boolean().optional().describe('Ignore cached preparation and rebuild the asset.'),
      }),
      execute: async ({ mode, media_index, source_url, asset_id, role, key_color, target_background, force_refresh }) => {
        if (!ctx.supabase || !ctx.userId) return { success: false, error: 'Visual Asset Bridge requires an authenticated project workspace.' };
        let sourceUrl = source_url;
        let sourceSnapshotId: string | undefined;
        if (media_index !== undefined) {
          const snapshots = await refreshSnapshotUrls(ctx);
          const validated = validateImageIndex(ctx.snapshotImages, media_index);
          if (validated.error) return { success: false, error: validated.error };
          sourceUrl = ctx.snapshotImages[validated.idx];
          sourceSnapshotId = snapshots?.[validated.idx]?.id as string | undefined;
        }
        try {
          const cachedAsset = !sourceUrl && asset_id && !force_refresh
            ? await resolvePreparedVisualAssetById({
              projectId: ctx.projectId,
              userId: ctx.userId,
              supabase: ctx.supabase,
              assetId: asset_id,
            })
            : null;
          if (!sourceUrl && !asset_id) {
            return { success: false, error: 'Provide media_index, source_url, or asset_id to recover a prepared asset.' };
          }
          if (!sourceUrl && !cachedAsset) {
            return { success: false, error: `No prepared visual asset found for asset_id "${asset_id}". Provide its media_index or source_url once.` };
          }
          if (cachedAsset && cachedAsset.mode !== mode) {
            return { success: false, error: `Prepared asset "${asset_id}" uses mode ${cachedAsset.mode}, not ${mode}.` };
          }
          const result = cachedAsset
            ? { asset: cachedAsset, cached: true }
            : await prepareVisualAsset({
              projectId: ctx.projectId,
              userId: ctx.userId,
              supabase: ctx.supabase,
              sourceUrl: sourceUrl!,
              mode,
              assetId: asset_id,
              role,
              sourceSnapshotId,
              keyColor: key_color,
              targetBackground: target_background,
              forceRefresh: force_refresh,
            });
          rememberWorkspaceMediaOutputs(ctx, [
            {
              path: result.asset.sourceWorkspacePath,
              storageUrl: result.asset.sourceWorkspaceUrl,
              contentType: inferWorkspaceContentType(result.asset.sourceWorkspacePath),
              description: `${result.asset.assetId} source`,
            },
            {
              path: result.asset.workspacePath,
              storageUrl: result.asset.preparedUrl,
              contentType: result.asset.kind === 'image' ? 'image/png' : inferWorkspaceContentType(result.asset.workspacePath),
              description: `${result.asset.assetId} prepared ${result.asset.mode}`,
            },
            ...(result.asset.quality.contactSheetPath && result.asset.quality.contactSheetUrl ? [{
              path: result.asset.quality.contactSheetPath,
              storageUrl: result.asset.quality.contactSheetUrl,
              contentType: result.asset.mode === 'cutout' ? 'image/png' : 'image/jpeg',
              description: `${result.asset.assetId} visual asset QA`,
            }] : []),
          ]);
          let qaPreviewBase64: string | undefined;
          if (runtime.spec.supportsImageInput && result.asset.quality.contactSheetPath) {
            const qaFile = await workspace.resolveWorkspaceFile(
              result.asset.quality.contactSheetPath,
              ctx.supabase,
              ctx.userId,
              { hydrate: true },
            );
            if (qaFile?.localPath) {
              const qaPreview = await sharp(qaFile.localPath)
                .resize({ width: 640, withoutEnlargement: true })
                .jpeg({ quality: 78 })
                .toBuffer();
              qaPreviewBase64 = qaPreview.toString('base64');
            }
          }
          return {
            success: true,
            cached: result.cached,
            ready: result.asset.status === 'ready',
            asset: result.asset,
            qaPreviewBase64,
            message: result.asset.status === 'ready'
              ? `Prepared ${result.asset.assetId} is ready for Composition.`
              : `Prepared ${result.asset.assetId} needs revision. Inspect ${result.asset.quality.contactSheetPath}.`,
          };
        } catch (error) {
          return { success: false, error: `Visual asset preparation failed: ${error instanceof Error ? error.message : String(error)}` };
        }
      },
      toModelOutput({ output }: { output: any }) {
        if (!output.success) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: output.error || 'Visual asset preparation failed.' }] };
        }
        return {
          type: 'content' as const,
          value: [
            ...(output.qaPreviewBase64 ? [modelFileContent(output.qaPreviewBase64, 'image/jpeg')] : []),
            {
              type: 'text' as const,
              text: `${output.message}\nCached: ${output.cached ? 'yes' : 'no'}\nThe image above is the QA contact sheet. Inspect it directly before declaring pass; status metadata alone is not visual approval.\nPreparedVisualAsset:\n${JSON.stringify(output.asset, null, 2)}`,
            },
          ],
        };
      },
    });
}

function createExecutionCheckpointTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Persist concise continuation context for a durable Agent Run. Use it after meaningful progress, after a decision later attempts must preserve, and before a long or risky generation step. This is not a progress message for the user. Record durable workspace paths instead of copying file contents. Studio workflow stages belong in artifacts or next_action, not in Agent lifecycle state.`,
      inputSchema: z.object({
        objective: z.string().optional(),
        acceptance_criteria: z.array(z.string()).max(30).optional(),
        decisions: z.array(z.string()).max(30).optional(),
        completed_work: z.array(z.string()).max(50).optional(),
        artifacts: z.array(z.object({
          kind: z.string(),
          path: z.string().optional(),
          url: z.string().optional(),
          label: z.string().optional(),
        })).max(50).optional(),
        open_questions: z.array(z.string()).max(30).optional(),
        next_action: z.string(),
        attempt_summary: z.string().max(12_000).optional(),
      }),
      execute: async (input) => {
        if (!ctx.execution || !ctx.supabase || !ctx.userId) {
          return { success: false, error: 'No durable execution is active.' };
        }
        const store = new AgentExecutionStore(ctx.supabase, ctx.userId, ctx.projectId);
        const previous = await store.latestSnapshot(ctx.execution.runId);
        const snapshot = normalizeExecutionSnapshot({
          objective: input.objective || previous?.objective,
          acceptanceCriteria: input.acceptance_criteria || previous?.acceptanceCriteria,
          decisions: input.decisions || previous?.decisions,
          completedWork: input.completed_work || previous?.completedWork,
          artifacts: input.artifacts || previous?.artifacts,
          openQuestions: input.open_questions || previous?.openQuestions,
          currentWorkUnit: 'agent',
          nextAction: input.next_action,
          attemptSummary: input.attempt_summary,
          providerCompaction: previous?.providerCompaction,
        }, {
          objective: previous?.objective || 'Continue the durable execution objective.',
          currentWorkUnit: 'agent',
          nextAction: input.next_action,
        });
        const snapshotId = await store.saveSnapshot({
          runId: ctx.execution.runId,
          attemptId: ctx.execution.attemptId,
          projectId: ctx.projectId,
          kind: 'model_checkpoint',
          snapshot,
        });
        return {
          success: true,
          snapshotId,
          nextAction: snapshot.nextAction,
          message: 'Durable execution checkpoint saved.',
        };
      },
    });
}

function createStudioRunTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Create and advance a Studio workflow invocation inside the current Agent Run for multi-stage video production.
Use this only for an explicitly requested Studio production, substantial source-led assembly, or substantial authored/programmatic composition. A Skill launch or duration above 15 seconds alone does not require Studio: a complete generated video within the selected model's single-call limit stays on direct \`generate_animation\`, including presenter films, explainers, multiple scenes, voice, music, and native subtitles. For editable captions over generated footage, generate the complete audiovisual video first, preserve its embedded sound, then use direct composition only for the requested overlays. Never split native picture/voice/music into separate generation jobs to satisfy Studio stages.
Simple editable captions or a fixed label over one accepted audiovisual clip use direct composition, publish and materialize; they do not require a Studio Run or eight stage artifacts. Do not start the old avatar recipe for that overlay.
The workflow persists typed artifacts in the existing project workspace and enforces dependencies, approval policy, resume state, and downstream invalidation. When the user explicitly confirms or resumes previous work, call status with its saved run_id; the server can transfer the existing workflow from a stopped Agent Run in the same owner/project while retaining approvals and artifacts. An active previous run cannot be transferred.
Operations:
- start: create the run before producing the creative packet. By default it returns only run state, keeping later stage schemas out of the model context. Set include_stage_schemas=true only for legacy/manual authoring.
- put_creative_packet: for approval_policy=auto, submit the brief, concept options, selected direction, and timed script once. The harness deterministically projects it into separate Brief, Proposal, and Script artifacts and emits one CUI event per stage.
- put_artifact: validate and persist an Agent-authored stage artifact. Agent-authored stages end at composition: brief, proposal, script, storyboard, assets, composition.
- put_artifacts: legacy/general batch operation for approval_policy=auto. Use put_creative_packet for new planning work; use this only when already holding complete adjacent Agent-authored stage artifacts.
- approve: approve a guided/manual stage that is awaiting approval.
- status: load the current run after a new turn or interrupted session. It returns the JSON Schema for the current stage.
- schema: return the JSON Schema for a requested stage before authoring its artifact.
- validate: validate a stage artifact without persisting it.
- invalidate: deliberately reopen a stage and invalidate only its downstream dependents.
Review means previewing and patching the Remotion source before export, not authoring a Review artifact. After Composition is persisted and visually satisfactory, call publish_draft once with the final design path so the editable result is durable. Then call materialize_media with the same path only when MP4 Delivery is requested. A successful export automatically completes the Review and Delivery UI states. Never author Review or Delivery JSON.`,
      inputSchema: z.object({
        operation: z.enum(['start', 'put_creative_packet', 'put_artifact', 'put_artifacts', 'approve', 'status', 'invalidate', 'schema', 'validate']),
        run_id: z.string().optional(),
        recipe: z.string().optional(),
        title: z.string().optional(),
        approval_policy: z.enum(['auto', 'guided', 'manual']).optional(),
        delivery_promise: z.object({
          durationSeconds: z.number().positive().max(600),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
          fps: z.number().positive().max(120),
          renderRuntime: z.enum(['remotion', 'ffmpeg', 'provider-video']),
          compositionMode: z.enum(['editable', 'atelier', 'templated']),
          audioRequired: z.boolean(),
          subtitlesRequired: z.boolean(),
        }).optional(),
        include_stage_schemas: z.boolean().optional().describe('Legacy/manual mode only. Default false to avoid loading all six Agent-authored schemas before they are needed.'),
        creative_packet: studioCreativePacketSchema.optional().describe('One creative decision packet projected into Brief, Proposal, and Script artifacts by put_creative_packet.'),
        stage: z.enum(['brief', 'proposal', 'script', 'storyboard', 'assets', 'composition', 'review', 'delivery']).optional(),
        artifact: z.unknown().optional(),
        artifacts: z.array(z.object({
          stage: z.enum(['brief', 'proposal', 'script', 'storyboard', 'assets', 'composition', 'review', 'delivery']),
          artifact: z.unknown(),
        })).min(1).max(8).optional(),
        summary: z.string().optional(),
        reason: z.string().optional(),
      }),
      execute: async ({ operation, run_id, recipe, title, approval_policy, delivery_promise, include_stage_schemas, creative_packet, stage, artifact, artifacts, summary, reason }) => {
        if (!ctx.supabase || !ctx.userId || !ctx.projectId || !ctx.agentRunId) {
          return { success: false, error: 'Studio workflow requires an active Agent Run and authenticated project workspace.' };
        }
        try {
          const studio = await import('./studio-run');
          const store = new studio.WorkspaceStudioRunStore(ctx.supabase, ctx.userId);

          if (operation === 'start') {
            if (!delivery_promise) return { success: false, error: 'start requires delivery_promise' };
            const previous = ctx.studioResumeAuthorized
              ? (await store.listRuns(ctx.projectId)).find(candidate => (
                candidate.agentRunId && candidate.agentRunId !== ctx.agentRunId
                && candidate.status !== 'completed'
                && candidate.recipe === (recipe || 'explainer-video')
                && Object.entries(delivery_promise).every(([key,value]) => candidate.deliveryPromise[key as keyof typeof candidate.deliveryPromise] === value)
              )) : undefined;
            if (previous) {
              const resumed = await studio.resumePersistedStudioRun({
                store, supabase: ctx.supabase, run: previous, agentRunId: ctx.agentRunId,
                projectId: ctx.projectId, userId: ctx.userId, authorized: true,
              });
              return {success:true,resumed:true,studioRun:studio.summarizeStudioRun(resumed),statePath:studio.studioRunStatePath(resumed.projectId,resumed.id)};
            }
            const run = await studio.startPersistedStudioRun({
              store,
              agentRunId: ctx.agentRunId,
              projectId: ctx.projectId,
              recipe: recipe || 'explainer-video',
              title: title || 'Studio Run',
              approvalPolicy: approval_policy || 'guided',
              deliveryPromise: delivery_promise,
            });
            return {
              success: true,
              studioRun: studio.summarizeStudioRun(run),
              statePath: studio.studioRunStatePath(run.projectId, run.id),
              ...(include_stage_schemas ? {
                stageSchemas: Object.fromEntries(([
                  'brief',
                  'proposal',
                  'script',
                  'storyboard',
                  'assets',
                  'composition',
                ] as const).map(stageId => [stageId, studio.getStudioArtifactJsonSchema(stageId)])),
              } : {
                planningMode: 'creative-packet',
              }),
            };
          }

          let run = run_id
            ? await store.loadRun(ctx.projectId, run_id)
            : (await store.listRuns(ctx.projectId)).find(candidate => candidate.agentRunId === ctx.agentRunId);
          if (!run) return { success: false, error: 'Studio workflow not found in the current Agent Run. Start one first.' };
          if (run.agentRunId !== ctx.agentRunId) {
            run = await studio.resumePersistedStudioRun({
              store, supabase: ctx.supabase, run, agentRunId: ctx.agentRunId,
              projectId: ctx.projectId, userId: ctx.userId,
              authorized: ctx.studioResumeAuthorized === true,
            });
          }
          const runAtOperationStart = run;

          const loadStudioArtifact = async (artifactStage: 'script' | 'storyboard' | 'assets' | 'composition'): Promise<unknown> => {
            const ref = runAtOperationStart.artifacts[artifactStage];
            if (!ref) throw new Error(`Composition subtitle sync requires the persisted ${artifactStage} artifact.`);
            const file = await workspace.readFile(ref.path, ctx.supabase, ctx.userId);
            if (!file) throw new Error(`Could not read Studio Run ${artifactStage} artifact at ${ref.path}.`);
            return JSON.parse(file.content);
          };
          const assertCompositionSubtitleSync = async (
            candidate: unknown,
            overrides: { script?: unknown; storyboard?: unknown } = {},
          ): Promise<void> => {
            if (!runAtOperationStart.deliveryPromise.subtitlesRequired) return;
            const composition = studio.validateStudioArtifact('composition', candidate) as Record<string, any>;
            const script = studio.validateStudioArtifact(
              'script',
              overrides.script ?? await loadStudioArtifact('script'),
            ) as Record<string, any>;
            const storyboard = studio.validateStudioArtifact(
              'storyboard',
              overrides.storyboard ?? await loadStudioArtifact('storyboard'),
            ) as Record<string, any>;
            studio.assertSubtitleSyncEvidence({
              required: true,
              script: script as any,
              storyboard: storyboard as any,
              compositionSceneIds: composition.sceneIds,
              evidence: composition.draftGate.subtitleSyncEvidence,
            });
            const designFile = await workspace.readFile(composition.designPath, ctx.supabase, ctx.userId);
            if (!designFile) {
              throw new Error(`Composition subtitle sync requires the saved design at ${composition.designPath}.`);
            }
            try {
              JSON.parse(designFile.content);
            } catch {
              throw new Error(`Composition subtitle sync could not parse the saved design at ${composition.designPath}.`);
            }
          };
          const assertCompositionSubmissionReady = async (
            candidate: unknown,
            overrides: { script?: unknown; storyboard?: unknown; assets?: unknown } = {},
          ): Promise<void> => {
            const diagnostics: string[] = [];
            try {
              await assertCompositionSubtitleSync(candidate, overrides);
            } catch (error) {
              diagnostics.push(error instanceof Error ? error.message : String(error));
            }

            const designPath = candidate && typeof candidate === 'object'
              ? (candidate as Record<string, unknown>).designPath
              : undefined;
            if (typeof designPath === 'string') {
              const file = await workspace.readFile(designPath, ctx.supabase, ctx.userId);
              if (!file) {
                diagnostics.push(`Composition design was not found at ${designPath}.`);
              } else {
                try {
                  const design = JSON.parse(file.content) as Record<string, unknown>;
                  if (design.__makaronScaffold === true) {
                    diagnostics.push('Composition is still the structural scaffold. Continue the numbered source workspace until write_file reports compositionWorkspace.status="ready".');
                  } else {
                    const composition = studio.validateStudioArtifact('composition', candidate) as Record<string, any>;
                    const storyboard = studio.validateStudioArtifact(
                      'storyboard',
                      overrides.storyboard ?? await loadStudioArtifact('storyboard'),
                    ) as Record<string, any>;
                    const assets = studio.validateStudioArtifact(
                      'assets',
                      overrides.assets ?? await loadStudioArtifact('assets'),
                    ) as Record<string, any>;
                    studio.assertCompositionConsumesVisualAssets({
                      storyboard: storyboard as any,
                      manifest: assets as any,
                      composition: composition as any,
                      design,
                      mediaUrls: ctx.snapshotImages,
                    });
                  }
                } catch (error) {
                  diagnostics.push(
                    error instanceof SyntaxError
                      ? `Composition design at ${designPath} is not valid JSON.`
                      : error instanceof Error
                        ? error.message
                        : String(error),
                  );
                }
              }
            }

            const unique = [...new Set(diagnostics)];
            if (unique.length) {
              throw new Error(`Composition submission has ${unique.length} blocking issue${unique.length === 1 ? '' : 's'}:\n${unique.map(item => `- ${item}`).join('\n')}`);
            }
          };
          const assertStoryboardNarrationTiming = async (
            candidate: unknown,
            scriptOverride?: unknown,
          ): Promise<void> => {
            if (!runAtOperationStart.deliveryPromise.subtitlesRequired) return;
            const storyboard = studio.validateStudioArtifact('storyboard', candidate) as Record<string, any>;
            const script = studio.validateStudioArtifact(
              'script',
              scriptOverride ?? await loadStudioArtifact('script'),
            ) as Record<string, any>;
            studio.assertStoryboardNarrationTimingEvidence({
              required: true,
              script: script as any,
              storyboard: storyboard as any,
            });
          };
          const assertAssetsUseVisualBridge = async (
            candidate: unknown,
            storyboardOverride?: unknown,
          ): Promise<void> => {
            const manifest = studio.validateStudioArtifact('assets', candidate) as Record<string, any>;
            await studio.assertEmbeddedAudioAssets({
              assets: manifest.assets,
              probe: async assetPath => {
                const { probeVideoMetadata, probeVideoMetadataFromUrl } = await import('./video-metadata');
                if (/^https?:\/\//i.test(assetPath)) return probeVideoMetadataFromUrl(assetPath, MAX_VIDEO_DIMENSION_PROBE_BYTES);
                const file = await workspace.resolveWorkspaceFile(assetPath, ctx.supabase, ctx.userId, { hydrate: true });
                if (file?.localAvailable && file.localPath) {
                  const { readFile } = await import('node:fs/promises');
                  return probeVideoMetadata(await readFile(file.localPath));
                }
                return file?.storageUrl ? probeVideoMetadataFromUrl(file.storageUrl, MAX_VIDEO_DIMENSION_PROBE_BYTES) : null;
              },
            });
            const storyboard = studio.validateStudioArtifact(
              'storyboard',
              storyboardOverride ?? await loadStudioArtifact('storyboard'),
            ) as Record<string, any>;
            await studio.assertPersistedVisualAssetBridgeEvidence({
              storyboard: storyboard as any,
              manifest: manifest as any,
              resolvePreparedAsset: assetId => resolvePreparedVisualAssetById({
                projectId: ctx.projectId,
                userId: ctx.userId!,
                supabase: ctx.supabase!,
                assetId,
              }),
            });
          };
          const isAutomaticStage = (candidate: string | null | undefined): candidate is 'review' | 'delivery' => (
            candidate === 'review' || candidate === 'delivery'
          );
          const currentStageSchema = (candidate: NonNullable<typeof run>) => (
            candidate.currentStage && !isAutomaticStage(candidate.currentStage)
              ? studio.getStudioArtifactJsonSchema(candidate.currentStage)
              : null
          );
          const materializeNextAction = (candidate: NonNullable<typeof run>) => (
            isAutomaticStage(candidate.currentStage)
              ? 'Review the Remotion source by previewing and patching it. When satisfied, call publish_draft once with the exact final design_path so the editable composition is durable in the timeline. Then call materialize_media once with that same design_path only when MP4 Delivery is requested; successful export completes Review and Delivery automatically.'
              : undefined
          );

          if (operation === 'status') {
            return {
              success: true,
              studioRun: studio.summarizeStudioRun(run),
              statePath: studio.studioRunStatePath(run.projectId, run.id),
              currentStageSchema: currentStageSchema(run),
              nextAction: materializeNextAction(run),
            };
          }
          if (operation === 'schema') {
            const schemaStage = stage || run.currentStage;
            if (!schemaStage) return { success: false, error: 'schema requires stage when the run is complete' };
            if (isAutomaticStage(schemaStage)) {
              return { success: false, error: 'Review and Delivery are automatic. Preview and patch the Remotion source, then call materialize_media once.' };
            }
            return {
              success: true,
              stage: schemaStage,
              schema: studio.getStudioArtifactJsonSchema(schemaStage),
            };
          }
          if (operation === 'validate') {
            const schemaStage = stage || run.currentStage;
            if (!schemaStage) return { success: false, error: 'validate requires stage when the run is complete' };
            if (artifact === undefined) return { success: false, error: 'validate requires artifact' };
            if (isAutomaticStage(schemaStage)) {
              return { success: false, error: 'Review and Delivery do not accept Agent-authored artifacts. Patch Remotion code, publish the gated design_path with publish_draft, then call materialize_media once when MP4 Delivery is requested.' };
            }
            const validated = studio.validateStudioArtifact(schemaStage, artifact);
            if (schemaStage === 'storyboard') await assertStoryboardNarrationTiming(validated);
            if (schemaStage === 'composition') await assertCompositionSubmissionReady(validated);
            if (schemaStage === 'assets') await assertAssetsUseVisualBridge(validated);
            return { success: true, valid: true, stage: schemaStage, artifact: validated };
          }
          if (operation === 'put_creative_packet') {
            if (!creative_packet) return { success: false, error: 'put_creative_packet requires creative_packet' };
            if (run.approvalPolicy !== 'auto') {
              return { success: false, error: 'put_creative_packet is only available for auto-approved Studio Runs' };
            }
            const planningArtifacts = buildStudioCreativeArtifacts({
              packet: creative_packet,
              deliveryPromise: run.deliveryPromise,
            });
            const result = await studio.putPersistedStudioArtifacts({
              store,
              run,
              artifacts: planningArtifacts,
            });
            const updates = result.updates.map(update => ({
              studioRun: studio.summarizeStudioRun(update.run, update.artifactPath),
              artifactPath: update.artifactPath,
              invalidated: update.invalidated,
            }));
            return {
              success: true,
              studioRun: studio.summarizeStudioRun(result.run),
              studioRunUpdates: updates,
              artifactPaths: updates.map(update => update.artifactPath),
              projectedStages: ['brief', 'proposal', 'script'],
              currentStageSchema: currentStageSchema(result.run),
              nextAction: materializeNextAction(result.run),
            };
          }
          if (operation === 'put_artifacts') {
            if (!artifacts?.length) return { success: false, error: 'put_artifacts requires artifacts' };
            if (artifacts.some(item => isAutomaticStage(item.stage))) {
              return { success: false, error: 'Review and Delivery are automatic. put_artifacts may only persist Agent-authored stages through Composition.' };
            }
            const storyboardItem = artifacts.find(item => item.stage === 'storyboard');
            if (storyboardItem) {
              await assertStoryboardNarrationTiming(
                storyboardItem.artifact,
                artifacts.find(item => item.stage === 'script')?.artifact,
              );
            }
            const compositionItem = artifacts.find(item => item.stage === 'composition');
            if (compositionItem) {
              await assertCompositionSubmissionReady(compositionItem.artifact, {
                script: artifacts.find(item => item.stage === 'script')?.artifact,
                storyboard: artifacts.find(item => item.stage === 'storyboard')?.artifact,
                assets: artifacts.find(item => item.stage === 'assets')?.artifact,
              });
            }
            const assetsItem = artifacts.find(item => item.stage === 'assets');
            if (assetsItem) {
              await assertAssetsUseVisualBridge(
                assetsItem.artifact,
                artifacts.find(item => item.stage === 'storyboard')?.artifact,
              );
            }
            const result = await studio.putPersistedStudioArtifacts({ store, run, artifacts });
            const updates = result.updates.map(update => ({
              studioRun: studio.summarizeStudioRun(update.run, update.artifactPath),
              artifactPath: update.artifactPath,
              invalidated: update.invalidated,
            }));
            return {
              success: true,
              studioRun: studio.summarizeStudioRun(result.run),
              studioRunUpdates: updates,
              artifactPaths: updates.map(update => update.artifactPath),
              currentStageSchema: currentStageSchema(result.run),
              nextAction: materializeNextAction(result.run),
            };
          }
          if (!stage) return { success: false, error: `${operation} requires stage` };

          if (operation === 'put_artifact') {
            if (artifact === undefined) return { success: false, error: 'put_artifact requires artifact' };
            if (isAutomaticStage(stage)) {
              return { success: false, error: 'Review and Delivery are automatic. Patch the Remotion source during review, publish the gated design_path with publish_draft, then call materialize_media once when MP4 Delivery is requested.' };
            }
            if (stage === 'storyboard') await assertStoryboardNarrationTiming(artifact);
            if (stage === 'assets') await assertAssetsUseVisualBridge(artifact);
            if (stage === 'composition') {
              await assertCompositionSubmissionReady(artifact);
            }
            const result = await studio.putPersistedStudioArtifact({ store, run, stage, artifact });
            return {
              success: true,
              studioRun: studio.summarizeStudioRun(result.run, result.artifactPath),
              artifactPath: result.artifactPath,
              invalidated: result.invalidated,
              currentStageSchema: currentStageSchema(result.run),
              nextAction: materializeNextAction(result.run),
            };
          }
          if (operation === 'approve') {
            run = await studio.approvePersistedStudioStage({ store, run, stage, summary });
            return { success: true, studioRun: studio.summarizeStudioRun(run) };
          }
          const result = await studio.invalidatePersistedStudioStage({
            store,
            run,
            stage,
            reason: reason || `Reopened ${stage} for revision`,
          });
          return {
            success: true,
            studioRun: studio.summarizeStudioRun(result.run),
            invalidated: result.invalidated,
          };
        } catch (err) {
          return { success: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
      toModelOutput({ output }: { output: any }) {
        if (output.error) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: output.error }] };
        }
        if (output.schema || output.currentStageSchema || output.stageSchemas || output.nextAction) {
          return {
            type: 'content' as const,
            value: [{
              type: 'text' as const,
              text: JSON.stringify({
                ...(output.studioRun ? { studioRun: output.studioRun } : {}),
                ...(output.statePath ? { statePath: output.statePath } : {}),
                ...(output.stage ? { stage: output.stage } : {}),
                ...(output.schema ? { schema: output.schema } : {}),
                ...(output.currentStageSchema ? { currentStageSchema: output.currentStageSchema } : {}),
                ...(output.stageSchemas ? { stageSchemas: output.stageSchemas } : {}),
                ...(output.nextAction ? { nextAction: output.nextAction } : {}),
              }),
            }],
          };
        }
        if (Array.isArray(output.studioRunUpdates)) {
          const paths = output.studioRunUpdates
            .map((update: any) => update?.artifactPath)
            .filter((value: unknown): value is string => typeof value === 'string');
          const run = output.studioRun || {};
          return {
            type: 'content' as const,
            value: [{
              type: 'text' as const,
              text: `Studio Run persisted ${paths.length} stage artifact${paths.length === 1 ? '' : 's'}:\n${paths.map((path: string) => `- ${path}`).join('\n')}\nCurrent stage: ${run.currentStage || 'complete'}; status: ${run.status || 'unknown'}.`,
            }],
          };
        }
        if (output.valid) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: `Studio Run ${output.stage} artifact is valid.` }] };
        }
        const run = output.studioRun || {};
        return {
          type: 'content' as const,
          value: [{
            type: 'text' as const,
            text: `Studio Run ${run.runId || ''}: ${run.status || 'updated'}; current stage: ${run.currentStage || 'complete'}${output.artifactPath ? `; artifact: ${output.artifactPath}` : ''}.`,
          }],
        };
      },
    });
}

function requireElementSelection(ctx: AgentContext) {
  const selection = parseSelectedElement(ctx.selectedElement);
  if (!selection || !ctx.supabase || !ctx.userId) throw new Error('Select an Editable element on the canvas before using this tool. No generation submitted.');
  return { supabase: ctx.supabase, userId: ctx.userId, projectId: ctx.projectId, selection };
}
function currentElementReceipt(ctx: AgentContext): import('./editor/element-edit').ElementEditReceipt | undefined {
  const receipt = (ctx as any).__elementEditReceipt || (ctx as any).__lastDesignPayload?.elementEdit;
  return receipt && receipt.agentRunId === ctx.agentRunId && receipt.sourceSnapshotId === ctx.selectedElement?.snapshotId && receipt.fieldId === ctx.selectedElement?.fieldId ? receipt : undefined;
}
function createInspectElementTool({ ctx, runtime }: AgentToolFactoryScope) {
  return tool({
    description: 'Inspect the exact user-selected Editable element, resolved from the owned saved composition. Returns its actual asset pixels, source pixel dimensions, type, current position and scale. Inspect before a content edit. Pixel regions are in this ORIGINAL ASSET coordinate system, including transparent margins, not screen or composition coordinates. For a hat attached to a baby layer, identify a region with room for the enlarged hat and enough head context; do not scale the whole baby.',
    inputSchema: z.object({}),
    execute: async () => {
      try {
        const input = requireElementSelection(ctx), loaded = await loadSelectedElement(input);
        const previous = elementLayoutReceipt(currentElementReceipt(ctx));
        const design = previous ? applyElementEdit(loaded.design, previous) : loaded.design, field = loaded.field;
        const source = design.props?.[field.propKey];
        let hasTransparency: boolean | undefined, previewBase64: string | undefined, visualDescription: string | undefined, width: number | undefined, height: number | undefined;
        if (field.type === 'image' && typeof source === 'string' && source) {
          const prepared = await prepareElementImage(source);
          width = prepared.width; height = prepared.height; hasTransparency = prepared.hasAlpha;
          if (!runtime.spec.supportsImageInput) {
            const { analyzeImageContent } = await import('./gemini');
            visualDescription = await analyzeImageContent(source, `Describe this exact selected asset, its contents and transparent margins. Original source dimensions are ${width} by ${height} pixels. Give approximate ORIGINAL-ASSET pixel bounds for visible objects and editable subparts, particularly hats and faces, explicitly flagging coordinate uncertainty.`, ctx.userId);
          }
          const sharp = (await import('sharp')).default;
          previewBase64 = (await sharp(prepared.image).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer()).toString('base64');
        }
        (ctx as any).__inspectedElement = { ...input.selection, source };
        return { success: true, field, value: source, width, height, hasTransparency, visualDescription, position: design.props?.[`_pos_${field.id}`], scale: design.props?.[`_scale_${field.id}`], previewBase64 };
      } catch (error) { return { success: false, error: String(error) }; }
    },
    toModelOutput: ({ output }: { output: any }) => ({ type: 'content' as const, value: [
      ...(runtime.spec.supportsImageInput && output.previewBase64 ? [modelFileContent(output.previewBase64, 'image/png')] : []),
      { type: 'text' as const, text: JSON.stringify({ ...output, previewBase64: undefined }) },
    ] }),
  });
}
function createEditElementTool(scope: AgentToolFactoryScope) {
  const { ctx } = scope;
  return tool({
    description: `Edit ONLY the user-selected Editable element. Transforms use composition-pixel deltas and scale multipliers (1.2 = 20% larger), no image model. Text edits replace editable text directly. Content edits require inspect_element first: the server sends the actual selected source to the existing image-edit/billing pipeline, then preserves positions, scales, layer order and all other properties. For a subpart (hat/glasses within a baby layer), supply a region in ORIGINAL ASSET pixels; only that rectangle may change, all pixels outside are copied unchanged. Include space for enlarged content. Do not scale the baby to enlarge only its hat. A full replacement may omit region but must preserve original canvas and subject framing. Every appearance attempt starts from the saved original, replacing any earlier appearance draft in this turn; include the COMPLETE requested appearance change in its prompt. Earlier explicit transforms are retained. This saves a draft; use preview_frame then publish_draft with its exact design_path. Never rebuild the composition or reset offsets to replace one asset.`,
    inputSchema: z.object({
      operation: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('transform'), dx: z.number().finite().min(-20000).max(20000).optional(), dy: z.number().finite().min(-20000).max(20000).optional(), scaleX: z.number().min(0.05).max(20).optional(), scaleY: z.number().min(0.05).max(20).optional() }),
        z.object({ kind: z.literal('text'), text: z.string().max(100000) }),
        z.object({ kind: z.literal('content'), prompt: z.string().min(1).max(12000), region: z.object({ x: z.number().nonnegative(), y: z.number().nonnegative(), width: z.number().positive(), height: z.number().positive() }).optional() }),
      ]),
    }),
    execute: async ({ operation }, executionOptions) => {
      try {
        const input = requireElementSelection(ctx), loaded = await loadSelectedElement(input);
        const priorReceipt = currentElementReceipt(ctx);
        const previous = operation.kind === 'content' ? elementLayoutReceipt(priorReceipt) : priorReceipt;
        const original = { ...loaded, design: previous ? applyElementEdit(loaded.design, previous) : loaded.design };
        const id = crypto.randomUUID();
        let op: import('./editor/element-edit').ElementOperation;
        if (operation.kind === 'content') {
          if (original.field.type !== 'image') throw new Error('Content generation requires an image element.');
          const source = original.design.props?.[original.field.propKey];
          if (typeof source !== 'string' || !source) throw new Error('Selected element has no image source. No generation submitted.');
          const inspection = (ctx as any).__inspectedElement;
          if (!inspection || inspection.snapshotId !== input.selection.snapshotId || inspection.fieldId !== input.selection.fieldId || inspection.source !== source) throw new Error('Inspect this exact selected element before generating an edit. No generation submitted.');
          const prepared = await prepareElementImage(source, operation.region);
          const cropPath = `${ctx.projectId}/element-edits/${id}-input.png`;
          const savedInput = await workspace.writeFile(cropPath, prepared.crop, input.supabase, input.userId, 'image/png');
          if (!savedInput.success || !savedInput.storageUrl) throw new Error('Could not prepare the original element for editing.');
          const generator = createGenerateImageTool(scope, { source: savedInput.storageUrl, reference: source });
          const generated = await generator.execute!({ benignCharacterContent: false, editPrompt: `${operation.prompt}\nEdit ONLY the supplied FIRST crop in place: ${prepared.box.width} by ${prepared.box.height} pixels, at original-asset x=${prepared.box.left}, y=${prepared.box.top}. The SECOND image is the complete original element for identity/context ONLY, not the output canvas. Return only the edited crop, never copy the whole character or scene from the second image into it. Preserve the crop framing, contact points, pose and identity. ${prepared.hasAlpha ? "Transparent source pixels must remain alpha, never paint a solid backdrop." : "Keep the existing background."} Do not zoom, recenter or invent a different person.`, outputFormat: 'png', aspectRatio: formatAspectRatio(prepared.box.width, prepared.box.height), ...(prepared.hasAlpha ? { background: 'transparent' as const } : {}) }, executionOptions) as any;
          if (generated.terminal) return generated;
          if (!generated.success || !generated.image) return { success: false, error: generated.message || 'Element image generation failed.' };
          const bytes = await finishElementImage(prepared, generated.image);
          const saved = await workspace.writeFile(`${ctx.projectId}/element-edits/${id}.png`, bytes, input.supabase, input.userId, 'image/png');
          if (!saved.success || !saved.storageUrl) throw new Error('Generated element could not be saved.');
          // The provider output remains available if the source itself changed concurrently.
          const latest = await loadSelectedElement(input);
          if ((previous ? applyElementEdit(latest.design, previous) : latest.design).props?.[original.field.propKey] !== source) return { success: false, conflict: true, candidateUrl: saved.storageUrl, error: 'The selected image changed during generation. Candidate retained; no composition overwritten.' };
          op = { kind: 'replace', url: saved.storageUrl, source };
        } else op = operation;
        const latest = await loadSelectedElement(input);
        const receipt: import('./editor/element-edit').ElementEditReceipt = { version: 1, id, agentRunId: ctx.agentRunId, sourceSnapshotId: input.selection.snapshotId, fieldId: input.selection.fieldId, operation: op, ...(previous ? { operations: [...(previous.operations || [previous.operation]), op] } : {}) };
        const design = { ...applyElementEdit(latest.design, receipt), elementEdit: receipt };
        const path = `${ctx.projectId}/element-edits/${id}.json`;
        const saved = await workspace.writeFile(path, JSON.stringify(design), input.supabase, input.userId, 'application/json');
        if (!saved.success) throw new Error('Element edit could not be saved.');
        (ctx as any).__elementEditReceipt = receipt;
        (ctx as any).__lastDesignPayload = design;
        (ctx as any).__lastSavedDraftPath = path;
        ((ctx as any).__runCodeDrafts ??= []).push({ design, sourceDesignPath: path });
        return { success: true, design_path: path, field: original.field.label, operation: op.kind, message: 'Draft saved with shared edit history. Verify with preview_frame and publish_draft using this exact path. Other element properties are preserved.' };
      } catch (error) { return { success: false, error: String(error) }; }
    },
  });
}

function createPublishDraftTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Publish one durable editable Remotion composition draft into the project timeline.
This is the current promotion path for both Studio and non-Studio compositions. Pass the exact persisted design_path returned by composition autosave, the numbered composition workspace, or Studio Composition. The tool reloads that path from workspace, validates the design, and publishes a real editable design Snapshot without exporting MP4.
Call this explicitly after visual QA when the user should receive an editable composition. In Studio Run, publish the exact gated Composition once before waiting at Review or starting MP4 Delivery. Outside Studio Run, use it before claiming an editable Remotion result is delivered. Do not use legacy write_file({fromLastRunCode:true}) for durable or resumed runs.
Editable coverage is fail-soft: the harness keeps proven fields and omits unsafe or ambiguous fields without rejecting correct visual output. Never patch composition code merely to increase editable coverage or to clear an editable-only advisory; publish the reviewed composition as-is.
The same Agent Run and design_path resolve to the same Snapshot ID, so a retry or revision updates the same promoted draft instead of creating duplicates. This tool never runs automatically; omit it only when the user explicitly asks to keep the draft private/unpublished.`,
      inputSchema: z.object({
        design_path: z.string().min(1).describe('Exact persisted workspace design JSON path returned by composition autosave or Studio Composition.'),
        name: z.string().optional().describe('Short user-facing description for the editable draft.'),
      }),
      execute: async ({ design_path, name }) => {
        if (!ctx.supabase || !ctx.userId) {
          return { success: false, error: 'publish_draft requires an authenticated project workspace.' };
        }
        try {
          const file = await workspace.readFile(design_path, ctx.supabase, ctx.userId);
          if (!file) {
            return { success: false, error: `Editable composition was not found at ${design_path}.` };
          }
          let rawDesign: Record<string, unknown>;
          try {
            rawDesign = JSON.parse(file.content) as Record<string, unknown>;
          } catch {
            return { success: false, error: `Editable composition at ${design_path} is not valid JSON.` };
          }
          let design = rawDesign as unknown as DesignPayload;
          if (ctx.selectedElement && (!design.elementEdit || design.elementEdit.version !== 1 || design.elementEdit.sourceSnapshotId !== ctx.selectedElement.snapshotId || design.elementEdit.fieldId !== ctx.selectedElement.fieldId)) {
            return { success: false, error: 'A selected-element request can publish only the exact draft returned by edit_element for this selection.' };
          }
          if (design.elementEdit) {
            const latest = await loadSelectedElement({ supabase: ctx.supabase, userId: ctx.userId, projectId: ctx.projectId, selection: { snapshotId: design.elementEdit.sourceSnapshotId, fieldId: design.elementEdit.fieldId } });
            design = rebaseElementEdit(design, latest.design);
            const saved = await workspace.writeFile(design_path, JSON.stringify(design), ctx.supabase, ctx.userId, 'application/json');
            if (!saved.success) throw new Error('Could not save rebased element edit');
          }
          if (
            !design
            || typeof design.code !== 'string'
            || !design.code.trim()
            || !Number.isFinite(design.width)
            || !Number.isFinite(design.height)
          ) {
            return { success: false, error: `Editable composition at ${design_path} is missing code or dimensions.` };
          }
          if (rawDesign.__makaronScaffold === true) {
            return { success: false, error: 'Structural composition scaffolds cannot be published. Finish the numbered composition workspace first.' };
          }
          const harnessError = validateDesign(design);
          if (harnessError) {
            return { success: false, error: `Editable composition cannot be published: ${harnessError}` };
          }
          const { resolveCompositionAudioForRender } = await import('./composition-audio.server');
          const renderDesign = await resolveCompositionAudioForRender(design, {
            supabase: ctx.supabase, userId: ctx.userId, projectId: ctx.projectId,
          });

          const studioCheckpoint = await getStudioRunCheckpoint(ctx);
          if (studioCheckpoint.studioRunId) {
            const studio = await import('./studio-run');
            const store = new studio.WorkspaceStudioRunStore(ctx.supabase, ctx.userId);
            const activeRun = await store.loadRun(ctx.projectId, studioCheckpoint.studioRunId);
            if (!activeRun || activeRun.agentRunId !== ctx.agentRunId) {
              return { success: false, error: 'The active Studio workflow could not be verified for this Agent Run.' };
            }
            const compositionRef = activeRun.artifacts.composition;
            if (activeRun.stages.composition.status !== 'completed' || !compositionRef) {
              return {
                success: false,
                error: `Studio draft promotion requires a completed Composition artifact. Persist the gated composition first with studio_run({ operation: "put_artifact", stage: "composition", artifact: { ... , designPath: "${design_path}" } }), then call publish_draft again with this exact path.`,
              };
            }
            const compositionFile = await workspace.readFile(compositionRef.path, ctx.supabase, ctx.userId);
            if (!compositionFile) {
              return { success: false, error: `Studio Composition artifact was not found at ${compositionRef.path}.` };
            }
            const compositionArtifact = JSON.parse(compositionFile.content) as Record<string, unknown>;
            if (compositionArtifact.designPath !== design_path) {
              return {
                success: false,
                error: `publish_draft design_path must match the persisted Studio Composition. Expected ${String(compositionArtifact.designPath || '')}, received ${design_path}.`,
              };
            }
            const storyboardRef = activeRun.artifacts.storyboard;
            const assetsRef = activeRun.artifacts.assets;
            if (!storyboardRef || !assetsRef) {
              return { success: false, error: 'Studio draft promotion requires persisted Storyboard and Assets artifacts.' };
            }
            const [storyboardFile, assetsFile] = await Promise.all([
              workspace.readFile(storyboardRef.path, ctx.supabase, ctx.userId),
              workspace.readFile(assetsRef.path, ctx.supabase, ctx.userId),
            ]);
            if (!storyboardFile || !assetsFile) {
              return { success: false, error: 'Studio draft promotion could not read the persisted Storyboard or Assets artifact.' };
            }
            const storyboard = studio.validateStudioArtifact('storyboard', JSON.parse(storyboardFile.content));
            const assets = studio.validateStudioArtifact('assets', JSON.parse(assetsFile.content));
            const composition = studio.validateStudioArtifact('composition', compositionArtifact);
            studio.assertCompositionConsumesVisualAssets({
              storyboard: storyboard as any,
              manifest: assets as any,
              composition: composition as any,
              design: rawDesign,
              mediaUrls: ctx.snapshotImages,
            });
          }

          const snapshotId = stableDraftPromotionSnapshotId({
            projectId: ctx.projectId,
            agentRunId: ctx.agentRunId || ctx.execution?.runId,
            designPath: design_path,
          });
          if (design.elementEdit) {
            const { renderDesignFrame } = await import('./remotion-server');
            const bytes = await renderDesignFrame(renderDesign, 0, {
              signal: ctx.abortSignal, sandboxScope: `${ctx.userId}:${ctx.projectId}`,
            });
            const poster = await workspace.writeFile(`${ctx.projectId}/element-edits/${design.elementEdit.id}-poster.jpg`, bytes, ctx.supabase, ctx.userId, 'image/jpeg');
            if (!poster.success || !poster.storageUrl) throw new Error('Element edit poster could not be saved.');
            ((ctx as any).__runCodeDrafts ??= []).push({ previewUrl: poster.storageUrl });
          }
          const promotedDesign = {
            ...design,
            description: name || (typeof rawDesign.description === 'string' ? rawDesign.description : '') || 'Editable Remotion composition',
          };
          (ctx as any).__pendingDesign = promotedDesign;
          (ctx as any).__pendingDesignPublished = true;
          (ctx as any).__pendingDesignSnapshotId = snapshotId;
          (ctx as any).__pendingDesignSourcePath = design_path;
          (ctx as any).__lastDesignPayload = promotedDesign;
          (ctx as any).__lastSavedDraftPath = design_path;
          return {
            success: true,
            published: true,
            artifactType: 'design',
            snapshotId,
            designPath: design_path,
            message: `Published editable composition draft from ${design_path}.`,
          };
        } catch (error) {
          return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    });
}

function createMaterializeMediaTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Export an editable Remotion composition into a real MP4 video.
Use this when the user asks to save/export/materialize/turn a composition into MP4. It accepts a timeline media_index, snapshot_id, design_path, or the current unsaved composition from run_code.
Normally this submits a durable background export at source resolution. Set final_delivery=true for a single export or the last action of a request, and call it alone. For earlier exports or if other work remains, set it to false. On queued or rendering, continue any remaining independent work, otherwise acknowledge submission and finish immediately. Do not poll or claim delivery. A failed job can resume this task automatically. During automatic recovery, the tool waits for the repaired MP4 URL. Default publish=true. For Studio Run, preview and publish_draft the reviewed design_path first. Successful export completes Review and Delivery automatically. Never author those artifacts manually.
Only a completed result with a URL delivers this revision. If blocked by infrastructure or the repair limit, stop and explain the blocker. Otherwise inspect failures, repair the saved composition and existing media in this task, recheck it, publish the corrected draft if requested, then call materialize_media on the corrected revision even when the path is unchanged. Never repeat paid generation, drop requested content, or substitute an earlier export. After two failures of identical content change the source or report the blocker.`,
      inputSchema: z.object({
        media_index: z.number().optional().describe('1-based media index, e.g. 3 for <<<media_3>>>. Must point to an editable Remotion composition.'),
        snapshot_id: z.string().optional().describe('Snapshot ID of an editable Remotion composition.'),
        design_path: z.string().optional().describe('Workspace design JSON path, e.g. code/<snapshotId>.json.'),
        name: z.string().optional().describe('Short output slug/name.'),
        publish: z.boolean().optional().describe('Default true. Publish exported MP4 into the project timeline.'),
        final_delivery: z.boolean().optional().describe('True only when this submission finishes all requested work, including other exports. Ends tool use after a successful handoff.'),
      }),
      execute: async ({ media_index, snapshot_id, design_path, name, publish }) => {
        if (!ctx.supabase || !ctx.userId) {
          return { success: false, error: 'materialize_media requires an authenticated project workspace.' };
        }
        const studioCheckpoint = await getStudioRunCheckpoint(ctx);
        const latestDraftPath = (ctx as any).__lastSavedDraftPath as string | undefined;
        const shouldPreferLatestDraft = Boolean(studioCheckpoint.studioRunId)
          && Boolean(latestDraftPath)
          && media_index !== undefined
          && !snapshot_id
          && !design_path;
        const source = await resolveCompositionSource(ctx, {
          media_index: shouldPreferLatestDraft ? undefined : media_index,
          snapshot_id,
          design_path: shouldPreferLatestDraft ? latestDraftPath : design_path,
        });
        if (source.error) return { success: false, error: source.error };

        try {
          const shouldPublish = ctx.mediaRepair?.fingerprint ? Boolean(ctx.exportState?.repairSnapshotId) : publish !== false;
          const renderProfile = 'source';
          const publishSnapshotId = shouldPublish ? ctx.exportState?.repairSnapshotId ?? crypto.randomUUID() : undefined;
          const prepared = await prepareRemotionExportJob({
            userId: ctx.userId,
            projectId: ctx.projectId,
            snapshotId: source.snapshotId,
            designPath: source.designPath,
            design: source.design,
            outputType: 'video',
            renderProfile,
            publish: shouldPublish,
            publishSnapshotId,
            name: name || 'materialized-composition',
            studioRunId: studioCheckpoint.studioRunId,
          }, { pinDesign: true });
          return materializeAgentExport(ctx, { ...prepared, publishSnapshotId, name, studioRunId: studioCheckpoint.studioRunId });
        } catch {
          return { success: false, error: 'Could not load this composition for export. Verify the project design path and JSON before retrying. Reuse existing media.' };
        }
      },
    });
}

function createPreviewFrameTool(
  { ctx, runtime, durableVisionBridge }: AgentToolFactoryScope,
) {
  return tool({
      description: `Capture one visual frame or a 2-6 frame contact sheet.
Use media_index to target any timeline snapshot. Remotion compositions are rendered with Remotion; raw uploaded/generated videos are extracted with FFmpeg.
When design_path is provided it is authoritative; media_index is ignored. Do not combine them to identify the same composition.
For raw video snapshots: use timestamp for one moment, or timestamps/frames for a 2-6 frame contact sheet from the actual MP4/MOV/WebM.
For understanding complete video content, use analyze_video first. If it fails or lacks temporal evidence, use one representative raw-video contact sheet as the deterministic visual fallback.
Omit media_index to use the current (last edited) composition.
For Studio Run review, prefer one call with frames or timestamps for hook/body/end. It renders the frames concurrently and returns one labeled contact sheet plus the individual workspace paths.
Returns the rendered image so you can see it with your vision.`,
      inputSchema: z.object({
        media_index: z.number().optional().describe('1-based snapshot index (<<<media_1>>> = 1). Target a Remotion composition or raw video. Omit to use current composition.'),
        design_path: z.string().optional().describe('Workspace path of an autosaved or persisted Remotion composition. Use the exact path returned by run_code or shown in Recoverable Composition Draft.'),
        frame: z.number().optional().describe('0-based frame number.'),
        timestamp: z.number().optional().describe('Time in seconds (e.g. 2.5). Converted to frame using fps.'),
        frames: z.array(z.number()).min(2).max(6).optional().describe('For a composition or raw-video contact sheet: 2-6 frame numbers rendered/extracted in one call.'),
        timestamps: z.array(z.number()).min(2).max(6).optional().describe('For a composition or raw-video contact sheet: 2-6 timestamps in seconds. Prefer representative opening/action/impact/ending moments.'),
        question: z.string().optional().describe('What to focus on when viewing this frame.'),
      }),
      execute: async ({ media_index, design_path, frame, timestamp, frames, timestamps, question }) => {
        const analyzeDurablePreview = async (image: Buffer, _fallback: string) => {
          if (runtime.spec.supportsImageInput) {
            console.log(`[preview_frame] provider=${runtime.spec.provider} model=${runtime.spec.id} mode=in-model`);
            return undefined;
          }
          if (!durableVisionBridge) return undefined;
          try {
            const { analyzeImageContent } = await import('./gemini');
            return await analyzeImageContent(
              `data:image/jpeg;base64,${image.toString('base64')}`,
              question || 'Check visual integrity, subject cropping, text readability, composition, and whether the rendered frame is safe to publish.',
              ctx.userId,
            );
          } catch (error) {
            console.warn('[preview_frame] durable vision bridge failed:', error);
            return undefined;
          }
        };
        let design = !design_path && media_index !== undefined ? undefined : (ctx as any).__lastDesignPayload;
        let rawVideo: { url: string; duration?: number; fps?: number; sourceRange?: VideoSourceRange } | null = null;
        if (design_path) {
          try {
            const file = await workspace.readFile(design_path, ctx.supabase, ctx.userId);
            if (!file) return { error: `Composition not found: ${design_path}` };
            design = JSON.parse(file.content);
          } catch (err) {
            return { error: `Could not load composition ${design_path}: ${err instanceof Error ? err.message : String(err)}` };
          }
        }
        const targetMediaIndex = design_path
          ? undefined
          : (media_index ?? (!design ? ctx.currentSnapshotIndex + 1 : undefined));

        // Load composition payload from a specific snapshot if media_index provided.
        if (targetMediaIndex !== undefined && ctx.supabase && ctx.userId) {
          // A published composition can occupy a timeline slot before its poster exists.
          // Resolve the ordered row first and only require a media URL for the video path.
          if (!Number.isInteger(targetMediaIndex) || targetMediaIndex < 1) {
            return { error: `Invalid index ${targetMediaIndex}. Available: 1-${ctx.snapshotImages.length}` };
          }
          const idx = targetMediaIndex - 1;
          const snapshots = ctx.snapshotImages[idx] ? await readSnapshotIndex(ctx) : await refreshSnapshotUrls(ctx);
          const snap = snapshots[idx];
          try {
            if (snap?.design_path && snap.type !== 'video') {
              const storagePath = `${ctx.userId}/workspace/${snap.design_path}`;
              const { data: urlData } = ctx.supabase.storage.from('images').getPublicUrl(storagePath);
              if (urlData?.publicUrl) {
                const res = await fetch(`${urlData.publicUrl}?t=${Date.now()}`);
                if (res.ok) design = await res.json();
              }
            } else {
              const v = validateImageIndex(ctx.snapshotImages, targetMediaIndex);
              if (v.error) return { error: v.error };
              const meta = snap?.video_meta;
              const videoUrl = typeof meta?.videoUrl === 'string' ? meta.videoUrl : '';
              const fallbackUrl = isVideoUrl(ctx.snapshotImages[v.idx]) ? ctx.snapshotImages[v.idx] : (isVideoUrl(snap?.image_url) ? snap?.image_url || '' : '');
              const duration = Number(meta?.duration);
              const fps = Number(meta?.fps);
              const sourceRange = sourceRangeFromVideoMeta(meta);
              if (snap?.type === 'video' || videoUrl || fallbackUrl) {
                rawVideo = {
                  url: videoUrl || fallbackUrl,
                  duration: Number.isFinite(duration) ? duration : undefined,
                  fps: Number.isFinite(fps) ? fps : undefined,
                  sourceRange,
                };
              }
            }
          } catch (e) {
            console.warn(`[preview_frame] failed to load design for media_index=${targetMediaIndex}:`, e);
          }
        } else if (targetMediaIndex !== undefined) {
          const resolved = await resolveVideoUrlForMediaIndex(ctx, targetMediaIndex);
          if (resolved.videoUrl) {
            rawVideo = { url: resolved.videoUrl, duration: resolved.duration, fps: resolved.fps, sourceRange: resolved.sourceRange };
          }
        }

        if (targetMediaIndex !== undefined && !design && !rawVideo) {
          const resolved = await resolveVideoUrlForMediaIndex(ctx, targetMediaIndex);
          if (resolved.videoUrl) {
            rawVideo = { url: resolved.videoUrl, duration: resolved.duration, fps: resolved.fps, sourceRange: resolved.sourceRange };
          }
        }

        const batchRequested = Boolean(frames?.length || timestamps?.length);
        if (batchRequested && rawVideo) {
          if (!rawVideo.url) return { error: `No video URL found at <<<media_${targetMediaIndex}>>>.` };
          const videoFps = rawVideo.fps || 30;
          const maxTimestamp = rawVideo.duration && rawVideo.duration > 0
            ? Math.max(0, rawVideo.duration - (1 / videoFps))
            : undefined;
          const requestedTimestamps = frames?.length
            ? frames.map(value => Math.max(0, Math.round(value)) / videoFps)
            : (timestamps || []);
          const targetTimestamps = [...new Set(requestedTimestamps.map(value => {
            const clamped = Math.max(0, maxTimestamp !== undefined ? Math.min(value, maxTimestamp) : value);
            return Number(clamped.toFixed(3));
          }))];
          if (targetTimestamps.length < 2) {
            return { error: 'Contact sheet timestamps collapse to fewer than two unique in-range moments.' };
          }

          try {
            const { createContactSheet } = await import('./contact-sheet');
            const sourceStart = rawVideo.sourceRange?.start_sec || 0;
            const sourceTimestamps = targetTimestamps.map(value => sourceStart + value);
            const { extractVideoFrames } = await import('./video-frame');
            const rendered = await extractVideoFrames(rawVideo.url, sourceTimestamps, { signal: ctx.abortSignal });
            const firstMetadata = await sharp(rendered[0]).metadata();
            const sourceWidth = firstMetadata.width || 1280;
            const sourceHeight = firstMetadata.height || 720;
            const targetFrames = targetTimestamps.map(value => Math.max(0, Math.round(value * videoFps)));
            const stamp = Date.now();
            const framePaths = targetTimestamps.map(value =>
              `${ctx.projectId}/drafts/video-media${targetMediaIndex || 'current'}-t${value.toFixed(2).replace('.', '-')}-${stamp}.jpg`
            );
            const frameUrls: string[] = [];
            const userId = ctx.userId;
            if (ctx.supabase && userId) {
              const writes = await Promise.all(rendered.map((jpegBuffer, index) =>
                workspace.writeFile(framePaths[index]!, jpegBuffer, ctx.supabase!, userId, 'image/jpeg')
              ));
              writes.forEach((write, index) => {
                if (!write.storageUrl) return;
                const storageUrl = toPublicStorageUrl(write.storageUrl);
                frameUrls[index] = storageUrl;
                rememberWorkspaceMediaOutputs(ctx, [{
                  path: framePaths[index],
                  storageUrl,
                  contentType: 'image/jpeg',
                  description: `raw video frame at ${targetTimestamps[index]?.toFixed(2)}s`,
                  updatedAt: new Date().toISOString(),
                }]);
              });
            }

            const contactSheet = await createContactSheet(
              rendered.map((image, index) => ({
                image,
                label: `#${index + 1} ${targetTimestamps[index]?.toFixed(1)}s`,
              })),
              sourceWidth,
              sourceHeight,
            );
            const contactSheetPath = `${ctx.projectId}/drafts/video-media${targetMediaIndex || 'current'}-contact-${stamp}.jpg`;
            let workspaceUrl = '';
            if (ctx.supabase && userId) {
              const write = await workspace.writeFile(contactSheetPath, contactSheet, ctx.supabase, userId, 'image/jpeg');
              if (write.storageUrl) {
                workspaceUrl = toPublicStorageUrl(write.storageUrl);
                rememberWorkspaceMediaOutputs(ctx, [{
                  path: contactSheetPath,
                  storageUrl: workspaceUrl,
                  contentType: 'image/jpeg',
                  description: `raw video contact sheet at ${targetTimestamps.join(', ')}s`,
                  updatedAt: new Date().toISOString(),
                }]);
              }
            }

            console.log(`🖼️ [agent] preview_frame: raw video contact sheet ${targetTimestamps.join(',')}s (${(contactSheet.length / 1024).toFixed(0)} KB)`);
            const analysis = await analyzeDurablePreview(
              contactSheet,
              'The raw-video contact sheet rendered successfully. Use its attached pixels as temporal evidence.',
            );
            return {
              base64Data: contactSheet.toString('base64'),
              mimeType: 'image/jpeg',
              analysis,
              source: 'video-contact-sheet',
              frames: targetFrames,
              timestamps: targetTimestamps,
              sourceTimestamps,
              sourceRange: rawVideo.sourceRange,
              framePaths,
              frameUrls,
              totalFrames: rawVideo.duration && rawVideo.duration > 0
                ? Math.max(1, Math.round(rawVideo.duration * videoFps))
                : undefined,
              fps: videoFps,
              question,
              workspaceUrl,
              workspacePath: contactSheetPath,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`⚠️ [agent] preview_frame raw video contact sheet failed: ${msg}`);
            return { error: `Failed to extract raw-video contact sheet: ${msg}` };
          }
        }

        if (batchRequested && design) {
          const fps = design.animation?.fps || 30;
          const dur = design.animation?.durationInSeconds || 0;
          const totalFrames = dur > 0 ? Math.max(1, Math.round(fps * dur)) : 1;
          const requested = frames?.length
            ? frames
            : (timestamps || []).map(value => Math.round(value * fps));
          const targetFrames = [...new Set(requested.map(value => Math.max(0, Math.min(Math.round(value), totalFrames - 1))))];
          if (targetFrames.length < 2) return { error: 'Contact sheet frames collapse to fewer than two unique in-range frames.' };

          try {
            const contactSignal = AbortSignal.any([...(ctx.abortSignal ? [ctx.abortSignal] : []), AbortSignal.timeout(360_000)]);
            const { renderDesignFrames } = await import('./remotion-server');
            const { createContactSheet } = await import('./contact-sheet');
            // Each call starts a renderer/decoder process. Keep one active so
            // a contact sheet does not multiply large-source downloads and
            // decoder memory by its frame count inside the source-set Sandbox.
            const rendered = await renderDesignFrames(design, targetFrames, {
              signal: contactSignal, sandboxScope: `${ctx.userId}:${ctx.projectId}`,
              audio: ctx.supabase && ctx.userId ? { supabase: ctx.supabase, userId: ctx.userId, projectId: ctx.projectId } : undefined,
            });
            ctx.abortSignal?.throwIfAborted();
            const stamp = Date.now();
            const framePaths = targetFrames.map(targetFrame => `${ctx.projectId}/drafts/design-contact-frame${targetFrame}-${stamp}.jpg`);
            const frameUrls: string[] = [];
            const userId = ctx.userId;

            if (ctx.supabase && userId) {
              const writes = await Promise.all(rendered.map((jpegBuffer, index) =>
                workspace.writeFile(framePaths[index]!, jpegBuffer, ctx.supabase, userId, 'image/jpeg')
              ));
              if (writes.some(write => !write.success || !write.storageUrl)) {
                throw new Error('Preview rendered, but frame persistence failed. Preserve this composition; no media regeneration is needed.');
              }
              writes.forEach((write, index) => {
                if (!write.storageUrl) return;
                const storageUrl = toPublicStorageUrl(write.storageUrl);
                frameUrls[index] = storageUrl;
                rememberWorkspaceMediaOutputs(ctx, [{
                  path: framePaths[index],
                  storageUrl,
                  contentType: 'image/jpeg',
                  description: `composition frame ${targetFrames[index]}`,
                  updatedAt: new Date().toISOString(),
                }]);
              });
            }

            const contactSheet = await createContactSheet(
              rendered.map((image, index) => ({
                image,
                label: `#${index + 1}  frame ${targetFrames[index]}  ${(targetFrames[index] / fps).toFixed(1)}s`,
              })),
              design.width || 1080,
              design.height || 1920,
            );
            const contactSheetPath = `${ctx.projectId}/drafts/design-contact-sheet-${stamp}.jpg`;
            let workspaceUrl = '';
            if (ctx.supabase && userId) {
              const write = await workspace.writeFile(contactSheetPath, contactSheet, ctx.supabase, userId, 'image/jpeg');
              if (!write.success || !write.storageUrl) {
                throw new Error('Preview rendered, but contact sheet persistence failed. Preserve this composition; no media regeneration is needed.');
              }
              workspaceUrl = toPublicStorageUrl(write.storageUrl);
              rememberWorkspaceMediaOutputs(ctx, [{
                path: contactSheetPath,
                storageUrl: workspaceUrl,
                contentType: 'image/jpeg',
                description: `composition contact sheet for frames ${targetFrames.join(', ')}`,
                updatedAt: new Date().toISOString(),
              }]);
            }

            const drafts = (ctx as any).__runCodeDrafts || [];
            const previewBase64 = `data:image/jpeg;base64,${contactSheet.toString('base64')}`;
            if (drafts.length > 0) {
              drafts[drafts.length - 1].previewBase64 = previewBase64;
              if (workspaceUrl) drafts[drafts.length - 1].previewUrl = workspaceUrl;
            }

            console.log(`🖼️ [agent] preview_frame: contact sheet ${targetFrames.join(',')} (${(contactSheet.length / 1024).toFixed(0)} KB)`);
            const analysis = await analyzeDurablePreview(
              contactSheet,
              `The contact sheet rendered successfully for frames ${targetFrames.join(', ')}. Continue using the saved preview paths; do not repeat this preview solely because visual analysis was unavailable.`,
            );
            return {
              base64Data: contactSheet.toString('base64'),
              mimeType: 'image/jpeg',
              analysis,
              source: 'composition-contact-sheet',
              fontWarnings: remotionFontWarnings(design),
              frames: targetFrames,
              framePaths,
              frameUrls,
              totalFrames,
              fps,
              question,
              workspaceUrl,
              workspacePath: contactSheetPath,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`⚠️ [agent] preview_frame contact sheet failed: ${msg}`);
            const { remotionPreviewFailure } = await import('./remotion-preview-error');
            return remotionPreviewFailure(msg, 'Failed to capture contact sheet');
          }
        }

        if (rawVideo) {
          if (!rawVideo.url) return { error: `No video URL found at <<<media_${targetMediaIndex}>>>.` };
          const videoFps = rawVideo.fps || 30;
          const maxTimestamp = rawVideo.duration && rawVideo.duration > 0 ? Math.max(0, rawVideo.duration - (1 / videoFps)) : undefined;
          const targetTimestamp = timestamp !== undefined
            ? timestamp
            : frame !== undefined
              ? frame / videoFps
              : 0.5;
          const clampedTimestamp = Math.max(0, maxTimestamp !== undefined ? Math.min(targetTimestamp, maxTimestamp) : targetTimestamp);
          const sourceTimestamp = (rawVideo.sourceRange?.start_sec || 0) + clampedTimestamp;
          const targetFrame = Math.max(0, Math.round(clampedTimestamp * videoFps));
          const totalFrames = rawVideo.duration && rawVideo.duration > 0 ? Math.max(1, Math.round(rawVideo.duration * videoFps)) : undefined;

          try {
            const { extractVideoFrame } = await import('./video-frame');
            const jpegBuffer = await extractVideoFrame(rawVideo.url, { timestamp: sourceTimestamp, signal: ctx.abortSignal });
            ctx.abortSignal?.throwIfAborted();

            let wsUrl = '';
            const wsPath = `${ctx.projectId}/drafts/video-media${targetMediaIndex || 'current'}-t${clampedTimestamp.toFixed(2).replace('.', '-')}-${Date.now()}.jpg`;
            if (ctx.supabase && ctx.userId) {
              const ws = await workspace.writeFile(wsPath, jpegBuffer, ctx.supabase, ctx.userId, 'image/jpeg');
              if (!ws.success || !ws.storageUrl) throw new Error('Preview rendered, but screenshot persistence failed. Preserve the source video.');
              wsUrl = toPublicStorageUrl(ws.storageUrl);
              rememberWorkspaceMediaOutputs(ctx, [{
                path: wsPath,
                storageUrl: wsUrl,
                contentType: 'image/jpeg',
                description: rawVideo.sourceRange
                  ? `video range frame at ${clampedTimestamp.toFixed(2)}s (source ${sourceTimestamp.toFixed(2)}s)`
                  : `video frame at ${clampedTimestamp.toFixed(2)}s`,
                updatedAt: new Date().toISOString(),
              }]);
            }

            console.log(`🖼️ [agent] preview_frame: raw video t=${clampedTimestamp.toFixed(2)}s, ${(jpegBuffer.length / 1024).toFixed(0)} KB (ffmpeg)`);
            const analysis = await analyzeDurablePreview(
              jpegBuffer,
              `The video frame rendered successfully at ${clampedTimestamp.toFixed(2)}s. Continue using the saved preview path; do not repeat this preview solely because visual analysis was unavailable.`,
            );
            return {
              base64Data: jpegBuffer.toString('base64'),
              mimeType: 'image/jpeg',
              analysis,
              source: 'video',
              timestamp: clampedTimestamp,
              sourceTimestamp,
              sourceRange: rawVideo.sourceRange,
              frame: targetFrame,
              totalFrames,
              fps: videoFps,
              question,
              workspaceUrl: wsUrl,
              workspacePath: wsPath,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`⚠️ [agent] preview_frame video extraction failed: ${msg}`);
            return { error: `Failed to extract video frame at ${clampedTimestamp.toFixed(2)}s: ${msg}` };
          }
        }

        if (!design) return { error: 'No composition or raw video found. Use run_code first, or specify media_index of a Remotion composition/raw video snapshot.' };

        const fps = design.animation?.fps || 30;
        const dur = design.animation?.durationInSeconds || 0;
        const totalFrames = dur > 0 ? Math.max(1, Math.round(fps * dur)) : 1;

        let targetFrame = 0;
        if (frame !== undefined) {
          targetFrame = Math.max(0, Math.min(frame, totalFrames - 1));
        } else if (timestamp !== undefined) {
          targetFrame = Math.max(0, Math.min(Math.round(timestamp * fps), totalFrames - 1));
        }

        try {
          // Server-side Sandbox rendering
          const { renderDesignFrame } = await import('./remotion-server');
          const jpegBuffer = await renderDesignFrame(design, targetFrame, {
            signal: ctx.abortSignal, sandboxScope: `${ctx.userId}:${ctx.projectId}`,
            audio: ctx.supabase && ctx.userId ? { supabase: ctx.supabase, userId: ctx.userId, projectId: ctx.projectId } : undefined,
          });
          ctx.abortSignal?.throwIfAborted();

          const drafts = (ctx as any).__runCodeDrafts || [];
          const b64 = `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
          if (drafts.length > 0) {
            drafts[drafts.length - 1].previewBase64 = b64;
          }

          let wsUrl = '';
          const snapN = ctx.snapshotImages.length;
          const wsPath = `${ctx.projectId}/drafts/design-snap${snapN}-frame${targetFrame}-${Date.now()}.jpg`;
          if (ctx.supabase && ctx.userId) {
            const ws = await workspace.writeFile(wsPath, jpegBuffer, ctx.supabase, ctx.userId, 'image/jpeg');
            if (!ws.success || !ws.storageUrl) throw new Error('Preview rendered, but screenshot persistence failed. Preserve this composition.');
            wsUrl = toPublicStorageUrl(ws.storageUrl);
            if (drafts.length > 0) drafts[drafts.length - 1].previewUrl = wsUrl;
            rememberWorkspaceMediaOutputs(ctx, [{
              path: wsPath,
              storageUrl: wsUrl,
              contentType: 'image/jpeg',
              description: `composition frame ${targetFrame}`,
              updatedAt: new Date().toISOString(),
            }]);
          }

          console.log(`🖼️ [agent] preview_frame: frame ${targetFrame}/${totalFrames} (${(targetFrame / fps).toFixed(1)}s), ${(jpegBuffer.length / 1024).toFixed(0)} KB (sandbox)`);
          const analysis = await analyzeDurablePreview(
            jpegBuffer,
            `Frame ${targetFrame} rendered successfully. Continue using the saved preview path; do not repeat this preview solely because visual analysis was unavailable.`,
          );
          return {
            base64Data: jpegBuffer.toString('base64'),
            mimeType: 'image/jpeg',
            analysis,
            source: 'composition',
            frame: targetFrame,
            fontWarnings: remotionFontWarnings(design),
            totalFrames,
            fps,
            question,
            workspaceUrl: wsUrl,
            workspacePath: wsPath,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`⚠️ [agent] preview_frame failed: ${msg}`);
          const { remotionPreviewFailure } = await import('./remotion-preview-error');
          return remotionPreviewFailure(msg, `Failed to capture frame ${targetFrame}`);
        }
      },

      toModelOutput({ output }: { output: any }) {
        if (output.error) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: output.error }] };
        }
        const fontNote = Array.isArray(output.fontWarnings) && output.fontWarnings.length > 0
          ? `\nFont check (explains missing CJK text in these frames; fix the composition, do not retry the preview):\n${output.fontWarnings.map((warning: string) => `- ${warning}`).join('\n')}`
          : '';
        if (Array.isArray(output.frames)) {
          const loc = output.workspacePath ? ` Saved: ${output.workspacePath}` : '';
          if (output.analysis) {
            return {
              type: 'content' as const,
              value: [{
                type: 'text' as const,
                text: `Visual QA for contact sheet frames ${output.frames.join(', ')} of ${output.totalFrames}:${loc}\n${output.analysis}\nUse this as visual evidence. If clean, publish without adding another preview call.${fontNote}`,
              }],
            };
          }
          return {
            type: 'content' as const,
            value: [
              modelFileContent(output.base64Data, output.mimeType),
              { type: 'text' as const, text: `Contact sheet frames ${output.frames.join(', ')} of ${output.totalFrames}.${loc} Individual frame paths: ${(output.framePaths || []).join(', ')}.${output.question ? ` Focus: ${output.question}.` : ''} Compare all frames together for scene distinctness, subject specificity, meaningful motion, readability, and slideshow risk. If clean, publish without adding another preview call.${fontNote}` },
            ],
          };
        }
        const time = (output.frame / output.fps).toFixed(1);
        const loc = output.workspacePath ? ` Saved: ${output.workspacePath}` : '';
        const nextStep = ' Render succeeded. Treat this as a successful preview_frame result; if the attached frame is usable and there is no explicit error above, do not rewrite the composition just because the tool did not provide a natural-language visual critique. Continue with write_file when the user asked to publish.';
        if (output.analysis) {
          return {
            type: 'content' as const,
            value: [{
              type: 'text' as const,
              text: `Visual QA for frame ${output.frame}/${output.totalFrames} (${time}s).${loc}\n${output.analysis}\nUse this as visual evidence.${nextStep}${fontNote}`,
            }],
          };
        }
        return {
          type: 'content' as const,
          value: [
            modelFileContent(output.base64Data, output.mimeType),
            { type: 'text' as const, text: `Frame ${output.frame}/${output.totalFrames} (${time}s).${loc}${output.question ? ` Focus: ${output.question}.` : ''}${nextStep}${fontNote}` },
          ],
        };
      },
    });
}

function createRotateCameraTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Rotate the virtual camera around the subject to show a different perspective/angle.
Use this when the user wants to see the image from a different viewpoint — e.g. "show from the side", "bird's eye view", "rotate left", "show the back", "zoom in".
This uses fal's Qwen Image Edit 2511 Multiple-Angles LoRA to regenerate the image from the requested camera angle.

Parameters:
- azimuth: horizontal rotation (0=front, 45=front-right, 90=right, 135=back-right, 180=back, 225=back-left, 270=left, 315=front-left)
- elevation: vertical angle (-30=low angle, 0=eye level, 30=elevated, 60=high angle)
- distance: zoom (0.6=close-up, 1.0=medium, 1.4=wide shot)`,
      inputSchema: z.object({
        azimuth: z.number().min(0).max(360).describe('Horizontal rotation degrees (0=front, 90=right, 180=back, 270=left)'),
        elevation: z.number().min(-30).max(60).describe('Vertical angle degrees (-30=low, 0=eye level, 30=elevated, 60=high)'),
        distance: z.number().min(0.6).max(1.4).describe('Zoom distance (0.6=close-up, 1.0=medium, 1.4=wide)'),
      }),
      execute: async ({ azimuth, elevation, distance }) => {
        if (ctx.userId && await isBillingEnabled()) {
          const price = await getToolPrice(FAL_ROTATE_CAMERA_TOOL);
          if (!price) return { success: false, message: 'Camera rotation pricing is not configured.' };
          const check = await requireCredits(ctx.userId, price.credits);
          if (!check.ok) return { success: false, message: 'Insufficient credits for camera rotation.' };
        }
        const started = Date.now();
        const skillResult = await rotateCamera(
          { azimuth, elevation, distance },
          { currentImage: ctx.currentImage },
        );
        if (skillResult.image) {
          ctx.currentImage = skillResult.image;
          ctx.generatedImages.push(skillResult.image);
          ctx.lastImageBackground = undefined;
          // Await the debit so a completed paid generation has a durable usage record.
          if (ctx.userId) await deductCredits(ctx.userId, null, FAL_ROTATE_CAMERA_TOOL, undefined, Date.now() - started);
        }
        return { success: skillResult.success as true, message: skillResult.message };
      },
    });
}

function createListFilesTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `List files in your workspace. Discover available skills and reference images.
By default, this lists current-project files plus user-level/built-in files. Use pattern to filter: "skills/*" for all skills, "skills/enhance/*" for a specific skill, or "<projectId>/media/*" for project media.`,
      inputSchema: z.object({
        pattern: z.string().optional().describe('Glob-like filter: "skills/*", "skills/*/assets/*"'),
      }),
      execute: async ({ pattern }) => {
        const files = await workspace.listFiles(pattern, ctx.supabase, ctx.userId);
        const scopedFiles = filterWorkspaceFilesForAgentScope(files, ctx.projectId, pattern);

        const result = scopedFiles.map(f => ({
          path: f.path,
          type: f.contentType,
          size: f.size,
          local: f.localAvailable || false,
          localPath: f.localPath,
          providerUrl: f.storageUrl,
          builtIn: f.isBuiltIn || false,
        }));

        return { files: result, count: result.length };
      },
    });
}

function createReadFileTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Read a file from your workspace. For .md files, returns text content. For images, returns the image so you can view it.
Use this to read skill instructions (SKILL.md), reference images, or your memory. For videos/audio, returns metadata and a local workspace path; do not read media bytes unless you are explicitly inspecting content.`,
      inputSchema: z.object({
        path: z.string().describe('File path from list_files, e.g. "skills/enhance/SKILL.md" or "skills/makaron-mascot/assets/character-sheet.jpg"'),
      }),
      execute: async ({ path: filePath }) => {
        const handle = await workspace.resolveWorkspaceFile(filePath, ctx.supabase, ctx.userId, { hydrate: true });
        if (handle && (handle.contentType.startsWith('video/') || handle.contentType.startsWith('audio/'))) {
          return {
            path: handle.path,
            type: handle.contentType,
            size: handle.size,
            storageUrl: handle.storageUrl,
            localPath: handle.localPath,
            local: handle.localAvailable,
            hydrated: handle.hydrated || false,
          };
        }

        const result = await workspace.readFile(filePath, ctx.supabase, ctx.userId);
        if (!result) return { error: `File not found: ${filePath}` };
        const readSkillName = skillNameFromSkillPath(filePath);
        if (readSkillName && !(ctx.readSkillNames ??= []).includes(readSkillName)) ctx.readSkillNames.push(readSkillName);

        const bundlePaths = evolvingSkillBundlePaths(filePath);
        let componentContents: Record<string, string> | undefined;
        if (bundlePaths) {
          const paths = [...bundlePaths.ownedPaths, ...bundlePaths.dependencyPaths];
          const resolved = await Promise.all(paths.map(async path => {
            if (path === filePath) return [path, result.content] as const;
            const component = await workspace.readFile(path, ctx.supabase, ctx.userId);
            return component ? [path, component.content] as const : null;
          }));
          if (resolved.every((component): component is readonly [string, string] => component !== null)) {
            componentContents = Object.fromEntries(resolved);
          }
        }

        await recordEvolvingSkillUsage({
          runId: ctx.agentRunId || ctx.execution?.runId,
          projectId: ctx.projectId,
          userId: ctx.userId,
          sourcePath: filePath,
          content: result.content,
          componentContents,
          activationSource: 'read_file',
        });

        if (result.contentType.startsWith('image/')) {
          // Return image for vision — same pattern as analyze_image
          const raw = result.content.replace(/^data:image\/\w+;base64,/, '');
          return { base64Data: raw, mimeType: result.contentType, path: filePath };
        }

        return { content: ctx.corePromptMode === 'legacy' ? result.content : bundleAgentPrompt(filePath, result.content), type: result.contentType, path: filePath };
      },

      toModelOutput({ output }: { output: any }) {
        if (output.error) {
          return { type: 'content' as const, value: [{ type: 'text' as const, text: output.error }] };
        }
        if (output.base64Data) {
          return {
            type: 'content' as const,
            value: [
              modelFileContent(output.base64Data, output.mimeType),
              { type: 'text' as const, text: `Workspace image: ${output.path}` },
            ],
          };
        }
        if (output.localPath && (String(output.type || '').startsWith('video/') || String(output.type || '').startsWith('audio/'))) {
          const status = output.local ? 'available locally' : 'not available locally';
          return {
            type: 'content' as const,
            value: [{ type: 'text' as const, text: `Workspace media: ${output.path}\nType: ${output.type}\nSize: ${output.size ?? 'unknown'} bytes\nLocal path: ${output.localPath || '(none)'}\nStatus: ${status}` }],
          };
        }
        return {
          type: 'content' as const,
          value: [{ type: 'text' as const, text: `[${output.path}]\n\n${output.content}` }],
        };
      },
    });
}

function createWriteCodeFileTool(
  { ctx, compositionSourcesWrittenInRun }: AgentToolFactoryScope,
) {
  return tool({
      description: `Create or replace a first-class code file in the project workspace.

Use this for substantial programmable video or media work: write the Remotion/Node source here, then call run_code with code_path. The source remains reusable, patchable, and recoverable across long Agent Runs instead of being trapped inside one execution call. Composition files may be natural JS/TS/JSX/TSX modules with imports/exports and a top-level Composition, or the legacy executable body that returns { type: 'render', code, width, height, ... }. Studio Run may continue using numbered composition parts for very long compositions; short patches and small utility scripts may still use inline run_code.`,
      inputSchema: z.object({
        description: z.string().optional().describe('User-facing one-sentence summary of the specific code artifact being written. Put this before content so progress is visible while source streams.'),
        path: z.string().optional().describe('Workspace path, e.g. "project-id/code/island-packaging.js". If omitted, a path is generated from name and runtime.'),
        name: z.string().optional().describe('Short slug used when path is omitted, e.g. "island-packaging".'),
        runtime: z.enum(['composition', 'node']).optional().describe('composition = Remotion/editable composition executable body. node = Node/FFmpeg script. Default composition.'),
        content: z.string().min(1).describe('Complete JS/TS/JSX/TSX source. Composition files may be natural Remotion modules or legacy executable bodies. Do not trim approved content to meet an aggregate source-size target.'),
      }),
      execute: async ({ description, path: filePath, name, runtime, content }) => {
        if (!ctx.supabase || !ctx.userId) {
          return { success: false, message: 'Workspace not available (no Supabase connection).' };
        }
        const kind = runtime || 'composition';
        const slug = (name || description || 'composition-code')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || 'composition-code';
        const savePath = filePath || (kind === 'node'
          ? `${ctx.projectId}/media-code/${slug}.js`
          : `${ctx.projectId}/code/${slug}.js`);
        const source = kind === 'composition' && isDirectRemotionCompositionSource(content)
          ? bindCompositionAudioMarkers(content, ctx.audioAttachments)
          : content;
        const result = await workspace.writeFile(savePath, source, ctx.supabase, ctx.userId, 'text/javascript');
        if (!result.success) {
          return { success: false, message: `Write failed: ${result.error}` };
        }
        // Legacy scripts return the composition source only when run_code executes them.
        if (kind === 'composition' && /<<<audio_/i.test(source)) compositionSourcesWrittenInRun.set(savePath, source);
        else compositionSourcesWrittenInRun.delete(savePath);
        (ctx as any).__lastCodeFilePath = savePath;
        (ctx as any).__lastCodeFileRuntime = kind;
        return {
          success: true,
          message: `Code file saved: ${savePath}. Execute it with run_code({ code_path: "${savePath}", runtime: "${kind}" }).`,
          path: savePath,
          runtime: kind,
          codeChars: content.length,
          storageUrl: toPublicStorageUrl(result.storageUrl || ''),
        };
      },
      toModelOutput({ output }: { output: any }) {
        return {
          type: 'content' as const,
          value: [{
            type: 'text' as const,
            text: output.success
              ? `${output.message}\nCode chars: ${output.codeChars}`
              : output.message || 'Code file write failed.',
          }],
        };
      },
    });
}

function createWriteFileTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Write a file to your workspace. Use this to save memory, create skills, or organize your workspace.
For durable Composition work, write numbered source parts under \`<project-id>/drafts/composition-parts/\` one cohesive component per model step and wait for each result. Filenames MUST use a numeric prefix of at least two digits plus a slug, for example \`00-foundation.js\`, \`10-scenes-a.js\`, \`90-root.js\`, or \`120-chapter.js\`. Include compositionMetadata on the first part (and again only when metadata changes) so dimensions, props, and animation remain durable without a final assembly call. New compositions infer Editable metadata automatically; omit compositionMetadata.editables unless preserving an old composition's explicit metadata. Each part has a hard transport limit of 12000 source characters; focused parts around 3000-8000 characters are preferred, but visual detail must decide the size. There is no aggregate source-size or part-count limit. Parts share one scope: do not use import/export. Rewriting the same numbered path is retry-safe. Never shorten approved narration, subtitles, scenes, animation, or visual detail to reduce source size. If one unusually large part exceeds 12000, split that component across new numbered files; renaming unchanged oversized source will still fail. The workspace automatically assembles, validates, and autosaves the complete draft after every successful part write. compositionWorkspace.status="ready" means the current files compile mechanically; it is not permission to omit planned scenes or polish. Finish every planned part, repair blocking diagnostics, then preview the returned designPath. Non-blocking editable advisories do not invalidate a ready draft and must never trigger a scene rewrite, a new compatibility shim, or a manual \`data-editable\` patch. In particular, never attach one static editable id to a reusable image/video helper. Do not call run_code merely to assemble files.
Legacy compatibility only: fromLastRunCode=true can save an in-memory run_code output within the same attempt. Do not use it to publish durable or resumed Composition drafts; use publish_draft with the exact persisted design_path.
Composition source writes and numbered parts autosave a private draft. publish_draft is the explicit timeline promotion action.
Node media runtime: \`type: "files"\` outputs are already saved workspace files. If they are user-facing MP4 deliverables from split/trim/export/transcode, publish them with fromWorkspaceOutputs before final reply. \`type: "video"\` is a single final MP4 and can be published with write_file. Do not use node/FFmpeg as a fallback for ordinary editable timeline splicing of existing videos; patch or publish the Remotion composition instead.
Set fromWorkspaceOutputs=true to publish recent workspace image/video outputs to the timeline. Use this immediately after direct FFmpeg deliverables, or later when the user says "publish the videos/images you just exported"; do not re-run FFmpeg.
Path is auto-generated from the current project and output type. Just provide a short name.`,
      inputSchema: z.object({
        path: z.string().optional().describe('File path. Auto-generated when fromLastRunCode=true (just pass name for the slug).'),
        name: z.string().optional().describe('Short descriptive name for the saved code (e.g. "sunset-poster"). Used with fromLastRunCode.'),
        content: z.string().optional().describe('File content. Not needed if fromLastRunCode=true.'),
        fromLastRunCode: z.boolean().optional().describe('Legacy same-attempt compatibility only. For durable Composition promotion use publish_draft({design_path}).'),
        fromWorkspaceOutputs: z.boolean().optional().describe('Publish recent workspace image/video outputs to the timeline instead of writing text/code. Use immediately for user-facing FFmpeg split/trim/export MP4 outputs, and for previously exported outputs across turns. Prefer exact workspace paths returned by run_code/list_files; never guess a workspace URL from a file name.'),
        sourceRanges: z.array(z.object({
          source_url: z.string().url(),
          type: z.enum(['image', 'video']).optional(),
          media_type: z.enum(['image', 'video']).optional(),
          mediaType: z.enum(['image', 'video']).optional(),
          start: z.number().nonnegative().optional(),
          end: z.number().positive().optional(),
          description: z.string().min(1).optional(),
        })).max(20).optional().describe('Publish external image or video media to the current Media List. HEIC images are converted to durable JPEG URLs; compatible images and video ranges retain source URLs. Preserve Scene type="image" or type="video" when available. Images need source_url + type + description; videos also require start + end. Older callers may omit type, in which case the server detects it once from MIME/file bytes. Put known media analysis into description so later Agent turns can use it without repeating Analyze.'),
        workspacePaths: z.array(z.string()).optional().describe('Specific workspace file paths to publish. If omitted with fromWorkspaceOutputs=true, publishes the most recent project media outputs.'),
        mediaType: z.enum(['image', 'video', 'all']).optional().describe('Filter workspace outputs when publishing. Default all.'),
        limit: z.number().int().min(1).max(20).optional().describe('Maximum recent workspace outputs to publish when workspacePaths is omitted. Use 3 for three exported clips, etc.'),
        publish: z.boolean().optional().describe('Whether to publish to timeline. Default true. Set false to save workspace output without creating a Snapshot.'),
        compositionMetadata: z.object({
          width: z.number().int().positive().optional(),
          height: z.number().int().positive().optional(),
          props: z.record(z.string(), z.unknown()).optional(),
          fontSubstitutions: z.record(z.string(), z.string()).optional().describe('Explicit persisted legacy-font migration only.'),
          editables: z.array(z.object({
            id: z.string().min(1),
            type: z.enum(['text', 'image', 'video']),
            label: z.string(),
            propKey: z.string().min(1),
            trimBeforePropKey: z.string().min(1).optional(),
            trimAfterPropKey: z.string().min(1).optional(),
          }).passthrough()).optional().describe('Legacy composition migration only. Omit for all new work; the runtime infers ownership from natural props and JSX.'),
          animation: z.object({
            fps: z.number().positive(),
            durationInSeconds: z.number().positive(),
            format: z.string().optional(),
          }).optional(),
          description: z.string().optional(),
        }).optional().describe('Durable metadata for numbered composition parts. Include on the first part and only repeat when it changes; source files are auto-assembled without a final run_code call.'),
      }),
      execute: async ({ path: filePath, name, content, fromLastRunCode, fromWorkspaceOutputs, sourceRanges, workspacePaths, mediaType, limit, publish: shouldPublish, compositionMetadata }) => {
        if (!ctx.supabase || !ctx.userId) {
          return { success: false, message: 'Workspace not available (no Supabase connection).' };
        }
        if (sourceRanges?.length) {
          if (fromWorkspaceOutputs || fromLastRunCode || filePath || content) {
            return { success: false, message: 'sourceRanges publishes external Media List entries directly. Do not combine it with file or workspace output modes.' };
          }
          if (shouldPublish === false) {
            return { success: false, message: 'sourceRanges is a Media List publish operation. Omit publish:false.' };
          }
          try {
            const { publishExternalVideoRanges } = await import('./external-video-range');
            const published = await publishExternalVideoRanges({
              supabase: ctx.supabase,
              projectId: ctx.projectId,
              userId: ctx.userId,
              ranges: sourceRanges,
            });
            await refreshSnapshotUrls(ctx);
            if (published.length) ctx.currentSnapshotIndex = published[published.length - 1].mediaIndex - 1;
            return {
              success: true,
              message: `Published ${published.length} external media item${published.length === 1 ? '' : 's'} to the current Media List:\n${published.map((item, index) => item.sourceRange
                ? `${index + 1}. ${item.ref} [video] source_url=${item.sourceRange.source_url} start=${item.sourceRange.start_sec} end=${item.sourceRange.end_sec}\n   Media description: ${item.description}`
                : `${index + 1}. ${item.ref} [image] source_url=${item.url}\n   Media description: ${item.description}`
              ).join('\n')}\nThese refs are available immediately to later tools in this same Agent session. Video refs are bounded to their source ranges; image refs use browser-compatible URLs (HEIC images are converted to JPEG). Their Media List descriptions are existing media understanding; consume covered content directly and call Analyze only for missing or uncovered details.`,
              published,
            };
          } catch (error) {
            return { success: false, message: error instanceof Error ? error.message : String(error), published: [] };
          }
        }
        // workspacePaths only means something for publishing existing media. Route it there instead of
        // failing with a generic "provide a path" error that pushes the model toward path+content.
        const publishWorkspacePaths = !fromWorkspaceOutputs && !fromLastRunCode && !filePath && !content && Boolean(workspacePaths?.length);
        if (fromWorkspaceOutputs || publishWorkspacePaths) {
          if (shouldPublish === false) {
            return { success: false, message: 'fromWorkspaceOutputs is for publishing existing workspace media to the timeline. Omit publish:false.' };
          }
          return publishWorkspaceMediaOutputs(ctx, {
            workspacePaths,
            mediaType: mediaType || 'all',
            limit,
            name,
          });
        }
        let fileContent = content || '';
        let savePath = filePath || '';
        if (fromLastRunCode) {
          const lastCode = (ctx as any).__lastRunCode;
          if (!lastCode) {
            return { success: false, message: 'No run_code output to save. Call run_code first.' };
          }
          fileContent = lastCode;
          const draftsForPath = (ctx as any).__runCodeDrafts || [];
          const lastDraftForPath = draftsForPath[draftsForPath.length - 1];
          if (savePath && /\.(mp4|mov|webm|m4v|jpg|jpeg|png|webp|gif|mp3|wav|m4a|aac)$/i.test(savePath)) {
            return {
              success: false,
              message: 'write_file({ fromLastRunCode: true }) saves the run_code source/publishable draft, not individual binary outputs from type:"files". Use the workspace paths returned by run_code, or return a single type:"video" final MP4 and publish that.',
            };
          }
          // Auto-generate path. Node/FFmpeg runs save the executable JS; composition runs save JSON payload.
          if (!savePath) {
            const snapshotIdx = ctx.snapshotImages.length;
            const slug = (name || 'composition').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
            const isVideoCode = lastDraftForPath?.type === 'video';
            savePath = isVideoCode
              ? `${ctx.projectId}/media-code/snapshot-${snapshotIdx}-${slug}.js`
              : `code/snapshot-${snapshotIdx}-${slug}.json`;
          }
        }
        if (!savePath) {
          return { success: false, message: 'Provide a path or use fromLastRunCode=true.' };
        }
        if (!fromLastRunCode && BINARY_MEDIA_PATH_PATTERN.test(savePath)) {
          return {
            success: false,
            message: `write_file content is text and cannot create or replace binary media (${savePath}). Media files are saved by run_code outputs. To publish an existing workspace image/video, call write_file({ fromWorkspaceOutputs: true, workspacePaths: ["${savePath}"] }).`,
          };
        }
        if (!fileContent) {
          return { success: false, message: 'No content to write. Provide content or set fromLastRunCode=true.' };
        }
        const partPrefix = compositionPartsPrefix(ctx.projectId);
        const isCompositionPart = savePath.startsWith(partPrefix);
        if (isCompositionPart) {
          const filename = savePath.slice(partPrefix.length);
          if (!COMPOSITION_PART_FILENAME_PATTERN.test(filename)) {
            return {
              success: false,
              message: `Composition part filename must use a numeric prefix of at least two digits plus a lowercase slug, such as 00-name.js or 120-scene.js: ${filename}`,
            };
          }
          const sourceChars = fileContent.trim().length;
          if (sourceChars > COMPOSITION_PART_MAX_CHARS) {
            return {
              success: false,
              message: `Composition part is ${sourceChars} characters; hard limit is ${COMPOSITION_PART_MAX_CHARS}. Split the content across new numbered files instead of renaming the same oversized source.`,
            };
          }
        }
        if (/\.json$/i.test(savePath) && /(^|\n)\s*(const|let|function)\s|type\s*:\s*['"`](render|composition|design)['"`]/.test(fileContent)) {
          return {
            success: false,
            message: 'Refusing to save raw Remotion source as JSON. Save source as a numbered composition part or publish the validated autosaved draft with publish_draft({ design_path }).',
          };
        }
        const result = await workspace.writeFile(savePath, fileContent, ctx.supabase, ctx.userId);
        if (!result.success) {
          return { success: false, message: `Write failed: ${result.error}` };
        }
        if (fromLastRunCode) {
          (ctx as any).__lastSavedDraftPath = savePath;
        }
        let compositionWorkspace: Record<string, unknown> | undefined;
        if (isCompositionPart) {
          const paths = new Set<string>((ctx as any).__compositionPartPaths || []);
          paths.add(savePath);
          (ctx as any).__compositionPartPaths = [...paths].sort();
          try {
            let workspaceId = (ctx as any).__compositionWorkspaceId as string | undefined;
            if (!workspaceId) {
              const checkpoint = await getStudioRunCheckpoint(ctx);
              workspaceId = checkpoint.studioRunId || ctx.execution?.runId || `agent:${crypto.randomUUID()}`;
              (ctx as any).__compositionWorkspaceId = workspaceId;
            }
            const compiled = await compileSavedCompositionPart({
              projectId: ctx.projectId,
              userId: ctx.userId,
              supabase: ctx.supabase,
              workspaceId,
              partPath: savePath,
              snapshotImages: ctx.snapshotImages,
              audioAttachments: ctx.audioAttachments,
              metadata: compositionMetadata,
            });
            (ctx as any).__compositionPartPaths = compiled.partPaths;
            compositionWorkspace = {
              status: compiled.status,
              partCount: compiled.partPaths.length,
              totalChars: compiled.totalChars,
              message: compiled.message,
              ...(compiled.status === 'ready' ? { designPath: compiled.designPath } : {}),
              ...(compiled.status === 'invalid' ? { diagnostics: compiled.diagnostics } : {}),
            };
            if (compiled.status === 'ready') {
              (ctx as any).__pendingDesign = compiled.design;
              (ctx as any).__pendingDesignPublished = false;
              (ctx as any).__lastDesignPayload = compiled.design;
              (ctx as any).__lastRunCode = JSON.stringify(compiled.design, null, 2);
              (ctx as any).__lastSavedDraftPath = compiled.designPath;
              const drafts = ((ctx as any).__runCodeDrafts ||= []);
              const nextDraft = { type: 'design', payload: compiled.design, codePath: compiled.designPath };
              if (drafts.length && drafts[drafts.length - 1]?.codePath === compiled.designPath) {
                drafts[drafts.length - 1] = nextDraft;
              } else {
                drafts.push(nextDraft);
              }
            }
          } catch (error) {
            compositionWorkspace = {
              status: 'invalid',
              partCount: ((ctx as any).__compositionPartPaths || []).length,
              totalChars: 0,
              message: 'Source saved, but the automatic composition workspace could not finish compiling.',
              diagnostics: [error instanceof Error ? error.message : String(error)],
            };
          }
        }

        let publishedArtifact = false;
        let publishedArtifactType: 'design' | 'image' | 'video' | undefined;

        // Publish: when fromLastRunCode and publish !== false, promote the last draft to a real Snapshot
        if (fromLastRunCode && shouldPublish !== false) {

          const drafts = (ctx as any).__runCodeDrafts || [];
          const lastDraft = drafts[drafts.length - 1];

          if (lastDraft?.type === 'design') {
            // Design draft → publish via pendingDesign (renders on frontend)
            const designPayload = lastDraft.payload;
            const preview = lastDraft.previewBase64 || '';

            ctx.snapshotImages.push(preview);
            ctx.currentSnapshotIndex = ctx.snapshotImages.length - 1;


            (ctx as any).__pendingDesign = designPayload;

            (ctx as any).__pendingDesignPublished = true;
            publishedArtifact = true;
            publishedArtifactType = 'design';

            console.log(`📌 [agent] design published via write_file: <<<media_${ctx.snapshotImages.length}>>>`);
          } else if (lastDraft?.type === 'image') {
            // Image draft → push to snapshotImages + emit via generatedImages
            const imageData = lastDraft.imageBase64;
            ctx.snapshotImages.push(imageData);
            ctx.currentSnapshotIndex = ctx.snapshotImages.length - 1;
            ctx.generatedImages.push(imageData);
            publishedArtifact = true;
            publishedArtifactType = 'image';

            console.log(`📌 [agent] image published via write_file: <<<media_${ctx.snapshotImages.length}>>>`);
          } else if (lastDraft?.type === 'video') {
            const videoUrl = lastDraft.videoUrl as string | undefined;
            if (!videoUrl) {
              return { success: false, message: 'Video draft has no videoUrl. Re-run node media code and return a video output.' };
            }

            const { getSupabaseAdmin } = await import('@/lib/supabase/service');
            const { VIDEO_PLACEHOLDER_IMAGE } = await import('@/lib/editor/timeline-derivations');
            const admin = getSupabaseAdmin();
            const snapshotId = crypto.randomUUID();
            const taskId = `ffmpeg-${snapshotId}`;
            const videoMeta: VideoMeta = {
              taskId,
              videoUrl,
              providerUrl: videoUrl,
              videoPath: lastDraft.workspacePath,
              prompt: cleanMediaDescription(lastDraft.description || name || 'FFmpeg video') || name || 'FFmpeg video',
              sourceSnapshotIds: [],
              sourceUrls: [videoUrl],
              status: 'completed',
              duration: typeof lastDraft.duration === 'number' ? lastDraft.duration : null,
              model: 'upload',
              createdAt: new Date().toISOString(),
              width: typeof lastDraft.width === 'number' ? lastDraft.width : undefined,
              height: typeof lastDraft.height === 'number' ? lastDraft.height : undefined,
            };
            const { data: sortData } = await admin.rpc('next_sort_order', { p_project_id: ctx.projectId });
            const { error: insertError } = await admin.from('snapshots').insert({
              id: snapshotId,
              project_id: ctx.projectId,
              image_url: VIDEO_PLACEHOLDER_IMAGE,
              tips: [],
              message_id: '',
              sort_order: sortData ?? 0,
              type: 'video',
              video_meta: videoMeta,
              description: cleanMediaDescription(lastDraft.description || name || 'FFmpeg video') || name || 'FFmpeg video',
            });
            if (insertError) {
              return { success: false, message: `Video publish failed: ${insertError.message}` };
            }

            ctx.snapshotImages.push(videoUrl);
            ctx.currentSnapshotIndex = ctx.snapshotImages.length - 1;
            ctx.pendingVideoSnapshot = { snapshotId, taskId, videoMeta };
            publishedArtifact = true;
            publishedArtifactType = 'video';

            console.log(`📌 [agent] video published via write_file: <<<media_${ctx.snapshotImages.length}>>>`);
          }
        }

        return {
          success: true,
          message: `Saved: ${savePath}`,
          path: savePath,
          storageUrl: toPublicStorageUrl(result.storageUrl || ''),
          published: publishedArtifact,
          artifactType: publishedArtifactType,
          ...(compositionWorkspace ? { compositionWorkspace } : {}),
        };
      },
    });
}

function createDeleteFileTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Delete a file from your workspace. Use this to clean up outdated memory or reorganize.`,
      inputSchema: z.object({
        path: z.string().describe('File path to delete'),
      }),
      execute: async ({ path: filePath }) => {
        try {
          if (!ctx.supabase || !ctx.userId) {
            return { success: false, message: 'Workspace not available.' };
          }
          const ok = await workspace.deleteFile(filePath, ctx.supabase, ctx.userId);
          return ok ? { success: true, message: `Deleted: ${filePath}` } : { success: false, message: `File not found: ${filePath}` };
        } catch (e) {
          return { success: false, message: `Delete failed: ${e instanceof Error ? e.message : String(e)}` };
        }
      },
    });
}

function createRunCodeTool(
  { ctx, compositionSourcesWrittenInRun }: AgentToolFactoryScope,
) {
  return tool({
      description: "Execute JavaScript. Before writing or executing code, read prompts/agent-coding.md once; it returns the full execution, persistence, runtime, and verification contracts. For editable Remotion also read prompts/remotion-composition.md and, for new or major visuals, skills/_shared/remotion-director-contract.md. For file-level MP4 work read skills/video-ffmpeg-lab/SKILL.md. Substantial code: write_code_file then run_code(code_path). Short patches/utilities may use inline code. Use composition for editable work (design is its legacy alias); node for file operations. Pass timeline indices in media_refs and workspace files in workspace_paths. Return one supported result object as documented by the coding guide. Do not fall back to node for imperfect editable previews; repair the saved composition.",
      inputSchema: z.object({
        code: z.string().optional().describe('JavaScript code to execute. Required for node, patch, image, and legacy calls. For a first Remotion draft prefer the direct composition input instead.'),
        code_path: z.string().optional().describe('Workspace code file created by write_code_file. Preferred for substantial normal Agent Run coding; run_code reads and executes the saved source without repeating it in tool history. When inline code is also given, the inline code runs and code_path is the file it works on: a returned patch without its own code_path edits this file, and patching a source file updates the file too.'),
        composition: z.object({
          code: z.string().min(1).optional().describe('Direct Remotion component source. Natural imports/exports are accepted. Omit when code_path supplies the source and this object only supplies metadata.'),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
          props: z.record(z.string(), z.unknown()).optional(),
          fontSubstitutions: z.record(z.string(), z.string()).optional().describe('Explicit persisted migration for legacy font names only, e.g. {"STKaiti":"Ma Shan Zheng"}. Never infer or add silently.'),
          editables: z.array(z.object({
            id: z.string().min(1),
            type: z.enum(['text', 'image', 'video']),
            label: z.string(),
            propKey: z.string().min(1),
            trimBeforePropKey: z.string().min(1).optional(),
            trimAfterPropKey: z.string().min(1).optional(),
          }).passthrough()).optional().describe('Legacy composition migration only. Omit for all new work; the runtime infers ownership from natural props and JSX.'),
          animation: z.object({
            fps: z.number().positive(),
            durationInSeconds: z.number().positive(),
            format: z.string().optional(),
          }).optional(),
        }).optional().describe('Preferred first-draft Remotion payload or metadata for a natural module supplied by code_path.'),
        composition_parts: z.object({
          paths: z.array(z.string()).min(2).optional().describe('Optional explicit subset of numbered workspace .js files under <project-id>/drafts/composition-parts/. No part-count or aggregate-size limit. Files are assembled by numeric prefix.'),
          directory: z.string().optional().describe('Preferred for complete or long compositions: <project-id>/drafts/composition-parts. The server discovers every valid numbered .js part in this directory, so the model does not repeat a long paths array.'),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
          props: z.record(z.string(), z.unknown()).optional(),
          fontSubstitutions: z.record(z.string(), z.string()).optional().describe('Explicit persisted migration for legacy font names only.'),
          editables: z.array(z.object({
            id: z.string().min(1),
            type: z.enum(['text', 'image', 'video']),
            label: z.string(),
            propKey: z.string().min(1),
            trimBeforePropKey: z.string().min(1).optional(),
            trimAfterPropKey: z.string().min(1).optional(),
          }).passthrough()).optional().describe('Legacy composition migration only. Omit for all new work; the runtime infers ownership from natural props and JSX.'),
          animation: z.object({
            fps: z.number().positive(),
            durationInSeconds: z.number().positive(),
            format: z.string().optional(),
          }).optional(),
        }).refine(value => Boolean(value.paths?.length || value.directory), {
          message: 'Provide composition_parts.paths or composition_parts.directory.',
        }).optional().describe('Durable multipart Remotion payload. Write one small numbered part per model step, then assemble by directory or explicit paths without repeating the source.'),
        description: z.string().optional().describe('Brief description of what this code does. For compositions/videos, describe the content and visual style (e.g. "15s cinematic video: 4 scenes of temple visit with Ken Burns + fade transitions, Japanese text overlays"). This is stored as the snapshot description — be specific.'),
        media_refs: z.array(z.number()).optional().describe('1-based Media Index indices referenced by the user (e.g. [1] for <<<media_1>>>). REQUIRED for runtime:"node" FFmpeg work on timeline media; the system resolves them to local workspace-backed inputFiles[0], inputFiles[1], ... . Do not hardcode Media Index URLs for FFmpeg inputs. For ordinary editable splicing of two timeline videos, use runtime:"composition" instead.'),
        workspace_paths: z.array(z.string()).optional().describe('Workspace file paths from list_files/read_file, e.g. ["project-id/media/clip.mp4"]. For runtime:"node", pass these instead of downloading or copying storage URLs; they are resolved to local inputFiles after media_refs. For a workspace video at index i in inputFiles, read duration and dimensions with await probeVideo(inputFiles[i].inputPath).'),
        video_layout: z.enum(['primary', 'inset']).optional().describe('Composition video role. Default primary: source footage is the main visual and should fill or nearly fill a matching-aspect canvas. Use inset only when the user explicitly requests inset footage, split-screen or picture-in-picture. This does not authorize cropping or change the output aspect.'),
        target_aspect_ratio: z.string().regex(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/).refine(value => {
          const [width, height] = value.split(':').map(Number);
          return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && Number.isFinite(width / height);
        }, 'Use a positive width:height ratio').optional().describe('Composition only: output aspect explicitly requested by the user, e.g. "9:16", "16:9", "1:1", or "4:5". Pass on every run/patch when reframing source footage. Overrides the default source-aspect constraint and validates the returned canvas against this target. Keep sources proportional using contain/background; crop only when authorized. Omit when no output aspect/reframe was requested; do not invent a target just to bypass a validation error.'),
        runtime: z.enum(['composition', 'design', 'node']).optional().describe('composition = safe Remotion/editable composition runtime. design = legacy alias for composition. node = fully open backend Node runtime with fs/child_process/ffmpeg for real MP4 editing.'),
      }).refine(value => Boolean(value.code || value.code_path || value.composition?.code || value.composition_parts), {
        message: 'Provide executable code, a code_path, a direct composition payload, or durable composition parts.',
      }),
      execute: async ({ code, code_path, composition, composition_parts, description: desc, media_refs, workspace_paths, runtime, target_aspect_ratio, video_layout }) => {
        let executableCode = code || '';
        // Inline code is what this call asked to run; code_path alone means "run the saved file".
        // With both, the inline code runs and code_path is the file it works on (e.g. a patch base).
        if (code_path && !executableCode.trim()) {
          if (!ctx.supabase || !ctx.userId) {
            return { type: 'text' as const, content: 'Workspace not available. Cannot read code_path.' };
          }
          const file = await workspace.readFile(code_path, ctx.supabase, ctx.userId);
          executableCode = file?.content || '';
          if (!executableCode.trim()) {
            return { type: 'text' as const, content: `Code file not found or empty: ${code_path}` };
          }
        }
        if (code_path) (ctx as any).__lastCodeFilePath = code_path;
        console.log(`🔧 [run_code] ${desc || 'executing code'}...`);
        const startTime = Date.now();
        let resolvedComposition = composition;
        if (resolvedComposition && !resolvedComposition.code && executableCode.trim()) {
          resolvedComposition = { ...resolvedComposition, code: executableCode };
        }
        if (
          !resolvedComposition
          && runtime !== 'node'
          && code_path
          && isDirectRemotionCompositionSource(executableCode)
        ) {
          const previous = (ctx as any).__lastDesignPayload as Record<string, any> | undefined;
          resolvedComposition = {
            code: executableCode,
            width: previous?.width || 1080,
            height: previous?.height || 1920,
            props: previous?.props,
            animation: previous?.animation,
            editables: previous?.editables,
          };
        }
        if (composition_parts) {
          if (runtime === 'node') {
            return { type: 'text' as const, content: 'composition_parts is only available in the composition runtime.' };
          }
          if (!ctx.supabase || !ctx.userId) {
            return { type: 'text' as const, content: 'Composition parts require workspace access.' };
          }
          try {
            let partPaths = composition_parts.paths ?? [];
            if (composition_parts.directory) {
              const expectedDirectory = compositionPartsPrefix(ctx.projectId).replace(/\/$/, '');
              const requestedDirectory = composition_parts.directory.replace(/\/+$/, '');
              if (requestedDirectory !== expectedDirectory) {
                return { type: 'text' as const, content: `Composition parts directory must be ${expectedDirectory}` };
              }
              const files = await workspace.listFiles(`${expectedDirectory}/*`, ctx.supabase, ctx.userId);
              partPaths = files
                .map(file => file.path)
                .filter(filePath => {
                  const filename = filePath.slice(`${expectedDirectory}/`.length);
                  return COMPOSITION_PART_FILENAME_PATTERN.test(filename);
                });
            }
            if (partPaths.length < 2) {
              return { type: 'text' as const, content: 'At least two valid numbered composition parts are required.' };
            }
            const loaded: Array<{ path: string; content: string }> = [];
            for (const partPath of partPaths) {
              const file = await workspace.readFile(partPath, ctx.supabase, ctx.userId);
              if (!file) return { type: 'text' as const, content: `Composition part not found: ${partPath}` };
              loaded.push({ path: partPath, content: file.content });
            }
            const assembled = assembleCompositionParts({ projectId: ctx.projectId, parts: loaded });
            const { paths: _paths, directory: _directory, ...metadata } = composition_parts;
            resolvedComposition = { ...metadata, code: assembled.code };
            (ctx as any).__compositionPartPaths = assembled.paths;
            console.log(`[run_code] assembled ${assembled.paths.length} composition parts (${assembled.totalChars} chars)`);
          } catch (error) {
            return { type: 'text' as const, content: `Composition parts failed: ${error instanceof Error ? error.message : String(error)}` };
          }
        }
        // Store raw code for write_file({ fromLastRunCode: true })
        (ctx as any).__lastRunCode = resolvedComposition ? JSON.stringify(resolvedComposition, null, 2) : executableCode;

        // Refresh snapshotImages URLs from DB — ensures URLs are valid
        if (ctx.supabase && ctx.projectId) {
          try {
            await refreshSnapshotUrls(ctx);
          } catch (e) {
            console.warn('⚠️ [run_code] failed to refresh snapshot URLs:', e);
          }
        }

        if (runtime === 'node') {
          if (!executableCode) {
            return { type: 'text' as const, content: 'Node media runtime requires executable code or code_path; composition is only for Remotion first drafts.' };
          }
          if (!ctx.supabase || !ctx.userId) {
            return { type: 'text' as const, content: 'Node media runtime requires workspace access. Please try again after the project finishes loading.' };
          }
          const { buildMediaItems, runNodeMediaCode } = await import('./media-sandbox');
          const mediaItems = await buildMediaItems({
            snapshotImages: ctx.snapshotImages,
            projectId: ctx.projectId,
            supabase: ctx.supabase,
          });
          const mediaResult = await runNodeMediaCode({
            code: executableCode,
            codePath: code_path,
            description: desc,
            mediaRefs: media_refs,
            workspacePaths: workspace_paths,
            mediaItems,
            projectId: ctx.projectId,
            userId: ctx.userId,
            supabase: ctx.supabase,
          });

	          if (mediaResult.type === 'error') {
	            return { type: 'text' as const, content: `Node media runtime error: ${mediaResult.content || 'unknown error'}` };
	          }

	          const workspaceOutputs = mediaResult.outputs
	            .filter(o => o.storageUrl && (isImageContentType(o.contentType) || isVideoContentType(o.contentType)))
	            .map(o => ({
	              path: o.workspacePath,
	              storageUrl: o.storageUrl!,
	              contentType: o.contentType || inferWorkspaceContentType(o.workspacePath || o.storageUrl || ''),
	              description: o.description || desc,
	              duration: o.duration ?? o.probe?.duration ?? null,
	              width: o.width ?? o.probe?.width,
	              height: o.height ?? o.probe?.height,
	            }));
	          for (const output of workspaceOutputs) {
	            await ensureWorkspaceFileIndex(ctx, output);
	          }
	          rememberWorkspaceMediaOutputs(ctx, workspaceOutputs);

	          const primary = mediaResult.primaryOutput;
          if (mediaResult.type === 'video' && primary?.contentType?.startsWith('video/') && primary.storageUrl) {
            if (!(ctx as any).__runCodeDrafts) (ctx as any).__runCodeDrafts = [];
            (ctx as any).__runCodeDrafts.push({
              type: 'video',
              videoUrl: primary.storageUrl,
              workspacePath: primary.workspacePath,
              description: primary.description || desc || 'FFmpeg video',
              duration: primary.duration ?? primary.probe?.duration ?? null,
              width: primary.width ?? primary.probe?.width,
              height: primary.height ?? primary.probe?.height,
              outputs: mediaResult.outputs,
            });
            const draftIdx = (ctx as any).__runCodeDrafts.length;
            const dur = typeof primary.duration === 'number' ? `, ${primary.duration.toFixed(1)}s` : '';
            const location = primary.workspacePath || '(workspace path unavailable)';
            const provider = primary.storageUrl ? `\nProvider URL for model tools only: ${primary.storageUrl}` : '';
            return {
              type: 'text' as const,
              content: `Node media run complete — final video output ${draftIdx} saved to workspace${dur}: ${location}${provider}\nIf this MP4 is the user-facing result, immediately publish it with write_file({ fromLastRunCode: true, name: "<descriptive-slug>" }) before telling the user it is done. If it is only an intermediate model-prep chunk, keep it in workspace and reuse the workspace path directly for FFmpeg.`,
            };
          }

          if (primary?.contentType?.startsWith('image/') && primary.storageUrl) {
            if (!(ctx as any).__runCodeDrafts) (ctx as any).__runCodeDrafts = [];
            (ctx as any).__runCodeDrafts.push({
              type: 'image',
              imageBase64: primary.storageUrl,
              previewUrl: primary.storageUrl,
              outputs: mediaResult.outputs,
            });
          }

          const outputLinks = mediaResult.outputs
            .map((o, i) => {
              const provider = o.storageUrl ? ` (provider URL: ${o.storageUrl})` : '';
              return `${i + 1}. ${o.description ? `${o.description}: ` : ''}${o.workspacePath || o.path || '(no path)'}${provider}`;
            })
            .join('\n') || '(none)';
          const outputMessage = `Workspace outputs:\n${outputLinks}`;
          return {
            type: 'text' as const,
            content: mediaResult.content
              ? `${mediaResult.content}\n\n${outputMessage}\n\nIf these are user-facing MP4 deliverables, immediately publish them with write_file({ fromWorkspaceOutputs: true, mediaType: "video", limit: ${mediaResult.outputs.length || 1} }) before telling the user it is done. Keep them as workspace outputs only for intermediate model-preparation chunks or when the user explicitly says not to publish.`
              : `Node media run complete. Workspace outputs are ready.\n${outputMessage}\n\nIf these are user-facing MP4 deliverables, immediately publish them with write_file({ fromWorkspaceOutputs: true, mediaType: "video", limit: ${mediaResult.outputs.length || 1} }) before telling the user it is done. Keep them as workspace outputs only for intermediate model-preparation chunks or when the user explicitly says not to publish.`,
          };
        }

        // Debug: log snapshot image URLs available to run_code
        console.log(`📸 [run_code] ctx.snapshotImages (${ctx.snapshotImages.length}):`);
        ctx.snapshotImages.forEach((img, i) => {
          console.log(`  [${i}] ${img ? (img.startsWith('http') ? img : `base64:${img.length}chars`) : 'EMPTY'}`);
        });
        // Run a code body in the vm sandbox — isolates from process.env, require, fs, etc.
        const runSandboxedBody = async (body: string, preloadedImages: Buffer[] = []): Promise<any> => {
          // Helper: save file to workspace directly from run_code (avoids passing large base64 back to Agent)
          const saveToWorkspace = async (path: string, content: string | Buffer, contentType?: string) => {
            if (!ctx.supabase || !ctx.userId) return { success: false, error: 'No Supabase connection' };
            const result = await workspace.writeFile(path, content, ctx.supabase, ctx.userId, contentType);
            return { ...result, storageUrl: result.storageUrl ? toPublicStorageUrl(result.storageUrl) : undefined };
          };
          const JSZip = (await import('jszip')).default;
          const sandbox = {
            sharp,
            saveToWorkspace,
            JSZip,
            images: preloadedImages,
            fetch: globalThis.fetch,
            Buffer,
            JSON,
            Math,
            Date,
            console: { log: (...args: unknown[]) => console.log('[run_code]', ...args) },
            ctx: {
              snapshotImages: ctx.snapshotImages,
              snapshotCount: ctx.snapshotImages.length,
              projectId: ctx.projectId,
              userId: ctx.userId || '',
              supabase: ctx.supabase,
            },
          };
          const vm = require('vm') as typeof import('vm');
          const context = vm.createContext({
            ...sandbox,
            setTimeout, clearTimeout, Promise, // needed for async code
          });
          const wrappedCode = `(async () => { 'use strict';\n${body}\n})()`;
          const script = new vm.Script(wrappedCode);
          return await script.runInContext(context, { timeout: 30_000 });
        };

        try {
          let result: any;
          if (resolvedComposition) {
            result = { type: 'render', ...resolvedComposition };
          } else {
          // Pre-fetch requested still images as Buffers. Timeline video refs are
          // resolved through <<<media_N>>> in the returned composition; sending
          // their MP4 bytes through Sharp fails before the composition can run.
          let preloadedImages: Buffer[] = [];
          if (media_refs?.length) {
            for (const ref of media_refs) {
              const v = await validateFreshMediaIndex(ctx, ref);
              if (v.error) return { type: 'text' as const, content: v.error };
            }
            const snapshotRows = await refreshSnapshotUrls(ctx);
            if (ctx.supabase && ctx.projectId && !snapshotRows.length) {
              throw new Error('Unable to load timeline media types for composition inputs.');
            }
            const { stillMediaRefs, skippedVideoRefs } = partitionCompositionMediaRefs(
              media_refs, ctx.snapshotImages, snapshotRows,
            );
            preloadedImages = await Promise.all(
              stillMediaRefs.map(ref => fetchImageBuffer(ctx.snapshotImages[ref - 1]))
            );
            console.log(`📦 [run_code] pre-fetched ${preloadedImages.length} images (${preloadedImages.map(b => `${(b.length / 1024).toFixed(0)}KB`).join(', ')})`);
            if (skippedVideoRefs.length) {
              console.log(`🎬 [run_code] kept video refs marker-backed: ${skippedVideoRefs.map(ref => `<<<media_${ref}>>>`).join(', ')}`);
            }
          }

          result = await runSandboxedBody(executableCode, preloadedImages);
          }

          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
          const resultKind = typeof result?.type === 'string'
            ? result.type.trim().toLowerCase()
            : result?.type;
          console.log(`✅ [run_code] done in ${elapsed}s, result type: ${typeof result}, kind: ${String(resultKind ?? 'N/A')}, isBuffer: ${Buffer.isBuffer(result)}, keys: ${result && typeof result === 'object' ? Object.keys(result).join(',') : 'N/A'}, dataType: ${result?.data ? `${typeof result.data} / ${result.data.constructor?.name} / len=${result.data.length || 'N/A'}` : 'no data'}`);

          // Handle result types — be flexible about what Agent returns
          if (!result) {
            return { type: 'text' as const, content: 'Code executed but returned nothing. Make sure to return a value.' };
          }

          // Helper: convert anything buffer-like to base64 string
          const toBase64 = (data: unknown): string | null => {
            if (Buffer.isBuffer(data)) return data.toString('base64');
            if (data instanceof Uint8Array) return Buffer.from(data).toString('base64');
            if (typeof data === 'string' && data.length > 100) return data; // already base64
            return null;
          };

          // Helper: store image — sharp images auto-send; durable design drafts use publish_draft.
          const pushImage = (b64: string, mime: string, isDraft = false) => {
            const dataUrl = `data:${mime};base64,${b64}`;
            ctx.currentImage = dataUrl;
            if (isDraft) {
              if (!(ctx as any).__runCodeDrafts) (ctx as any).__runCodeDrafts = [];
              (ctx as any).__runCodeDrafts.push({ type: 'image', imageBase64: dataUrl, previewBase64: dataUrl });
            } else {
              ctx.snapshotImages.push(dataUrl);
              ctx.generatedImages.push(dataUrl);
            }
          };

          // Incremental update on the last composition or code_path.
          if (resultKind === 'patch' && (
            Array.isArray(result.edits)
            || result.props !== undefined
            || result.editables !== undefined
            || result.fontSubstitutions !== undefined
          )) {
            let baseDesign = (ctx as any).__lastDesignPayload;
            // The patch result names its base; otherwise the code_path this run_code call was given.
            const patchPath = typeof result.code_path === 'string' && result.code_path
              ? result.code_path
              : code_path;
            let patchedSourceFile: string | null = null;
            let patchedScript: { before: string; after: string } | undefined;

            // code_path: load a saved draft or a Remotion source file from workspace as patch base
            if (patchPath) {
              try {
                const file = await workspace.readFile(patchPath, ctx.supabase, ctx.userId);
                if (!file) {
                  return { type: 'text' as const, content: `Patch failed: code_path "${patchPath}" not found. Use read_file to verify the path.` };
                }
                const base = resolveCompositionPatchBase(patchPath, file.content, (ctx as any).__lastDesignPayload);
                if ('error' in base) return { type: 'text' as const, content: base.error };
                if (base.source === 'executable-file') {
                  // Edit the script text (inner code and returned props alike), then re-run it for the new composition.
                  const edited = Array.isArray(result.edits) ? applyTextEdits(file.content, result.edits) : { text: file.content };
                  if ('error' in edited) return { type: 'text' as const, content: edited.error };
                  let rendered: any;
                  try {
                    rendered = await runSandboxedBody(edited.text);
                  } catch (e) {
                    return { type: 'text' as const, content: `Patch failed: "${patchPath}" no longer runs after the edits: ${e instanceof Error ? e.message : String(e)}` };
                  }
                  const renderedKind = typeof rendered?.type === 'string' ? rendered.type.trim().toLowerCase() : '';
                  if (!['render', 'composition', 'design'].includes(renderedKind) || typeof rendered.code !== 'string') {
                    return { type: 'text' as const, content: `Patch failed: after the edits "${patchPath}" must still return { type: "render", code, ... }.` };
                  }
                  baseDesign = {
                    code: rendered.code,
                    width: rendered.width || 1080,
                    height: rendered.height || 1350,
                    props: resolveCompositionAudioProps(rendered.props, ctx.audioAttachments),
                    animation: rendered.animation ?? (rendered.fps || rendered.duration || rendered.durationInSeconds
                      ? { fps: rendered.fps || 30, durationInSeconds: rendered.durationInSeconds || rendered.duration || 5 }
                      : undefined),
                    ...(rendered.editables ? { editables: rendered.editables } : {}),
                    ...(rendered.fontSubstitutions ? { fontSubstitutions: rendered.fontSubstitutions } : {}),
                    ...(rendered.videoLayout ? { videoLayout: rendered.videoLayout } : {}),
                  };
                  patchedScript = { before: file.content, after: edited.text };
                } else {
                  baseDesign = base.design;
                  if (base.source === 'code-file') patchedSourceFile = patchPath;
                }
              } catch (e) {
                return { type: 'text' as const, content: `Patch failed: could not read "${patchPath}": ${e instanceof Error ? e.message : String(e)}` };
              }
            }

            if (!baseDesign) {
              return { type: 'text' as const, content: 'Patch failed: no base composition. Provide code_path in the patch result, e.g. return { type: "patch", code_path: "code/...", edits: [...] }. Do not fall back to render unless the user asked for a new composition.' };
            }
            let code = baseDesign.code;
            if (Array.isArray(result.edits) && !patchedScript) {
              const edited = applyTextEdits(code, result.edits);
              if ('error' in edited) return { type: 'text' as const, content: edited.error };
              code = bindCompositionAudioMarkers(edited.text, ctx.audioAttachments, baseDesign.code);
            }
            const mergedProps = mergePatchProps(baseDesign.props, resolveCompositionAudioProps(result.props, ctx.audioAttachments));
            const patched = {
              ...baseDesign,
              code: resolveMediaMarkersInString(code, ctx.snapshotImages),
              props: resolveMediaMarkersInValue(mergedProps, ctx.snapshotImages) as Record<string, unknown> | undefined,
            };
            // Check what will actually be saved: both marker expansion and an
            // executable script can introduce a URL absent from the raw edits.
            const resolveMarkers = (text: string) => resolveMediaMarkersInString(text, ctx.snapshotImages);
            const urlError = patchedScript
              ? storageUrlPatchError(
                resolveMarkers(patchedScript.before),
                patched.code + '\n' + JSON.stringify(patched.props ?? {}),
                resolveMarkers(patchedScript.after),
              )
              : storageUrlPatchError(resolveMarkers(baseDesign.code), patched.code);
            if (urlError) return { type: 'text' as const, content: urlError };
            if (result.props !== undefined) {
              const propsError = storageUrlPatchError(
                resolveMarkers(JSON.stringify(baseDesign.props ?? {})),
                JSON.stringify(patched.props ?? {}),
              );
              if (propsError) return { type: 'text' as const, content: propsError };
            }
            if ((baseDesign as Record<string, unknown>).__makaronScaffold === true) {
              delete (patched as Record<string, unknown>).__makaronScaffold;
              (patched as Record<string, unknown>).description = desc || 'Director-refined Studio composition';
            }
            patched.animation = normalizeCompositionAnimation(patched.code, patched.animation);
            if (result.editables) patched.editables = result.editables;
            if (result.fontSubstitutions && typeof result.fontSubstitutions === 'object') {
              patched.fontSubstitutions = result.fontSubstitutions;
            }

            const promiseError = studioCompositionPromiseError(await getStudioRunCheckpoint(ctx), patched);
            if (promiseError) return { type: 'text' as const, content: promiseError };

            const harnessError = validateDesign(patched);
            if (harnessError) return { type: 'text' as const, content: harnessError };
            const aspectError = await validateCompositionMediaAspect(ctx, patched,
              target_aspect_ratio ?? `${patched.width}:${patched.height}`, video_layout ?? patched.videoLayout);
            if (aspectError) return { type: 'text' as const, content: aspectError };
            if (video_layout) patched.videoLayout = video_layout;


            if (!ctx.supabase || !ctx.userId) {
              return { type: 'text' as const, content: 'Patch passed validation but cannot be safely autosaved because workspace access is unavailable.' };
            }
            const sourceUpdate = patchedSourceFile ? { path: patchedSourceFile, text: code }
              : patchedScript && patchPath ? { path: patchPath, text: patchedScript.after }
              : null;
            if (sourceUpdate && Array.isArray(result.edits) && result.edits.length) {
              // Keep the code file the single source of truth, so a later run_code({ code_path }) renders the patched code.
              const saved = await workspace.writeFile(sourceUpdate.path, sourceUpdate.text, ctx.supabase, ctx.userId, 'text/javascript');
              if (!saved.success) {
                return { type: 'text' as const, content: `Patch passed validation but could not update ${sourceUpdate.path}: ${saved.error || 'unknown error'}. Retry run_code before ending the turn.` };
              }
            }
            const autosave = await persistCompositionDraft({
              projectId: ctx.projectId,
              userId: ctx.userId,
              supabase: ctx.supabase,
              design: patched,
              sourceDesignPath: patchPath || ctx.currentDesignPath,
            });
            if (!autosave.success) {
              return { type: 'text' as const, content: `Patch passed validation but autosave failed after 3 attempts: ${autosave.error}. Retry run_code before ending the turn.` };
            }

            (ctx as any).__pendingDesign = autosave.draft;
            (ctx as any).__pendingDesignPublished = false; // draft — canvas preview only, no snapshot
            (ctx as any).__lastDesignPayload = autosave.draft;
            (ctx as any).__lastRunCode = JSON.stringify(autosave.draft, null, 2);
            (ctx as any).__lastSavedDraftPath = autosave.path;

            // Track draft for local preview; durable promotion uses its autosaved design path.
            if (!(ctx as any).__runCodeDrafts) (ctx as any).__runCodeDrafts = [];

            // Update last draft (patch updates existing draft, doesn't create new one)
            const drafts = (ctx as any).__runCodeDrafts;
            if (drafts.length > 0) {
              drafts[drafts.length - 1] = { type: 'design', payload: autosave.draft, codePath: autosave.path };
            } else {
              drafts.push({ type: 'design', payload: autosave.draft, codePath: autosave.path });
            }

            const draftIdx = drafts.length;
            const patchSource = patchPath ? ` from ${patchPath}${sourceUpdate ? ' (source file updated)' : ''}` : '';
            return { type: 'text' as const, code_path: autosave.path, content: `Patched${patchSource} — draft ${draftIdx} autosaved to ${autosave.path}. If this changed trim timing, confirm animation.durationInSeconds matches the final frame count. If this changed transitions, subtitles, overlays, trim timing, cropping, or will be published, call preview_frame before telling the user it is complete. After QA, use publish_draft({ design_path: "${autosave.path}" }) when the editable composition should appear in the timeline.${remotionFontWarningText(patched)}` };
          }

          // { type: 'render' (or aliases 'composition' / legacy 'design'), code: '...' } — Store for event loop to emit as SSE
          if ((resultKind === 'render' || resultKind === 'composition' || resultKind === 'design') && typeof result.code === 'string') {
            // Normalize animation struct — agent may return { fps, duration } or { animation: { fps, durationInSeconds } }
            let animation = result.animation;
            if (!animation && (result.fps || result.duration || result.durationInSeconds)) {
              animation = {
                fps: result.fps || 30,
                durationInSeconds: result.durationInSeconds || result.duration || 5,
              };
            }
            const promiseError = studioCompositionPromiseError(await getStudioRunCheckpoint(ctx), {
              width: result.width,
              height: result.height,
            });
            if (promiseError) return { type: 'text' as const, content: promiseError };
            // ── Composition harness: compile + image reference checks ──
            // A saved source can outlive the Audio Index that authored it.
            const authoredThisRun = !composition_parts && (composition?.code || code?.trim()
              || (code_path && compositionSourcesWrittenInRun.get(code_path) === executableCode));
            const boundCode = authoredThisRun
              ? bindCompositionAudioMarkers(result.code, ctx.audioAttachments)
              : result.code;
            const resolvedCode = resolveMediaMarkersInString(boundCode, ctx.snapshotImages);
            const inheritsDesignProps = resolvedComposition && !composition && !composition_parts;
            const audioResolvedProps = inheritsDesignProps
              ? result.props
              : resolveCompositionAudioProps(result.props, ctx.audioAttachments);
            const resolvedProps = resolveMediaMarkersInValue(audioResolvedProps, ctx.snapshotImages) as Record<string, unknown> | undefined;
            const normalizedComposition = {
              code: resolvedCode,
              props: resolvedProps,
              editables: result.editables,
              animation,
            };
            const harnessError = validateDesign(normalizedComposition);
            if (harnessError) {
              return { type: 'text' as const, content: harnessError };
            }
            const aspectError = await validateCompositionMediaAspect(ctx, {
              code: normalizedComposition.code,
              props: resolvedProps,
              width: result.width,
              height: result.height,
            }, target_aspect_ratio, video_layout);
            if (aspectError) {
              return { type: 'text' as const, content: aspectError };
            }
            const normalizedEditables = normalizedComposition.editables ?? [];

            // ── Harness passed — store composition ──
            // Auto-generate description if Agent didn't provide one
            const autoDesc = desc || (() => {
              const type = animation ? `${animation.durationInSeconds}s video` : 'still composition';
              // Extract text content from code (string literals in JSX)
              const textMatches = result.code.match(/>([^<>{}\n]{3,60})</g)?.slice(0, 5).map((m: string) => m.slice(1).trim()).filter(Boolean);
              const textHint = textMatches?.length ? `: "${textMatches.slice(0, 3).join('", "')}"` : '';
              return `${type} (${result.width || 1080}x${result.height || 1350})${textHint}`;
            })();
            animation = normalizeCompositionAnimation(normalizedComposition.code, animation);
            const designPayload = {
              code: normalizedComposition.code,
              width: result.width || 1080,
              height: result.height || 1350,
              props: resolvedProps,
              animation,
              description: autoDesc,
              ...(video_layout ? { videoLayout: video_layout } : {}),
              ...(normalizedEditables.length > 0
                ? { editables: normalizedEditables }
                : {}),
              ...(result.fontSubstitutions ? { fontSubstitutions: result.fontSubstitutions } : {}),
            };
            if (!ctx.supabase || !ctx.userId) {
              return { type: 'text' as const, content: 'Composition passed validation but cannot be safely autosaved because workspace access is unavailable.' };
            }
            const autosave = await persistCompositionDraft({
              projectId: ctx.projectId,
              userId: ctx.userId,
              supabase: ctx.supabase,
              design: designPayload,
              sourceDesignPath: ctx.currentDesignPath,
            });
            if (!autosave.success) {
              return { type: 'text' as const, content: `Composition passed validation but autosave failed after 3 attempts: ${autosave.error}. Retry run_code before ending the turn.` };
            }
            (ctx as any).__pendingDesign = autosave.draft;
            (ctx as any).__pendingDesignPublished = false; // draft — canvas preview only, no snapshot
            (ctx as any).__lastDesignPayload = autosave.draft;
            // Store for write_file({ fromLastRunCode: true })
            (ctx as any).__lastRunCode = JSON.stringify(autosave.draft, null, 2);
            (ctx as any).__lastSavedDraftPath = autosave.path;

            // Track draft for local preview; durable promotion uses its autosaved design path.
            if (!(ctx as any).__runCodeDrafts) (ctx as any).__runCodeDrafts = [];

            // Push new draft (no auto-screenshot — Agent uses preview_frame tool to check)
            (ctx as any).__runCodeDrafts.push({ type: 'design', payload: autosave.draft, codePath: autosave.path });
            const draftIdx = (ctx as any).__runCodeDrafts.length;

            return { type: 'text' as const, code_path: autosave.path, content: `Composition ready — draft ${draftIdx} autosaved to ${autosave.path}. If this changed trim timing, confirm animation.durationInSeconds matches the final frame count. If this includes transitions, subtitles, overlays, trim timing, cropping, or will be published, call preview_frame with design_path if the run resumes later. After QA, use publish_draft({ design_path: "${autosave.path}" }) when the editable composition should appear in the timeline.${remotionFontWarningText(designPayload)}` };
          }

          // Helper: handle sharp image result — auto-sends to frontend (no draft/publish needed)
          const handleImageResult = async (b64: string, mime: string): Promise<{ type: 'image'; base64Data: string; mimeType: string; description?: string }> => {
            pushImage(b64, mime);
            return { type: 'image' as const, base64Data: b64, mimeType: mime, description: `Image generated. Now <<<media_${ctx.snapshotImages.length}>>>.` };
          };

          // Buffer or Uint8Array → treat as image
          const directB64 = toBase64(result);
          if (directB64) {
            return handleImageResult(directB64, 'image/jpeg');
          }

          // { type: 'image', data: ... } — standard format
          if (resultKind === 'image' && result.data) {
            const b64 = toBase64(result.data) || String(result.data);
            return handleImageResult(b64, result.mimeType || 'image/jpeg');
          }

          // { buffer: ... } — sharp output shorthand
          if (result.buffer) {
            const b64 = toBase64(result.buffer);
            if (b64) {
              return handleImageResult(b64, result.mimeType || 'image/jpeg');
            }
          }

          // Error result
          if (resultKind === 'error') {
            return { type: 'text' as const, content: `Error: ${result.message}` };
          }

          // Text result
          if (resultKind === 'text') {
            return { type: 'text' as const, content: String(result.content) };
          }

          // Fallback: stringify
          return { type: 'text' as const, content: JSON.stringify(result, null, 2) };
        } catch (e) {
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
          const msg = e instanceof Error ? e.message : String(e);
          console.error(`❌ [run_code] failed in ${elapsed}s:`, msg);
          return { type: 'text' as const, content: `Code execution error: ${msg}` };
        }
      },

      toModelOutput({ output }: { output: any }) {
        if (output.type === 'image' && output.base64Data) {
          return {
            type: 'content' as const,
            value: [
              modelFileContent(output.base64Data, output.mimeType || 'image/jpeg'),
              { type: 'text' as const, text: output.description ? `Code output: ${output.description}` : 'Code produced an image.' },
            ],
          };
        }
        return {
          type: 'content' as const,
          value: [{ type: 'text' as const, text: output.content || 'Code executed successfully.' }],
        };
      },
    });
}

function createGenerateAudioTool(
  { ctx }: AgentToolFactoryScope,
) {
  return tool({
      description: `Generate audio from a natural-language prompt.

This is the single Agent-facing audio-generation tool. Use it for every standalone voiceover, narration, dialogue, speech translation, multilingual character performance, music bed, ambience, sound effect, and mixed sound scene. All voiceover content is generated by Seed Audio; there is no separate Agent voiceover or voice-catalog tool.

Plan the soundtrack per deliverable (one video or one standalone track). When its soundtrack combines speech (narration, voiceover, dialogue) with music, ambience, or SFX, the best result is one kind="mixed" Seed Audio generation that directs the music inside the same prompt: one payment, and voice and music are performed and balanced together. kind="music" is the right choice when the deliverable's soundtrack is music alone. When the user wants music under speech generated earlier, a fresh kind="mixed" soundtrack that passes the earlier voice asset as reference_voices keeps the voice identity and stays one cohesive mix.

Omit model for automatic routing or pass the explicitly requested Seed Audio version. kind="music" for instrumental music alone (no reference_voices, no image conditioning) is generated by Suno V6, 10-360 seconds, and returns 2 takes with their real lengths, usually within a few seconds of duration_seconds: take 1 is the one closest to the target and is added as the default asset, and take 2 is a selectable alternate for the user, so do not regenerate just to get options. Spoken narration, dialogue and speech-led mixed soundtracks default to Seed Audio 1.5 (up to 360 seconds). Audio translation and songs with sung lyrics also use 1.5. Standalone effects and ambience use Seed Audio 1.0 (up to 120 seconds).

Before its first use in a conversation, read \`prompts/audio.md\` and write one compact production brief with an audible timeline. If the final soundtrack contains voice plus music, ambience, or SFX, make exactly one model generation with kind="mixed"; never generate voiceover and supporting audio separately. Use kind="voiceover" only for an intentionally isolated voice master. Use kind="translation" to translate source speech while retaining the source speaker; it requires exactly one source_voice and a target_language. Include translated_script when claims or wording need deterministic control, otherwise the service transcribes the source and prepares exact target words for 1.5. Then call transcribe_audio on every translated result before composition work.

Exception: if the chosen final-video workflow is generate_animation, do not generate a separate audio asset. Put the requested sound design in story_prompt so the video model generates it with the picture.

Available audio model notes:
${formatAudioCapabilitiesForAgent()}`,
      inputSchema: z.object({
        kind: z.enum(['voiceover', 'dialogue', 'music', 'sound_design', 'mixed', 'translation']).describe('Required audio intent. Use music only when the soundtrack of the deliverable is music alone; if it also has speech, use mixed. Use translation for same-speaker cross-language speech. Use mixed whenever one deliverable contains voice plus music/ambience/SFX. Use voiceover only for an intentionally isolated voice-only master.'),
        instrumental: z.boolean().optional().describe('Only for kind=music. Default true (instrumental BGM, generated by Suno V6). Set false only when the user wants sung vocals or lyrics; that music is generated by Seed Audio.'),
        prompt: z.string().optional().describe(`Natural-language production direction, 1.0 maximum ${SEED_AUDIO_AGENT_PROMPT_MAX_CHARS} characters before the internal mode wrapper. Required for every kind except translation. For translation, use this only for extra performance direction; target language, source voice, identity preservation, and exact translated text have typed fields.`),
        duration_seconds: z.number().optional().describe('Requested duration in seconds. Instrumental music (Suno V6) supports 10-360 seconds; Seed Audio 1.0 supports up to 120 seconds and 1.5 up to 360. For Seed Audio also include the duration in the prompt.'),
        reference_voices: z.array(z.string()).max(6).optional().describe('Up to 3 voices on 1.0 or 6 on 1.5. Use Audio Index labels such as audio_1, or provider preset voice IDs. Bind each in order as @audio1, @audio2, etc. Cannot be combined with image conditioning.'),
        target_language: z.string().optional().describe('Required for kind=translation, for example English, Japanese, or Spanish (Mexico).'),
        translated_script: z.string().optional().describe('Optional exact target-language script for kind=translation. Omit for direct translation of all source speech; provide it when protected terms, claims, numbers, or deliberate localization wording must be exact.'),
        source_voice: z.discriminatedUnion('type', [
          z.object({
            type: z.literal('audio_index'),
            ref: z.string().describe('One Audio Index label such as audio_1. MP3 and WAV inputs are supported.'),
          }),
          z.object({
            type: z.literal('timeline_media'),
            media_index: z.number().int().positive().describe('1-based Timeline Media index containing the source speaker.'),
            ranges: z.array(z.object({
              start_sec: z.number().nonnegative(),
              end_sec: z.number().positive(),
            })).min(1).max(20).describe('ASR-aligned source speech ranges in playback order. The tool extracts audio only and concatenates the ranges into one 2-30 second MP3 reference.'),
          }),
        ]).optional().describe('Required for kind=translation. Use Audio Index MP3/WAV directly, or extract ASR-aligned speech ranges from a timeline video without sending the video to Seed Audio.'),
        conditioning: z.discriminatedUnion('type', [
          z.object({ type: z.literal('none') }),
          z.object({
            type: z.literal('image'),
            media_index: z.number().int().positive().describe('1-based Timeline Media image index explicitly introduced or referenced by the current user turn.'),
          }),
        ]).optional().describe('Optional structured conditioning. Omit or use {type:"none"} for ordinary audio. Use {type:"image",media_index:N} only for a still image in the current upload batch or explicitly named by the user as @N / <<<media_N>>>. The runtime validates media provenance and never inherits selected Timeline state.'),
        speech_rate: z.number().min(0.5).max(2).optional().describe('Global speech speed multiplier from 0.5 to 2.0. Default 1.0.'),
        loudness_rate: z.number().min(0.5).max(2).optional().describe('Global loudness multiplier from 0.5 to 2.0. Default 1.0; still direct mix priority in the prompt.'),
        pitch_rate: z.number().int().min(-12).max(12).optional().describe('Global pitch shift in integer semitones from -12 to 12. Default 0; avoid extremes.'),
        format: z.enum(['wav', 'mp3', 'ogg_opus', 'pcm']).optional().describe('Output format. Default wav for a production master.'),
        sample_rate: z.union([z.literal(8000), z.literal(16000), z.literal(24000), z.literal(32000), z.literal(44100), z.literal(48000)]).optional().describe('Output sample rate. Default 48000 for production masters.'),
        title: z.string().optional().describe('Short title for the generated audio asset.'),
        model: z.enum(['auto', 'evolink-seed-audio', 'evolink-seed-audio-1.5', 'suno-v6']).optional().describe('Leave omitted (auto): speech, sung lyrics and audio translation route to Seed Audio 1.5, instrumental BGM to Suno V6 and standalone effects to Seed Audio 1.0. For an explicit version, pass its model ID. 1.5 supports spoken narration, dialogue and speech-led mixes.'),
      }),
      execute: async ({
        kind,
        instrumental,
        prompt,
        duration_seconds,
        reference_voices,
        target_language,
        translated_script,
        source_voice,
        conditioning,
        speech_rate,
        loudness_rate,
        pitch_rate,
        format,
        sample_rate,
        title,
        model,
      }, options) => {
        const imageMediaIndex = conditioning?.type === 'image'
          ? conditioning.media_index
          : undefined;
        if (kind !== 'translation' && !prompt?.trim()) {
          return { success: false as const, message: 'prompt is required unless kind=translation.' };
        }
        if (kind === 'translation' && !target_language?.trim()) {
          return { success: false as const, message: 'target_language is required for kind=translation.' };
        }
        if (kind === 'translation' && !source_voice) {
          return { success: false as const, message: 'source_voice is required for kind=translation.' };
        }
        if (kind === 'translation' && reference_voices?.length) {
          return { success: false as const, message: 'Use source_voice, not reference_voices, for kind=translation.' };
        }
        if (reference_voices?.length && imageMediaIndex != null) {
          return { success: false as const, message: 'Seed Audio reference_voices and image conditioning are mutually exclusive.' };
        }
        if (kind === 'translation' && imageMediaIndex != null) {
          return { success: false as const, message: 'Speech translation cannot use image conditioning.' };
        }
        let translationReference: string[] = [];
        if (kind === 'translation' && source_voice?.type === 'audio_index') {
          const resolved = resolveSeedAudioReferences(ctx.audioAttachments, [source_voice.ref]);
          if (resolved.error) return { success: false as const, message: resolved.error };
          translationReference = resolved.references;
        }
        if (kind === 'translation' && source_voice?.type === 'timeline_media') {
          if (!ctx.explicitMediaIndices.includes(source_voice.media_index)) {
            return {
              success: false as const,
              message: `Source voice extraction only accepts media introduced or explicitly referenced in the current user turn. Ask the user to attach the video or name it as @${source_voice.media_index} / <<<media_${source_voice.media_index}>>>.`,
            };
          }
          const validated = await validateFreshMediaIndex(ctx, source_voice.media_index);
          if (validated.error) return { success: false as const, message: validated.error };
          const mediaUrl = toPublicStorageUrl(ctx.snapshotImages[validated.idx]);
          if (!/^https:\/\//i.test(mediaUrl) || !isVideoUrl(mediaUrl)) {
            return { success: false as const, message: `<<<media_${source_voice.media_index}>>> must be a public timeline video.` };
          }
          if (!ctx.supabase || !ctx.userId) {
            return { success: false as const, message: 'Source voice extraction requires an authenticated project workspace.' };
          }
          try {
            const materialized = await materializeSeedAudioReference({
              mediaUrl,
              ranges: source_voice.ranges.map(range => ({ startSec: range.start_sec, endSec: range.end_sec })),
              supabase: ctx.supabase,
              userId: ctx.userId,
              projectId: ctx.projectId,
            });
            translationReference = [materialized.audioUrl];
          } catch (error) {
            return {
              success: false as const,
              message: `Failed to extract source voice: ${error instanceof Error ? error.message : String(error)}`,
            };
          }
        }
        const resolvedReferences = kind === 'translation'
          ? { references: translationReference }
          : resolveSeedAudioReferences(ctx.audioAttachments, reference_voices);
        if (resolvedReferences.error) {
          return { success: false as const, message: resolvedReferences.error };
        }
        let imageUrls: string[] | undefined;
        if (imageMediaIndex != null) {
          if (!ctx.explicitMediaIndices.includes(imageMediaIndex)) {
            return {
              success: false as const,
              message: `Image conditioning only accepts media introduced or explicitly referenced in the current user turn. Ask the user to attach the still image or name it as @${imageMediaIndex} / <<<media_${imageMediaIndex}>>>; selected Timeline state is never inherited.`,
            };
          }
          const validated = await validateFreshMediaIndex(ctx, imageMediaIndex);
          if (validated.error) return { success: false as const, message: validated.error };
          const imageUrl = toPublicStorageUrl(ctx.snapshotImages[validated.idx]);
          if (!/^https:\/\//i.test(imageUrl) || isVideoUrl(imageUrl)) {
            return {
              success: false as const,
              message: `<<<media_${imageMediaIndex}>>> must be a still image with a public HTTPS URL before it can be used by Seed Audio.`,
            };
          }
          imageUrls = [imageUrl];
        }
        const result = await createAudio({
          requestId: stableDraftPromotionSnapshotId({
            projectId: ctx.projectId, agentRunId: ctx.agentRunId || options?.toolCallId || crypto.randomUUID(),
            designPath: 'audio:' + JSON.stringify({ inputEpoch: ctx.execution?.inputEpoch, kind, instrumental, target_language, translated_script, prompt, duration_seconds, model, resolvedReferences, imageUrls, title, pitch_rate, speech_rate, loudness_rate, sample_rate, format }),
          }),
          kind,
          instrumental: kind === 'music' ? instrumental : undefined,
          prompt,
          targetLanguage: target_language,
          translatedScript: translated_script,
          durationSeconds: duration_seconds,
          audioReferences: resolvedReferences.references,
          imageUrls,
          speechRate: speech_rate,
          loudnessRate: loudness_rate,
          pitchRate: pitch_rate,
          format,
          sampleRate: sample_rate,
          title,
          model,
          supabase: ctx.supabase,
          userId: ctx.userId,
          projectId: ctx.projectId,
        });
        if (!result.success) return result;
        const assetLabel = kind === 'voiceover' ? 'voiceover master' : kind === 'translation' ? 'translated voice master' : kind === 'mixed' ? 'unified soundtrack' : kind === 'music' ? 'music' : 'audio';
        const generated = result.takes?.length ? result.takes : result.audioUrl ? [{
          audioUrl: result.audioUrl,
          providerAudioUrl: result.providerAudioUrl || result.audioUrl,
          duration: result.duration ?? 0,
          title: result.title || title || 'Generated audio',
          tags: '',
          trackIndex: result.trackIndex,
        }] : [];
        const ids = await generatedTrackIds(ctx, generated.map(take => take.audioUrl));
        const takes = generated.map(take => ({
          ...take,
          audioIndex: addAudioAttachment(ctx, {
            audioUrl: take.audioUrl,
            compositionAudioId: ids?.get(take.audioUrl) ?? undefined,
            title: take.title,
            duration: take.duration,
            trackIndex: take.trackIndex,
            kind,
          }),
        }));
        if (takes.length) {
          const [primary, ...alternates] = takes;
          result.message = [
            result.message,
            `Default ${assetLabel}: <<<audio_${primary.audioIndex}>>> ${primary.audioUrl}`,
            ...alternates.map((take, index) => `Alternate take ${index + 2}: <<<audio_${take.audioIndex}>>> ${take.audioUrl} (shown to the user as a selectable card; use it only if the user picks it)`),
            'For Remotion, put the default Audio Index marker in a composition prop and pass it to <Audio src>.',
            kind === 'voiceover' || kind === 'translation' || kind === 'mixed'
              ? 'If this asset contains speech, call transcribe_audio with expected_sections and the Composition fps before Storyboard or run_code.'
              : '',
          ].filter(Boolean).join('\n');
        }
        if (result.billing) {
          deductAudioCredits(ctx.userId ?? '', result.billing)
            .catch(e => console.error('[billing] generate_audio deduct error:', e));
        }
        return { ...result, takes };
      },
      toModelOutput({ output }: { output: any }) {
        return {
          type: 'content' as const,
          value: [{ type: 'text' as const, text: formatGeneratedAudioForModel('generate_audio', output) }],
        };
      },
    });
}

export function createTools(ctx: AgentContext, runtime: AgentModelRuntime, locale?: string, durableVisionBridge = false) {
  let videoSubmissionTail: Promise<void> = Promise.resolve();
  const serializeVideoSubmission = async <T>(operation: () => Promise<T>): Promise<T> => {
    const previousSubmission = videoSubmissionTail;
    let releaseSubmission: () => void = () => undefined;
    videoSubmissionTail = new Promise<void>((resolve) => {
      releaseSubmission = resolve;
    });
    await previousSubmission;
    try {
      return await operation();
    } finally {
      releaseSubmission();
    }
  };

    const scope: AgentToolFactoryScope = {
    ctx,
    runtime,
    locale,
    durableVisionBridge,
    serializeVideoSubmission,
    compositionSourcesWrittenInRun: new Map(),
  };

const tools = preserveOptionalToolFields({
    ...getAgentProviderTools(runtime),
    query_model_prices: createModelPriceTool(),
    generate_image: createGenerateImageTool(scope),
    decompose_image: createDecomposeImageTool(scope),
    separate_svg_layer: createSeparateSvgLayerTool(scope),
    get_layerize_status: createDecomposeImageTool(scope, true),

    generate_animation: createGenerateAnimationTool(scope),
    inspect_retake: createInspectRetakeTool(scope),
    retake_video: createRetakeVideoTool(scope),

    upscale_video: createUpscaleVideoTool(scope),

    analyze_image: createAnalyzeImageTool(scope),

    analyze_video: createAnalyzeVideoTool(scope),

    transcribe_audio: createTranscribeAudioTool(scope),

    prepare_visual_asset: createPrepareVisualAssetTool(scope),

    execution_checkpoint: createExecutionCheckpointTool(scope),

    studio_run: createStudioRunTool(scope),

    publish_draft: createPublishDraftTool(scope),
    inspect_element: createInspectElementTool(scope),
    edit_element: createEditElementTool(scope),

    materialize_media: createMaterializeMediaTool(scope),

    preview_frame: createPreviewFrameTool(scope),

    rotate_camera: createRotateCameraTool(scope),

    // ── Workspace tools ─────────────────────────────────────────────────────

    list_files: createListFilesTool(scope),

    read_file: createReadFileTool(scope),

    write_code_file: createWriteCodeFileTool(scope),

    write_file: createWriteFileTool(scope),

    delete_file: createDeleteFileTool(scope),

    run_code: createRunCodeTool(scope),

    generate_audio: createGenerateAudioTool(scope),
    get_audio_status: tool({
      description: 'Recover an existing Seed Audio 1.5 project task by its request ID after an interrupted wait. Check once. If processing continues, give the user the request ID and finish the turn. The project receives the completed track in the background.',
      inputSchema: z.object({ request_id: z.string().uuid() }),
      execute: async ({ request_id }) => {
        if (!ctx.userId) return { success: false, message: 'An authenticated project is required.' };
        const { getSeed15 } = await import('./seed-audio15-jobs');
        const job = await getSeed15({ userId: ctx.userId, projectId: ctx.projectId }, request_id);
        const track = job.tracks?.[0];
        if (!track || job.status !== 'completed') return job;
        const ids = await generatedTrackIds(ctx, [track.audioUrl]);
        const audioIndex = addAudioAttachment(ctx, {
          compositionAudioId: ids?.get(track.audioUrl) ?? undefined,
          audioUrl: track.audioUrl, title: track.title, duration: track.duration, trackIndex: job.firstTrackIndex,
        });
        return { ...job, ...track, success: true, trackIndex: job.firstTrackIndex, audioIndex };
      },
    }),

  }, runtime.spec.provider);
  if (ctx.corePromptMode === 'legacy') {
    tools.generate_animation.description = legacyVideoTool;
    tools.run_code.description = legacyCodingTool;
  }
  if (ctx.selectedElement) {
    // Selection is an execution boundary, not just prompt advice. An unsuccessful
    // content draft cannot bypass it through run_code or unrelated generation.
    const allowed = new Set(['inspect_element', 'edit_element', 'separate_svg_layer', 'preview_frame', 'publish_draft', 'read_file', 'list_files', 'execution_checkpoint', 'analyze_image', 'materialize_media']);
    return Object.fromEntries(Object.entries(tools).filter(([name]) => allowed.has(name))) as typeof tools;
  }
  // Ordinary chat/CLI retains its existing surface. Selection-only tools must
  // not invite an edit without a real canvas target.
  return Object.fromEntries(Object.entries(tools).filter(([name]) => name !== 'inspect_element' && name !== 'edit_element')) as typeof tools;
}

/** Keep tool prompt telemetry independent from the Agent runner module. */
function estTokens(chars: number): number {
  return Math.round(chars / 3.5);
}

/** Log tool description sizes — call after createTools. */

export function logToolSizes(tools: Record<string, any>): number {
  const entries = Object.entries(tools)
    .map(([name, t]) => ({ name, chars: (t?.description || '').length }))
    .sort((a, b) => b.chars - a.chars);
  const total = entries.reduce((s, e) => s + e.chars, 0);
  const top = entries.slice(0, 5)
    .map(e => `${e.name}=${e.chars}`)
    .join(' ');
  console.log(
    `[agent-prompt] tools count=${entries.length} totalDescChars=${total} (~${estTokens(total)} tokens)  top: ${top}`
  );
  return total;
}
