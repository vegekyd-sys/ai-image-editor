import { getImageModelCapability } from './image-model-capabilities';
import { GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE } from './agent-models';
import type { TranslationKey } from '@/lib/locales';

export type ModelCategory = 'image' | 'video' | 'agent';

export interface ModelInfo {
  id: string;
  nameKey: string;
  descKey: string;
  category: ModelCategory;
  /** Picker order override; automatic routing keeps its own capability priority. */
  displayPriority?: number;
  speedLabel?: string;
  unavailable?: boolean;
  speedLabelKey?: TranslationKey;
}

export const GROK_SUBSCRIPTION_AGENT_MODEL = {
  id: GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE,
  nameKey: 'model.grok47.name',
  descKey: 'model.grokSubscription.desc',
  category: 'agent',
} as const satisfies ModelInfo;

export const MODEL_REGISTRY: ModelInfo[] = [
  // Image
  { id: 'mj-v8.2', nameKey: 'model.midjourney.name', descKey: 'model.midjourney.desc', category: 'image', speedLabel: '4 / 24' },
  { id: 'gpt-image-2.6-flare', nameKey: 'model.image26Flare.name', descKey: 'model.image26Flare.desc', category: 'image' },
  { id: 'gpt-image-2.6-sunburst', nameKey: 'model.image26Sunburst.name', descKey: 'model.image26Sunburst.desc', category: 'image', displayPriority: 1 },
  { id: 'wan2.7-image', nameKey: 'model.wan27Image.name', descKey: 'model.wan27Image.desc', category: 'image', speedLabel: '~10s' },
  { id: 'gemini-3', nameKey: 'model.gemini3.name', descKey: 'model.gemini3.desc', category: 'image', displayPriority: 2, speedLabel: '1K · 8K' },
  { id: 'gemini-2.1', nameKey: 'model.gemini21.name', descKey: 'model.gemini21.desc', category: 'image', speedLabel: '1K · 4K' },
  { id: 'gemini', nameKey: 'model.gemini.name', descKey: 'model.gemini.desc', category: 'image', speedLabel: '~15s' },
  { id: 'gemini-lite', nameKey: 'model.geminiLite.name', descKey: 'model.geminiLite.desc', category: 'image', speedLabel: 'Lite' },
  { id: 'qwen-spicy', nameKey: 'model.qwenSpicy.name', descKey: 'model.qwenSpicy.desc', category: 'image', speedLabel: '~15s' },
  { id: 'seedream-5.5', nameKey: 'model.seedream55.name', descKey: 'model.seedream55.desc', category: 'image' },
  { id: 'flux-3.1-image', nameKey: 'model.flux31Image.name', descKey: 'model.flux31Image.desc', category: 'image', displayPriority: 4, speedLabelKey: 'model.flux31Image.badge' },
  { id: 'kling-image-4.0', nameKey: 'model.klingImage4.name', descKey: 'model.klingImage4.desc', category: 'image' },
  // Video (default first)
  { id: 'kling-4-flash', nameKey: 'model.kling4Flash.name', descKey: 'model.kling4Flash.desc', category: 'video', speedLabel: 'Flash · 720p' },
  { id: 'seedance-2.5-flash', nameKey: 'model.seedance25Flash.name', descKey: 'model.seedance25Flash.desc', category: 'video', speedLabelKey: 'model.seedance25Flash.badge' },
  { id: 'seedance-2.5-eco', nameKey: 'model.seedance25Eco.name', descKey: 'model.seedance25Eco.desc', category: 'video', speedLabelKey: 'model.seedance25Eco.badge' },
  { id: 'seedance-2.5-native', nameKey: 'model.seedance25.name', descKey: 'model.seedance25.desc', category: 'video', speedLabelKey: 'model.seedance25.badge' },
  { id: 'seedance-fast', nameKey: 'model.seedanceFast.name', descKey: 'model.seedanceFast.desc', category: 'video', speedLabel: '~180s' },
  { id: 'seedance-mini', nameKey: 'model.seedanceMini.name', descKey: 'model.seedanceMini.desc', category: 'video', speedLabel: 'Mini' },
  { id: 'seedance', nameKey: 'model.seedance.name', descKey: 'model.seedance.desc', category: 'video', speedLabel: '1080p' },
  { id: 'wan-3.0', nameKey: 'model.wan30.name', descKey: 'model.wan30.desc', category: 'video', speedLabelKey: 'model.wan30.badge' },
  { id: 'wan-3.0-prime', nameKey: 'model.wan30Prime.name', descKey: 'model.wan30Prime.desc', category: 'video', speedLabelKey: 'model.wan30Prime.badge' },
  { id: 'redberry-1.0', nameKey: 'model.redberry.name', descKey: 'model.redberry.desc', category: 'video' },
  { id: 'redberry-1.0-turbo', nameKey: 'model.redberryTurbo.name', descKey: 'model.redberryTurbo.desc', category: 'video' },
  { id: 'happywan', nameKey: 'model.happywan.name', descKey: 'model.happywan.desc', category: 'video' },
  { id: 'magi-2.5', nameKey: 'model.magi25.name', descKey: 'model.magi25.desc', category: 'video', speedLabel: '1080p' },
  { id: 'magi-2', nameKey: 'model.magi2.name', descKey: 'model.magi2.desc', category: 'video', speedLabel: '1080p' },
  { id: 'seedance-2.6', nameKey: 'model.seed26.name', descKey: 'model.seed26.desc', category: 'video', speedLabel: '4K' },
  { id: 'seedance-2.6-flash', nameKey: 'model.seed26Flash.name', descKey: 'model.seed26Flash.desc', category: 'video', speedLabel: '1080p' },
  { id: 'muse-video-2', nameKey: 'model.muse2.name', descKey: 'model.muse2.desc', category: 'video', speedLabel: '720p' },
  { id: 'kling-4.5', nameKey: 'model.kling45.name', descKey: 'model.kling45.desc', category: 'video', speedLabel: '480p · 1080p' },
  { id: 'kling-4', nameKey: 'model.kling4.name', descKey: 'model.kling4.desc', category: 'video', speedLabel: '720p · 1080p' },
  { id: 'grok', nameKey: 'model.grok.name', descKey: 'model.grok.desc', category: 'video', speedLabel: '30-40s' },
  { id: 'google-omni', nameKey: 'model.googleOmni.name', descKey: 'model.googleOmni.desc', category: 'video', speedLabel: '360p · 4K' },
  { id: 'minimax-h3', nameKey: 'model.minimaxH3.name', descKey: 'model.minimaxH3.desc', category: 'video', speedLabel: '768P · 2K' },
  { id: 'minimax-h3-max', nameKey: 'model.minimaxH3Max.name', descKey: 'model.minimaxH3Max.desc', category: 'video', speedLabel: '~3s' },
  { id: 'fal-h3-max', nameKey: 'model.falH3Max.name', descKey: 'model.falH3Max.desc', category: 'video', speedLabel: '768P · Reference' },
  // Agent LLM
  { id: 'gpt-6-luna', nameKey: 'model.gpt6Luna.name', descKey: 'model.gpt6Luna.desc', category: 'agent', speedLabel: 'Default' },
  { id: 'gpt-6.2-sol', nameKey: 'model.gpt62Sol.name', descKey: 'model.gpt62Sol.desc', category: 'agent' },
  { id: 'gpt-6.3-astra', nameKey: 'model.gpt63Astra.name', descKey: 'model.gpt63Astra.desc', category: 'agent' },
  { id: 'gpt-6.1-terra', nameKey: 'model.gpt61Terra.name', descKey: 'model.gpt61Terra.desc', category: 'agent' },
  { id: 'gpt-6.1-sol', nameKey: 'model.gpt61Sol.name', descKey: 'model.gpt61Sol.desc', category: 'agent', speedLabel: 'Best' },
  { id: 'gpt-5.6-terra', nameKey: 'model.gpt56Terra.name', descKey: 'model.gpt56Terra.desc', category: 'agent' },
  { id: 'gpt-5.6-sol', nameKey: 'model.gpt56Sol.name', descKey: 'model.gpt56Sol.desc', category: 'agent', speedLabel: 'Best' },
  { id: 'gpt-5.6-luna', nameKey: 'model.gpt56Luna.name', descKey: 'model.gpt56Luna.desc', category: 'agent', speedLabel: 'Fast' },
  { id: 'grok-4.7', nameKey: 'model.grok47.name', descKey: 'model.grok47.desc', category: 'agent', speedLabel: 'Fast' },
  { id: 'deepseek-flash', nameKey: 'model.deepseekFlash.name', descKey: 'model.deepseekFlash.desc', category: 'agent', speedLabel: 'Fast' },
  { id: 'deepseek-v4-pro', nameKey: 'model.deepseekV4Pro.name', descKey: 'model.deepseekV4Pro.desc', category: 'agent', speedLabel: 'Value' },
];

export function getImageModels(): ModelInfo[] {
  return MODEL_REGISTRY.filter(m => m.category === 'image').sort((a, b) =>
    (a.displayPriority ?? getImageModelCapability(a.id).autoPriority ?? 100) - (b.displayPriority ?? getImageModelCapability(b.id).autoPriority ?? 100));
}

export function getVideoModels(): ModelInfo[] {
  return MODEL_REGISTRY.filter(m => m.category === 'video');
}

export function getAgentModels(): ModelInfo[] {
  return MODEL_REGISTRY.filter(m => m.category === 'agent' && !m.id.startsWith('gpt-5.6-'));
}

export function getModelInfo(id: string): ModelInfo | undefined {
  return MODEL_REGISTRY.find(m => m.id === id);
}
