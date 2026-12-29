import type { ModelId, TokenUsage } from '../models/types';

export interface SkillContext {
  currentImage?: string;       // Supabase URL or base64 data URL. Omit for text-to-image.
  referenceImages?: string[];  // user-uploaded reference images

}

export interface SkillResult {
  success: boolean;
  message: string;
  errorCode?: 'image_provider_payment_required';
  images?: string[];
  taskId?: string;
  image?: string;              // base64 result image (data URL)
  svgPreview?: Buffer;
  usedModel?: ModelId | 'gpt-image-2-codex';         // which model generated the image
  contentBlocked?: boolean;    // Gemini refused content (NSFW) — caller should set isNsfw flag
  usage?: TokenUsage;             // token usage for billing
  provider?: string;              // provider that actually produced the image
  recovery?: import('../models/types').GenerateImageResult['recovery'];
}
