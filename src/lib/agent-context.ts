/**
 * Server-side prompt context builder for Makaron Agent.
 *
 * Builds the same context blocks that Editor.tsx constructs on the frontend,
 * but from DB queries. This enables headless agent execution (CLI, MCP, API)
 * without any frontend dependency.
 *
 * Frontend-only context (annotation, draft warnings) is passed via options.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ModelMessage } from 'ai';
import type { AgentModelProvider } from './agent-models';
import {
  selectNativeVisionImages,
  type NativeVisionImageInput,
} from './agent-image-analysis';
import { prepareAgentImageTransport } from './agent-image-transport';
import type { DesignPayload, Tip } from '@/types';
import * as workspace from './workspace';
import { buildModelHistoryFromRows, type DbToolHistoryRow } from './agentToolHistory';
import { formatVideoMediaSpec } from './media-aspect';
import { loadCompositionDraft } from './composition-draft';
import { createProjectAudioUrlChecker } from './composition-audio.server';
import { projectAudioIdPattern } from './composition-audio';
import { loadInterruptedAgentCheckpoint } from './agent-interruption-checkpoint';
import { resolveExplicitTurnMediaIndices } from './media-provenance';
import { formatSourceRangeHint, sourceRangeFromVideoMeta } from './media-source-range';
import { WorkspaceStudioRunStore } from './studio-run';
import {
  buildTypedCompactionMessage,
  formatDurableExecutionSnapshot,
  getAgentContextPolicy,
  normalizeExecutionSnapshot,
  selectModelHistoryWithinBudget,
  type AgentContextPolicy,
  type ContextSelectionStats,
  type DurableExecutionSnapshot,
} from './agent-execution';

export interface AudioAttachmentContext {
  audioUrl: string;
  compositionAudioId?: string;
  title?: string;
  duration?: number;
  trackIndex?: number;
  /** Generated audio intent (voiceover, music, mixed, ...) read from the project_music `kind:` tag. */
  kind?: string;
}

export interface PromptContextOptions {
  /** 0-based index of the snapshot the user is viewing. Defaults to last. */
  currentSnapshotIndex?: number;
  /** User's text message */
  userMessage: string;
  /** Frontend-only: image has annotations drawn by user */
  hasAnnotation?: boolean;
  /** Frontend-only: viewing a tip draft preview */
  isDraft?: boolean;
  /** Number of attached reference images */
  referenceImageCount?: number;
  /** Number of just-uploaded videos (for context hint with media index) */
  uploadedVideoCount?: number;
  /** Number of timeline items created by the user's current upload batch. */
  turnMediaCount?: number;
  /** Exact snapshot ids created by the current upload batch. */
  turnMediaSnapshotIds?: string[];
  /** Audio references for this turn. Not part of Timeline Media Index. */
  audioAttachments?: AudioAttachmentContext[];
  /** Run being created for this request; excluded when locating a prior checkpoint. */
  currentRunId?: string | null;
  /** Durable execution id. agent_runs remains the shared CLI/CUI execution id. */
  executionRunId?: string | null;
  /** Model-aware context policy. Defaults to the conservative 200K policy. */
  contextPolicy?: AgentContextPolicy;
  /** Resolved model id used to validate provider-native compaction state. */
  agentModelId?: string;
  /** Resolved provider used to reject incompatible provider-native state. */
  agentModelProvider?: AgentModelProvider;
  /** Whether the resolved Agent can receive image parts in its own request. */
  supportsImageInput?: boolean;
  /** Durable server attempt after attempt 1. It retains the same conversation history. */
  durableContinuation?: boolean;
  /** Trusted run objective already loaded by the durable worker. */
  executionObjective?: string;
  /** Trusted acceptance criteria already loaded by the durable worker. */
  executionAcceptanceCriteria?: unknown;
}

export interface PromptContextResult {
  fullPrompt: string;
  /** Prior user/assistant turns (excluding the current user prompt).
   *  Passed to streamText as the messages[] prefix so the model sees a real
   *  multi-turn conversation — required for per-turn cachePoint (B7). */
  history: ModelMessage[];
  snapshotImages: string[];
  currentSnapshotIndex: number;
  currentDesign?: DesignPayload;
  currentDesignPath?: string;
  recoverableDesignPath?: string;
  /** Project-scoped audio refs available as audio_1, audio_2, ... (not media_N). */
  audioAttachments: AudioAttachmentContext[];
  /** Timeline media explicitly introduced or referenced by the current user turn. */
  explicitMediaIndices: number[];
  /** Still images attached directly to the selected multimodal Agent request. */
  nativeVisionImages: NativeVisionImageInput[];
  executionSnapshot?: DurableExecutionSnapshot;
  /** Persisted Studio workflow context for model guidance only. */
  activeStudioWorkflowStage?: string;
  historyForProviderSwitch?: () => ModelMessage[];
  toolCallRuns?: Map<string, string | null>;
  applicationCompaction?: import('./agent-history-compaction').ApplicationCompaction;
  contextStats: ContextSelectionStats;
  /** Latest persisted input row represented by this context. */
  historyBoundary?: string;
}

interface DbSnapshot {
  id: string;
  image_url: string;
  description?: string;
  type?: string;
  design_path?: string;
  tips: Tip[];
  sort_order: number;
  video_meta?: Record<string, unknown>;
  metadata?: import('@/types').PhotoMetadata;
}

const GENERIC_MEDIA_DESCRIPTIONS = new Set([
  'video snapshot',
  'user-uploaded reference image',
  'original upload',
  '原图',
  '[video]',
]);

function hasVerifiedMediaDescription(description?: string): boolean {
  const normalized = description?.trim().toLowerCase();
  return Boolean(normalized && !GENERIC_MEDIA_DESCRIPTIONS.has(normalized));
}

function compactMediaEvidence(value: string, maxChars: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

async function buildVerifiedTurnMediaEvidence(
  snapshots: DbSnapshot[],
  requestedCount: number | undefined,
  requestedSnapshotIds: string[] | undefined,
  supabase: SupabaseClient,
  userId: string,
  supportsImageInput = false,
): Promise<string> {
  const batch = selectTurnMediaBatch(snapshots, requestedCount, requestedSnapshotIds);
  if (!batch.length) return '';

  const preflightStartedAt = Date.now();
  const evidenceBatch = batch
    // Multimodal Agents inspect still images directly. Raw video is not part of
    // their image input contract, so video evidence continues through Gemini.
    .filter(({ snapshot }) => !supportsImageInput || snapshot.type === 'video');
  if (!evidenceBatch.length) return '';

  let analyzersPromise: Promise<typeof import('./gemini')> | undefined;
  const loadAnalyzers = () => (analyzersPromise ??= import('./gemini'));
  await Promise.all(evidenceBatch.map(async ({ snapshot, mediaIndex }) => {
    const itemStartedAt = Date.now();
    if (hasVerifiedMediaDescription(snapshot.description)) {
      console.info(`[turn-media-preflight] media_${mediaIndex} cached in ${Date.now() - itemStartedAt}ms`);
      return;
    }
    try {
      const { analyzeImageContent, analyzeVideoContent } = await loadAnalyzers();
      const isVideo = snapshot.type === 'video';
      const videoMeta = snapshot.video_meta as Record<string, unknown> | undefined;
      const source = isVideo
        ? (typeof videoMeta?.videoUrl === 'string' ? videoMeta.videoUrl : snapshot.image_url)
        : snapshot.image_url;
      if (!source) throw new Error('media source is missing');

      const analysis = isVideo
        ? await analyzeVideoContent(
            source,
            'Describe the entire video chronologically for a creative editor in at most 900 characters. Cover every scene and its useful actions, subjects, setting, notable text, framing, mood, and audio/dialogue. Reserve space for the final scene: explicitly compare the opening and ending. Use compact time ranges and concrete visual facts; no introduction, repetition, or editing recommendations.',
            userId,
          )
        : await analyzeImageContent(
            source,
            'Describe subjects, setting, action, composition, visible text, mood, and distinctive details that matter when using this image in a video. Be concise but specific.',
            userId,
          );
      const description = compactMediaEvidence(analysis, isVideo ? 900 : 600);
      if (!description) throw new Error('analyzer returned an empty description');
      snapshot.description = description;
      const { error } = await supabase.from('snapshots').update({ description }).eq('id', snapshot.id);
      if (error) throw error;
      console.info(`[turn-media-preflight] media_${mediaIndex} ${isVideo ? 'video' : 'image'} analyzed in ${Date.now() - itemStartedAt}ms`);
    } catch (error) {
      snapshot.description = `[analysis failed: ${error instanceof Error ? error.message : String(error)}]`;
      console.warn(`[turn-media-preflight] media_${mediaIndex} failed in ${Date.now() - itemStartedAt}ms`, error);
    }
  }));
  console.info(`[turn-media-preflight] completed ${evidenceBatch.length} items in ${Date.now() - preflightStartedAt}ms`);

  return `[Verified current upload ${supportsImageInput ? 'video ' : ''}evidence — ${evidenceBatch.length} item${evidenceBatch.length === 1 ? '' : 's'}]
The media evidence required before Agent planning is listed below. Treat successful descriptions as visual evidence, not filenames or guesses:
${evidenceBatch.map(({ snapshot, mediaIndex }) => {
  const type = snapshot.type === 'video' ? 'video' : 'image';
  return `- <<<media_${mediaIndex}>>> [${type}]: ${snapshot.description || '[analysis missing]'}`;
}).join('\n')}
Use the whole batch as the source set for the user's request. Make an intentional role or selection decision for every item; do not silently collapse the request to the current or first image. If any line says analysis failed, call the matching analyze_image or analyze_video tool before planning.

`;
}

export function buildTurnMediaInspectionContext(
  snapshots: Array<Pick<DbSnapshot, 'type'> & { id?: string }>,
  requestedCount?: number,
  nativeVision = false,
  requestedSnapshotIds?: string[],
): string {
  const turnMedia = selectTurnMediaBatch(snapshots, requestedCount, requestedSnapshotIds);
  const turnMediaCount = turnMedia.length;
  if (turnMediaCount === 0) return '';

  const evidenceInstruction = nativeVision
    ? 'Every still image below is attached to this same Agent request after its matching Media Index marker. Inspect those images directly. Videos are not image attachments; verified video evidence follows below. If video analysis failed or is insufficient for the request, call analyze_video once with all affected media_indices.'
    : 'A verified evidence block for this exact batch follows below; consume every line before deciding how each item contributes.';

  return `[Current upload batch — inspect every item before planning]
The user added ${turnMediaCount} new Media Index item${turnMediaCount === 1 ? '' : 's'} in this turn:
${turnMedia.map(({ snapshot, mediaIndex }) => {
  return `- <<<media_${mediaIndex}>>>: ${snapshot.type === 'video' ? 'video' : 'image'}`;
}).join('\n')}
Do not plan from only the current or first image.
${evidenceInstruction}

`;
}

export function selectTurnMediaBatch<T extends { id?: string }>(
  snapshots: T[],
  requestedCount?: number,
  requestedSnapshotIds?: string[],
): Array<{ snapshot: T; mediaIndex: number }> {
  const requestedIds = new Set((requestedSnapshotIds || []).filter(Boolean));
  if (requestedIds.size > 0) {
    return snapshots.flatMap((snapshot, index) => (
      snapshot.id && requestedIds.has(snapshot.id) ? [{ snapshot, mediaIndex: index + 1 }] : []
    ));
  }
  const count = Math.min(snapshots.length, Math.max(0, Math.floor(requestedCount || 0)));
  const start = snapshots.length - count;
  return snapshots.slice(start).map((snapshot, offset) => ({ snapshot, mediaIndex: start + offset + 1 }));
}

interface DbMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

const CONTEXT_HISTORY_PAGE_SIZE = 1_000;

async function loadAllVisibleMessages(
  supabase: SupabaseClient,
  projectId: string,
): Promise<DbMessage[]> {
  const rows: DbMessage[] = [];
  for (let offset = 0; ; offset += CONTEXT_HISTORY_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('messages')
      .select('id, role, content, created_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true })
      .range(offset, offset + CONTEXT_HISTORY_PAGE_SIZE - 1);
    if (error) throw new Error(`Failed to load Agent message history: ${error.message}`);
    const page = (data ?? []) as DbMessage[];
    rows.push(...page);
    if (page.length < CONTEXT_HISTORY_PAGE_SIZE) return rows;
  }
}

async function loadAllToolHistory(
  supabase: SupabaseClient,
  projectId: string,
  userId: string,
): Promise<DbToolHistoryRow[]> {
  const rows: DbToolHistoryRow[] = [];
  for (let offset = 0; ; offset += CONTEXT_HISTORY_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('agent_tool_history')
      .select('created_at, run_id, step, seq, tool_call_id, tool_name, input, output')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .range(offset, offset + CONTEXT_HISTORY_PAGE_SIZE - 1);
    if (error) throw new Error(`Failed to load Agent tool history: ${error.message}`);
    const page = (data ?? []) as DbToolHistoryRow[];
    rows.push(...page);
    if (page.length < CONTEXT_HISTORY_PAGE_SIZE) return rows;
  }
}

interface DbProjectMusic {
  id?: string;
  audio_url?: string | null;
  suno_audio_url?: string | null;
  stream_audio_url?: string | null;
  duration?: number | null;
  title?: string | null;
  track_index?: number | null;
  status?: string | null;
  tags?: string | null;
}

function generatedAudioKind(tags: string | null | undefined): { kind?: string } {
  const tag = String(tags || '').split(',').map(item => item.trim()).find(item => item.startsWith('kind:'));
  return tag ? { kind: tag.slice(5) } : {};
}

function getUsableAudioUrl(row: DbProjectMusic): string {
  return row.audio_url || row.suno_audio_url || row.stream_audio_url || '';
}

function normalizeAudioAttachment(audio: AudioAttachmentContext, projectRecord: boolean): AudioAttachmentContext | null {
  if (!audio.audioUrl || !/^https?:\/\//.test(audio.audioUrl)) return null;
  return {
    audioUrl: audio.audioUrl,
    ...(projectRecord && audio.compositionAudioId ? { compositionAudioId: audio.compositionAudioId } : {}),
    title: audio.title,
    duration: typeof audio.duration === 'number' && Number.isFinite(audio.duration) ? audio.duration : undefined,
    trackIndex: typeof audio.trackIndex === 'number' && Number.isFinite(audio.trackIndex) ? audio.trackIndex : undefined,
    ...(audio.kind ? { kind: audio.kind } : {}),
  };
}

function mergeAudioAttachments(
  projectAudios: AudioAttachmentContext[],
  turnAudios: AudioAttachmentContext[] | undefined,
): AudioAttachmentContext[] {
  const merged: AudioAttachmentContext[] = [];
  const seen = new Set<string>();
  for (const [index, audio] of [...projectAudios, ...(turnAudios || [])].entries()) {
    const normalized = normalizeAudioAttachment(audio, index < projectAudios.length);
    if (!normalized) continue;
    const key = normalized.audioUrl.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(normalized);
  }
  return merged;
}

function isAgentContinuationRequest(userMessage: string): boolean {
  return /^(?:请)?\s*(?:(?:继续|接着|恢复|重试|续上)(?:\s|$|[，。！？,.!?]|做|改|完成|刚才|之前|前面|上次|原来|原先|此前)|(?:continue|resume|retry)\b)/i.test(userMessage.trim());
}

export function buildAgentRecoveryContext(
  userMessage: string,
  metadata: Record<string, unknown> | null | undefined,
): string {
  const terminal = metadata?.terminal as Record<string, unknown> | undefined;
  const checkpoint = terminal?.checkpoint as Record<string, unknown> | undefined;
  if (!isAgentContinuationRequest(userMessage) || terminal?.recoverable !== true || (!checkpoint?.draftPath && !checkpoint?.studioRunId && !checkpoint?.exportJobId)) return '';
  const draftContext = checkpoint.draftPath
    ? `\ndraft path: ${String(checkpoint.draftPath)}${checkpoint.previewUrl ? `\nlast preview: ${String(checkpoint.previewUrl)}` : ''}`
    : '';
  const studioContext = checkpoint.studioRunId
    ? `\nstudio run id: ${String(checkpoint.studioRunId)}${checkpoint.studioRunStage ? `\ncurrent studio stage: ${String(checkpoint.studioRunStage)}` : ''}${checkpoint.studioRunStatePath ? `\nstudio state path: ${String(checkpoint.studioRunStatePath)}` : ''}`
    : '';
  const streamedCodeContext = checkpoint.streamedCodePath
    ? `\npartial streamed code: ${String(checkpoint.streamedCodePath)} (${Number(checkpoint.streamedCodeChars) || 0} chars)`
    : '';
  const exportContext = checkpoint.exportJobId
    ? `\nexisting MP4 export job: ${String(checkpoint.exportJobId)}${checkpoint.exportStatus ? ` (last verified status: ${String(checkpoint.exportStatus)})` : ''}. Use the existing project's delivery and its current status. Do not create another export for the same draft and do not regenerate its source audio.`
    : '';
  const nextAction = checkpoint.exportJobId
    ? 'Continue delivery from the existing export and give the user a concise final status based on the available results.'
    : checkpoint.studioRunId
    ? 'Call studio_run status first, then read only the persisted script, storyboard, and assets artifacts needed for the current stage. Do not reread skill, prompt, director, component-library, or reference files. In Composition, write numbered source files under <project-id>/drafts/composition-parts and salvage complete definitions from any partial stream. The workspace automatically assembles and autosaves after each write; continue until write_file reports compositionWorkspace.status="ready", then use its designPath directly. Do not restart a monolithic run_code payload or trim to an aggregate source-size target.'
    : 'Read the draft path and apply the pending modification.';
  return `[Recoverable Agent Checkpoint]\nThe previous run stopped before completion, but durable work was saved. Resume from this exact checkpoint; do not recreate the work from the original media.${draftContext}${studioContext}${streamedCodeContext}${exportContext}${checkpoint.lastTool ? `\nlast completed tool: ${String(checkpoint.lastTool)}` : ''}\n${nextAction}${checkpoint.exportJobId ? '' : " Preview and publish the final artifact when that was the user's original request."}\n\n`;
}

export function selectPriorTerminalRun<T extends { id?: string; status?: string }>(
  runs: T[] | null | undefined,
  currentRunId?: string | null,
): T | undefined {
  return runs?.find((row) => (
    row.id !== currentRunId
    && row.status !== 'running'
    && row.status !== 'aborted'
  ));
}

function normalizeLegacyCompositionDescription(description: string | undefined, fallback: string): string {
  if (!description) return fallback;
  const trimmed = description.trim();
  if (trimmed === '[design]' || trimmed === '[design/video]') return fallback;
  if (trimmed === 'still design') return 'still composition';
  return description;
}

function formatTranscriptMediaHint(videoMeta: Record<string, unknown> | undefined): string {
  const transcript = videoMeta?.transcript as Record<string, unknown> | undefined;
  if (!transcript || typeof transcript.text !== 'string' || !transcript.text.trim()) return '';
  const utteranceCount = Array.isArray(transcript.utterances) ? transcript.utterances.length : 0;
  const preview = transcript.text.trim().replace(/\s+/g, ' ').slice(0, 180);
  return ` [ASR transcript cached: ${utteranceCount} utterances, "${preview}${transcript.text.length > 180 ? '...' : ''}"]`;
}

export async function buildPromptContext(
  projectId: string,
  supabase: SupabaseClient,
  userId: string,
  options: PromptContextOptions,
): Promise<PromptContextResult> {
  const { userMessage, hasAnnotation, isDraft, referenceImageCount, uploadedVideoCount, audioAttachments } = options;

  // Query snapshots, visible messages, private tool history, and project audio
  // in parallel. Audio is a separate project-scoped index; it never occupies
  // Timeline Media Index slots like <<<media_N>>>.
  const studioRunStore = new WorkspaceStudioRunStore(supabase, userId);
  const executionSnapshotPromise = options.executionRunId && options.durableContinuation
    ? supabase
        .from('agent_context_snapshots')
        .select('content, run_id')
        .eq('run_id', options.executionRunId)
        .neq('kind', 'context_compaction')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });
  const executionRunPromise = options.executionRunId && !options.executionObjective
      ? supabase
        .from('agent_runs')
        .select('objective, prompt, acceptance_criteria')
        .eq('id', options.executionRunId)
        .maybeSingle()
      : Promise.resolve({
          data: options.executionRunId ? {
            objective: options.executionObjective,
            acceptance_criteria: options.executionAcceptanceCriteria,
          } : null,
          error: null,
        });
  const projectCompactionPromise = supabase
    .from('agent_context_snapshots')
    .select('content, run_id, created_at')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .not('provider_compaction', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const snapshotsPromise = Promise.resolve(
    supabase
      .from('snapshots')
      .select('id, image_url, description, type, design_path, tips, sort_order, video_meta, metadata')
      .eq('project_id', projectId)
      .order('sort_order', { ascending: true })
  );
  const mediaEvidencePromise = snapshotsPromise.then(result => buildVerifiedTurnMediaEvidence(
    result.data ?? [], options.turnMediaCount, options.turnMediaSnapshotIds,
    supabase, userId, options.supportsImageInput === true,
  ));
  const imageTransportPromise = snapshotsPromise.then(result => {
    if (!options.supportsImageInput || options.hasAnnotation || options.isDraft) return [];
    const items = result.data ?? [];
    return prepareAgentImageTransport(selectNativeVisionImages(items, {
      supportsImageInput: true,
      currentSnapshotIndex: options.currentSnapshotIndex ?? Math.max(0, items.length - 1),
      explicitMediaIndices: resolveExplicitTurnMediaIndices({
        totalMediaCount: items.length,
        userMessage: options.executionRunId ? `${options.executionObjective || ''}\n${userMessage}` : userMessage,
        turnMediaCount: options.turnMediaCount, referenceImageCount, uploadedVideoCount,
      }),
      turnMediaCount: options.turnMediaCount, turnMediaSnapshotIds: options.turnMediaSnapshotIds,
    }), undefined, options.agentModelId === 'deepseek-flash');
  });
  void imageTransportPromise.catch(() => {});
  // Another context query may reject before this concurrent read completes.
  void mediaEvidencePromise.catch(() => {});
  const [snapshotsRes, messages, toolHistory, musicRes, recoverableDraft, recoverableRunRes, studioRuns, executionSnapshotRes, executionRunRes, projectCompactionRes, verifiedTurnMediaEvidence, preparedImages] = await Promise.all([
    snapshotsPromise,
    loadAllVisibleMessages(supabase, projectId),
    loadAllToolHistory(supabase, projectId, userId),
    supabase
      .from('project_music')
      .select('id, audio_url, suno_audio_url, stream_audio_url, duration, title, track_index, status, tags')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .in('status', ['completed', 'streaming'])
      .order('track_index', { ascending: true })
      .limit(20),
    loadCompositionDraft({ projectId, supabase, userId }),
    supabase
      .from('agent_runs')
      .select('id, status, metadata, started_at')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(10),
    options.durableContinuation
      ? studioRunStore.listRuns(projectId).catch(() => [])
      : Promise.resolve([]),
    executionSnapshotPromise,
    executionRunPromise,
    projectCompactionPromise,
    mediaEvidencePromise,
    imageTransportPromise,
  ]);

  const snapshots: DbSnapshot[] = snapshotsRes.data ?? [];
  const currentSnapshotIndex = options.currentSnapshotIndex ?? Math.max(0, snapshots.length - 1);
  const originMessage = messages[0];
  let isManagedAudio: ReturnType<typeof createProjectAudioUrlChecker> | undefined;
  const projectAudios: AudioAttachmentContext[] = ((musicRes.data ?? []) as DbProjectMusic[])
    .map((row) => {
      const audioUrl = getUsableAudioUrl(row);
      const compositionAudioId = row.status === 'completed' && row.id && projectAudioIdPattern.test(row.id)
        && audioUrl === row.audio_url && (isManagedAudio ??= createProjectAudioUrlChecker({ supabase, projectId, userId }))(audioUrl)
        ? row.id : undefined;
      return {
        audioUrl,
        compositionAudioId,
        title: row.title || undefined,
        duration: typeof row.duration === 'number' ? row.duration : undefined,
        trackIndex: typeof row.track_index === 'number' ? row.track_index : undefined,
        ...generatedAudioKind(row.tags),
      };
    })
    .filter((audio) => !!audio.audioUrl);
  const resolvedAudioAttachments = mergeAudioAttachments(projectAudios, audioAttachments);
  const priorRun = selectPriorTerminalRun(recoverableRunRes.data, options.currentRunId);
  // Skip transport-level aborted/running rows, then use only the nearest true
  // terminal run. A newer completed run still blocks stale failed checkpoints.
  const recoverableMetadata = priorRun?.status === 'failed'
    ? priorRun.metadata as Record<string, unknown> | null | undefined
    : undefined;
  const priorTerminal = recoverableMetadata?.terminal as Record<string, unknown> | undefined;
  const refreshedCheckpoint = priorRun?.id && priorTerminal?.code === 'execution_repeated_interruptions'
    && isAgentContinuationRequest(userMessage)
    ? await loadInterruptedAgentCheckpoint({ supabase, runId: priorRun.id, projectId, userId })
    : undefined;
  const recoveryContext = buildAgentRecoveryContext(userMessage, refreshedCheckpoint
    ? { ...recoverableMetadata, terminal: { ...priorTerminal, checkpoint: refreshedCheckpoint } }
    : recoverableMetadata);
  const activeAgentRunId = options.executionRunId || options.currentRunId;
  const activeStudioRun = activeAgentRunId
    ? studioRuns.find(run => (
        run.agentRunId === activeAgentRunId
        && run.status === 'running'
        && run.currentStage
      ))
    : undefined;
  const activeStudioRunContext = activeStudioRun
    ? `[Active Studio workflow in this Agent Run]\nworkflow invocation id: ${activeStudioRun.id}\ncurrent workflow stage: ${activeStudioRun.currentStage}\nworkflow state path: ${activeStudioRun.projectId}/studio-runs/${activeStudioRun.id}/run.json\nCall studio_run status first, then read only the persisted artifacts required by the current stage. This workflow belongs to Agent Run ${activeAgentRunId}; never search for or adopt another project's active Studio state. Do not reread skill, prompt, director, component-library, or reference files.\n\n`
    : '';
  const executionRow = executionRunRes.data as {
    objective?: string | null;
    prompt?: string | null;
    acceptance_criteria?: unknown;
  } | null;
  const executionObjective = executionRow?.objective || executionRow?.prompt || originMessage?.content || userMessage;
  const resolvedMediaIndices = resolveExplicitTurnMediaIndices({
    totalMediaCount: snapshots.length,
    userMessage: options.executionRunId
      ? `${executionObjective}\n${userMessage}`
      : userMessage,
    turnMediaCount: options.turnMediaCount,
    referenceImageCount,
    uploadedVideoCount,
  });
  const turnMediaIndices = selectTurnMediaBatch(
    snapshots,
    options.turnMediaCount,
    options.turnMediaSnapshotIds,
  ).map(({ mediaIndex }) => mediaIndex);
  const explicitMediaIndices = [...new Set([...turnMediaIndices, ...resolvedMediaIndices])];
  const preparedByIndex = new Map(preparedImages.map(image => [image.mediaIndex, image]));
  const nativeVisionImages = selectNativeVisionImages(snapshots, {
    supportsImageInput: options.supportsImageInput === true,
    currentSnapshotIndex,
    explicitMediaIndices,
    turnMediaCount: options.turnMediaCount,
    turnMediaSnapshotIds: options.turnMediaSnapshotIds,
  }).map(image => preparedByIndex.get(image.mediaIndex) || image);
  const priorSnapshot = executionSnapshotRes.data?.content
    ? normalizeExecutionSnapshot(executionSnapshotRes.data.content, {
        objective: executionObjective,
        currentWorkUnit: 'agent',
        nextAction: 'Continue the unfinished objective from durable project artifacts.',
      })
    : undefined;
  const persistedSnapshot = priorSnapshot && executionSnapshotRes.data?.run_id !== options.executionRunId
    ? {
        ...priorSnapshot,
        objective: executionObjective,
        acceptanceCriteria: Array.isArray(executionRow?.acceptance_criteria)
          ? executionRow.acceptance_criteria.filter((item): item is string => typeof item === 'string')
          : priorSnapshot.acceptanceCriteria,
        currentWorkUnit: 'agent',
        nextAction: 'Start the current request while preserving relevant prior decisions and durable artifacts.',
      }
    : priorSnapshot;
  const executionSnapshot = options.executionRunId
    ? persistedSnapshot ?? normalizeExecutionSnapshot({
        objective: executionObjective,
        acceptanceCriteria: Array.isArray(executionRow?.acceptance_criteria) ? executionRow?.acceptance_criteria : [],
        currentWorkUnit: 'agent',
        nextAction: 'Start the objective and create the first durable artifact before broad exploration.',
      }, {
        objective: executionObjective,
        currentWorkUnit: 'agent',
        nextAction: 'Start the objective.',
      })
    : undefined;
  const projectCompactionSnapshot = projectCompactionRes.data?.content
    ? normalizeExecutionSnapshot(projectCompactionRes.data.content, {
        objective: '',
        currentWorkUnit: 'agent',
        nextAction: 'Continue with the current user request.',
      })
    : undefined;
  const executionContext = formatDurableExecutionSnapshot(executionSnapshot);

  const currentSnap = snapshots[currentSnapshotIndex];

  // Load design from workspace if current snapshot has one (skip for video snapshots —
  // their design_path is only a Remotion playback wrapper, not user-editable code)
  let currentDesign: DesignPayload | undefined;
  const currentSnapIsVideo = currentSnap?.type === 'video';
  let currentDesignPath = currentSnap?.design_path && !currentSnapIsVideo ? currentSnap.design_path : undefined;
  if (currentDesignPath) {
    try {
      const file = await workspace.readFile(currentDesignPath, supabase, userId);
      if (file) currentDesign = JSON.parse(file.content);
    } catch { /* design load failed, continue without */ }
  }

  // An interrupted patch of the composition currently being viewed is newer
  // than its published timeline source, so resume from the autosave. For other
  // selected media, expose only a recovery pointer and keep the timeline source authoritative.
  if (
    currentDesignPath &&
    recoverableDraft?.draft.__makaronDraft.sourceDesignPath === currentDesignPath
  ) {
    currentDesign = recoverableDraft.draft;
    currentDesignPath = recoverableDraft.path;
  }

  // --- Build context blocks (same format as Editor.tsx) ---

  // Photo metadata (location + time) from original snapshot
  const originalMeta = snapshots[0]?.metadata;
  const metaLines: string[] = [];
  if (originalMeta?.takenAt) metaLines.push(`Time: ${originalMeta.takenAt}`);
  if (originalMeta?.location) metaLines.push(`Location: ${originalMeta.location}`);
  const metaContext = metaLines.length > 0
    ? `[Photo Metadata]\n${metaLines.join('\n')}\n\n`
    : '';

  // Description
  const descriptionContext = currentSnap?.description
    ? `[图片分析结果]\n${currentSnap.description}\n\n`
    : '';

  // Conversation history — real AI SDK ModelMessage[] turns, including private
  // sanitized tool call/results. Drop trailing user messages so the current
  // turn's prompt isn't duplicated if the caller already wrote it to DB.
  const compactionSnapshot = projectCompactionSnapshot ?? executionSnapshot;
  const typedCompaction = buildTypedCompactionMessage(
    compactionSnapshot,
    options.agentModelId,
    options.agentModelProvider,
  );
  const compactedThrough = typedCompaction
    ? compactionSnapshot?.providerCompaction?.compactedThrough
    : undefined;
  const historyMessages = compactedThrough
    ? messages.filter(message => message.created_at > compactedThrough)
    : messages;
  const historyTools = compactedThrough
    ? toolHistory.filter(row => row.created_at > compactedThrough)
    : toolHistory;
  const rebuiltHistory = buildModelHistoryFromRows(historyMessages, historyTools, userMessage);
  const toolCallRuns = new Map<string, string | null>();
  for (const row of toolHistory) {
    // Providers can recycle call ids across runs. Ambiguous ids always replay.
    toolCallRuns.set(row.tool_call_id, toolCallRuns.has(row.tool_call_id) ? null : row.run_id ?? null);
  }
  const rawHistory = typedCompaction
    ? [typedCompaction, ...rebuiltHistory]
    : rebuiltHistory;
  const contextPolicy = options.contextPolicy ?? getAgentContextPolicy('default');
  const selectedHistory = selectModelHistoryWithinBudget({
    messages: rawHistory,
    policy: contextPolicy,
    reservedTokens: Math.ceil((executionContext.length + userMessage.length) / 3),
    snapshot: executionSnapshot,
  });
  const history = selectedHistory.messages;

  // Tips
  const currentTips: Tip[] = Array.isArray(currentSnap?.tips) ? currentSnap.tips : [];
  const tipsContext = currentTips.length > 0
    ? `[当前TipsBar中的编辑建议]\n${currentTips.map(t => `- [${t.category}] ${t.emoji} ${t.label}：${t.desc}`).join('\n')}\n\n`
    : '';

  // Snapshot warning (viewing intermediate version)
  const isIntermediateSnapshot = currentSnapshotIndex < snapshots.length - 1;
  const snapshotWarning = isIntermediateSnapshot
    ? `[重要提示] 用户当前正在编辑的是第 ${currentSnapshotIndex + 1} 个版本（共 ${snapshots.length} 个），不是最新版本。对话历史描述的是其他版本的状态，与当前图片无关。请完全以传入的当前图片为准，忽略对话历史中对图片内容的描述。\n\n`
    : '';

  // Snapshot index — emit even for single-snapshot projects so the model always knows
  // at minimum that an image exists (prevents design-from-nothing hallucination).
  const snapshotIndexContext = snapshots.length >= 1
    ? `[Media Index — ${snapshots.length} items]\n${snapshots.map((s, i) => {
        const isRef = s.type === 'reference';
        const isVideo = s.type === 'video';
        const videoMeta = s.video_meta as Record<string, unknown> | undefined;
        const isComposition = !!s.design_path && !isVideo;
        const desc = isVideo
          ? (s.description || (videoMeta?.prompt as string)?.split('\n')[0]?.slice(0, 60) || '[video]')
          : isRef
            ? (s.description || 'Skill reference image')
            : isComposition
              ? normalizeLegacyCompositionDescription(s.description, '[Remotion composition]')
              : i === 0 || snapshots.slice(0, i).every(ss => ss.type === 'reference')
                ? (s.description || '原图 / Original upload')
                : (s.description || '(use analyze_image to see this snapshot)');
        const videoSpec = isVideo ? formatVideoMediaSpec(videoMeta) : '';
        const typeLabel = isVideo
          ? (videoSpec ? `video, ${videoSpec}` : 'video')
          : isRef ? 'reference' : isComposition ? 'composition' : 'image';
        const marker = i === currentSnapshotIndex ? '  ← YOU ARE HERE' : '';
        const videoTag = isVideo && videoMeta?.videoUrl ? ` [video: ${videoMeta.videoUrl}]` : '';
        const sourceRangeTag = isVideo ? formatSourceRangeHint(sourceRangeFromVideoMeta(videoMeta)) : '';
        const transcriptTag = isVideo ? formatTranscriptMediaHint(videoMeta) : '';
        const codePath = s.design_path && !isVideo ? ` [composition code: ${s.design_path}]` : '';
        const alphaTag = s.metadata?.hasAlpha
          ? ' [transparent alpha asset; preserve transparency in later image edits unless the user explicitly asks for a new background]'
          : '';
        return `<<<media_${i + 1}>>> [${typeLabel}]${marker} — ${desc}${alphaTag}${videoTag}${sourceRangeTag}${transcriptTag}${codePath}`;
      }).join('\n')}\n\n`
    : '';

  const mediaDescriptionPolicy = snapshots.length >= 1
    ? options.supportsImageInput
      ? `[Media description policy]\nA specific Media Index description may already contain useful prior evidence. For every still image attached to this request, inspect the pixels directly with your native vision in this same turn; do not call analyze_image to re-fetch an attached image. Use analyze_image only for a different Timeline image whose pixels were not attached and whose description is missing, generic, uncertain, or insufficient for the user's concrete question. Videos still require existing evidence, analyze_video, or preview_frame as appropriate. Never invent details beyond the supplied description or visible media.\n\n`
      : `[Media description policy]\nA specific Media Index description may already contain media analysis supplied by an upload pipeline, asset library, earlier tool call, or another Agent. Treat that description as available evidence regardless of its provider. Read it before choosing tools. Do not call analyze_image or analyze_video merely to restate content already covered there. Analyze only when the description is missing/generic, explicitly uncertain or failed, or the user's question requires a concrete visual detail that the description does not cover. Never invent details beyond the supplied description. Use preview_frame for composition/layout/crop/boundary QA, not to repeat semantic analysis.\n\n`
    : '';

  // Video/composition mode warnings (mutually exclusive)
  const videoWarning = currentSnapIsVideo
    ? `[VIDEO MODE] You are viewing a video. First consume its Media Index description as existing media understanding. Use analyze_video only for missing or uncovered visual scenes/actions. Use transcribe_audio for dialogue, subtitles, word/utterance timestamps, or speech-dependent cuts when exact timing is not already available. Do NOT read or patch its composition code — that is only a playback wrapper.\n\n`
    : '';

  const designWarning = !currentSnapIsVideo && currentDesignPath
    ? `[COMPOSITION MODE] You are viewing a Remotion composition (not a photo). Do NOT call analyze_image — it only shows a static poster frame, not the actual content. Modify the existing composition by using its workspace code path with run_code patch mode.\n\n`
    : '';

  // Composition editable state and path contract. Keep the full code out of the
  // prompt; the agent must use code_path explicitly when patching persisted compositions.
  const designContext = currentDesignPath
    ? `[Current Composition]\npath: ${currentDesignPath}${currentDesign ? `\nwidth: ${currentDesign.width}\nheight: ${currentDesign.height}${currentDesign.animation ? `\nanimation: ${currentDesign.animation.durationInSeconds}s @ ${currentDesign.animation.fps}fps` : ''}` : ''}\nTo modify this composition, call run_code with { type: 'patch', code_path: '${currentDesignPath}', edits: [...] } or { type: 'patch', code_path: '${currentDesignPath}', props: {...} } and runtime: "composition". Use props-only patches for text/data changes. Do not recreate it with render unless the user asks for a new composition.\n${currentDesign?.editables?.length ? `\n[Composition Editable State]\n${currentDesign.editables.map(f =>
        `- ${f.label} (${f.propKey}): "${(currentDesign!.props as Record<string, unknown>)?.[f.propKey] ?? ''}"`
      ).join('\n')}\nUser may have edited these values in the GUI. Preserve/merge current props when patching.\n` : ''}\n`
    : '';

  const recoverableDraftContext = recoverableDraft && recoverableDraft.path !== currentDesignPath
    ? `[Recoverable Composition Draft]\npath: ${recoverableDraft.path}\nsavedAt: ${recoverableDraft.draft.__makaronDraft.savedAt}${recoverableDraft.draft.__makaronDraft.sourceDesignPath ? `\nsource: ${recoverableDraft.draft.__makaronDraft.sourceDesignPath}` : ''}\nThis workspace draft was autosaved by run_code but is not necessarily published to the timeline. Use it when the user asks to continue or recover that composition; otherwise keep the selected Timeline Media authoritative. Pass this exact path as code_path to run_code patch mode, design_path to preview_frame/materialize_media, or read it with read_file.\n\n`
    : '';

  // Frontend-only warnings
  const annotationWarning = hasAnnotation
    ? options.supportsImageInput
      ? `[ANNOTATION MODE] The current annotated image is attached directly to this request. Inspect the red marks with your native vision now, then generate_image (without media_index) to edit THIS image. Do not call analyze_image first and do not switch to another snapshot.\n\n`
      : `[ANNOTATION MODE] The current image has red annotations drawn by the user. You MUST edit THIS image based on the annotations — do NOT use media_index to switch to another snapshot. Call analyze_image first (without media_index) to see the annotations, then generate_image (without media_index) to edit.\n\n`
    : '';

  const draftWarning = isDraft
    ? `[DRAFT PREVIEW MODE] The user is viewing a tip preview (not yet committed). This draft image is NOT in the media index. Omit media_index to edit this draft directly.\n\n`
    : '';

  const isFrameAnchoredVideoEdit = !!(referenceImageCount && /@\d+/.test(userMessage) && /\b\d+:\d{2}\b/.test(userMessage));
  const refContext = referenceImageCount && !isFrameAnchoredVideoEdit
    ? `[用户上传了 ${referenceImageCount} 张参考图，已自动传给 generate_image 工具使用]\n\n`
    : '';

  const frameAnchoredVideoEditContext = isFrameAnchoredVideoEdit
    ? `[Video image reference]\nThe attached image may be a creative reference or a screenshot locator; determine its role from the request. Follow skills/video-edit/SKILL.md for scope routing.\n\n`
    : '';

  const videoUploadContext = uploadedVideoCount && !options.turnMediaCount
    ? (() => {
        const total = snapshots.length;
        const startIdx = total - uploadedVideoCount + 1;
        return `[User uploaded ${uploadedVideoCount === 1 ? 'a video' : `${uploadedVideoCount} videos`} — added to Media Index as <<<media_${startIdx}>>>${uploadedVideoCount > 1 ? ` to <<<media_${total}>>>` : ''}]\n\n`;
      })()
    : '';

  const turnMediaInspectionContext = buildTurnMediaInspectionContext(
    snapshots,
    options.turnMediaCount,
    options.supportsImageInput === true,
    options.turnMediaSnapshotIds,
  );

  const audioAttachmentContext = resolvedAudioAttachments.length
    ? `[Audio Index - not Timeline Media]\n${resolvedAudioAttachments.map((audio, i) => {
        const label = `audio_${i + 1}`;
        const title = audio.title || `Reference audio ${i + 1}`;
        const duration = typeof audio.duration === 'number' ? `, ${formatSecondsForPrompt(audio.duration)}s` : '';
        const track = typeof audio.trackIndex === 'number' ? `, project_music track_index=${audio.trackIndex}` : '';
        const kind = audio.kind ? `, generated kind=${audio.kind}` : '';
        return `<<<${label}>>> [audio] — ${title}${duration}${kind}${track}, ${audio.audioUrl}`;
      }).join('\n')}\nFor Remotion compositions, put the chosen marker in a source prop (e.g. { narrationSrc: "<<<audio_1>>>" }) and use that prop in <Audio>. Keep existing source props when only editing timing or mixing. For same-speaker translation, pass one label to generate_audio as source_voice {type:"audio_index",ref:"audio_1"}; MP3 and WAV are supported. To use one in video generation, mention its marker in story_prompt and pass audio_refs, e.g. story_prompt includes <<<audio_1>>> and audio_refs is ["audio_1"]. Audio markers are not Timeline Media Index items and must not be referenced as <<<media_N>>>.\n\n`
    : '';

  // Assemble
  const fullPrompt = `${executionContext}${recoveryContext}${activeStudioRunContext}${videoWarning}${designWarning}${annotationWarning}${draftWarning}${snapshotWarning}${metaContext}${descriptionContext}${snapshotIndexContext}${mediaDescriptionPolicy}${turnMediaInspectionContext}${verifiedTurnMediaEvidence}${designContext}${recoverableDraftContext}${tipsContext}${refContext}${frameAnchoredVideoEditContext}${videoUploadContext}${audioAttachmentContext}[User request]\n${userMessage}`;

  const snapshotImages = snapshots.map((s) => {
    const videoMeta = s.video_meta as Record<string, unknown> | undefined;
    const videoUrl = typeof videoMeta?.videoUrl === 'string' ? videoMeta.videoUrl : '';
    return s.type === 'video' && videoUrl ? videoUrl : (s.image_url || '');
  });
  const historyBoundary = [...messages, ...toolHistory]
    .map(row => row.created_at)
    .filter(Boolean)
    .sort()
    .at(-1);
  return {
    fullPrompt,
    history,
    snapshotImages,
    currentSnapshotIndex,
    currentDesign,
    currentDesignPath,
    recoverableDesignPath: recoverableDraft?.path,
    audioAttachments: resolvedAudioAttachments,
    explicitMediaIndices,
    nativeVisionImages,
    executionSnapshot,
    activeStudioWorkflowStage: activeStudioRun?.currentStage || undefined,
    contextStats: selectedHistory.stats,
    historyBoundary,
    toolCallRuns,
    historyForProviderSwitch: typedCompaction ? () => buildModelHistoryFromRows(messages, toolHistory, userMessage) : undefined,
    applicationCompaction: compactionSnapshot?.providerCompaction?.application,
  };
}

function formatSecondsForPrompt(seconds: number): string {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1).replace(/\.0$/, '');
}
