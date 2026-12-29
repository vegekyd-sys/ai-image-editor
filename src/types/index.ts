export type EditableType = 'text' | 'image' | 'video';

export interface EditableField {
  id: string;           // data-editable value, e.g. "title"
  type: EditableType;
  label: string;        // UI label, e.g. "标题"
  propKey: string;      // prop key for text content, e.g. "title"
  source?: 'literal' | 'svg'; // compiler-promoted text or native SVG layer
  trimBeforePropKey?: string; // video trim start, in frames
  trimAfterPropKey?: string;  // video trim end, in frames
}

export interface DesignPayload {
  layerizeManifestPath?: string;
  __makaronEditableRevision?: number;
  elementEdit?: import("@/lib/editor/element-edit").ElementEditReceipt;
  /** Explicit inset treatment; otherwise source-led compositions use primary footage. */
  videoLayout?: 'primary' | 'inset';
  code: string;
  width: number;
  height: number;
  props?: Record<string, unknown>;
  animation?: { fps: number; durationInSeconds: number; format?: string };
  editables?: EditableField[];
  /** Explicit, persisted legacy font migrations. Never inferred at render time. */
  fontSubstitutions?: Record<string, string>;
}

export interface WebSearchSource {
  id: string;
  url: string;
  title?: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  image?: string;        // base64 data URL (single image, e.g. generate_image result)
  images?: string[];     // multiple images (e.g. preview_frame captures)
  imageCaptions?: string[]; // optional labels for images, e.g. captured video frame time
  editPrompt?: string;   // the English editPrompt sent to generate_image (for transparency)
  editModel?: string;    // which model generated the image ('gemini' | 'qwen')
  editInputImages?: string[]; // images passed to Gemini as input (1 = normal, 2 = face restoration)
  design?: DesignPayload; // Remotion design from run_code
  thinking?: string[];   // Agent's reasoning/thinking segments (one per thinking round)
  sources?: WebSearchSource[]; // public web sources cited during this response
  timestamp: number;
  projectId?: string;
}

export interface ChatRequest {
  sessionId: string;
  message: string;
  image?: string;       // base64 for image (upload or current)
  wantImage?: boolean;  // request image generation
  aspectRatio?: string; // for recomposition edits
  reset?: boolean;      // reset session (new image upload)
}

export interface Tip {
  emoji: string;       // 1 emoji representing the edit
  label: string;       // short Chinese title (max ~10 chars)
  desc: string;        // 1-2 line Chinese description of what the edit does
  editPrompt: string;  // detailed English prompt for image generation
  category: 'enhance' | 'creative' | 'wild' | 'captions'; // tip category
  tipKey?: string;     // unique key within snapshot (category-N), used for dedup instead of label
  aspectRatio?: string; // target aspect ratio for recomposition (e.g. "4:5", "1:1", "16:9")
  previewImage?: string;    // original result URL or legacy data URL
  previewDisplayImage?: string; // transient WebP for cards and draft display
  previewStatus?: 'pending' | 'generating' | 'done' | 'error' | 'none';
}

export interface ChatResponse {
  text: string;
  tips: Tip[];
  image?: string; // base64 edited image (if generated)
}

export interface PhotoMetadata {
  takenAt?: string;    // e.g. "2024年12月25日 下午14:30"
  location?: string;   // e.g. "台北市信义区, 台湾"
  raw?: {
    lat?: number;
    lng?: number;
    datetime?: string;
  };
  /** Image transport metadata. Stored with the snapshot so alpha survives
   * reloads and can inform Agent routing, previews, Canvas, and exports. */
  imageMimeType?: string;
  /** Original URL saved by the external image importer. */
  externalImageSourceUrl?: string;
  hasAlpha?: boolean;
  transparentRatio?: number;
  generationBackground?: 'auto' | 'opaque' | 'transparent';
  /** Per-generation prompt shared only by images from the same request. */
  imageGeneration?: {
    id: string;
    prompt: string;
    model: string;
    inputImages?: string[];
    provider?: string;
    providerModel?: string;
    imageResolution?: string;
    aspectRatio?: string;
    background?: import('@/lib/models/types').ImageBackground;
    promptKind?: 'submitted' | 'brief';
    imageQuality?: import('@/lib/models/types').ImageQuality;
    imageReasoningEffort?: import('@/lib/models/types').ImageReasoningEffort;
    outputFormat?: import('@/lib/models/types').ImageOutputFormat;
    frameCount?: number;
    frameDurationMs?: number;
    gifFrameSize?: import('@/lib/models/types').GifFrameSize;
  };
  /** Exact submitted MJ payload, persisted with every candidate for prompt transparency. */
  midjourneyGeneration?: {
    prompt: string;
    taskId: string;
    quality: 'standard' | 'hd';
    speed: 'fast' | 'draft';
  };
}

// ── Annotation types ──
export interface BrushData { points: { x: number; y: number }[] }
export interface RectData { x: number; y: number; w: number; h: number }
export interface TextData { x: number; y: number; text: string; fontSize: number; textColor?: string; bgColor?: string }
export interface AnnotationEntry {
  id: string;
  type: 'brush' | 'rect' | 'text';
  data: BrushData | RectData | TextData;
  color: string;
  lineWidth: number;
}

export interface Snapshot {
  id: string;
  image: string;          // base64
  tips: Tip[];            // tips associated with this image version
  messageId: string;      // assistant message ID for chat scroll targeting
  imageUrl?: string;      // Supabase Storage URL (persisted)
  previewDisplayImage?: string; // transient Tips frame for immediate display after committing
  description?: string;   // agent's analysis of this image (auto-generated, persisted)
  metadata?: PhotoMetadata; // EXIF metadata (location, time)
  type?: 'original' | 'edit' | 'reference' | 'video';
  design?: DesignPayload;
  designPath?: string;
  designLoadFailed?: boolean;
  videoMeta?: VideoMeta;
}

export interface Project {
  id: string;
  userId: string;
  title: string;
  coverUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DbSnapshot {
  id: string;
  project_id: string;
  image_url: string;
  tips: Tip[];
  message_id: string;
  sort_order: number;
  created_at: string;
  description?: string;
  type?: string;
  design_path?: string;
  video_meta?: VideoMeta;
  metadata?: PhotoMetadata;
}

export interface DbMessage {
  id: string;
  project_id: string;
  role: 'user' | 'assistant';
  content: string;
  has_image: boolean;
  created_at: string;
}

export type VideoModel = string
export type VideoResolution = '4k-hdr' | '360p' | '480p' | '720p' | '768p' | '1080p' | '2k' | '4k' | 'auto'
export type VideoAspectRatio = 'auto' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | '3:2' | '2:3'

export interface TranscriptWord {
  text: string;
  startMs: number | null;
  endMs: number | null;
  confidence?: number | null;
}

export interface TranscriptUtterance {
  text: string;
  startMs: number | null;
  endMs: number | null;
  speaker?: string;
  words?: TranscriptWord[];
}

export interface VideoTranscript {
  provider: string;
  model: string;
  resourceId?: string;
  requestId?: string;
  text: string;
  durationMs: number | null;
  utterances: TranscriptUtterance[];
  sourceUrl?: string;
  extractedAudio?: boolean;
  createdAt?: string;
}

export interface ArtifactCompletionAction {
  label: string;
  prompt: string;
  description?: string;
  policy?: 'confirm' | 'auto';
}

/**
 * Internal non-destructive representation of a bounded interval in an
 * externally hosted source video. Public inputs use source_url + start + end.
 */
export interface VideoSourceRange {
  source_url: string;
  start_sec: number;
  end_sec: number;
}

export interface VideoMeta {
  generateAudio?: boolean;
  imageWorkflow?: 'reference-to-video' | 'image-to-video';
  draftExpiresAt?: number;
  draftTaskId?: string;
  retake?: { start: number; end: number; sourceUrl: string; audioMode?: 'original' | 'generated'; inputDuration?: number; generationDuration?: number };
  /** Explicit provenance for source uploads vs agent/provider outputs. */
  origin?: 'source-upload' | 'external-range' | 'generated';
  taskId: string | null;
  videoUrl: string | null;
  providerUrl?: string;
  videoPath?: string;
  prompt: string;
  sourceSnapshotIds: string[];
  sourceUrls: string[];
  status: 'processing' | 'completed' | 'failed' | 'abandoned';
  duration: number | null;
  model: VideoModel;
  resolution?: VideoResolution;
  aspectRatio?: VideoAspectRatio;
  providerModel?: string;
  providerMode?: string;
  /** Actual transport used when a product model can route through a subscription or API. */
  provider?: string;
  /** Provider operation used to create this snapshot. */
  operation?: 'generate' | 'edit' | 'extend';
  providerCostUsd?: number;
  pipelineStage?: string;
  baseVideoUrl?: string;
  enhancementStatus?: 'processing' | 'completed' | 'failed';
  requestedResolution?: VideoResolution;
  /** EvoLink output moderation. False records an explicit Seedance Mature Mode request. */
  contentFilter?: boolean;
  createdAt?: string;
  error?: string;
  width?: number;
  height?: number;
  creditsCharged?: number;
  billingQuote?: import('@/lib/billing/media-pricing').MediaQuote;
  refunded?: boolean;
  transcript?: VideoTranscript;
  completionActions?: ArtifactCompletionAction[];
  /** Exact original-source interval represented by this Media List item. */
  sourceRange?: VideoSourceRange;
}


export interface ProjectAnimation {
  retake?: VideoMeta['retake'];
  id: string;
  projectId: string;
  taskId: string | null;
  videoUrl: string | null;
  prompt: string;
  snapshotUrls: string[];
  imageUrl?: string;
  status: 'processing' | 'completed' | 'failed' | 'abandoned';
  duration?: number | null;
  createdAt: string;
  videoModel?: VideoModel;
  videoResolution?: VideoResolution;
  videoAspectRatio?: VideoAspectRatio;
  error?: string;
}
