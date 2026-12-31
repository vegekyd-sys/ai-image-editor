import { kling45ImageError, kling45ReferenceEndpoint, kling45Provider } from './kling45-contract'
import { REDBERRY, REDBERRY_TURBO, REDBERRY_MODELS, REDBERRY_RATES, TURBO_INPUT, TURBO_OUTPUT, isRedberry } from './redberry-contract'
import { MIO_WAN_MODELS } from './miorouter-models'
import { HAPPYWAN_MODEL, HAPPYWAN_PROVIDER, HAPPYWAN_RATES } from './happywan-contract'
import { selectAutoVideoModel } from '../../packages/makaron-cli/bin/video-duration.mjs'
import { estimateH3MaxReferenceInput } from './h3-max-reference-estimate'

export interface VideoModelCapability {
  id: string
  label: string
  minOutputDuration: number
  maxOutputDuration: number
  supportedDurations?: number[]
  maxReferenceVideoDuration: number
  maxCombinedReferenceAndOutputDuration?: number
  referenceVideoDurationTolerance?: number
  referenceVideoSize?: VideoReferenceSizeCapability
  supportsVideoReference: boolean
  supportsBaseVideoEdit: boolean
  longVideoChunkSeconds: number
  /** Provider hard limit on the final prompt, in JavaScript string length. */
  maxPromptCharacters?: number
  estimatedCostPerSecondUsd?: number
  estimatedInputCostUsdPerImage?: number
  freeImageReferences?: number
  estimatedInputCostUsdPerVideoSecond?: number
  estimatedInputCostUsdPerVideoSecondByResolution?: Partial<Record<VideoResolution, number>>
  maxImageReferences?: number
  maxVideoReferences?: number
  maxAudioReferences?: number
  maxTotalReferences?: number
  /**
   * Image inputs are feature references by default across Makaron. Models that
   * do not accept images must say `none`. A model may declare image-to-video
   * only through an explicit product contract and capability entry.
   */
  defaultImageWorkflow: 'reference-to-video' | 'image-to-video' | 'none'
  supportsExplicitImageToVideo?: boolean
  supportsVideoExtend?: boolean
  supportedResolutions?: VideoResolution[]
  defaultResolution?: VideoResolution
  supportedAspectRatios?: VideoAspectRatio[]
  estimatedCostPerSecondUsdByResolution?: Partial<Record<VideoResolution, number>>
  provider?: 'evolink-seedance26' | 'fal-muse' | 'evolink-kling45' | 'evolink-kling4' | 'kling' | 'seedance' | 'miorouter' | 'grok' | 'google-omni' | 'minimax' | 'fal-h3-max' | 'fal-sync' | 'modelstudio-happywan' | 'piapi' | 'evolink'
  providerModel?: string
  /** Selection policy is exposed with capabilities; live totals still come from quoteVideo. */
  highCostResolutions?: VideoResolution[]
  usagePolicy?: string
  /** Requirements for quoting a selected route, independent of its price amounts. */
  pricing?: {
    publicModel?: string
    basePriceId?: string
    requiresReferenceTariff?: boolean
    requiresSourceFps?: boolean
    requiredVideoInputs?: number
    requiredAudioInputs?: number
    billsSourceDuration?: 'always' | 'edit'
    adaptiveEditDuration?: boolean
  }
}

export type VideoResolution = '4k-hdr' | '360p' | '480p' | '720p' | '768p' | '1080p' | '2k' | '4k'
export type VideoResolutionInput = VideoResolution | 'auto' | null | undefined
export type VideoGenerationOperation = 'generate' | 'edit' | 'extend'
export type VideoImageWorkflow = 'reference-to-video' | 'image-to-video'
export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | '3:2' | '2:3'
export type VideoAspectRatioInput = VideoAspectRatio | 'auto' | null | undefined

export interface VideoGenerationRoute {
  model: string
  label: string
  provider: 'kling' | 'seedance' | 'grok' | 'google-omni' | 'minimax' | 'piapi' | string
  providerModel?: string
  providerMode?: 'std' | 'pro' | '4k'
  resolution: VideoResolution
  estimatedCostPerSecondUsd?: number
  estimatedInputCostUsdPerImage?: number
}

export interface VideoReferenceSizeCapability {
  maxFileSizeMb?: number
  minWidth?: number
  maxWidth?: number
  minHeight?: number
  maxHeight?: number
  minAspectRatio?: number
  maxAspectRatio?: number
  minFramePixels?: number
  maxFramePixels?: number
  description: string
}

export interface VideoReferenceMeta {
  durationSec?: number | null
  width?: number | null
  height?: number | null
  fileSizeBytes?: number | null
}

// Chosen 2026-11-09 after a 12-case blind review of real user requests:
// best quality (avg rank 1.92 of 4) at ~64s median generation time.
const DEFAULT_MODEL_ID = 'kling-4-flash'
export const DEFAULT_VIDEO_REPLICATION_MODEL_ID = 'wan-3.0-prime'
const redberryBase: VideoModelCapability = {
  id: REDBERRY, label: 'Redberry 1.0', minOutputDuration: 2, maxOutputDuration: 15,
  supportedDurations: Array.from({ length: 14 }, (_, i) => i + 2),
  maxReferenceVideoDuration: 45, supportsVideoReference: true, supportsBaseVideoEdit: false,
  maxImageReferences: 7, maxVideoReferences: 10, maxAudioReferences: 10, maxTotalReferences: 27,
  maxPromptCharacters: 25_000, longVideoChunkSeconds: 15,
  referenceVideoSize: { maxFileSizeMb: 200, description: 'MP4/MOV, 24–60 fps, 2–45 seconds, up to 200 MB per clip' },
  defaultImageWorkflow: 'reference-to-video', supportsExplicitImageToVideo: true,
  supportedResolutions: ['720p', '1080p'], defaultResolution: '720p',
  supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
  estimatedCostPerSecondUsdByResolution: REDBERRY_RATES,
  estimatedInputCostUsdPerVideoSecondByResolution: REDBERRY_RATES,
  provider: 'miorouter', providerModel: REDBERRY_MODELS[REDBERRY],
}

export const DEFAULT_VIDEO_REPLICATION_RESOLUTION: VideoResolution = '720p'

const MODEL_CAPABILITIES: Record<string, VideoModelCapability> = {
  'seedance-2.6': {
    id: 'seedance-2.6', label: 'Seedance 2.6', minOutputDuration: 4, maxOutputDuration: 30,
    supportedDurations: Array.from({ length: 27 }, (_, i) => i + 4),
    maxReferenceVideoDuration: 30, supportsVideoReference: true, supportsBaseVideoEdit: true,
    supportsVideoExtend: true, maxImageReferences: 30, maxVideoReferences: 10,
    maxAudioReferences: 10, maxTotalReferences: 50, maxPromptCharacters: 10000,
    defaultImageWorkflow: 'reference-to-video', supportsExplicitImageToVideo: true, longVideoChunkSeconds: 30,
    supportedResolutions: ['720p', '1080p', '4k'], defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    estimatedCostPerSecondUsdByResolution: { '720p': .293, '1080p': .721, '4k': 1.164 },
    estimatedInputCostUsdPerVideoSecondByResolution: { '720p': .176, '1080p': .434, '4k': .716 },
    provider: 'evolink-seedance26', providerModel: 'seedance-2.6-text-to-video',
    highCostResolutions: ['4k'], pricing: { requiresReferenceTariff: true, adaptiveEditDuration: true },
  },
  'seedance-2.6-flash': {
    id: 'seedance-2.6-flash', label: 'Seedance 2.6 Flash', minOutputDuration: 4, maxOutputDuration: 30,
    supportedDurations: Array.from({ length: 27 }, (_, i) => i + 4),
    maxReferenceVideoDuration: 30, supportsVideoReference: true, supportsBaseVideoEdit: true,
    supportsVideoExtend: true, maxImageReferences: 10, maxVideoReferences: 5,
    maxAudioReferences: 5, maxTotalReferences: 20, maxPromptCharacters: 10000,
    defaultImageWorkflow: 'reference-to-video', supportsExplicitImageToVideo: true, longVideoChunkSeconds: 30,
    supportedResolutions: ['720p', '1080p'], defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    estimatedCostPerSecondUsdByResolution: { '720p': .152, '1080p': .304 },
    estimatedInputCostUsdPerVideoSecondByResolution: { '720p': .091, '1080p': .181 },
    provider: 'evolink-seedance26', providerModel: 'seedance-2.6-flash-text-to-video',
    pricing: { requiresReferenceTariff: true, adaptiveEditDuration: true },
  },
  'muse-video-2': {
    id: 'muse-video-2', label: 'Muse Video 2', minOutputDuration: 4, maxOutputDuration: 30,
    supportedDurations: Array.from({ length: 27 }, (_, i) => i + 4),
    maxReferenceVideoDuration: 30, supportsVideoReference: true, supportsBaseVideoEdit: true,
    supportsVideoExtend: true, maxImageReferences: 20, maxVideoReferences: 5,
    maxAudioReferences: 5, maxTotalReferences: 30, maxPromptCharacters: 10_000,
    defaultImageWorkflow: 'reference-to-video', supportsExplicitImageToVideo: true, longVideoChunkSeconds: 30,
    supportedResolutions: ['720p'], defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    estimatedCostPerSecondUsd: .08, estimatedInputCostUsdPerVideoSecond: .08,
    provider: 'fal-muse', providerModel: 'meta/muse-video-2/text-to-video',
  },
  [REDBERRY]: redberryBase,
  [REDBERRY_TURBO]: {
    ...redberryBase, id: REDBERRY_TURBO, label: 'Redberry 1.0 Turbo',
    supportedResolutions: ['720p', '1080p', '4k', '4k-hdr'],
    highCostResolutions: ['4k', '4k-hdr'],
    estimatedCostPerSecondUsdByResolution: TURBO_OUTPUT,
    estimatedInputCostUsdPerVideoSecondByResolution: TURBO_INPUT,
    providerModel: REDBERRY_MODELS[REDBERRY_TURBO],
  },
  [HAPPYWAN_MODEL]: {
    id: HAPPYWAN_MODEL, label: 'HappyWan', minOutputDuration: 2, maxOutputDuration: 45,
    maxReferenceVideoDuration: 45, supportsVideoReference: true, supportsBaseVideoEdit: true,
    supportsVideoExtend: true, maxImageReferences: 50, maxVideoReferences: 10,
    maxAudioReferences: 10, maxTotalReferences: 70, maxPromptCharacters: 20_000,
    referenceVideoSize: { maxFileSizeMb: 100, description: 'MP4/MOV, 24–60 fps, 2–45 seconds, at most 100 MB per clip' },
    defaultImageWorkflow: 'reference-to-video', longVideoChunkSeconds: 45,
    supportedResolutions: ['480p', '720p', '1080p'], defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    estimatedCostPerSecondUsdByResolution: HAPPYWAN_RATES,
    estimatedInputCostUsdPerVideoSecondByResolution: HAPPYWAN_RATES,
    provider: HAPPYWAN_PROVIDER, providerModel: HAPPYWAN_MODEL,
  },
  'kling-4.5': {
    id: 'kling-4.5', label: 'Kling 4.5 Preview', minOutputDuration: 3, maxOutputDuration: 45,
    maxReferenceVideoDuration: 0, supportsVideoReference: false, supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'image-to-video', supportsExplicitImageToVideo: true, longVideoChunkSeconds: 45, maxPromptCharacters: 52000,
    maxImageReferences: 9, maxVideoReferences: 0, maxAudioReferences: 0, maxTotalReferences: 9,
    supportedResolutions: ['480p', '1080p'], defaultResolution: '480p',
    supportedAspectRatios: ['16:9','9:16','1:1','4:3','3:4','21:9'],
    estimatedCostPerSecondUsdByResolution: { '480p': .0594, '1080p': .2214 },
    usagePolicy: 'Text or 1–2 boundary frames by default (EvoLink). Set imageWorkflow=reference-to-video for 1–9 ordered @ImageN references (fal). Quote that workflow separately.',
    provider: 'evolink-kling45', providerModel: 'kling-v4.5-preview-text-to-video',
  },
  'kling-4': {
    id: 'kling-4',
    pricing: { requiresReferenceTariff: true }, label: 'Kling 4.0', minOutputDuration: 3, maxOutputDuration: 30,
    maxReferenceVideoDuration: 30, supportsVideoReference: true, supportsBaseVideoEdit: true,
    referenceVideoSize: { maxFileSizeMb: 200, minWidth: 720, minHeight: 720, maxWidth: 2160, maxHeight: 2160, description: 'MP4/MOV, 720–2160px per side, 24–60fps, 3–30s total, <=200MB per clip' },
    defaultImageWorkflow: 'reference-to-video', longVideoChunkSeconds: 30, maxPromptCharacters: 2500,
    maxImageReferences: 10, maxVideoReferences: 5, maxAudioReferences: 0, maxTotalReferences: 15,
    supportedResolutions: ['720p', '1080p'], defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '21:9'],
    estimatedCostPerSecondUsd: .157, estimatedCostPerSecondUsdByResolution: { '720p': .157, '1080p': .235 },
    provider: 'evolink-kling4', providerModel: 'kling-v4-reference-to-video',
  },
  // EvoLink Kling 4.0 Flash, checked 2026-11-06: same four-route contract as
  // Kling 4.0, but 720p only, 3–20s output and <=20s of reference/source video.
  'kling-4-flash': {
    id: 'kling-4-flash',
    pricing: { requiresReferenceTariff: true }, label: 'Kling 4.0 Flash', minOutputDuration: 3, maxOutputDuration: 20,
    maxReferenceVideoDuration: 20, supportsVideoReference: true, supportsBaseVideoEdit: true,
    referenceVideoSize: { maxFileSizeMb: 200, minWidth: 720, minHeight: 720, maxWidth: 2160, maxHeight: 2160, description: 'MP4/MOV, 720–2160px per side, 24–60fps, 3–20s total, <=200MB per clip' },
    defaultImageWorkflow: 'reference-to-video', longVideoChunkSeconds: 20, maxPromptCharacters: 2500,
    maxImageReferences: 10, maxVideoReferences: 5, maxAudioReferences: 0, maxTotalReferences: 15,
    supportedResolutions: ['720p'], defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '21:9'],
    estimatedCostPerSecondUsd: .094, estimatedCostPerSecondUsdByResolution: { '720p': .094 },
    provider: 'evolink-kling4', providerModel: 'kling-v4-flash-reference-to-video',
  },
  'magi-2.5': {
    id: 'magi-2.5', label: 'MAGI-2.5', minOutputDuration: 4, maxOutputDuration: 30,
    maxReferenceVideoDuration: 30, supportsVideoReference: true, supportsBaseVideoEdit: false,
    referenceVideoSize: { maxFileSizeMb: 200_000_000 / 1024 ** 2, description: 'MP4/MOV, H.264/H.265, 2–30s per clip, ≤30s combined, ≤200 MB per clip' },
    defaultImageWorkflow: 'reference-to-video', supportsExplicitImageToVideo: true, longVideoChunkSeconds: 30,
    supportedDurations: Array.from({ length: 27 }, (_, i) => i + 4),
    maxImageReferences: 50, maxVideoReferences: 10, maxAudioReferences: 10, maxTotalReferences: 70,
    supportedResolutions: ['1080p'], defaultResolution: '1080p',
    supportedAspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    estimatedCostPerSecondUsd: 0.08, estimatedInputCostUsdPerVideoSecond: 0.05,
    provider: 'evolink', providerModel: 'magi-2.5-reference-to-video',
  },
  'magi-2': {
    id: 'magi-2', label: 'MAGI-2', minOutputDuration: 4, maxOutputDuration: 30,
    maxReferenceVideoDuration: 30, supportsVideoReference: true, supportsBaseVideoEdit: false,
    referenceVideoSize: { maxFileSizeMb: 200_000_000 / 1024 ** 2, description: 'MP4/MOV, H.264/H.265, 2–30s per clip, ≤30s combined, ≤200 MB per clip' },
    defaultImageWorkflow: 'reference-to-video', longVideoChunkSeconds: 30,
    maxImageReferences: 10, maxVideoReferences: 5, maxAudioReferences: 5, maxTotalReferences: 20,
    supportedResolutions: ['1080p'], defaultResolution: '1080p',
    supportedAspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    estimatedCostPerSecondUsd: 0.08,
    provider: 'evolink', providerModel: 'magi-2-reference-to-video',
  },
  kling: {
    id: 'kling',
    label: 'Kling',
    minOutputDuration: 5,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 10.5,
    referenceVideoSize: {
      maxFileSizeMb: 200,
      maxFramePixels: 2_086_876,
      description: '<=200MB, resolution <=2K; no documented video resolution lower bound',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: true,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    estimatedCostPerSecondUsd: 0.112,
    estimatedCostPerSecondUsdByResolution: {
      '720p': 0.112,
      '1080p': 0.14,
      '4k': 0.42,
    },
    supportedResolutions: ['720p', '1080p', '4k'],
    defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    provider: 'kling',
    providerModel: 'kling-v3-omni',
  },
  'seedance-fast': {
    id: 'seedance-fast',
    label: 'SeeDance 2.0 Fast',
    minOutputDuration: 4,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 15.5,
    referenceVideoSize: {
      maxFileSizeMb: 50,
      minWidth: 300,
      maxWidth: 6000,
      minHeight: 300,
      maxHeight: 6000,
      minAspectRatio: 0.4,
      maxAspectRatio: 2.5,
      minFramePixels: 409_600,
      maxFramePixels: 2_086_876,
      description: '<=50MB, width/height 300-6000px, aspect 0.4-2.5, frame pixels 409,600-2,086,876',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    estimatedCostPerSecondUsd: 0.161,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.074,
      '720p': 0.161,
    },
    supportedResolutions: ['480p', '720p'],
    defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    provider: 'seedance',
    providerModel: 'seedance-2.0-fast-reference-to-video',
  },
  'seedance-mini': {
    id: 'seedance-mini',
    label: 'SeeDance 2.0 Mini',
    minOutputDuration: 4,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 15.5,
    referenceVideoSize: {
      maxFileSizeMb: 50,
      minWidth: 300,
      maxWidth: 6000,
      minHeight: 300,
      maxHeight: 6000,
      minAspectRatio: 0.4,
      maxAspectRatio: 2.5,
      minFramePixels: 409_600,
      maxFramePixels: 2_086_876,
      description: '<=50MB, width/height 300-6000px, aspect 0.4-2.5, frame pixels 409,600-2,086,876',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    estimatedCostPerSecondUsd: 0.056,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.056,
      '720p': 0.12,
    },
    supportedResolutions: ['480p', '720p'],
    defaultResolution: '480p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    provider: 'seedance',
    providerModel: 'seedance-2.0-mini-reference-to-video',
  },
  seedance: {
    id: 'seedance',
    label: 'SeeDance 2.0',
    minOutputDuration: 4,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 15.5,
    referenceVideoSize: {
      maxFileSizeMb: 50,
      minWidth: 300,
      maxWidth: 6000,
      minHeight: 300,
      maxHeight: 6000,
      minAspectRatio: 0.4,
      maxAspectRatio: 2.5,
      minFramePixels: 409_600,
      maxFramePixels: 2_086_876,
      description: '<=50MB, width/height 300-6000px, aspect 0.4-2.5, frame pixels 409,600-2,086,876',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    estimatedCostPerSecondUsd: 0.199,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.092,
      '720p': 0.199,
      '1080p': 0.496,
    },
    supportedResolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    provider: 'seedance',
    providerModel: 'seedance-2.0-reference-to-video',
  },
  'seedance-2.5': {
    id: 'seedance-2.5',
    pricing: { publicModel: 'seedance-2.5-native', requiresReferenceTariff: true, billsSourceDuration: 'edit', adaptiveEditDuration: true },
    label: 'Seedance 2.5',
    minOutputDuration: 4,
    maxOutputDuration: 30,
    maxReferenceVideoDuration: 30,
    referenceVideoDurationTolerance: 0.5,
    referenceVideoSize: {
      maxFileSizeMb: 200,
      minWidth: 300,
      maxWidth: 6000,
      minHeight: 300,
      maxHeight: 6000,
      minAspectRatio: 0.4,
      maxAspectRatio: 2.5,
      minFramePixels: 409_600,
      maxFramePixels: 8_295_044,
      description: '<=200MB, width/height 300-6000px, aspect 0.4-2.5, frame pixels 409,600-8,295,044, 24-60fps',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: true,
    defaultImageWorkflow: 'reference-to-video',
    supportsVideoExtend: true,
    longVideoChunkSeconds: 30,
    maxImageReferences: 30,
    maxVideoReferences: 10,
    maxAudioReferences: 10,
    maxTotalReferences: 50,
    highCostResolutions: ['4k'],
    usagePolicy: 'Native 4K is high cost and opt-in only: use only for an explicit native 4K request or explicit model/resolution selection. Ordinary video, vague HD/high-quality requests and failed jobs must never upgrade to this route. Quote the complete request in Makaron credits before submission; supplier USD and supplier credits are not Makaron credits. No automatic fallback.',
    // EvoLink public rate card and native 4K contract checked 2026-11-17. Image/audio-only
    // requests bill output; video references bill max(input, output) + output.
    estimatedCostPerSecondUsd: 0.138,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.138,
      '720p': 0.296,
      '1080p': 0.739,
      '4k': 1.182,
    },
    supportedResolutions: ['480p', '720p', '1080p', '4k'],
    defaultResolution: '480p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    provider: 'seedance',
    providerModel: 'seedance-2.5-reference-to-video',
  },
  'wan-3.0': {
    id: 'wan-3.0',
    label: 'Wan 3.0 Standard',
    minOutputDuration: 2,
    maxOutputDuration: 30,
    maxReferenceVideoDuration: 15,
    maxCombinedReferenceAndOutputDuration: 30,
    referenceVideoDurationTolerance: 0.5,
    referenceVideoSize: {
      maxFileSizeMb: 100,
      minWidth: 240,
      maxWidth: 4096,
      minHeight: 240,
      maxHeight: 4096,
      minAspectRatio: 0.125,
      maxAspectRatio: 8,
      description: '<=100MB MP4/MOV, side 240-4096px, aspect <=8:1, each 1-15s and <=15s total',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    supportsVideoExtend: false,
    longVideoChunkSeconds: 30,
    maxImageReferences: 10,
    maxVideoReferences: 5,
    maxAudioReferences: 5,
    maxTotalReferences: 20,
    // MuleRouter Standard contracted pricing (60% of list), confirmed 2026-09-03.
    // 1080p is native; only 2K/4K use FlashVSR Pro. Audio/references add no charge.
    estimatedCostPerSecondUsd: 0.12,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.03,
      '720p': 0.06,
      '1080p': 0.12,
      '2k': 0.12,
      '4k': 0.138,
    },
    supportedResolutions: ['480p', '720p', '1080p', '2k', '4k'],
    defaultResolution: '1080p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    provider: 'miorouter',
    providerModel: MIO_WAN_MODELS.standard,
  },
  'wan-3.0-prime': {
    id: 'wan-3.0-prime',
    label: 'Wan 3.0 Prime',
    minOutputDuration: 2,
    maxOutputDuration: 30,
    maxReferenceVideoDuration: 15,
    maxCombinedReferenceAndOutputDuration: 30,
    referenceVideoDurationTolerance: 0.5,
    referenceVideoSize: {
      maxFileSizeMb: 100,
      minWidth: 240,
      maxWidth: 4096,
      minHeight: 240,
      maxHeight: 4096,
      minAspectRatio: 0.125,
      maxAspectRatio: 8,
      description: '<=100MB MP4/MOV, side 240-4096px, aspect <=8:1, each 1-15s and <=15s total',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    supportsVideoExtend: false,
    longVideoChunkSeconds: 30,
    maxImageReferences: 10,
    maxVideoReferences: 5,
    maxAudioReferences: 5,
    maxTotalReferences: 20,
    // MuleRouter Prime contracted pricing (70% of list), confirmed 2026-09-03.
    // 1080p is native; only 2K/4K use FlashVSR Prime Pro. Audio/references add no charge.
    estimatedCostPerSecondUsd: 0.196,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.0476,
      '720p': 0.098,
      '1080p': 0.196,
      '2k': 0.196,
      '4k': 0.217,
    },
    supportedResolutions: ['480p', '720p', '1080p', '2k', '4k'],
    defaultResolution: '1080p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    provider: 'miorouter',
    providerModel: MIO_WAN_MODELS.prime,
  },
  'sync-lipsync-v3': {
    id: 'sync-lipsync-v3',
    pricing: { requiredVideoInputs: 1, requiredAudioInputs: 1, billsSourceDuration: 'always' },
    label: 'Sync Lipsync v3',
    minOutputDuration: 2,
    maxOutputDuration: 60,
    maxReferenceVideoDuration: 60,
    referenceVideoSize: {
      maxFileSizeMb: 200,
      description: '<=200MB; output preserves the source frame size and aspect ratio',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: true,
    defaultImageWorkflow: 'none',
    longVideoChunkSeconds: 60,
    estimatedCostPerSecondUsd: 8 / 60,
    maxImageReferences: 0,
    maxVideoReferences: 1,
    maxAudioReferences: 1,
    maxTotalReferences: 2,
    supportedResolutions: ['720p', '1080p', '2k', '4k'],
    defaultResolution: '1080p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '3:2', '2:3'],
    provider: 'fal-sync',
    providerModel: 'fal-ai/sync-lipsync/v3',
  },
  grok: {
    id: 'grok',
    pricing: { billsSourceDuration: 'edit' },
    label: 'Grok Imagine Video',
    minOutputDuration: 1,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 15,
    referenceVideoSize: {
      description: 'MP4 with an MP4-supported codec; edit input <=8.7s, extension input 2-15s',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: true,
    defaultImageWorkflow: 'reference-to-video',
    supportsVideoExtend: true,
    longVideoChunkSeconds: 10,
    estimatedCostPerSecondUsd: 0.14,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.08,
      '720p': 0.14,
      '1080p': 0.25,
    },
    estimatedInputCostUsdPerImage: 0.01,
    maxImageReferences: 7,
    maxVideoReferences: 1,
    supportedResolutions: ['480p', '720p', '1080p'],
    defaultResolution: '480p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'],
    provider: 'grok',
    providerModel: 'grok-imagine-video-1.5',
  },
  'google-omni': {
    id: 'google-omni',
    label: 'Gemini Omni 1.2 Flash',
    minOutputDuration: 3,
    // 1.2 generates 3-15s natively; extension continuations stay 3-10s.
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 15,
    referenceVideoSize: {
      maxFileSizeMb: 55,
      description: '<=55MB inline upload in Makaron; one <=15s video per request',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: true,
    defaultImageWorkflow: 'reference-to-video',
    supportsVideoExtend: true,
    longVideoChunkSeconds: 15,
    // Google bills 1.2 video output at $12.00 / 1M tokens (1.1 was $17.50),
    // with the same per-second token counts measured on 1.1 (2026-08-29).
    estimatedCostPerSecondUsd: 0.069504,
    estimatedCostPerSecondUsdByResolution: {
      '360p': 0.023172, // 1,931 tokens/s
      '720p': 0.069504, // 5,792 tokens/s
      '1080p': 0.104256, // 8,688 tokens/s (upscaled)
      '4k': 0.208512, // 17,376 tokens/s (upscaled)
    },
    // A live 720p extension probe consumed 27,840 input-video tokens for a
    // 5.013-second source. Google bills those tokens at $1.50 / 1M.
    estimatedInputCostUsdPerVideoSecond: 0.0083303411,
    maxImageReferences: 6,
    maxVideoReferences: 1,
    supportedResolutions: ['360p', '720p', '1080p', '4k'],
    defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16'],
    provider: 'google-omni',
    providerModel: 'gemini-omni-1.2-flash',
  },
  'minimax-h3': {
    id: 'minimax-h3',
    label: 'MiniMax H3',
    minOutputDuration: 4,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 15,
    referenceVideoSize: {
      maxFileSizeMb: 50,
      minWidth: 256,
      maxWidth: 5760,
      minHeight: 256,
      maxHeight: 5760,
      minAspectRatio: 0.4,
      maxAspectRatio: 2.5,
      description: '<=50MB, width/height 256-5760px, aspect 0.4-2.5',
    },
    supportsVideoReference: true,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    // MiniMax list price (2026-08-12): RMB 0.50/s at 768P and RMB 0.80/s at 2K.
    // These USD estimates follow Makaron's existing RMB 1 ~= USD 0.14 billing
    // convention; estimateVideoCredits() applies the product's 2x markup.
    estimatedCostPerSecondUsd: 0.07,
    estimatedCostPerSecondUsdByResolution: {
      '768p': 0.07,
      '2k': 0.112,
    },
    // MiniMax bills the first five input images at no charge, then RMB 0.20
    // per image. Reference video is billed per input second at the selected
    // resolution's output rate; reference audio is free.
    estimatedInputCostUsdPerImage: 0.028,
    freeImageReferences: 5,
    estimatedInputCostUsdPerVideoSecondByResolution: {
      '768p': 0.07,
      '2k': 0.112,
    },
    maxImageReferences: 9,
    supportedResolutions: ['768p', '2k'],
    defaultResolution: '768p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    provider: 'minimax',
    providerModel: 'MiniMax-H3',
  },
  'minimax-h3-max': {
    id: 'minimax-h3-max',
    label: 'fal H3 Turbo',
    minOutputDuration: 5,
    maxOutputDuration: 15,
    supportedDurations: [5, 10, 15],
    maxReferenceVideoDuration: 0,
    supportsVideoReference: false,
    supportsBaseVideoEdit: false,
    // H3 Max Turbo currently exposes only native T2V and single-start-frame I2V.
    // This is the one deliberate exception to Makaron's reference-image default.
    defaultImageWorkflow: 'image-to-video',
    supportsExplicitImageToVideo: true,
    longVideoChunkSeconds: 15,
    maxImageReferences: 1,
    maxVideoReferences: 0,
    maxAudioReferences: 0,
    maxTotalReferences: 1,
    // Verified against fal's H3 Max Turbo rate card on 2026-09-03. The
    // temporary launch promo is $0.00625/s at 480p and $0.01/s at 768p through
    // 2026-09-07; customer billing uses the post-promo list rates below so it
    // stays stable when the discount expires.
    estimatedCostPerSecondUsd: 0.04,
    estimatedCostPerSecondUsdByResolution: {
      '480p': 0.025,
      '768p': 0.04,
    },
    supportedResolutions: ['480p', '768p'],
    defaultResolution: '768p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    provider: 'fal-h3-max',
    providerModel: 'minimax/h3-max-turbo/text-to-video',
  },
  'fal-h3-max': {
    id: 'fal-h3-max', label: 'fal H3 Max',
    minOutputDuration: 5, maxOutputDuration: 15,
    maxReferenceVideoDuration: 15,
    supportsVideoReference: true, supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    maxImageReferences: 9, maxVideoReferences: 3, maxAudioReferences: 3, maxTotalReferences: 12,
    supportedResolutions: ['480p', '768p', '1080p'], defaultResolution: '768p',
    supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    estimatedCostPerSecondUsd: 0.08,
    estimatedCostPerSecondUsdByResolution: { '480p': 0.05, '768p': 0.08, '1080p': 0.16 },
    provider: 'fal-h3-max', providerModel: 'minimax/h3-max/reference-to-video',
  },
  piapi: {
    id: 'piapi',
    label: 'PiAPI Kling',
    minOutputDuration: 5,
    maxOutputDuration: 15,
    maxReferenceVideoDuration: 0,
    supportsVideoReference: false,
    supportsBaseVideoEdit: false,
    defaultImageWorkflow: 'reference-to-video',
    longVideoChunkSeconds: 15,
    estimatedCostPerSecondUsd: 0.112,
    supportedResolutions: ['720p', '1080p'],
    defaultResolution: '720p',
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    provider: 'piapi',
  },
}

const GENERIC_VIDEO_MODEL: VideoModelCapability = {
  id: 'generic',
  label: 'Video model',
  minOutputDuration: 4,
  maxOutputDuration: 15,
  maxReferenceVideoDuration: 15.5,
  referenceVideoSize: {
    maxFileSizeMb: 50,
    minWidth: 300,
    maxWidth: 6000,
    minHeight: 300,
    maxHeight: 6000,
    minAspectRatio: 0.4,
    maxAspectRatio: 2.5,
    minFramePixels: 409_600,
    maxFramePixels: 2_086_876,
    description: '<=50MB, width/height 300-6000px, aspect 0.4-2.5, frame pixels 409,600-2,086,876',
  },
  supportsVideoReference: true,
  supportsBaseVideoEdit: false,
  defaultImageWorkflow: 'reference-to-video',
  longVideoChunkSeconds: 15,
}

// Flash owns a distinct native contract and never uses the Eco pipeline.
MODEL_CAPABILITIES['seedance-2.5-flash'] = {
  id: 'seedance-2.5-flash', label: 'Seedance 2.5 Flash',
  pricing: { requiresReferenceTariff: true, billsSourceDuration: 'edit' },
  minOutputDuration: 4, maxOutputDuration: 30, maxReferenceVideoDuration: 30,
  referenceVideoDurationTolerance: 0,
  supportsVideoReference: true, supportsBaseVideoEdit: true,
  defaultImageWorkflow: 'reference-to-video', supportsExplicitImageToVideo: true,
  supportsVideoExtend: false, longVideoChunkSeconds: 30,
  maxImageReferences: 10, maxVideoReferences: 5, maxAudioReferences: 5, maxTotalReferences: 20,
  supportedResolutions: ['480p', '720p'], defaultResolution: '720p',
  supportedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
  estimatedCostPerSecondUsd: .24,
  estimatedCostPerSecondUsdByResolution: { '480p': .12, '720p': .24 },
  provider: 'seedance', providerModel: 'seedance-2.5-flash-reference-to-video',
}
// Eco describes final delivery; its generation provider always receives480p.
MODEL_CAPABILITIES['seedance-2.5-eco'] = {
  ...MODEL_CAPABILITIES['seedance-2.5'], id: 'seedance-2.5-eco', label: 'Seedance 2.5 Eco',
  supportedResolutions: ['720p', '1080p', '2k', '4k'], defaultResolution: '1080p',
  highCostResolutions: undefined, usagePolicy: undefined,
  pricing: { requiresReferenceTariff: true, basePriceId: 'video:seedance-2.5-eco:480p:generate', billsSourceDuration: 'edit', adaptiveEditDuration: true },
  estimatedCostPerSecondUsd: .1452,
  estimatedCostPerSecondUsdByResolution: { '720p': .1452, '1080p': .1452, '2k': .1524, '4k': .1668 },
}
MODEL_CAPABILITIES['bytedance-video-upscale'] = {
  pricing: { requiresSourceFps: true },
  id: 'bytedance-video-upscale', label: 'ByteDance Fast', minOutputDuration: .1, maxOutputDuration: 60,
  maxReferenceVideoDuration: 60, referenceVideoDurationTolerance: .5,
  supportsVideoReference: true, supportsBaseVideoEdit: true, defaultImageWorkflow: 'none',
  longVideoChunkSeconds: 60, maxImageReferences: 0, maxVideoReferences: 1, maxAudioReferences: 0,
  supportedResolutions: ['720p', '1080p', '2k', '4k'], defaultResolution: '1080p',
  estimatedCostPerSecondUsd: .0072,
  estimatedCostPerSecondUsdByResolution: { '720p': .0072, '1080p': .0072, '2k': .0144, '4k': .0288 },
}

export function normalizeVideoModelId(model?: string | null): string {
  if (!model) return DEFAULT_MODEL_ID
  const normalized = String(model).trim().toLowerCase()
  if (['magi 2.5', 'magi25', 'magi-2-5'].includes(normalized)) return 'magi-2.5'
  if (['kling-o3', 'kling-o3-video', 'kling-v3-omni', 'kling-3', 'kling-3.0'].includes(normalized)) return 'kling'
  if (['seedance 2.6 flash', 'seedance26-flash', 'seedance-2-6-flash'].includes(normalized)) return 'seedance-2.6-flash'
  if (['seedance 2.6', 'seedance26', 'seedance-2-6'].includes(normalized)) return 'seedance-2.6'
  if (['muse video 2', 'muse-video-2.0', 'muse2'].includes(normalized)) return 'muse-video-2'
  if (['kling45', 'kling-4.5-preview', 'kling 4.5', 'kling 4.5 preview'].includes(normalized)) return 'kling-4.5'
  if (['kling4', 'kling-4.0', 'kling 4.0', 'kling 4'].includes(normalized)) return 'kling-4'
  if (['kling4-flash', 'kling-4.0-flash', 'kling 4.0 flash', 'kling 4 flash'].includes(normalized)) return 'kling-4-flash'
  if (['seedance25-flash', 'seedance-2-5-flash', 'seedance 2.5 flash'].includes(normalized)) return 'seedance-2.5-flash'
  if (normalized === 'seedance-2.5-native') return 'seedance-2.5'
  if (['redberry', 'redberry1.0', 'redberry 1.0', 'mtree/redberry1.0'].includes(normalized)) return REDBERRY
  if (['redberry-turbo', 'redberry1.0_turbo', 'redberry 1.0 turbo', 'mtree/redberry1.0_turbo'].includes(normalized)) return REDBERRY_TURBO
  if (['happywan', 'happy wan', 'happy-wan', 'happywan-1.0'].includes(normalized)) return HAPPYWAN_MODEL
  if (['fal-h3-max', 'fal h3 max'].includes(normalized)) return 'fal-h3-max'
  if (['fal h3 turbo'].includes(normalized)) return 'minimax-h3-max'
  if (normalized === 'seedance2-fast' || normalized === 'seedance-2.0-fast' || normalized === 'seedance_fast') {
    return 'seedance-fast'
  }
  if (normalized === 'seedance2-mini' || normalized === 'seedance-2.0-mini' || normalized === 'seedance_mini' || normalized === 'mini') {
    return 'seedance-mini'
  }
  if (normalized === 'seedance2' || normalized === 'seedance-2.0' || normalized === 'seedance-standard') {
    return 'seedance'
  }
  if (normalized === 'minimax' || normalized === 'h3' || normalized === 'hailuo-h3' || normalized === 'minimax-h3') {
    return 'minimax-h3'
  }
  if (normalized === 'h3 max' || normalized === 'h3-max' || normalized === 'h3max' || normalized === 'h3 max turbo' || normalized === 'h3-max-turbo' || normalized === 'h3maxturbo' || normalized === 'minimax-h3-max' || normalized === 'minimax-h3max' || normalized === 'minimax-h3-max-turbo') {
    return 'minimax-h3-max'
  }
  if (normalized === 'seedance25' || normalized === 'seedance_2_5' || normalized === 'seedance-2-5') {
    return 'seedance-2.5'
  }
  if (normalized === 'wan3' || normalized === 'wan30' || normalized === 'wan3.0' || normalized === 'wan-3' || normalized === 'wan_3_0') {
    return 'wan-3.0'
  }
  if (normalized === 'wan3-prime' || normalized === 'wan30-prime' || normalized === 'wan3.0-prime' || normalized === 'wan-3-prime' || normalized === 'wan_3_0_prime' || normalized === 'w3.0-video-prime' || normalized === 'w3.0-video-prime-pro' || normalized === 'wan-3.0-prime-pro' || normalized === 'prime') {
    return 'wan-3.0-prime'
  }
  if (normalized === 'wan3-pro' || normalized === 'wan30-pro' || normalized === 'wan3.0-pro' || normalized === 'wan-3-pro' || normalized === 'wan_3_0_pro' || normalized === 'berry-1.0-pro' || normalized === 'w3.0-video-pro') {
    return 'wan-3.0'
  }
  if (normalized === 'sync3' || normalized === 'sync-v3' || normalized === 'lipsync' || normalized === 'lip-sync') {
    return 'sync-lipsync-v3'
  }
  return normalized
}

/** Public Seedance 2.5 requests default to Eco; native is an explicit opt-in.
 * Low-level provider identity and price ids retain their canonical names. */
export function resolveProductVideoModelId(model?: string | null): string {
  const id = normalizeVideoModelId(model)
  return id === 'seedance-2.5' && String(model).trim().toLowerCase() !== 'seedance-2.5-native' ? 'seedance-2.5-eco' : id
}

export function resolveRequestedVideoGeneration(options: {
  model?: string | null
  duration?: number | null
  operation?: VideoGenerationOperation | null
}): { model: string; error?: never } | { model?: never; error: string } {
  if (!options.model || options.model === 'auto') return selectAutoVideoModel(options)
  return { model: resolveProductVideoModelId(options.model) }
}

/** Kling 4.0 and Kling 4.0 Flash share one EvoLink adapter and request contract. */
export function isKling4FamilyModel(model?: string | null): boolean {
  const id = normalizeVideoModelId(model)
  return id === 'kling-4' || id === 'kling-4-flash'
}

export const RETIRED_KLING_MESSAGE = 'Kling O3 has been retired for new generation and editing. Historical videos remain available. Select an available model explicitly; no fallback was submitted.'

export function getVideoModelRetirementError(model?: string | null): string | null {
  return normalizeVideoModelId(model) === 'kling' ? RETIRED_KLING_MESSAGE : null
}

export function getDefaultVideoModelId(): string {
  return DEFAULT_MODEL_ID
}

export function resolveVideoReplicationModelId(model?: string | null): string {
  const requested = String(model ?? '').trim()
  return requested
    ? normalizeVideoModelId(requested)
    : DEFAULT_VIDEO_REPLICATION_MODEL_ID
}

export function resolveVideoReplicationResolution(
  resolution?: VideoResolutionInput,
): VideoResolution {
  return !resolution || resolution === 'auto'
    ? DEFAULT_VIDEO_REPLICATION_RESOLUTION
    : resolution
}

export function getVideoModelCapability(model?: string | null): VideoModelCapability {
  const id = normalizeVideoModelId(model)
  return MODEL_CAPABILITIES[id] || { ...GENERIC_VIDEO_MODEL, id, label: id }
}

/** Shared reference cardinality check for routes that require both input roles. */
export function validateVideoPricingInputCounts(capability: VideoModelCapability, videoCount: number, audioCount: number): string | null {
  const { requiredVideoInputs, requiredAudioInputs } = capability.pricing ?? {};
  if (requiredVideoInputs != null && videoCount !== requiredVideoInputs) return `${capability.label} requires exactly ${requiredVideoInputs} source video.`;
  if (requiredAudioInputs != null && audioCount !== requiredAudioInputs) return `${capability.label} requires exactly ${requiredAudioInputs} replacement audio file.`;
  return null;
}

export function listVideoModelCapabilities(): VideoModelCapability[] {
  return Object.values(MODEL_CAPABILITIES).filter(model => !getVideoModelRetirementError(model.id))
}

/**
 * Resolve how image inputs are interpreted before selecting a provider.
 *
 * One image is still a feature reference unless the selected model carries an
 * explicit image-to-video capability contract. Image count alone must never
 * switch an otherwise reference-capable model into first-frame mode.
 */
export function resolveVideoImageWorkflow(options: {
  model?: string | null
  imageReferenceCount?: number
  requestedWorkflow?: VideoImageWorkflow
}): VideoImageWorkflow | undefined {
  if ((options.imageReferenceCount ?? 0) <= 0) return undefined

  const capability = getVideoModelCapability(options.model)
  if (capability.defaultImageWorkflow === 'none') {
    throw new Error(`${capability.label} does not support image references.`)
  }
  if (options.requestedWorkflow === 'image-to-video' && !capability.supportsExplicitImageToVideo) {
    throw new Error(
      `${capability.label} does not expose an explicit image-to-video/first-frame workflow. Images are feature references by default.`,
    )
  }
  return options.requestedWorkflow ?? capability.defaultImageWorkflow
}

export function validateVideoImageWorkflowRequest(options: {
  model?: string | null
  imageReferenceCount?: number
  requestedWorkflow?: VideoImageWorkflow
}): string | null {
  try {
    resolveVideoImageWorkflow(options)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function normalizeVideoResolution(
  model?: string | null,
  resolution?: VideoResolutionInput,
): VideoResolution {
  const capability = getVideoModelCapability(model)
  if (!resolution || resolution === 'auto') return capability.defaultResolution ?? '720p'
  return resolution
}

export function resolveAgentVideoSelection(options: {
  appModel?: string | null
  appResolution?: VideoResolutionInput
  appAuto?: boolean | null
  toolModel?: string | null
  toolResolution?: VideoResolutionInput
  duration?: number | null
  operation?: VideoGenerationOperation
}): { model: string; resolution: VideoResolutionInput; locked: boolean; error?: string } {
  const appModel = resolveProductVideoModelId(options.appModel)
  const appResolution = options.appResolution ?? 'auto'
  const appAuto = options.appAuto ?? (appModel === DEFAULT_MODEL_ID && appResolution === 'auto')
  const locked = !appAuto
  const requested = locked || (!options.toolModel && (options.duration == null || options.duration <= 20))
    ? { model: appModel, error: undefined }
    : resolveRequestedVideoGeneration({ model: options.toolModel, duration: options.duration, operation: options.operation })

  return {
    model: requested.model ?? appModel,
    resolution: locked ? appResolution : (options.toolResolution ?? appResolution),
    locked,
    ...(requested.error ? { error: requested.error } : {}),
  }
}

export function resolveVideoGenerationRoute(options: {
  model?: string | null
  resolution?: VideoResolutionInput
  imageWorkflow?: VideoImageWorkflow
  draftTaskId?: string
}): VideoGenerationRoute {
  const model = normalizeVideoModelId(options.model)
  const capability = getVideoModelCapability(model)
  const resolution = normalizeVideoResolution(model, options.resolution)
  if (model === 'kling-4.5') {
    const fal = options.draftTaskId ? kling45Provider(options.draftTaskId) === 'fal-kling45' : options.imageWorkflow === 'reference-to-video'
    if (fal) return {
      model, resolution, label: capability.label, provider: 'fal-kling45',
      providerModel: options.draftTaskId ? 'kling/v4.5-preview/draft-to-video' : kling45ReferenceEndpoint,
      estimatedCostPerSecondUsd: resolution === '480p' ? 0.066 : 0.246,
    }
  }
  const perSecond = capability.estimatedCostPerSecondUsdByResolution?.[resolution] ?? capability.estimatedCostPerSecondUsd
  const provider = capability.provider ?? model
  const providerModel = model === 'wan-3.0' && (resolution === '2k' || resolution === '4k')
    ? MIO_WAN_MODELS.pro
    : model === 'wan-3.0-prime' && (resolution === '2k' || resolution === '4k')
      ? MIO_WAN_MODELS['prime-pro']
      : model === 'kling-4.5' && options.draftTaskId ? 'kling-v4.5-preview-draft-to-video' : capability.providerModel
  const providerMode =
    provider === 'kling'
      ? resolution === '4k'
        ? '4k'
        : resolution === '1080p'
          ? 'pro'
          : 'std'
      : undefined

  return {
    model,
    label: capability.label,
    provider,
    providerModel,
    providerMode,
    resolution,
    estimatedCostPerSecondUsd: perSecond,
    estimatedInputCostUsdPerImage: capability.estimatedInputCostUsdPerImage,
  }
}

function getSeedanceProviderBase(model?: string | null): string | undefined {
  const id = normalizeVideoModelId(model)
  if (id === 'seedance-2.5-flash') return 'seedance-2.5-flash'
  if (id === 'seedance-fast') return 'seedance-2.0-fast'
  if (id === 'seedance-mini') return 'seedance-2.0-mini'
  if (id === 'seedance') return 'seedance-2.0'
  if (id === 'seedance-2.5' || id === 'seedance-2.5-eco') return 'seedance-2.5'
  return undefined
}

export function supportsNativeTextToVideo(model?: string | null): boolean {
  const id = normalizeVideoModelId(model)
  return (id === 'seedance-2.6' || id === 'seedance-2.6-flash') || id === 'muse-video-2' || id === 'kling-4.5' || isRedberry(id) || id === HAPPYWAN_MODEL || id === 'magi-2.5' || id === 'magi-2' || isKling4FamilyModel(id) || getSeedanceProviderBase(id) != null || id === 'wan-3.0' || id === 'wan-3.0-prime' || id === 'minimax-h3' || id === 'minimax-h3-max' || id === 'fal-h3-max' || id === 'google-omni' || id === 'grok'
}

export function resolveVideoProviderModel(options: {
  model?: string | null
  resolution?: VideoResolutionInput
  aspectRatio?: VideoAspectRatioInput
  imageReferenceCount?: number
  hasVideoReference?: boolean
  hasAudioReference?: boolean
  operation?: VideoGenerationOperation
  imageWorkflow?: VideoImageWorkflow
  draftTaskId?: string
}): string | undefined {
  const route = resolveVideoGenerationRoute(options)
  const hasReferenceMedia =
    (options.imageReferenceCount ?? 0) > 0 ||
    options.hasVideoReference === true ||
    options.hasAudioReference === true

  if (route.model === 'magi-2.5') {
    if (options.imageWorkflow === 'image-to-video') return 'magi-2.5-image-to-video'
    return hasReferenceMedia ? route.providerModel : 'magi-2.5-text-to-video'
  }
  if (route.model === 'magi-2') {
    return hasReferenceMedia ? route.providerModel : 'magi-2-text-to-video'
  }

  if (route.model === 'grok') {
    if (options.operation === 'edit' || options.operation === 'extend') return 'grok-imagine-video'
    return 'grok-imagine-video-1.5'
  }

  if (isKling4FamilyModel(route.model)) {
    const prefix = route.model === 'kling-4-flash' ? 'kling-v4-flash' : 'kling-v4'
    return options.operation === 'edit' ? `${prefix}-video-edit` : hasReferenceMedia ? `${prefix}-reference-to-video` : `${prefix}-text-to-video`
  }

  if ((route.model === 'seedance-2.6' || route.model === 'seedance-2.6-flash')) {
    const mode = options.operation === 'edit' ? 'video-edit' : options.operation === 'extend' ? 'video-extend'
      : options.imageWorkflow === 'image-to-video' ? 'image-to-video'
      : hasReferenceMedia ? 'reference-to-video' : 'text-to-video'
    return route.model + '-' + mode
  }
  if (route.model === 'muse-video-2') {
    const mode = options.operation === 'extend' ? 'continue-video'
      : options.hasVideoReference || options.operation === 'edit' ? 'video-to-video'
      : options.imageWorkflow === 'image-to-video' ? 'image-to-video'
      : hasReferenceMedia ? 'reference-to-video' : 'text-to-video'
    return 'meta/muse-video-2/' + mode
  }
  if (route.model === 'kling-4.5') {
    if (options.draftTaskId || options.imageWorkflow === 'reference-to-video') return route.providerModel
    return hasReferenceMedia ? 'kling-v4.5-preview-image-to-video' : 'kling-v4.5-preview-text-to-video'
  }
  if (route.model === 'fal-h3-max') return hasReferenceMedia ? 'minimax/h3-max/reference-to-video' : 'minimax/h3-max/text-to-video'

  if (route.model === 'minimax-h3-max') {
    return (options.imageReferenceCount ?? 0) > 0
      ? 'minimax/h3-max-turbo/image-to-video'
      : 'minimax/h3-max-turbo/text-to-video'
  }

  if (route.model === 'seedance-2.5-flash') {
    if (options.operation === 'extend') throw new Error('Seedance 2.5 Flash does not support extension.')
    if (options.operation === 'edit') return 'seedance-2.5-flash-video-edit'
    if (options.imageWorkflow === 'image-to-video') return 'seedance-2.5-flash-image-to-video'
    return hasReferenceMedia ? 'seedance-2.5-flash-reference-to-video' : 'seedance-2.5-flash-text-to-video'
  }
  if (route.model === 'seedance-2.5') {
    if (options.operation === 'edit') return 'seedance-2.5-video-edit'
    if (options.operation === 'extend') return 'seedance-2.5-video-extend'
    if (!hasReferenceMedia) return 'seedance-2.5-text-to-video'
    return 'seedance-2.5-reference-to-video'
  }

  if (isRedberry(route.model) || route.model === 'wan-3.0' || route.model === 'wan-3.0-prime') {
    return route.providerModel
  }

  if (supportsNativeTextToVideo(route.model) && !hasReferenceMedia) {
    return `${getSeedanceProviderBase(route.model)}-text-to-video`
  }

  return route.providerModel
}

export function validateVideoResolutionRequest(options: {
  model?: string | null
  resolution?: VideoResolutionInput
}): string | null {
  const capability = getVideoModelCapability(options.model)
  const resolution = normalizeVideoResolution(options.model, options.resolution)
  if (capability.supportedResolutions?.length && !capability.supportedResolutions.includes(resolution)) {
    return `${capability.label} does not support ${resolution}. Supported resolutions: ${capability.supportedResolutions.join(', ')}.`
  }
  return null
}

export function validateVideoAspectRatioRequest(options: {
  model?: string | null
  aspectRatio?: string | null
}): string | null {
  if (!options.aspectRatio || options.aspectRatio === 'auto') return null
  const capability = getVideoModelCapability(options.model)
  const supported = capability.supportedAspectRatios
  if (supported?.length && !supported.some(ratio => ratio === options.aspectRatio)) {
    return `${capability.label} does not support ${options.aspectRatio}. Supported aspect ratios: ${supported.join(', ')}.`
  }
  return null
}

export function resolveVideoProviderAspectRatio(
  model?: string | null,
  aspectRatio?: VideoAspectRatioInput,
): string | undefined {
  const route = resolveVideoGenerationRoute({ model })
  if (route.provider === 'fal-sync') return undefined
  if (!aspectRatio || aspectRatio === 'auto') {
    if (route.model === 'seedance-2.5-flash') return undefined
    return route.provider === 'seedance' || route.provider === 'miorouter' ? 'adaptive' : undefined
  }
  return aspectRatio
}

const ASPECT_RATIO_VALUES: Record<VideoAspectRatio, number> = {
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:3': 4 / 3,
  '3:4': 3 / 4,
  '21:9': 21 / 9,
  '3:2': 3 / 2,
  '2:3': 2 / 3,
}

export function resolveClosestSupportedAspectRatio(
  model?: string | null,
  width?: number | null,
  height?: number | null,
): VideoAspectRatio | undefined {
  const w = Number(width)
  const h = Number(height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined

  const supported = getVideoModelCapability(model).supportedAspectRatios
  if (!supported?.length) return undefined

  const target = w / h
  let best: VideoAspectRatio | undefined
  let bestDistance = Infinity
  for (const ratio of supported) {
    const value = ASPECT_RATIO_VALUES[ratio]
    if (!value) continue
    const distance = Math.abs(Math.log(target / value))
    if (distance < bestDistance) {
      best = ratio
      bestDistance = distance
    }
  }
  return best
}

export const SEEDANCE_MATURE_MULTIPLIER = 1.1

/** EvoLink Standard rounds the combined charge once, including fractional edits. */
export function seedance26BillableSeconds(output: number, reference: number) {
  return Math.ceil((output + Math.max(output, reference)) * 10 - 1e-9) / 10
}

/** Seed/migration estimate only. Live charging and UI quotes must use billing/quoteVideo. */
export function estimateVideoProviderCostUsd(options: {
  imageWorkflow?: VideoImageWorkflow
  draftTaskId?: string
  model?: string | null
  durationSec: number
  imageCount?: number
  referenceVideoDurationSec?: number
  referenceImagePixels?: number
  referenceAudioDurationSec?: number
  resolution?: VideoResolutionInput
  operation?: VideoGenerationOperation
  contentFilter?: boolean
}): number | undefined {
  if (normalizeVideoModelId(options.model) === 'seedance-2.5-eco') {
    const resolution = normalizeVideoResolution(options.model, options.resolution)
    const base = estimateVideoProviderCostUsd({ ...options, model: 'seedance-2.5', resolution: '480p' })
    const upscale = estimateVideoProviderCostUsd({ model: 'bytedance-video-upscale', resolution, durationSec: options.durationSec })
    return base != null && upscale != null ? base + upscale : undefined
  }
  const capability = getVideoModelCapability(options.model)
  const route = resolveVideoGenerationRoute(options)
  const normalizedModel = normalizeVideoModelId(options.model)
  const isGrokVideoInput = normalizedModel === 'grok' && (options.operation === 'edit' || options.operation === 'extend')
  // xAI exposes editing/extension through the base grok-imagine-video model,
  // whose output is capped at 720p ($0.07/s) and whose source video costs
  // $0.01/s. Generation/reference modes use the 1.5 resolution table above.
  const perSecond = isGrokVideoInput ? 0.07 : route.estimatedCostPerSecondUsd
  if (perSecond == null) return undefined
  const seedanceMultiplier = options.contentFilter === false ? SEEDANCE_MATURE_MULTIPLIER : 1
  if (normalizedModel === 'seedance-2.6') {
    const reference = options.referenceVideoDurationSec ?? 0
    if (!reference) return options.durationSec * perSecond * seedanceMultiplier
    const rate = capability.estimatedInputCostUsdPerVideoSecondByResolution?.[route.resolution]
    return rate && seedance26BillableSeconds(options.durationSec, reference) * rate * seedanceMultiplier
  }
  if (normalizedModel === 'seedance-2.6-flash' && (options.referenceVideoDurationSec ?? 0) > 0) {
    const rate = getVideoModelCapability(normalizedModel).estimatedInputCostUsdPerVideoSecondByResolution?.[route.resolution]
    return rate && (options.durationSec + Math.max(options.durationSec, options.referenceVideoDurationSec!)) * rate
  }
  if (normalizedModel === 'muse-video-2') {
    const source = options.referenceVideoDurationSec ?? 0
    return (options.durationSec + (options.operation === 'extend' ? Math.min(30, source) : source)) * perSecond
  }
  if (isRedberry(normalizedModel)) {
    const inputRate = getVideoModelCapability(normalizedModel).estimatedInputCostUsdPerVideoSecondByResolution?.[route.resolution]
    return inputRate && options.durationSec * perSecond + (options.referenceVideoDurationSec ?? 0) * inputRate
  }
  if (normalizedModel === HAPPYWAN_MODEL) {
    return (options.durationSec + (options.referenceVideoDurationSec ?? 0)) * perSecond
  }
  if (normalizedModel === 'kling-4' && (options.operation === 'edit' || (options.referenceVideoDurationSec ?? 0) > 0)) {
    const sourceSeconds = options.operation === 'edit' ? Math.ceil(options.referenceVideoDurationSec ?? 0) : options.referenceVideoDurationSec ?? 0
    return (options.durationSec + Math.max(options.durationSec, sourceSeconds)) * (route.resolution === '1080p' ? .141 : .094)
  }
  // Flash rounds source/reference seconds to the nearest integer (EvoLink rate card 2026-11-06).
  if (normalizedModel === 'kling-4-flash' && (options.operation === 'edit' || (options.referenceVideoDurationSec ?? 0) > 0)) {
    const sourceSeconds = Math.round(options.referenceVideoDurationSec ?? 0)
    return (options.durationSec + Math.max(options.durationSec, sourceSeconds)) * .063
  }
  if (normalizedModel === 'seedance-2.5-flash' && (options.referenceVideoDurationSec ?? 0) > 0) {
    const source = Math.ceil(options.referenceVideoDurationSec ?? 0)
    const rate = route.resolution === '480p' ? .075 : .15
    return (options.operation === 'edit' ? 2 * source : options.durationSec + Math.max(source, options.durationSec)) * rate
  }
  if (normalizedModel === 'seedance-2.5' && (options.referenceVideoDurationSec ?? 0) > 0) {
    const referenceRate = { '480p': 0.084, '720p': 0.180, '1080p': 0.450, '4k': 0.724 }[route.resolution as '480p' | '720p' | '1080p' | '4k']
    const billableInput = Math.max(options.referenceVideoDurationSec ?? 0, options.durationSec)
    return (billableInput + options.durationSec) * referenceRate * seedanceMultiplier
  }
  const acceptedImages = capability.maxImageReferences != null
    ? Math.min(options.imageCount ?? 0, capability.maxImageReferences)
    : (options.imageCount ?? 0)
  const billableImages = Math.max(0, acceptedImages - (capability.freeImageReferences ?? 0))
  const inputVideoPerSecond = isGrokVideoInput
    ? 0.01
    : capability.estimatedInputCostUsdPerVideoSecondByResolution?.[route.resolution]
    ?? capability.estimatedInputCostUsdPerVideoSecond
    ?? 0
  const referenceUsd = normalizedModel === 'fal-h3-max'
    ? estimateH3MaxReferenceInput({
      imageTokens: (options.referenceImagePixels ?? 0) / 1024,
      videoSeconds: options.referenceVideoDurationSec ?? 0,
      audioSeconds: options.referenceAudioDurationSec ?? 0,
      resolution: route.resolution,
    }).referenceUsd
    : 0
  const standardCost = options.durationSec * perSecond
    + referenceUsd
    + billableImages * (capability.estimatedInputCostUsdPerImage ?? 0)
    + Math.max(0, options.referenceVideoDurationSec ?? 0) * inputVideoPerSecond
  return normalizedModel === 'seedance-2.5'
    ? standardCost * seedanceMultiplier
    : standardCost
}

export function estimateVideoCredits(options: {
  imageWorkflow?: VideoImageWorkflow
  draftTaskId?: string
  model?: string | null
  durationSec: number
  imageCount?: number
  referenceVideoDurationSec?: number
  referenceImagePixels?: number
  referenceAudioDurationSec?: number
  resolution?: VideoResolutionInput
  operation?: VideoGenerationOperation
  contentFilter?: boolean
  markup?: number
}): number | undefined {
  if (normalizeVideoModelId(options.model) === 'seedance-2.5-eco') {
    const resolution = normalizeVideoResolution(options.model, options.resolution)
    const base = estimateVideoCredits({ ...options, model: 'seedance-2.5', resolution: '480p' })
    const upscale = estimateVideoCredits({ model: 'bytedance-video-upscale', resolution, durationSec: options.durationSec, markup: options.markup })
    return base != null && upscale != null ? base + upscale : undefined
  }
  const costUsd = estimateVideoProviderCostUsd(options)
  if (costUsd == null) return undefined
  return Math.ceil(costUsd * 100 * (options.markup ?? 2) - 1e-9)
}

/** Legacy seed helper; do not use for live billing. */
export function getRequiredVideoCredits(
  options: Parameters<typeof estimateVideoCredits>[0],
): number {
  const credits = estimateVideoCredits(options)
  if (credits == null) {
    const route = resolveVideoGenerationRoute({
      model: options.model,
      resolution: options.resolution,
    })
    throw new Error(
      `Video pricing is not configured for ${route.label} at ${route.resolution}. Generation is blocked to prevent incorrect billing.`,
    )
  }
  return credits
}

/** Omni appends a 3-10s continuation; the cumulative clip is capped at 30s (1.2). */
export const GOOGLE_OMNI_MAX_EXTEND_SECONDS = 10
export const GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS = 30

export function isFastVideoRenderModel(model?: string | null): boolean {
  const normalized = normalizeVideoModelId(model)
  return normalized === 'grok' || normalized === 'google-omni' || normalized === 'minimax-h3-max' || normalized === 'fal-h3-max'
}

export function resolveVideoOutputDuration(options: {
  requestedDuration?: number
  referenceVideoDuration?: number
  model?: string | null
  operation?: VideoGenerationOperation
}): number | undefined {
  const capability = getVideoModelCapability(options.model)
  const normalizedModel = normalizeVideoModelId(options.model)
  if (isRedberry(normalizedModel)) return options.requestedDuration ?? 5
  if (normalizedModel === HAPPYWAN_MODEL) {
    return options.operation === 'edit' ? options.referenceVideoDuration : options.requestedDuration ?? 5
  }
  if ((normalizedModel === 'seedance-2.6' || normalizedModel === 'seedance-2.6-flash'))
    return options.operation === 'edit' ? options.referenceVideoDuration : options.requestedDuration ?? 5
  if (normalizedModel === 'seedance-2.5-flash' && options.operation === 'edit') return options.referenceVideoDuration
  if (normalizedModel === 'grok' && options.operation === 'edit') {
    return options.referenceVideoDuration
  }
  if (normalizedModel === 'grok' && options.operation === 'extend') {
    return options.requestedDuration ?? 6
  }
  if (options.requestedDuration != null) return options.requestedDuration
  if (normalizedModel === 'magi-2.5') return 5
  if (normalizedModel === 'magi-2') return undefined
  if (normalizedModel === 'muse-video-2' || normalizedModel === 'kling-4.5' || normalizedModel === 'minimax-h3-max') return 5
  if (options.operation === 'extend' && normalizeVideoModelId(options.model) === 'google-omni') {
    return GOOGLE_OMNI_MAX_EXTEND_SECONDS
  }
  if (options.referenceVideoDuration != null) {
    return Math.min(capability.maxOutputDuration, Math.round(options.referenceVideoDuration))
  }
  return undefined
}

/**
 * Duration of the persisted asset, which can differ from the newly generated
 * segment. Omni returns the uploaded source and its continuation as one MP4.
 */
export function resolvePersistedVideoDuration(options: {
  model?: string | null
  operation?: VideoGenerationOperation
  outputDuration?: number
  referenceVideoDuration?: number
}): number | undefined {
  if (options.outputDuration == null) return undefined
  if (
    (normalizeVideoModelId(options.model) === 'google-omni' || normalizeVideoModelId(options.model) === 'grok')
    && options.operation === 'extend'
    && options.referenceVideoDuration != null
  ) {
    return normalizeVideoModelId(options.model) === 'google-omni'
      ? Math.min(GOOGLE_OMNI_MAX_CUMULATIVE_SECONDS, options.referenceVideoDuration + options.outputDuration)
      : options.referenceVideoDuration + options.outputDuration
  }
  return options.outputDuration
}

export function validateVideoModelRequest(options: {
  model?: string | null
  resolution?: VideoResolutionInput
  aspectRatio?: VideoAspectRatioInput
  outputDuration?: number
  referenceVideoDuration?: number
  referenceVideoMetas?: VideoReferenceMeta[]
  hasVideoReference?: boolean
  imageReferenceCount?: number
  videoReferenceCount?: number
  audioReferenceCount?: number
  voiceReferenceCount?: number
  imageWorkflow?: VideoImageWorkflow
  operation?: VideoGenerationOperation
}): string | null {
  const capability = getVideoModelCapability(options.model)
  const normalizedModel = normalizeVideoModelId(options.model)
  const retirementError = getVideoModelRetirementError(normalizedModel)
  if (retirementError) return retirementError
  if ((normalizedModel === 'seedance-2.6' || normalizedModel === 'seedance-2.6-flash')) {
    const videos = options.videoReferenceCount ?? Number(Boolean(options.hasVideoReference))
    const frames = options.imageReferenceCount ?? 0
    const op = options.operation ?? 'generate'
    if (!['generate', 'edit', 'extend'].includes(op) || (op !== 'generate' && !videos))
      return 'Seedance 2.6 edits and extensions require a source video.'
    if (normalizedModel === 'seedance-2.6-flash' && op !== 'generate' &&
        (videos !== 1 || (op === 'extend' && (frames || options.audioReferenceCount))))
      return 'Seedance 2.6 Flash requires one source for edit or extend. Extend accepts video alone.'
    if (options.voiceReferenceCount) return 'Use MP3 or WAV audio for Seedance 2.6.'
    if (options.imageWorkflow === 'image-to-video' && (videos || options.audioReferenceCount || frames < 1 || frames > 2))
      return 'Seedance 2.6 boundary frames require one or two images alone.'
    if ((op !== 'generate' || options.imageWorkflow === 'image-to-video') && options.aspectRatio && options.aspectRatio !== 'auto')
      return 'Seedance 2.6 boundary frames, edits and extensions follow the source canvas.'
    if (op !== 'edit' && options.outputDuration != null && !capability.supportedDurations!.includes(options.outputDuration))
      return 'Seedance 2.6 requires 4–30 whole seconds.'
    if (videos && options.referenceVideoDuration != null && options.referenceVideoDuration < (op === 'edit' ? 4 : 2))
      return 'Seedance 2.6 needs 4s for editing or 2s for a video reference.'
  }
  if (normalizedModel === 'muse-video-2') {
    const videos = options.videoReferenceCount ?? Number(Boolean(options.hasVideoReference))
    if (options.outputDuration != null && !capability.supportedDurations!.includes(options.outputDuration))
      return 'Muse Video 2 requires 4–30 whole seconds.'
    if (options.operation && !['generate', 'edit', 'extend'].includes(options.operation))
      return 'Invalid Muse Video 2 operation.'
    if (options.operation === 'edit' && !videos || options.operation === 'extend' && videos !== 1)
      return 'Muse editing requires a source. Extension takes exactly one source video.'
    if (options.imageWorkflow === 'image-to-video' && (videos || options.audioReferenceCount || options.imageReferenceCount != null && options.imageReferenceCount !== 1))
      return 'Muse first-frame mode requires one image alone.'
    if (options.voiceReferenceCount) return 'Use audio files for Muse voice references.'
    if (options.referenceVideoMetas?.some(m => m.durationSec != null && m.durationSec < 4)
      || options.referenceVideoDuration != null && options.referenceVideoDuration < videos * 4)
      return 'Each Muse source must run at least four seconds.'
  }
  if (normalizedModel === 'kling-4.5') {
    if (options.outputDuration != null && (!Number.isInteger(options.outputDuration) || options.outputDuration < 3 || options.outputDuration > 45))
      return 'Kling 4.5 requires 3–45 whole seconds.'
    if (options.operation && options.operation !== 'generate' || options.hasVideoReference || options.videoReferenceCount ||
      options.audioReferenceCount || options.voiceReferenceCount)
      return 'Kling 4.5 only supports generation with text or images.'
    const error = kling45ImageError(options.imageWorkflow, options.imageReferenceCount ?? 0)
    if (error) return error
  }
  if (isRedberry(normalizedModel)) {
    const videos = options.videoReferenceCount ?? Number(Boolean(options.hasVideoReference))
    const frames = options.imageReferenceCount ?? 0
    if (options.operation && options.operation !== 'generate') return 'Redberry supports generation only.'
    if (options.outputDuration != null && !capability.supportedDurations!.includes(options.outputDuration))
      return 'Redberry requires 2–15 whole output seconds.'
    if (options.imageWorkflow === 'image-to-video' && (frames < 1 || frames > 2 || videos || options.audioReferenceCount))
      return 'Redberry keyframes require one or two images without other references.'
    if (options.referenceVideoDuration != null && (options.referenceVideoDuration > 45 || options.referenceVideoDuration < videos * 2))
      return 'Redberry needs at least 2 seconds per video and at most 45 seconds in total.'
  }
  if (normalizedModel === HAPPYWAN_MODEL) {
    if (options.imageWorkflow === 'image-to-video') {
      return 'HappyWan uses images as subject references. First-frame, last-frame and dual-frame modes are unavailable.'
    }
    if (options.operation !== 'edit' && options.outputDuration != null
      && (!Number.isInteger(options.outputDuration) || options.outputDuration < 2 || options.outputDuration > 45)) {
      return 'HappyWan duration must be a whole number from 2 to 45 seconds.'
    }
    if (options.operation && options.operation !== 'generate' && !options.hasVideoReference) {
      return 'HappyWan editing and extension require a source video.'
    }
    if (options.operation && options.operation !== 'generate' && options.aspectRatio && options.aspectRatio !== 'auto') {
      return 'HappyWan editing and extension keep the source aspect ratio. Use Auto.'
    }
    if (options.operation === 'extend' && ((options.imageReferenceCount ?? 0) > 0 || (options.audioReferenceCount ?? 0) > 0)) {
      return 'HappyWan extension accepts video input only.'
    }
  }
  if (normalizedModel === 'magi-2.5') {
    const videos = options.videoReferenceCount ?? Number(Boolean(options.hasVideoReference))
    const images = options.imageReferenceCount
    if (options.operation && options.operation !== 'generate' || options.voiceReferenceCount)
      return 'MAGI-2.5 supports generation only. Use feature references for a new shot, without base edit or extend.'
    if (options.outputDuration != null && (!Number.isInteger(options.outputDuration) || options.outputDuration < 4 || options.outputDuration > 30))
      return 'MAGI-2.5 requires 4–30 whole output seconds.'
    if (options.imageWorkflow === 'image-to-video' && (videos || options.hasVideoReference || options.audioReferenceCount || images != null && (images < 1 || images > 2)))
      return 'MAGI-2.5 keyframes require one or two images alone.'
    if (options.imageWorkflow === 'reference-to-video' && images === 0 && !videos && !options.audioReferenceCount)
      return 'MAGI-2.5 reference mode requires media.'
    if (options.referenceVideoDuration != null && (options.referenceVideoDuration > 30 || options.referenceVideoDuration < videos * 2)
        || options.referenceVideoMetas?.some(m => m.durationSec != null && (m.durationSec < 2 || m.durationSec > 30)))
      return 'MAGI-2.5 reference videos require at least 2s each and at most 30s total.'
  }
  if (normalizedModel === 'magi-2') {
    if (options.outputDuration != null && (!Number.isInteger(options.outputDuration) || options.outputDuration < 4 || options.outputDuration > 30)) {
      return 'MAGI-2 output duration must be a whole number from 4 to 30 seconds.'
    }
    if (options.referenceVideoMetas?.some(meta => meta.durationSec != null && (meta.durationSec < 2 || meta.durationSec > 30))) {
      return 'MAGI-2 reference videos must each be 2–30 seconds.'
    }
    if (options.imageWorkflow === 'image-to-video') return 'MAGI-2 accepts text or multimodal references. Use reference-to-video for image references.'
  }
  if (normalizedModel === 'seedance-2.5-flash') {
    if (options.operation === 'extend') return 'Seedance 2.5 Flash does not support extension.'
    if (options.operation !== 'edit' && options.outputDuration != null && (!Number.isInteger(options.outputDuration) || options.outputDuration < 4 || options.outputDuration > 30)) return 'Seedance 2.5 Flash duration must be an integer 4–30 seconds.'
    if (options.operation === 'edit' && (options.videoReferenceCount ?? 0) !== 1) return 'Seedance 2.5 Flash edit requires exactly one source video.'
    if (options.operation === 'edit' && options.referenceVideoDuration != null && (options.referenceVideoDuration < 4 || options.referenceVideoDuration > 30)) return 'Flash edit source must be 4–30 seconds.'
    if (options.referenceVideoMetas?.some(m => m.durationSec != null && (m.durationSec < (options.operation === 'edit' ? 4 : 2) || m.durationSec > 30))) return 'Flash reference videos must each be 2–30 seconds (edit source 4–30).'
    if (options.imageWorkflow === 'image-to-video' && ((options.imageReferenceCount != null && options.imageReferenceCount < 1) || (options.imageReferenceCount ?? 0) > 2 || options.hasVideoReference || (options.audioReferenceCount ?? 0) > 0)) return 'Flash first/last frame mode accepts 1–2 images only.'
  }
  if (isKling4FamilyModel(normalizedModel)) {
    const { label, maxOutputDuration: max } = capability
    if (options.outputDuration != null && (!Number.isInteger(options.outputDuration) || options.outputDuration < 3 || options.outputDuration > max)) return `${label} output must be an integer from 3 to ${max} seconds.${capability.id === 'kling-4-flash' ? ' If the user did not choose Kling 4.0 Flash, use seedance-2.5 for a 21-30s single generation; if they chose Flash, split into segments of 20s or less.' : ''}`
    if (options.operation === 'edit' && (options.videoReferenceCount ?? 0) !== 1) return `${label} editing requires exactly one source video.`
    // Unknown duration is measured later (create-video probes before billing); only reject a measured short clip.
    if (options.referenceVideoMetas?.some(meta => meta.durationSec != null && meta.durationSec < 3)) return `${label} reference videos must each be at least 3 seconds.`
  }
  const resolutionError = validateVideoResolutionRequest({
    model: options.model,
    resolution: options.resolution,
  })
  if (resolutionError) return resolutionError
  const aspectRatioError = validateVideoAspectRatioRequest({
    model: options.model,
    aspectRatio: options.aspectRatio,
  })
  if (aspectRatioError) return aspectRatioError
  const imageWorkflowError = validateVideoImageWorkflowRequest({
    model: options.model,
    imageReferenceCount: options.imageReferenceCount,
    requestedWorkflow: options.imageWorkflow,
  })
  if (imageWorkflowError) return imageWorkflowError

  if (normalizedModel === 'grok') {
    const operation = options.operation || 'generate'
    if (options.hasVideoReference && operation === 'generate') {
      return 'Grok video input requires video_operation="edit" or "extend". Use edit to modify the existing clip, or extend to continue from its ending.'
    }
    if (operation === 'edit') {
      if (options.referenceVideoDuration != null && options.referenceVideoDuration > 8.7) {
        return 'Grok video editing accepts one source MP4 up to 8.7 seconds. Split the source first, edit each segment, then reassemble it.'
      }
      if ((options.imageReferenceCount ?? 0) > 0 || (options.audioReferenceCount ?? 0) > 0 || (options.voiceReferenceCount ?? 0) > 0) {
        return 'Grok video editing cannot be combined with image or audio references in the same request.'
      }
    }
    if (operation === 'extend') {
      if (options.outputDuration != null && (options.outputDuration < 2 || options.outputDuration > 10)) {
        return 'Grok video extension duration must be between 2 and 10 seconds.'
      }
      if (options.referenceVideoDuration != null && (options.referenceVideoDuration < 2 || options.referenceVideoDuration > 15)) {
        return 'Grok video extension accepts one source MP4 between 2 and 15 seconds.'
      }
      if ((options.imageReferenceCount ?? 0) > 0 || (options.audioReferenceCount ?? 0) > 0 || (options.voiceReferenceCount ?? 0) > 0) {
        return 'Grok video extension cannot be combined with image or audio references in the same request.'
      }
    }
    if (
      operation === 'generate'
      && ((options.imageReferenceCount ?? 0) > 0 || (options.voiceReferenceCount ?? 0) > 0)
      && normalizeVideoResolution(options.model, options.resolution) === '1080p'
    ) {
      return 'Grok reference-to-video is capped at 720p. Native 1080p is available only for text-to-video without image or voice references.'
    }
  }

  if ((normalizedModel === 'wan-3.0' || normalizedModel === 'wan-3.0-prime') && options.operation && options.operation !== 'generate') {
    return 'Wan 3.0 supports generation with multimodal references, but does not expose typed video edit or extend operations. Use video_operation="generate" with feature references.'
  }

  if (options.operation === 'edit' && ['seedance-2.5', 'seedance-2.5-eco'].includes(normalizeVideoModelId(options.model)) && options.outputDuration !== -1) {
    return 'Seedance 2.5 video edit requires duration=-1 so the output follows the input video.'
  }

  if (['seedance-2.5', 'seedance-2.5-eco'].includes(normalizedModel)
    && options.outputDuration != null && !Number.isInteger(options.outputDuration)) {
    return 'Seedance 2.5 duration must be an integer number of seconds, or -1 to follow the source video duration.'
  }

  if (options.operation !== 'edit' && options.outputDuration != null && options.outputDuration !== -1 && options.outputDuration < capability.minOutputDuration) {
    return `${capability.label} duration must be ${capability.minOutputDuration} seconds or more.`
  }

  if (options.operation !== 'edit' && options.outputDuration != null && options.outputDuration > capability.maxOutputDuration) {
    return `${capability.label} duration must be ${capability.maxOutputDuration} seconds or less.`
  }

  if (normalizedModel === 'google-omni' && options.operation === 'extend' && options.outputDuration != null && options.outputDuration > GOOGLE_OMNI_MAX_EXTEND_SECONDS) {
    return `${capability.label} extends a video by ${GOOGLE_OMNI_MAX_EXTEND_SECONDS} seconds or less per request.`
  }

  if (
    options.operation !== 'edit'
    && options.outputDuration != null
    && options.outputDuration !== -1
    && capability.supportedDurations?.length
    && !capability.supportedDurations.includes(options.outputDuration)
  ) {
    return `${capability.label} duration must be one of ${capability.supportedDurations.join(', ')} seconds.`
  }

  if (options.hasVideoReference && !capability.supportsVideoReference) {
    return `${capability.label} does not support reference videos. Choose a model with video-reference support, or use run_code runtime="node" for non-generative MP4 processing.`
  }

  if (
    options.imageReferenceCount != null &&
    capability.maxImageReferences != null &&
    options.imageReferenceCount > capability.maxImageReferences
  ) {
    return `${capability.label} supports at most ${capability.maxImageReferences} reference images per request.`
  }

  if (
    options.videoReferenceCount != null &&
    capability.maxVideoReferences != null &&
    options.videoReferenceCount > capability.maxVideoReferences
  ) {
    return `${capability.label} supports at most ${capability.maxVideoReferences} reference videos per request.`
  }

  if (
    options.audioReferenceCount != null &&
    capability.maxAudioReferences != null &&
    options.audioReferenceCount > capability.maxAudioReferences
  ) {
    return `${capability.label} supports at most ${capability.maxAudioReferences} reference audio files per request.`
  }

  const totalReferences =
    (options.imageReferenceCount ?? 0) +
    (options.videoReferenceCount ?? 0) +
    (options.audioReferenceCount ?? 0)
  if (capability.maxTotalReferences != null && totalReferences > capability.maxTotalReferences) {
    return `${capability.label} supports at most ${capability.maxTotalReferences} total reference assets per request.`
  }

  if (options.operation === 'edit' && !capability.supportsBaseVideoEdit) {
    return `${capability.label} does not support typed video editing.`
  }

  if (options.operation === 'extend' && !capability.supportsVideoExtend) {
    return `${capability.label} does not support video extension.`
  }

  const acceptedReferenceDuration = capability.maxReferenceVideoDuration + (capability.referenceVideoDurationTolerance ?? 0)
  if (!(normalizedModel === 'muse-video-2' && options.operation === 'extend') && options.referenceVideoDuration != null && options.referenceVideoDuration > acceptedReferenceDuration) {
    return `${capability.label} reference video duration must be ${capability.maxReferenceVideoDuration.toFixed(1).replace(/\.0$/, '')} seconds or less. Read skills/video-ffmpeg-lab/SKILL.md, then use run_code runtime="node" with FFmpeg to split the source video first, submit one generation task per chunk, and concatenate the results.`
  }

  const combinedDurationLimit = capability.maxCombinedReferenceAndOutputDuration
  if (
    combinedDurationLimit != null
    && options.hasVideoReference
    && options.referenceVideoDuration != null
    && options.outputDuration != null
    && options.outputDuration !== -1
  ) {
    const combinedDuration = options.referenceVideoDuration + options.outputDuration
    if (combinedDuration > combinedDurationLimit) {
      const formatSeconds = (value: number) => Number(value.toFixed(2)).toString()
      const maximumWholeSecondOutput = Math.floor(combinedDurationLimit - options.referenceVideoDuration + Number.EPSILON)
      const repair = maximumWholeSecondOutput >= capability.minOutputDuration
        ? `Set duration=${maximumWholeSecondOutput} or shorter, or trim the reference video before submitting.`
        : `Trim the reference video before submitting so at least ${capability.minOutputDuration} seconds remain for the output.`
      return `${capability.label} reference-plus-output duration must be ${formatSeconds(combinedDurationLimit)} seconds or less. Current request: ${formatSeconds(options.referenceVideoDuration)}s reference + ${formatSeconds(options.outputDuration)}s output = ${formatSeconds(combinedDuration)}s. ${repair}`
    }
  }

  const sizeError = validateVideoReferenceSize(capability, options.referenceVideoMetas)
  if (sizeError) return sizeError

  return null
}

export function validateVideoReferenceSize(
  capability: VideoModelCapability,
  metas?: VideoReferenceMeta[] | null
): string | null {
  if (!metas?.length || !capability.referenceVideoSize) return null
  const size = capability.referenceVideoSize

  for (const meta of metas) {
    const width = Number(meta.width)
    const height = Number(meta.height)
    const hasDimensions = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0

    if (hasDimensions) {
      const pixels = width * height
      const aspect = width / height
      if (
        (size.minWidth != null && width < size.minWidth) ||
        (size.maxWidth != null && width > size.maxWidth) ||
        (size.minHeight != null && height < size.minHeight) ||
        (size.maxHeight != null && height > size.maxHeight) ||
        (size.minAspectRatio != null && aspect < size.minAspectRatio) ||
        (size.maxAspectRatio != null && aspect > size.maxAspectRatio) ||
        (size.minFramePixels != null && pixels < size.minFramePixels) ||
        (size.maxFramePixels != null && pixels > size.maxFramePixels)
      ) {
        return `${capability.label} reference video size ${width}x${height} (${pixels} px, aspect ${aspect.toFixed(2)}) is outside provider limits: ${size.description}. Use FFmpeg to resize/pad the video before submitting it to the model.`
      }
    }

    const fileSizeBytes = Number(meta.fileSizeBytes)
    if (
      size.maxFileSizeMb != null &&
      Number.isFinite(fileSizeBytes) &&
      fileSizeBytes > size.maxFileSizeMb * 1024 * 1024
    ) {
      return `${capability.label} reference video file is too large (${(fileSizeBytes / 1024 / 1024).toFixed(1)}MB). Provider limit: ${size.description}.`
    }
  }

  return null
}

/** This policy applies only to EvoLink native 4K, never Eco or another provider. */
export function isSeedance25Native4k(model?: string | null, resolution?: VideoResolutionInput): boolean {
  return normalizeVideoModelId(model) === 'seedance-2.5' && resolution === '4k'
}
