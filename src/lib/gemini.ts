import { GoogleGenAI, Chat, Type } from '@google/genai';
import { Tip } from '@/types';
import enhancePrompt from './prompts/enhance.md';
import creativePrompt from './prompts/creative.md';
import wildPrompt from './prompts/wild.md';
import captionsPrompt from './prompts/captions.md';
import sharp from 'sharp';
import fs from 'fs';
import { getPromptLanguage, getTipsLanguageInstruction, normalizeLocale } from './locales';
import { DEFAULT_IMAGE_EDIT_SYSTEM_PROMPT, getChatSystemPrompt } from './chat-response-policy';
import { getTipsPromptTemplate } from './tips-response-policy';
import type { TokenUsage } from './models/types';
import { normalizeImageModelId } from './image-model-capabilities';
import { NANO_BANANA_3_MODEL } from './nano-banana-3-options';
import { nanoBanana21Backend } from './models/nano-banana-21';

const LOG_FILE = '/tmp/tips-timing.log';
function tlog(msg: string) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  fs.appendFileSync(LOG_FILE, line);
}

/** Thrown when Gemini blocks content via promptFeedback.blockReason. Do not retry automatically. */
export class ContentBlockedError extends Error {
  constructor(public blockReason: string) {
    super(`Content blocked by Gemini: ${blockReason}`);
    this.name = 'ContentBlockedError';
  }
}


function checkBlockReason(result: any, label: string): void {
  const blockReason = result?.promptFeedback?.blockReason;
  if (blockReason) {
    console.warn(`[${label}] Content blocked: ${blockReason}`);
    throw new ContentBlockedError(blockReason);
  }
}

// ── Provider & Model Config ─────────────────────────────────────
// Switch provider: 'google' = direct Google API, 'openrouter' = OpenRouter proxy
export const PROVIDER = (process.env.AI_PROVIDER || 'openrouter') as 'google' | 'openrouter';

// Classic Nano Banana 2 and Tips text; ordinary image routing is owned by Image Model Capability.
const MODEL = process.env.IMAGE_MODEL || 'gemini-3.1-flash-image-preview';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_MODEL = `google/${MODEL}`;
/** Exact billing ID used by the configured classic image adapter. */
export function getClassicImageBillingId(): string {
  return PROVIDER === 'openrouter' ? OPENROUTER_MODEL : MODEL;
}
const TIPS_OPENROUTER_MODEL = normalizeOpenRouterModel(process.env.TIPS_MODEL || OPENROUTER_MODEL);
// Text and preview models have separate configuration, so either can be evaluated or rolled back.
export const TIPS_PREVIEW_IMAGE_MODEL = process.env.TIPS_PREVIEW_IMAGE_MODEL?.trim() || NANO_BANANA_3_MODEL;

// Tips text stays on Gemini via OpenRouter by default, with direct Google as fallback.
type TipsProvider = 'openrouter' | 'google';
const TIPS_PROVIDER: TipsProvider = process.env.TIPS_PROVIDER === 'google'
  ? 'google'
  : 'openrouter';
// Thinking level for tips (Gemini 3.1 Flash): minimal | low | high
// Default: creative/wild = high, enhance/captions = minimal
// Override with TIPS_THINKING env var to apply to ALL categories
const TIPS_THINKING_OVERRIDE = process.env.TIPS_THINKING as 'minimal' | 'low' | 'high' | undefined;
type OpenRouterReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';

// ── Google SDK singleton ────────────────────────────────────────
let _ai: GoogleGenAI | null = null;
function getAI() {
  if (!_ai) _ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY! });
  return _ai;
}

// ── Shared Prompts ──────────────────────────────────────────────

const SYSTEM_PROMPT = DEFAULT_IMAGE_EDIT_SYSTEM_PROMPT;

// ── Per-Category Tips Prompts ────────────────────────────────────
// Tips are generated in 3 parallel calls (one per category) for faster loading.
// All rules live in the .md files — this is just role + format framing.

type TipCategory = 'enhance' | 'creative' | 'wild' | 'captions';

function buildCategorySystemPrompt(category: TipCategory, count: number = 2): string {
  const labelNote = category === 'captions'
    ? 'label: 2-3 words, include scene/style context.'
    : 'label: 2-3 words.';
  // No withLocale here — language of label/desc is controlled by getJsonFormatSuffix(locale)
  // in the user message. editPrompt must ALWAYS be English regardless of locale.
  return `Photo editing expert. Generate ${count} ${category} edit suggestions.
${labelNote} desc: under 20 words.
IMPORTANT: Every tip MUST include "editPrompt" — detailed English editing instructions. Tips missing editPrompt are invalid.`;
}

// Prompt templates bundled via webpack asset/source
const PROMPT_TEMPLATES: Record<TipCategory, string> = {
  enhance: enhancePrompt,
  creative: creativePrompt,
  wild: wildPrompt,
  captions: captionsPrompt,
};

function getPromptTemplate(category: TipCategory, locale?: string): string {
  return getTipsPromptTemplate(category, locale, PROMPT_TEMPLATES[category]);
}

// ── Shared Tips Prompt Builder ───────────────────────────────────
export function buildTipsPrompt(
  category: TipCategory,
  metadata?: { takenAt?: string; location?: string; raw?: { lat?: number; lng?: number } },
  count: number = 2,
  existingLabels?: string[],
  skillContext?: string,
  locale?: string,
) {
  const template = getPromptTemplate(category, locale);
  const systemPrompt = buildCategorySystemPrompt(category, count);
  const metaLines: string[] = [];
  if (metadata?.takenAt) metaLines.push(`Time: ${metadata.takenAt}`);
  if (metadata?.location) metaLines.push(`Location: ${metadata.location}`);
  else if (metadata?.raw?.lat !== undefined && metadata?.raw?.lng !== undefined) metaLines.push(`GPS: ${metadata.raw.lat.toFixed(4)}, ${metadata.raw.lng.toFixed(4)}`);
  const metaContext = metaLines.length > 0
    ? `[Photo Metadata]\n${metaLines.join('\n')}\n\n`
    : '';
  const dedupeNote = existingLabels?.length
    ? `[DEDUP — CRITICAL] The following tips already exist. You MUST NOT repeat these directions or produce similar variations:\n${existingLabels.map(l => `- ❌ "${l}"`).join('\n')}\nChoose completely different directions from the list above.\n\n`
    : '';
  // enhance: skip image analysis — universal technical improvements don't need content analysis
  const useEnglishControlPrompt = normalizeLocale(locale) === 'en';
  const analysisStep = category === 'enhance'
    ? ''
    : useEnglishControlPrompt
      ? 'Before generating suggestions, analyze the photo for face scale, specific objects or props, and its emotional tone. Based on that analysis, '
      : `在生成建议之前，先分析这张图片：判断人脸大小（大脸>10% / 小脸<10%）；识别画面中的具体物品/食物/道具；判断照片情绪基调。\n\n基于分析，`;
  // When a skill is active, use ONLY the skill template — no category .md templates.
  // A/B tested: skill-only mode produces better, more creative results than skill+category fusion.
  // But each parallel request only sees one category name, so add a one-line definition.
  const CATEGORY_HINT: Record<string, string> = {
    enhance: 'enhance（专业增强：光影、色调、质感、景深优化）',
    creative: 'creative（趣味创意：有故事感的元素、角色互动）',
    wild: 'wild（疯狂脑洞：夸张变形、超现实场景）',
    captions: 'captions（创意文案：在画面上加文字标题）',
  };
  const EN_CATEGORY_HINT: Record<string, string> = {
    enhance: 'enhance suggestions (professional lighting, tone, texture, and depth improvements)',
    creative: 'creative suggestions (story-rich elements and character interactions)',
    wild: 'wild suggestions (bold transformations and surreal scenes)',
    captions: 'caption suggestions (creative text and titles placed in the image)',
  };
  const userText = skillContext
    ? useEnglishControlPrompt
      ? `${metaContext}${dedupeNote}[Active Skill]\n${skillContext}\n\nFollow the Skill's Tips Directions above and generate ${count} ${EN_CATEGORY_HINT[category] || category} for this photo.`
      : `${metaContext}${dedupeNote}[Active Skill]\n${skillContext}\n\n根据上面 skill 的 Tips Directions，为这张照片生成 ${count} 条 ${CATEGORY_HINT[category] || category} 编辑建议。`
    : useEnglishControlPrompt
      ? `${metaContext}${dedupeNote}${analysisStep}follow every rule below and generate ${count} ${category} edit suggestions:\n\n${template}`
      : `${metaContext}${dedupeNote}${analysisStep}严格遵循以下所有规则，给出${count}条${category}编辑建议：\n\n${template}`;
  // Thinking level: env override > per-category default
  // Default: creative/wild = high, enhance/captions = minimal
  const defaultLevel = (category === 'creative' || category === 'wild') ? 'high' : 'minimal';
  const thinkingLevel = TIPS_THINKING_OVERRIDE || defaultLevel;
  return { systemPrompt, userText, thinkingLevel };
}

// Google structured output schema (only used with Google provider + gemini-3)
function getTipsSchema(locale?: string) {
  const language = getPromptLanguage(locale);
  return {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        emoji: { type: Type.STRING, description: '1 emoji' },
        label: { type: Type.STRING, description: `Short label in ${language} only, verb-first when natural` },
        desc: { type: Type.STRING, description: `Concise description in ${language} only` },
        editPrompt: { type: Type.STRING, description: 'Detailed English editing prompt' },
        category: { type: Type.STRING, enum: ['enhance', 'creative', 'wild', 'captions'] },
        aspectRatio: { type: Type.STRING, description: 'Only for recomposition tips', nullable: true },
      },
      required: ['emoji', 'label', 'desc', 'editPrompt', 'category'],
    },
  };
}

const JSON_FORMAT_SUFFIX_ZH = `\n\n以JSON数组格式输出，只输出JSON。每条必须包含editPrompt字段（英文详细编辑指令）：
[{"emoji":"emoji","label":"2-4个中文字","desc":"中文短描述20字以内","editPrompt":"(MUST be in English) FIRST: Clean up the scene... [detailed editing instructions specific to this tip]","category":"enhance|creative|wild|captions"}, ...]`;

const JSON_FORMAT_SUFFIX_EN = `\n\nOutput as JSON array only, no other text. Every tip MUST include editPrompt (detailed English instructions):
[{"emoji":"emoji","label":"2-3 English words","desc":"English description under 20 words","editPrompt":"FIRST: Clean up the scene... [detailed English editing instructions specific to this tip]","category":"enhance|creative|wild|captions"}, ...]`;

const JSON_FORMAT_SUFFIX_ZH_HANT = `\n\n請只輸出 JSON 陣列，不要加入其他文字。每一項都必須包含 editPrompt（詳細英文編輯指令）：
[{"emoji":"emoji","label":"2-4 個繁體中文字","desc":"20 字內的繁體中文簡短描述","editPrompt":"(MUST be in English) FIRST: Clean up the scene... [detailed editing instructions specific to this tip]","category":"enhance|creative|wild|captions"}, ...]`;

const JSON_FORMAT_SUFFIX_JA = `\n\nJSON 配列のみを出力し、ほかの文章は含めないでください。各項目には editPrompt（詳細な英語の編集指示）が必須です：
[{"emoji":"emoji","label":"短い日本語ラベル","desc":"20文字以内の日本語説明","editPrompt":"(MUST be in English) FIRST: Clean up the scene... [detailed editing instructions specific to this tip]","category":"enhance|creative|wild|captions"}, ...]`;

function getJsonFormatSuffix(locale?: string) {
  switch (normalizeLocale(locale)) {
    case 'en': return JSON_FORMAT_SUFFIX_EN;
    case 'ja': return JSON_FORMAT_SUFFIX_JA;
    case 'zh-Hant': return JSON_FORMAT_SUFFIX_ZH_HANT;
    default: return JSON_FORMAT_SUFFIX_ZH;
  }
}

// ── Image Format Helpers ─────────────────────────────────────────

/** Convert any image data URL to JPEG (quality 95). Pass-through if already JPEG or HTTP URL. */
export async function ensureJpeg(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith('data:image/') || dataUrl.startsWith('data:image/jpeg')) return dataUrl;
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
  const buf = Buffer.from(base64, 'base64');
  const jpegBuf = await sharp(buf).jpeg({ quality: 95 }).toBuffer();
  return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
}

// ── Image Content Helpers ────────────────────────────────────────

/** Build OpenRouter image content — uses URL directly if HTTP(S), else data URL */
function toImageContent(image: string) {
  if (image.startsWith('http')) {
    return { type: 'image_url' as const, image_url: { url: image } };
  }
  const dataUrl = image.startsWith('data:') ? image : `data:image/jpeg;base64,${image}`;
  return { type: 'image_url' as const, image_url: { url: dataUrl } };
}

/** Server-side: ensure image is base64 data URL (fetches HTTP URLs) for Google SDK inlineData */
async function ensureBase64Server(image: string): Promise<string> {
  if (image.startsWith('data:')) return image;
  if (image.startsWith('http')) {
    const res = await fetch(image);
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  }
  return `data:image/jpeg;base64,${image}`;
}

// ── OpenRouter Helpers ──────────────────────────────────────────

function openrouterHeaders() {
  return {
    'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
    'Content-Type': 'application/json',
  };
}

function normalizeOpenRouterModel(model: string): string {
  return model.includes('/') ? model : `google/${model}`;
}

// ── Session Management ──────────────────────────────────────────

// Google sessions use SDK Chat objects; OpenRouter sessions use message arrays
type GoogleSession = { type: 'google'; chat: Chat; lastUsed: number };
type OpenRouterSession = {
  type: 'openrouter';
  messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>;
  lastUsed: number;
};
type Session = GoogleSession | OpenRouterSession;

const sessions = new Map<string, Session>();
const SESSION_TTL = 30 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastUsed > SESSION_TTL) {
      sessions.delete(id);
    }
  }
}, 5 * 60 * 1000);

function chatSessionKey(projectId: string, locale?: string): string {
  return `${projectId}:${normalizeLocale(locale)}`;
}

function getOrCreateGoogleSession(projectId: string, locale?: string): Chat {
  const sessionKey = chatSessionKey(projectId, locale);
  const existing = sessions.get(sessionKey);
  if (existing && existing.type === 'google') {
    existing.lastUsed = Date.now();
    return existing.chat;
  }

  const chat = getAI().chats.create({
    model: MODEL,
    config: {
      systemInstruction: getChatSystemPrompt(locale),
      responseModalities: ['TEXT'],
    },
  });

  sessions.set(sessionKey, { type: 'google', chat, lastUsed: Date.now() });
  return chat;
}

function getOrCreateOpenRouterSession(projectId: string, locale?: string): OpenRouterSession {
  const sessionKey = chatSessionKey(projectId, locale);
  const existing = sessions.get(sessionKey);
  if (existing && existing.type === 'openrouter') {
    existing.lastUsed = Date.now();
    return existing;
  }

  const session: OpenRouterSession = {
    type: 'openrouter',
    messages: [{ role: 'system', content: getChatSystemPrompt(locale) }],
    lastUsed: Date.now(),
  };
  sessions.set(sessionKey, session);
  return session;
}

export function resetSession(projectId: string): void {
  sessions.delete(projectId);
  for (const key of sessions.keys()) {
    if (key.startsWith(`${projectId}:`)) sessions.delete(key);
  }
}

// ── Streaming Chat ──────────────────────────────────────────────

export type ChatStreamEvent =
  | { type: 'content'; text: string }
  | { type: 'image'; image: string }
  | { type: 'done' };

export async function* chatStreamWithModel(
  projectId: string,
  message: string,
  imageBase64?: string,
  wantImage?: boolean,
  aspectRatio?: string,
  locale?: string,
): AsyncGenerator<ChatStreamEvent> {
  if (process.env.MOCK_AI === 'true') {
    const mockText = normalizeLocale(locale) === 'en'
      ? imageBase64
        ? 'This is a strong photo with natural composition and balanced color. I prepared several editing ideas for you to preview below.'
        : 'Sure, I can help with that.'
      : imageBase64
        ? '这是一张很棒的照片！构图自然，色彩和谐。我为你准备了几组编辑建议，可以从下方卡片中选择预览效果。'
        : '好的，我来帮你处理。';
    for (let i = 0; i < mockText.length; i += 3) {
      await new Promise(r => setTimeout(r, 30));
      yield { type: 'content', text: mockText.slice(i, i + 3) };
    }
    yield { type: 'done' };
    return;
  }

  if (PROVIDER === 'openrouter') {
    yield* chatStreamOpenRouter(projectId, message, imageBase64, wantImage, aspectRatio, locale);
  } else {
    yield* chatStreamGoogle(projectId, message, imageBase64, wantImage, aspectRatio, locale);
  }
}

// --- Google Provider ---
async function* chatStreamGoogle(
  projectId: string,
  message: string,
  imageBase64?: string,
  wantImage?: boolean,
  aspectRatio?: string,
  locale?: string,
): AsyncGenerator<ChatStreamEvent> {
  const chat = getOrCreateGoogleSession(projectId, locale);

  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
  if (imageBase64) {
    const resolved = await ensureBase64Server(imageBase64);
    const base64Data = resolved.replace(/^data:image\/\w+;base64,/, '');
    const mimeType = resolved.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
    parts.push({ inlineData: { mimeType, data: base64Data } });
  }
  parts.push({ text: message });

  const config: Record<string, unknown> = {};
  if (wantImage) {
    config.responseModalities = ['TEXT', 'IMAGE'];
    if (aspectRatio) {
      config.imageConfig = { aspectRatio };
    }
  } else {
    config.responseModalities = ['TEXT'];
  }

  const stream = await chat.sendMessageStream({ message: parts, config });

  for await (const chunk of stream) {
    const chunkParts = chunk.candidates?.[0]?.content?.parts;
    if (!chunkParts) continue;
    for (const part of chunkParts) {
      if (part.inlineData?.data) {
        const mime = part.inlineData.mimeType || 'image/png';
        const raw = `data:${mime};base64,${part.inlineData.data}`;
        yield { type: 'image', image: await ensureJpeg(raw) };
      } else if (part.text) {
        yield { type: 'content', text: part.text };
      }
    }
  }
  yield { type: 'done' };
}

// --- OpenRouter Provider ---
async function* chatStreamOpenRouter(
  projectId: string,
  message: string,
  imageBase64?: string,
  wantImage?: boolean,
  aspectRatio?: string,
  locale?: string,
): AsyncGenerator<ChatStreamEvent> {
  const session = getOrCreateOpenRouterSession(projectId, locale);

  // Build user message
  let userContent: string | Array<Record<string, unknown>>;
  if (imageBase64) {
    userContent = [
      toImageContent(imageBase64),
      { type: 'text', text: message },
    ];
  } else {
    userContent = message;
  }
  session.messages.push({ role: 'user', content: userContent });

  const body: Record<string, unknown> = {
    model: OPENROUTER_MODEL,
    messages: session.messages,
    // Match Google API defaults for image editing fidelity
    temperature: 1.0,
    top_p: 0.95,
  };

  if (wantImage) {
    body.modalities = ['image', 'text'];
    body.temperature = 1.0;
    if (aspectRatio) {
      body.image_config = { aspect_ratio: aspectRatio };
    }
    // Image generation: non-streaming (images come in final response)
    body.stream = false;
  } else {
    // Text-only: use streaming
    body.stream = true;
  }

  const res = await fetch(OPENROUTER_BASE, {
    method: 'POST',
    headers: openrouterHeaders(),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenRouter error ${res.status}: ${errText}`);
  }

  if (wantImage) {
    // Non-streaming: parse full JSON response
    const data = await res.json();
    const choice = data.choices?.[0]?.message;
    if (!choice) throw new Error('No response from OpenRouter');

    // Text content
    if (choice.content) {
      yield { type: 'content', text: choice.content };
    }

    // Images
    if (choice.images && Array.isArray(choice.images)) {
      for (const img of choice.images) {
        const url = img.image_url?.url || img.url;
        if (url) {
          yield { type: 'image', image: await ensureJpeg(url) };
        }
      }
    }

    // Save assistant message to history
    session.messages.push({ role: 'assistant', content: choice.content || '' });
  } else {
    // Streaming: parse SSE
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();
        if (payload === '[DONE]') break;
        try {
          const chunk = JSON.parse(payload);
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content) {
            fullText += delta.content;
            yield { type: 'content', text: delta.content };
          }
        } catch { /* skip malformed chunks */ }
      }
    }

    // Save assistant message to history
    session.messages.push({ role: 'assistant', content: fullText });
  }

  yield { type: 'done' };
}

// ── Stateless Preview Image Generation ──────────────────────────

// generatePreviewImage and lastUsedModel removed — use model-router.ts instead

export async function generatePreviewImageGoogle(
  imageBase64: string,
  editPrompt: string,
  aspectRatio?: string,
): Promise<{ image: string | null; usage?: { inputTokens: number; outputTokens: number; modelId: string } }> {
  const config: Record<string, unknown> = {
    responseModalities: ['IMAGE'],
  };
  if (aspectRatio) {
    config.imageConfig = { aspectRatio };
  }

  // Build content parts: text-only when no image, image+text otherwise
  const isTextOnly = !imageBase64;

  let contentParts: any[];
  if (isTextOnly) {
    contentParts = [{ text: editPrompt }];
  } else {
    const resolved = await ensureBase64Server(imageBase64);
    contentParts = [
      { inlineData: { mimeType: resolved.startsWith('data:image/png') ? 'image/png' : 'image/jpeg', data: resolved.replace(/^data:image\/\w+;base64,/, '') } },
      { text: editPrompt },
    ];
  }

  const result = await getAI().models.generateContent({
    model: MODEL,
    contents: [{ role: 'user', parts: contentParts }],
    config,
  });

  checkBlockReason(result, 'Google');

  const usageMeta = (result as any).usageMetadata;
  const usage = usageMeta ? { inputTokens: usageMeta.promptTokenCount ?? 0, outputTokens: usageMeta.candidatesTokenCount ?? 0, modelId: MODEL } : undefined;

  const parts = result.candidates?.[0]?.content?.parts;
  if (!parts) {
    console.warn('[Google] No parts in response — model returned empty');
    return { image: null, usage };
  }
  let text = '';
  let image: string | null = null;
  for (const part of parts) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType || 'image/png';
      image = await ensureJpeg(`data:${mime};base64,${part.inlineData.data}`);
    } else if (part.text) {
      text += part.text;
    }
  }
  if (text) {
    console.log(`[Google] Text in response (${text.length} chars): ${text.slice(0, 300)}`);
  }
  if (image) {
    const inputLen = imageBase64?.length ?? 0;
    const outputLen = image.length;
    console.log(`[Google] Image generated: input=${(inputLen/1024).toFixed(0)}KB output=${(outputLen/1024).toFixed(0)}KB ratio=${(outputLen/inputLen*100).toFixed(0)}%`);
  } else {
    console.warn('[Google] No image in response parts');
  }
  return { image, usage };
}

export async function generatePreviewImageOpenRouter(
  imageBase64: string,
  editPrompt: string,
  aspectRatio?: string,
  thinkingEffort?: OpenRouterReasoningEffort,
  modelOverride?: string,
): Promise<{ image: string | null; usage?: { inputTokens: number; outputTokens: number; modelId: string } }> {
  const modelId = modelOverride ? normalizeOpenRouterModel(modelOverride) : OPENROUTER_MODEL;
  // Text-only generation (no input image) uses a different system prompt
  const isTextToImage = !imageBase64;
  const systemPrompt = isTextToImage
    ? 'You are a world-class AI image generator. Generate a high-quality, photorealistic image based on the user\'s description. Output the image directly.'
    : SYSTEM_PROMPT;

  const userContent = isTextToImage
    ? [{ type: 'text', text: editPrompt }]
    : [
        toImageContent(imageBase64),
        { type: 'text', text: editPrompt },
      ];

  const body: Record<string, unknown> = {
    model: modelId,
    stream: false,
    modalities: ['image', 'text'],
    temperature: 1.0,
    reasoning: { effort: thinkingEffort || 'minimal' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  };
  if (aspectRatio && aspectRatio !== 'auto') {
    body.image_config = { aspect_ratio: aspectRatio };
  }

  const bodyJson = JSON.stringify(body);
  console.log(`[OpenRouter] generatePreview model=${modelId} reasoning=${thinkingEffort || 'minimal'} bodySize=${(bodyJson.length/1024).toFixed(0)}KB`);
  const t0 = Date.now();
  const res = await fetch(OPENROUTER_BASE, {
    method: 'POST',
    headers: openrouterHeaders(),
    body: bodyJson,
  });
  const ttfb = Date.now() - t0;

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`[OpenRouter] ${res.status} (TTFB ${ttfb}ms): ${errText.slice(0, 200)}`);
    return { image: null };
  }

  const t1 = Date.now();
  const data = await res.json();
  const downloadMs = Date.now() - t1;
  console.log(`[OpenRouter] TTFB=${ttfb}ms download=${downloadMs}ms total=${Date.now() - t0}ms`);


  const orUsage = data.usage ? { inputTokens: data.usage.prompt_tokens ?? 0, outputTokens: data.usage.completion_tokens ?? 0, modelId } : undefined;

  const choice = data.choices?.[0]?.message;
  if (!choice) {
    console.error('[OpenRouter] No choice in response:', JSON.stringify(data).slice(0, 300));
    return { image: null, usage: orUsage };
  }

  // Log text content (may contain refusal or explanation)
  if (choice.content) {
    console.log(`[OpenRouter] Text in response (${choice.content.length} chars): ${choice.content.slice(0, 300)}`);
  }

  // Extract image from response
  if (choice.images && Array.isArray(choice.images)) {
    for (const img of choice.images) {
      const url = img.image_url?.url || img.url;
      if (url) {
        const outputLen = url.length;
        const inputLen = imageBase64?.length ?? 0;
        const t2 = Date.now();
        const result = await ensureJpeg(url);
        console.log(`[OpenRouter] Image generated: input=${(inputLen/1024).toFixed(0)}KB output=${(outputLen/1024).toFixed(0)}KB ensureJpeg=${Date.now() - t2}ms`);
        return { image: result, usage: orUsage };
      }
    }
  }
  console.warn('[OpenRouter] No image in response, content:', (choice.content || '').slice(0, 100));
  return { image: null, usage: orUsage };
}

export async function generateTipsPreviewImageOpenRouter(
  imageBase64: string,
  editPrompt: string,
  aspectRatio?: string,
): Promise<{ image: string | null; usage?: TokenUsage }> {
  const modelId = normalizeOpenRouterModel(TIPS_PREVIEW_IMAGE_MODEL);
  if (normalizeImageModelId(TIPS_PREVIEW_IMAGE_MODEL) === 'gemini-2.1') {
    return nanoBanana21Backend.generate({ image: imageBase64, prompt: editPrompt, aspectRatio, imageResolution: '1K' });
  }
  const thinkingEffort = (process.env.TIPS_PREVIEW_THINKING || 'low') as OpenRouterReasoningEffort;
  return generatePreviewImageOpenRouter(
    imageBase64,
    editPrompt,
    aspectRatio,
    thinkingEffort,
    modelId,
  );
}

// ── Multi-Reference Image Generation ────────────────────────────
// Used when an edit needs multiple explicit input images.
// Each image gets a labeled role so Gemini knows what to do with each.

export interface ImageReference {
  url: string;   // base64 data URL
  role: string;  // e.g. "原图（人脸/人物保真参考）", "当前编辑版本（编辑基础）"
}

export async function generateImageWithReferences(
  images: ImageReference[],
  editPrompt: string,
  aspectRatio?: string,
  thinkingEffort?: 'minimal' | 'high',
  modelOverride?: string,
): Promise<{ image: string | null; usage?: TokenUsage }> {
  // Build a prompt that labels each image by its role
  const imageLabels = images
    .map((img, i) => `[图片${i + 1}: ${img.role}]`)
    .join('\n');
  const fullPrompt = `${imageLabels}\n\n${editPrompt}`;

  const urls = images.map(img => img.url);
  const result = await generateWithMultipleImages(urls, fullPrompt, true, thinkingEffort, modelOverride);

  if (result.text) {
    console.log(`[generateImageWithReferences] model text: ${result.text.slice(0, 300)}`);
  }
  if (result.image) {
    console.log('✅ [generateImageWithReferences] multi-image generation succeeded');
    return { image: result.image, usage: result.usage };
  }
  // Fallback: if multi-image failed, use single-image on the first image (edit base = images[0])
  console.warn('⚠️ [generateImageWithReferences] multi-image failed, falling back to single image');
  const base = images[0].url;
  const fallback = PROVIDER === 'openrouter' || modelOverride
    ? await generatePreviewImageOpenRouter(base, editPrompt, aspectRatio, thinkingEffort, modelOverride)
    : await generatePreviewImageGoogle(base, editPrompt, aspectRatio);
  return fallback;
}

// ── Multi-Image Generation (for experiments) ─────────────────────

export async function generateWithMultipleImages(
  images: string[],       // base64 data URLs
  prompt: string,
  wantImage: boolean,
  thinkingEffort?: 'minimal' | 'high',
  modelOverride?: string,
): Promise<{ text?: string; image?: string; usage?: TokenUsage }> {
  if (PROVIDER === 'openrouter' || modelOverride) {
    return generateMultiImageOpenRouter(images, prompt, wantImage, thinkingEffort, modelOverride);
  } else {
    return generateMultiImageGoogle(images, prompt, wantImage);
  }
}

async function generateMultiImageGoogle(
  images: string[],
  prompt: string,
  wantImage: boolean,
): Promise<{ text?: string; image?: string; usage?: TokenUsage }> {
  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];

  for (const img of images) {
    const resolved = await ensureBase64Server(img);
    const base64Data = resolved.replace(/^data:image\/\w+;base64,/, '');
    const mimeType = resolved.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
    parts.push({ inlineData: { mimeType, data: base64Data } });
  }
  parts.push({ text: prompt });

  const config: Record<string, unknown> = {
    responseModalities: wantImage ? ['TEXT', 'IMAGE'] : ['TEXT'],
  };

  const result = await getAI().models.generateContent({
    model: MODEL,
    contents: [{ role: 'user', parts }],
    config,
  });

  checkBlockReason(result, 'Google-Multi');
  const meta = result.usageMetadata;
  const usage: TokenUsage | undefined = meta ? {
    inputTokens: meta.promptTokenCount ?? 0,
    outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
    modelId: MODEL,
  } : undefined;
  const resultParts = result.candidates?.[0]?.content?.parts;
  if (!resultParts) {
    console.warn('[Google-Multi] No parts in response — model returned empty');
    return { usage };
  }

  let text: string | undefined;
  let image: string | undefined;

  for (const part of resultParts) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType || 'image/png';
      image = await ensureJpeg(`data:${mime};base64,${part.inlineData.data}`);
    } else if (part.text) {
      text = (text || '') + part.text;
    }
  }

  if (text) console.log(`[Google-Multi] Text (${text.length} chars): ${text.slice(0, 300)}`);
  if (image) console.log(`[Google-Multi] Image generated: ${(image.length/1024).toFixed(0)}KB`);
  else if (wantImage) console.warn('[Google-Multi] No image in response');

  return { text, image, usage };
}

async function generateMultiImageOpenRouter(
  images: string[],
  prompt: string,
  wantImage: boolean,
  thinkingEffort?: 'minimal' | 'high',
  modelOverride?: string,
): Promise<{ text?: string; image?: string; usage?: TokenUsage }> {
  const modelId = modelOverride ? normalizeOpenRouterModel(modelOverride) : OPENROUTER_MODEL;
  const content: Array<Record<string, unknown>> = [];

  for (const img of images) {
    content.push(toImageContent(img));
  }
  content.push({ type: 'text', text: prompt });

  const body: Record<string, unknown> = {
    model: modelId,
    stream: false,
    temperature: 1.0,
    reasoning: { effort: thinkingEffort || 'minimal' },
    messages: [
      { role: 'user', content },
    ],
  };

  console.log(`[OpenRouter] generateMultiImage model=${modelId} reasoning=${thinkingEffort || 'minimal'}`);
  if (wantImage) {
    body.modalities = ['image', 'text'];
  }

  const res = await fetch(OPENROUTER_BASE, {
    method: 'POST',
    headers: openrouterHeaders(),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenRouter multi-image error ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const usage: TokenUsage | undefined = data.usage ? {
    inputTokens: data.usage.prompt_tokens ?? 0,
    outputTokens: data.usage.completion_tokens ?? 0,
    modelId,
    ...(typeof data.usage.cost === 'number' && Number.isFinite(data.usage.cost) && data.usage.cost >= 0
      ? { providerCostUsd: data.usage.cost } : {}),
  } : undefined;
  const choice = data.choices?.[0]?.message;
  if (!choice) return { usage };

  const text: string | undefined = choice.content || undefined;
  let image: string | undefined;

  if (text) console.log(`[OpenRouter-Multi] Text (${text.length} chars): ${text.slice(0, 300)}`);

  if (choice.images && Array.isArray(choice.images)) {
    for (const img of choice.images) {
      const url = img.image_url?.url || img.url;
      if (url) { image = await ensureJpeg(url); break; }
    }
  }

  if (image) console.log(`[OpenRouter-Multi] Image generated: ${(image.length/1024).toFixed(0)}KB`);
  else if (wantImage) console.warn('[OpenRouter-Multi] No image in response');

  return { text, image, usage };
}

// ── Streaming All Tips (single call for all 6) ─────────────────
// Faster than 3 parallel calls — one API round trip, streams tips incrementally

// ── EditPrompt Retry Wrapper ─────────────────────────────────────
// Wraps a tips stream: if any tips come through without editPrompt, generates it separately.
// This handles cases where the model omits editPrompt from the JSON output.

async function* withEditPromptRetry(
  tipsStream: AsyncGenerator<Tip>,
  imageBase64: string,
  category: TipCategory,
  label: string,
  locale?: string,
): AsyncGenerator<Tip> {
  const completedLabels = new Set<string>();
  const partialTips = new Map<string, Tip>(); // label → most recent partial tip

  for await (const tip of tipsStream) {
    if (tip.editPrompt) {
      completedLabels.add(tip.label);
      partialTips.delete(tip.label);
    } else if (tip.label && !completedLabels.has(tip.label)) {
      partialTips.set(tip.label, tip);
    }
    yield tip;
  }

  // Retry: generate editPrompt for partial tips that never received a complete version
  if (partialTips.size > 0) {
    tlog(`[tips:${label}] ⚠️ ${partialTips.size} tips missing editPrompt, generating separately...`);
    const entries = [...partialTips.values()];
    const results = await Promise.allSettled(
      entries.map(t => generateEditPromptForTip(imageBase64, t, locale))
    );
    for (let i = 0; i < entries.length; i++) {
      const result = results[i];
      if (result.status === 'fulfilled' && result.value) {
        tlog(`[tips:${label}] ✅ editPrompt retry OK for "${entries[i].label}" (${result.value.length} chars)`);
        yield { ...entries[i], editPrompt: result.value };
      } else {
        const reason = result.status === 'rejected' ? result.reason?.message : 'null result';
        tlog(`[tips:${label}] ❌ editPrompt retry FAILED for "${entries[i].label}": ${reason}`);
      }
    }
  }
}

// ── Fast Tips Phase 1: emoji+label+desc+category only (no editPrompt) ──────
// Very short prompt → ~3s to first result (vs 8-10s with full .md templates)

const FAST_TIPS_SYSTEM = `你是图片编辑建议专家。快速分析图片给出6条编辑方向（2 enhance + 2 creative + 2 wild）。
label中文3-6字动词开头。desc中文10-20字。不需要editPrompt。`;

const FAST_TIPS_FORMAT = `\n\n请以JSON数组输出，只输出JSON：
[{"emoji":"1个emoji","label":"中文3-6字","desc":"中文10-20字描述","category":"enhance|creative|wild"}, ...]`;

const FAST_TIPS_SYSTEM_EN = `You are a photo-editing ideas expert. Analyze the image quickly and provide six directions: two enhance, two creative, and two wild. Use a short verb-first label and a concise description. Do not include editPrompt.`;

const FAST_TIPS_FORMAT_EN = `\n\nOutput only a JSON array:
[{"emoji":"one emoji","label":"2-3 English words","desc":"English description under 20 words","category":"enhance|creative|wild"}, ...]`;

export async function* streamFastTips(imageBase64: string, locale?: string): AsyncGenerator<Omit<Tip, 'editPrompt'> & { editPrompt?: string }> {
  if (process.env.MOCK_AI === 'true') {
    for (const cat of ['enhance', 'creative', 'wild'] as const) {
      yield* streamTipsByCategory(imageBase64, cat, undefined, 2, undefined, locale);
    }
    return;
  }
  const res = await fetch(OPENROUTER_BASE, {
    method: 'POST',
    headers: openrouterHeaders(),
    body: JSON.stringify({
      model: TIPS_OPENROUTER_MODEL,
      stream: true,
      messages: [
        {
          role: 'system',
          content: `${getTipsLanguageInstruction(locale)}\n\n${normalizeLocale(locale) === 'en' ? FAST_TIPS_SYSTEM_EN : FAST_TIPS_SYSTEM}`,
        },
        {
          role: 'user',
          content: [
            toImageContent(imageBase64),
            {
              type: 'text',
              text: normalizeLocale(locale) === 'en'
                ? `Analyze the image for face scale, specific objects, and emotional tone. Give six suggestions: two enhance, two creative, and two wild. Output emoji, label, desc, and category only.${FAST_TIPS_FORMAT_EN}`
                : `分析图片（判断人脸大小、具体物品、情绪基调），给出6条建议（2 enhance + 2 creative + 2 wild）。只输出emoji+label+desc+category。${FAST_TIPS_FORMAT}`,
            },
          ],
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Fast tips error ${res.status}`);

  // Reuse incremental parser — tips without editPrompt are fine here
  for await (const tip of parseIncrementalTipsFromStream(sseToTextIterator(res, 'fast'), 'fast')) {
    yield tip;
  }
}

// ── EditPrompt generation for a single tip (Phase 2) ────────────
export async function generateEditPromptForTip(
  imageBase64: string,
  tip: { emoji: string; label: string; desc: string; category: string },
  locale?: string,
): Promise<string | null> {
  const cat = tip.category as 'enhance' | 'creative' | 'wild';
  const template = getPromptTemplate(cat, locale) ?? '';
  const systemPrompt = buildCategorySystemPrompt(cat);

  const res = await fetch(OPENROUTER_BASE, {
    method: 'POST',
    headers: openrouterHeaders(),
    body: JSON.stringify({
      model: TIPS_OPENROUTER_MODEL,
      stream: false,
      modalities: ['text'],
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            toImageContent(imageBase64),
            {
              type: 'text',
              text: normalizeLocale(locale) === 'en'
                ? `This photo has one editing suggestion: ${tip.emoji} ${tip.label} (${tip.desc}).\n\nFollow the rules below and generate a detailed English editPrompt under 200 words. Output only the editPrompt string, with no JSON or explanation.\n\n${template}`
                : `这张图片有一条编辑建议：${tip.emoji} ${tip.label}（${tip.desc}）\n\n严格遵循以下规范，为这条建议生成详细的 editPrompt（英文，200词以内）。只输出 editPrompt 字符串本身，不要 JSON，不要解释。\n\n${template}`,
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) return null;
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content;
  return typeof text === 'string' ? text.trim() : null;
}

export async function* streamAllTips(imageBase64: string, locale?: string): AsyncGenerator<Tip> {
  for (const cat of ['enhance', 'creative', 'wild'] as const) {
    yield* streamTipsByCategory(imageBase64, cat, undefined, 2, undefined, locale);
  }
}

// ── Streaming Tips Generation (per-category) ────────────────────

/** Token usage accumulator for billing */
export interface UsageAccum { inputTokens: number; outputTokens: number; model: string }

export async function* streamTipsByCategory(
  imageBase64: string,
  category: TipCategory,
  metadata?: { takenAt?: string; location?: string },
  count: number = 2,
  existingLabels?: string[],
  locale?: string,
  skillContext?: string,
  usageAccum?: UsageAccum,
): AsyncGenerator<Tip> {
  if (process.env.MOCK_AI === 'true') {
    const mockTipsZh: Record<string, Tip[]> = {
      enhance: [
        { emoji: '🌅', label: '电影感光影', desc: '增强光影对比，营造电影级氛围。', editPrompt: 'Enhance with cinematic lighting, add warm golden hour glow, increase contrast between highlights and shadows.', category: 'enhance' },
        { emoji: '📷', label: '胶片质感', desc: '添加柔和颗粒和复古色调。', editPrompt: 'Apply analog film look with soft grain, slightly faded blacks, and warm vintage color grading.', category: 'enhance' },
      ],
      creative: [
        { emoji: '🦋', label: '蝴蝶停驻', desc: '一只蓝色蝴蝶停在肩膀上。', editPrompt: 'Add a photorealistic blue morpho butterfly perched on the shoulder, with natural shadow and lighting matching the scene.', category: 'creative' },
        { emoji: '🌸', label: '樱花飘落', desc: '画面中飘落几片粉色花瓣。', editPrompt: 'Add several photorealistic pink cherry blossom petals gently falling through the scene with natural depth of field blur.', category: 'creative' },
      ],
      wild: [
        { emoji: '🔮', label: '微缩世界', desc: '场景变成精致的微缩模型。', editPrompt: 'Transform the entire scene into a tilt-shift miniature model with exaggerated depth of field and saturated colors.', category: 'wild' },
        { emoji: '🌊', label: '水下幻境', desc: '整个画面沉入梦幻的水下世界。', editPrompt: 'Transform the scene to appear submerged underwater with light rays filtering from above, floating bubbles, and caustic light patterns.', category: 'wild' },
      ],
      captions: [
        { emoji: '✍️', label: '加创意文案', desc: '叠加与画面高度相关的创意文字。', editPrompt: 'Add a photorealistic text overlay with a creative caption specific to this image. Use elegant cursive script in warm cream color at the bottom-third of the image with a subtle drop shadow for readability. Preserve the exact composition and all people\'s faces exactly.', category: 'captions' },
        { emoji: '📝', label: '加诗意标题', desc: '用诗意语言为画面命名。', editPrompt: 'Add a photorealistic text overlay with a poetic title for this image. Use clean minimal sans-serif font in soft white color, centered at the bottom of the image with a semi-transparent overlay behind the text. Preserve the exact composition and all people\'s faces exactly.', category: 'captions' },
      ],
    };
    const mockTipsEn: Record<string, Tip[]> = {
      enhance: [
        { emoji: '🌅', label: 'Cinematic Light', desc: 'Shape contrast and warmth for a cinematic atmosphere.', editPrompt: 'Enhance with cinematic lighting, add warm golden hour glow, increase contrast between highlights and shadows.', category: 'enhance' },
        { emoji: '📷', label: 'Film Texture', desc: 'Add gentle grain and a refined vintage grade.', editPrompt: 'Apply analog film look with soft grain, slightly faded blacks, and warm vintage color grading.', category: 'enhance' },
      ],
      creative: [
        { emoji: '🦋', label: 'Butterfly Visit', desc: 'Place a blue butterfly naturally on the shoulder.', editPrompt: 'Add a photorealistic blue morpho butterfly perched on the shoulder, with natural shadow and lighting matching the scene.', category: 'creative' },
        { emoji: '🌸', label: 'Falling Blossoms', desc: 'Let a few pink petals drift through the scene.', editPrompt: 'Add several photorealistic pink cherry blossom petals gently falling through the scene with natural depth of field blur.', category: 'creative' },
      ],
      wild: [
        { emoji: '🔮', label: 'Miniature World', desc: 'Turn the scene into a detailed miniature set.', editPrompt: 'Transform the entire scene into a tilt-shift miniature model with exaggerated depth of field and saturated colors.', category: 'wild' },
        { emoji: '🌊', label: 'Underwater Dream', desc: 'Submerge the whole scene in a luminous underwater world.', editPrompt: 'Transform the scene to appear submerged underwater with light rays filtering from above, floating bubbles, and caustic light patterns.', category: 'wild' },
      ],
      captions: [
        { emoji: '✍️', label: 'Creative Caption', desc: 'Add a scene-specific line with expressive typography.', editPrompt: 'Add a photorealistic text overlay with a creative caption specific to this image. Use elegant cursive script in warm cream color at the bottom-third of the image with a subtle drop shadow for readability. Preserve the exact composition and all people\'s faces exactly.', category: 'captions' },
        { emoji: '📝', label: 'Poetic Title', desc: 'Give the image a concise poetic title.', editPrompt: 'Add a photorealistic text overlay with a poetic title for this image. Use clean minimal sans-serif font in soft white color, centered at the bottom of the image with a semi-transparent overlay behind the text. Preserve the exact composition and all people\'s faces exactly.', category: 'captions' },
      ],
    };
    const mockTips = normalizeLocale(locale) === 'en' ? mockTipsEn : mockTipsZh;
    const tips = mockTips[category] || mockTips.enhance;
    for (const tip of tips) {
      await new Promise(r => setTimeout(r, 200));
      yield tip;
    }
    return;
  }

  // Cap output: AI sometimes returns more tips than requested.
  // Track all unique labels (partial + complete) to enforce the limit, even if we
  // need to fall back to a secondary provider mid-stream.
  const labels = new Set<string>();

  const providers: TipsProvider[] = [TIPS_PROVIDER];
  if (TIPS_PROVIDER === 'openrouter' && process.env.GOOGLE_API_KEY?.trim()) {
    providers.push('google');
  }

  let lastError: unknown;
  for (const [index, provider] of providers.entries()) {
    try {
      const source = provider === 'openrouter'
          ? streamTipsByCategoryOpenRouter(imageBase64, category, metadata, count, existingLabels, locale, skillContext, usageAccum)
          : streamTipsByCategoryGoogle(imageBase64, category, metadata, count, existingLabels, locale, skillContext, usageAccum);

      for await (const tip of source) {
        if (tip.label && !labels.has(tip.label) && labels.size >= count) continue;
        if (tip.label) labels.add(tip.label);
        yield tip;
      }
      return;
    } catch (error) {
      // Content blocked = NSFW image, no point retrying with any provider — re-throw immediately
      if (error instanceof ContentBlockedError) {
        console.warn(`[tips] Content blocked for ${category}, skipping (no fallback)`);
        throw error;
      }
      lastError = error;
      const nextProvider = providers[index + 1];
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[tips] provider ${provider} failed for ${category}`, error);
      tlog(`[tips:${provider}:${category}] provider failed: ${message}`);
      if (!nextProvider) break;
      console.warn(`[tips] falling back from ${provider} to ${nextProvider} for ${category}`);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Tips provider failed');
}

// --- Google Provider ---
async function* streamTipsByCategoryGoogle(
  imageBase64: string,
  category: TipCategory,
  metadata?: { takenAt?: string; location?: string },
  count: number = 2,
  existingLabels?: string[],
  locale?: string,
  skillContext?: string,
  usageAccum?: UsageAccum,
): AsyncGenerator<Tip> {
  const { systemPrompt, userText, thinkingLevel } = buildTipsPrompt(category, metadata, count, existingLabels, skillContext, locale);

  const supportsStructuredOutput = MODEL.includes('gemini-3');
  const languageInstruction = getTipsLanguageInstruction(locale);
  // Gemini 3.x uses thinkingLevel (minimal/low/medium/high), not thinkingBudget
  const isGemini3 = MODEL.includes('gemini-3');
  const config: Record<string, unknown> = {
    systemInstruction: `${languageInstruction}\n\n${systemPrompt}`,
    ...(isGemini3
      ? { thinkingConfig: { thinkingLevel } }
      : { thinkingConfig: { thinkingBudget: thinkingLevel === 'high' ? -1 : thinkingLevel === 'minimal' ? 0 : 1024 } }),
  };
  if (supportsStructuredOutput) {
    config.responseMimeType = 'application/json';
    config.responseSchema = getTipsSchema(locale);
  }

  const promptSuffix = supportsStructuredOutput ? '' : getJsonFormatSuffix(locale);
  const resolved = await ensureBase64Server(imageBase64);
  const base64Data = resolved.replace(/^data:image\/\w+;base64,/, '');
  const mimeType = resolved.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
  const stream = await getAI().models.generateContentStream({
    model: MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType, data: base64Data } },
          { text: `${userText}${promptSuffix}` },
        ],
      },
    ],
    config,
  });

  // Wrap stream to capture usageMetadata from last chunk
  let lastUsage: { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
  async function* streamWithUsageCapture() {
    for await (const chunk of stream) {
      if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
      yield chunk;
    }
  }

  yield* withEditPromptRetry(
    parseIncrementalTipsFromStream(streamToTextIterator(streamWithUsageCapture()), `google:${category}`, category),
    imageBase64, category, `google:${category}`, locale,
  );

  // Capture token usage for billing
  if (usageAccum && lastUsage) {
    usageAccum.inputTokens += lastUsage.promptTokenCount ?? 0;
    usageAccum.outputTokens += lastUsage.candidatesTokenCount ?? 0;
    usageAccum.model = MODEL + ':text'; // Tips output is text, use text token rate
  }
}

// --- OpenRouter Provider ---
async function* streamTipsByCategoryOpenRouter(
  imageBase64: string,
  category: TipCategory,
  metadata?: { takenAt?: string; location?: string },
  count: number = 2,
  existingLabels?: string[],
  locale?: string,
  skillContext?: string,
  usageAccum?: UsageAccum,
): AsyncGenerator<Tip> {
  const { systemPrompt, userText, thinkingLevel } = buildTipsPrompt(category, metadata, count, existingLabels, skillContext, locale);
  const languageInstruction = getTipsLanguageInstruction(locale);
  // OpenRouter uses effort: minimal/low/medium/high
  const reasoning = { effort: thinkingLevel };

  const t0 = Date.now();
  tlog(`[tips:openrouter:${category}] fetch start (reasoning: ${reasoning.effort})`);
  const res = await fetch(OPENROUTER_BASE, {
    method: 'POST',
    headers: openrouterHeaders(),
    body: JSON.stringify({
      model: TIPS_OPENROUTER_MODEL,
      stream: true,
      modalities: ['text'],
      reasoning,
      messages: [
        { role: 'system', content: `${languageInstruction}\n\n${systemPrompt}` },
        {
          role: 'user',
          content: [
            toImageContent(imageBase64),
            { type: 'text', text: `${userText}${getJsonFormatSuffix(locale)}` },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 403 || errText.includes('PROHIBITED_CONTENT')) {
      throw new ContentBlockedError(errText);
    }
    throw new Error(`OpenRouter tips error ${res.status}: ${errText}`);
  }

  tlog(`[tips:openrouter:${category}] headers received at +${Date.now() - t0}ms`);
  yield* withEditPromptRetry(
    parseIncrementalTipsFromStream(sseToTextIterator(res, `or:${category}`, usageAccum), `or:${category}`, category),
    imageBase64, category, `or:${category}`, locale,
  );

  // Set model for billing — Tips output is text, use :text rate suffix
  if (usageAccum) {
    usageAccum.model = TIPS_OPENROUTER_MODEL + ':text';
  }

  tlog(`[tips:openrouter:${category}] stream done at +${Date.now() - t0}ms`);
}

// ── Shared Incremental JSON Parser ──────────────────────────────

async function* streamToTextIterator(

  stream: AsyncIterable<any>,
): AsyncGenerator<string> {
  for await (const chunk of stream) {
    checkBlockReason(chunk, 'Google-Stream');
    const text = chunk.candidates?.[0]?.content?.parts?.[0]?.text;
    if (text) yield text;
  }
}

async function* sseToTextIterator(res: Response, label: string, usageOut?: UsageAccum): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let firstToken = true;
  const t0 = Date.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') {
        tlog(`[tips:${label}] DONE at +${Date.now() - t0}ms`);
        return;
      }
      try {
        const chunk = JSON.parse(payload);
        // OpenRouter: detect content blocked by upstream provider (e.g. Gemini safety filter)
        if (chunk.error) {
          const msg = typeof chunk.error === 'string' ? chunk.error : chunk.error.message || JSON.stringify(chunk.error);
          console.warn(`[${label}] SSE error: ${msg}`);
          throw new ContentBlockedError(msg);
        }
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason === 'content_filter') {
          throw new ContentBlockedError('content_filter');
        }
        // Capture usage from final chunk (OpenRouter includes it in last SSE event)
        if (chunk.usage && usageOut) {
          usageOut.inputTokens = chunk.usage.prompt_tokens ?? 0;
          usageOut.outputTokens = chunk.usage.completion_tokens ?? 0;
        }
        const text = choice?.delta?.content;
        if (text) {
          if (firstToken) {
            tlog(`[tips:${label}] first-token at +${Date.now() - t0}ms`);
            firstToken = false;
          }
          yield text;
        }
      } catch (e) {
        if (e instanceof ContentBlockedError) throw e;
        /* skip malformed JSON */
      }
    }
  }
}

// Extract a single quoted string field value from a (potentially partial) JSON object string
function extractJsonStringField(json: string, field: string): string | null {
  const regex = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const match = json.match(regex);
  if (!match) return null;
  // Use the same decoded label for partial and complete objects. Otherwise an
  // escaped quote becomes a second suggestion and triggers an unnecessary repair.
  try { return JSON.parse(`"${match[1]}"`) as string; } catch { return null; }
}

// Try to build a partial Tip — category is injected since it comes after editPrompt in the JSON stream
function tryPartialTip(partialObj: string, defaultCategory: TipCategory): Tip | null {
  const label = extractJsonStringField(partialObj, 'label');
  const desc = extractJsonStringField(partialObj, 'desc');
  if (!label || !desc) return null;
  const category = extractJsonStringField(partialObj, 'category') ?? defaultCategory;
  return {
    emoji: extractJsonStringField(partialObj, 'emoji') ?? '',
    label,
    desc,
    category: category as Tip['category'],
    editPrompt: '',      // signals "partial — editPrompt not yet available"
    previewStatus: 'none',
  };
}

async function* parseIncrementalTipsFromStream(
  textStream: AsyncIterable<string>,
  label: string,
  defaultCategory: TipCategory = 'enhance',
): AsyncGenerator<Tip> {
  let fullText = '';
  let tipsEmitted = 0;
  let lastPartialLabel: string | null = null;
  let partialEmitted = false;
  const emittedLabels = new Set<string>();
  const t0 = Date.now();

  for await (const text of textStream) {
    fullText += text;

    let objectsFound = 0;
    for (let i = 0; i < fullText.length; i++) {
      if (fullText[i] === '{') {
        const start = i;
        let depth = 1;
        let j = i + 1;
        let inString = false;
        while (j < fullText.length && depth > 0) {
          const ch = fullText[j];
          if (inString) {
            if (ch === '\\') { j++; } // skip escaped char
            else if (ch === '"') { inString = false; }
          } else {
            if (ch === '"') { inString = true; }
            else if (ch === '{') depth++;
            else if (ch === '}') depth--;
          }
          j++;
        }

        if (depth === 0) {
          // Complete object
          objectsFound++;
          if (objectsFound > tipsEmitted) {
            const objStr = fullText.slice(start, j);
            try {
              const tip = JSON.parse(objStr) as Tip;
              // Category is known from the request even when the model omits it.
              // Preserve the complete editPrompt instead of repairing a partial.
              if (!tip.category) tip.category = defaultCategory;
              if (tip.label && tip.editPrompt && tip.category) {
                tlog(`[tips:${label}] complete tip "${tip.label}" at +${Date.now() - t0}ms`);
                if (lastPartialLabel === tip.label) lastPartialLabel = null;
                emittedLabels.add(tip.label);
                yield tip;
                tipsEmitted = objectsFound;
              } else if (tip.label && tip.category && !tip.editPrompt) {
                // Complete JSON but missing editPrompt — log warning, emit as partial
                // (withEditPromptRetry will fill it in)
                tlog(`[tips:${label}] ⚠️ complete object MISSING editPrompt for "${tip.label}" at +${Date.now() - t0}ms`);
                if (!emittedLabels.has(tip.label)) {
                  yield { ...tip, editPrompt: '' };
                }
                tipsEmitted = objectsFound;
              }
            } catch { /* skip malformed */ }
          }
          i = j - 1;
        } else {
          // Incomplete object — emit partial tip if label+desc+category are ready
          const partial = tryPartialTip(fullText.slice(start), defaultCategory);
          if (partial && partial.label !== lastPartialLabel) {
            if (!partialEmitted) {
              tlog(`[tips:${label}] first partial tip "${partial.label}" at +${Date.now() - t0}ms (fullText len=${fullText.length})`);
              partialEmitted = true;
            }
            yield partial;
            lastPartialLabel = partial.label;
          }
          i = fullText.length;
        }
      }
    }
  }

  // Fallback: stream ended — try to parse any remaining complete tips from fullText
  // This catches cases where the final chunk completed an object but the loop didn't re-scan
  try {
    // Strip markdown fences if present
    const cleaned = fullText.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
    // Try to find a JSON array
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
      const arr = JSON.parse(cleaned.slice(arrStart, arrEnd + 1)) as Tip[];
      for (const tip of arr) {
        if (!tip.category) tip.category = defaultCategory;
        if (tip.label && tip.category && !emittedLabels.has(tip.label)) {
          if (tip.editPrompt) {
            tlog(`[tips:${label}] fallback recovered tip "${tip.label}"`);
          } else {
            tlog(`[tips:${label}] fallback recovered tip "${tip.label}" (NO editPrompt — retry will fill in)`);
          }
          emittedLabels.add(tip.label);
          yield { ...tip, editPrompt: tip.editPrompt || '' };
        }
      }
    }
  } catch { /* final parse failed — partial tips remain */ }
}

// ─── Video Analysis via Gemini 3.0 Flash ──────────────────────────────────────

export interface LocateFrameInVideoResult {
  verdict: 'located' | 'multiple_candidates' | 'not_found' | 'uncertain';
  timestamp: number | null;
  window: [number, number] | null;
  confidence: number;
  evidence: string[];
  concerns: string[];
  verification?: FrameMatchVerification;
}

export interface FrameMatchVerification {
  verdict: 'match' | 'not_match' | 'uncertain';
  confidence: number;
  evidence: string[];
  concerns: string[];
}

function stripJsonFence(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

function parseLocateFrameResult(text: string): LocateFrameInVideoResult {
  try {
    const raw = JSON.parse(stripJsonFence(text)) as Partial<LocateFrameInVideoResult>;
    const verdicts = new Set(['located', 'multiple_candidates', 'not_found', 'uncertain']);
    const verdict = verdicts.has(String(raw.verdict)) ? raw.verdict as LocateFrameInVideoResult['verdict'] : 'uncertain';
    const timestamp = Number.isFinite(Number(raw.timestamp)) ? Number(raw.timestamp) : null;
    const windowRaw = Array.isArray(raw.window) ? raw.window : null;
    const window = windowRaw && windowRaw.length >= 2 && Number.isFinite(Number(windowRaw[0])) && Number.isFinite(Number(windowRaw[1]))
      ? [Number(windowRaw[0]), Number(windowRaw[1])] as [number, number]
      : null;
    const confidence = Math.max(0, Math.min(1, Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : 0));
    const evidence = Array.isArray(raw.evidence) ? raw.evidence.map(String).slice(0, 6) : [];
    const concerns = Array.isArray(raw.concerns) ? raw.concerns.map(String).slice(0, 6) : [];
    return { verdict, timestamp, window, confidence, evidence, concerns };
  } catch {
    return {
      verdict: 'uncertain',
      timestamp: null,
      window: null,
      confidence: 0,
      evidence: text ? [text.slice(0, 600)] : [],
      concerns: ['Model did not return valid JSON.'],
    };
  }
}

function parseFrameMatchVerification(text: string): FrameMatchVerification {
  try {
    const raw = JSON.parse(stripJsonFence(text)) as Partial<FrameMatchVerification>;
    const verdicts = new Set(['match', 'not_match', 'uncertain']);
    const verdict = verdicts.has(String(raw.verdict)) ? raw.verdict as FrameMatchVerification['verdict'] : 'uncertain';
    return {
      verdict,
      confidence: Math.max(0, Math.min(1, Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : 0)),
      evidence: Array.isArray(raw.evidence) ? raw.evidence.map(String).slice(0, 6) : [],
      concerns: Array.isArray(raw.concerns) ? raw.concerns.map(String).slice(0, 6) : [],
    };
  } catch {
    return {
      verdict: 'uncertain',
      confidence: 0,
      evidence: text ? [text.slice(0, 600)] : [],
      concerns: ['Model did not return valid JSON.'],
    };
  }
}

export async function verifyFrameImageMatch(
  screenshotImage: string,
  candidateFrameImage: string,
  question?: string,
  userId?: string,
): Promise<FrameMatchVerification> {
  const ai = getAI();
  const model = 'gemini-3-flash-preview';
  const screenshot = await ensureBase64Server(screenshotImage);
  const candidate = await ensureBase64Server(candidateFrameImage);
  const screenshotMime = screenshot.match(/^data:(image\/[^;]+);base64,/)?.[1] || 'image/jpeg';
  const candidateMime = candidate.match(/^data:(image\/[^;]+);base64,/)?.[1] || 'image/jpeg';
  const screenshotBase64 = screenshot.replace(/^data:image\/\w+;base64,/, '');
  const candidateBase64 = candidate.replace(/^data:image\/\w+;base64,/, '');
  const userHint = question?.trim() ? `\nUser note: ${question.trim()}` : '';

  const prompt = `You are verifying whether two images show the same underlying video moment.

Input image A is the user's screenshot. It may include player UI, crop, compression, annotations, or a different scale.
Input image B is a candidate frame extracted from the source video.

Return "match" only when the underlying scene, subject/object positions, camera angle, pose, and motion phase clearly match.
Return "not_match" when the broad scene may be similar but the time-specific details are different.
Return "uncertain" if UI overlays, crop, blur, or repeated scene structure prevent a reliable decision.
${userHint}

Return strict JSON only:
{
  "verdict": "match" | "not_match" | "uncertain",
  "confidence": 0.0-1.0,
  "evidence": ["specific matching or mismatching visual details"],
  "concerns": ["uncertainty notes"]
}`;

  const result = await ai.models.generateContent({
    model,
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: screenshotMime, data: screenshotBase64 } },
      { inlineData: { mimeType: candidateMime, data: candidateBase64 } },
      { text: prompt },
    ] }],
  });
  const usage = result.usageMetadata;
  if (usage && userId) {
    import('./billing/credits').then(({ deductByTokens }) =>
      deductByTokens(userId, 'analyze_video', model, usage.promptTokenCount || 0, usage.candidatesTokenCount || 0)
        .catch(e => console.error('[billing] frame verification deduct error:', e))
    );
  }
  return parseFrameMatchVerification(result.text || '');
}

export async function locateFrameInVideoContent(
  videoUrl: string,
  image: string,
  question?: string,
  userId?: string,
): Promise<LocateFrameInVideoResult> {
  console.log(`[locateFrameInVideoContent] video=${videoUrl.substring(0, 100)} image=${image.substring(0, 80)}`);
  const ai = getAI();
  const model = 'gemini-3-flash-preview';
  const resolvedImage = await ensureBase64Server(image);
  const imageMime = resolvedImage.match(/^data:(image\/[^;]+);base64,/)?.[1] || 'image/jpeg';
  const imageBase64 = resolvedImage.replace(/^data:image\/\w+;base64,/, '');
  const userHint = question?.trim()
    ? `\nUser note about the screenshot: ${question.trim()}`
    : '';
  const prompt = `You are locating a user-provided screenshot inside a video for a local video edit.

Inputs:
1. A screenshot image. It may contain user annotations, crop marks, compression artifacts, or UI overlays.
2. The full source video.

Task:
Find where the underlying screenshot content appears in the video. Use the screenshot as the visual anchor. Ignore annotations or UI overlays if present.

Important:
- Return the timestamp in seconds relative to the start of the provided video.
- If the screenshot appears across a continuous moment, return the best center timestamp and a small window around it.
- If there are multiple plausible places, say multiple_candidates and include the strongest window.
- If the match is weak, say uncertain instead of pretending.
- Ground your answer in concrete visual evidence: subject pose, object positions, background layout, camera angle, lighting, and motion state.
- Some videos reuse very similar visual layouts across time. Do not locate using static appearance alone.
- Compare time-specific details: motion phase, object positions, animation progress, camera movement, subject pose, lighting changes, and any visible timeline/player time if present.
- Do not choose the opening frame or 0s just because the broad scene matches. If repeated visuals make the exact moment ambiguous, return multiple_candidates or lower confidence.
- Use natural visual judgment. Do not overfit to accidental compression noise.
${userHint}

Return strict JSON only:
{
  "verdict": "located" | "multiple_candidates" | "not_found" | "uncertain",
  "timestamp": number | null,
  "window": [number, number] | null,
  "confidence": 0.0-1.0,
  "evidence": ["short concrete visual evidence"],
  "concerns": ["short uncertainty or ambiguity notes"]
}`;

  const billUsage = (inputTokens: number, outputTokens: number) => {
    if (!userId) return;
    import('./billing/credits').then(({ deductByTokens }) =>
      deductByTokens(userId, 'analyze_video', model, inputTokens, outputTokens)
        .catch(e => console.error('[billing] locate_frame deduct error:', e))
    );
  };

  const run = async (videoPart: { fileData: { mimeType: string; fileUri: string } } | { inlineData: { mimeType: string; data: string } }) => {
    const result = await ai.models.generateContent({
      model,
      contents: [{ role: 'user', parts: [
        { inlineData: { mimeType: imageMime, data: imageBase64 } },
        videoPart,
        { text: prompt },
      ] }],
    });
    const usage = result.usageMetadata;
    if (usage) billUsage(usage.promptTokenCount || 0, usage.candidatesTokenCount || 0);
    return parseLocateFrameResult(result.text || '');
  };

  try {
    return await run({ fileData: { mimeType: 'video/mp4', fileUri: videoUrl } });
  } catch {
    const res = await fetch(videoUrl);
    if (!res.ok) throw new Error(`Failed to fetch video: ${res.status}`);
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > 38_500_000) throw new Error('Video too large for locate_frame (>38.5MB). Use FFmpeg frame fallback on candidate windows instead.');
    return await run({ inlineData: { mimeType: 'video/mp4', data: Buffer.from(buffer).toString('base64') } });
  }
}

export async function analyzeVideoContentWithUsage(
  videoUrl: string,
  question?: string,
  userId?: string,
) {
  const { analyzeVideoWithProvider } = await import('./video-analysis');
  if (!userId) return analyzeVideoWithProvider(videoUrl, question);

  const { deductByTokens, InsufficientCreditsError, requireCredits } = await import('./billing/credits');
  // The actual token charge can only be calculated after the provider responds.
  const minimumCredits = 1;
  const creditCheck = await requireCredits(userId, minimumCredits);
  if (!creditCheck.ok) throw new InsufficientCreditsError(creditCheck.balance, minimumCredits);

  const result = await analyzeVideoWithProvider(videoUrl, question);
  const usage = result.usage;
  await deductByTokens(
    userId, 'analyze_video', usage.modelId,
    usage.inputTokens - usage.cacheReadTokens, usage.outputTokens,
    result.elapsedMs, undefined,
    { cacheRead: usage.cacheReadTokens, cacheWrite: 0 },
  ).catch(error => console.error('[billing] analyze_video deduct error:', error));
  return result;
}

export async function analyzeVideoContent(
  videoUrl: string,
  question?: string,
  userId?: string,
): Promise<string> {
  return (await analyzeVideoContentWithUsage(videoUrl, question, userId)).analysis;
}

/**
 * Vision fallback for text-only Agent models (for example DeepSeek V4 Pro).
 * The main Agent receives only the resulting text, so its provider never sees
 * an unsupported image content block.
 */
export async function analyzeImageContent(
  image: string,
  question?: string,
  userId?: string,
): Promise<string> {
  const ai = getAI();
  const model = 'gemini-3-flash-preview';
  const resolved = await ensureBase64Server(image);
  const mimeType = resolved.match(/^data:(image\/[^;]+);base64,/)?.[1] || 'image/jpeg';
  const base64 = resolved.replace(/^data:image\/[^;]+;base64,/, '');
  const prompt = question?.trim()
    ? `Analyze this image for an editing agent. Focus on: ${question.trim()} Respond in English only.`
    : 'Analyze this image in detail for a photo editing agent. Describe subjects, identities and distinguishing features, composition, objects, text, lighting, mood, and any details that matter for an edit. Respond in English only.';

  const result = await ai.models.generateContent({
    model,
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType, data: base64 } },
      { text: prompt },
    ] }],
  });
  const usage = result.usageMetadata;
  if (usage && userId) {
    import('./billing/credits').then(({ deductByTokens }) =>
      deductByTokens(
        userId,
        'analyze_image',
        model,
        usage.promptTokenCount || 0,
        usage.candidatesTokenCount || 0,
      ).catch(e => console.error('[billing] analyze_image deduct error:', e))
    );
  }
  return result.text || '';
}
