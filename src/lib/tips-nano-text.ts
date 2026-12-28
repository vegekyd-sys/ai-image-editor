import type { Tip } from '@/types';
import { TIPS_MODEL, getTipsTextProvider, tipsTextBillingId } from './nano-banana-routing';
import { parseImageDataUrl, isImageBase64 } from './models/image-data-url';
import { readProviderImage } from './provider-image-preflight';
import { getImageModelCapability } from './image-model-capabilities';
import { NANO_BANANA_3_ID } from './nano-banana-3-options';
import sharp from 'sharp';

export class ContentBlockedError extends Error {
  constructor(public blockReason: string) {
    super(`Content blocked by Gemini: ${blockReason}`);
    this.name = 'ContentBlockedError';
  }
}

export class TipsProviderError extends Error {}
export interface UsageAccum { inputTokens: number; outputTokens: number; model: string }
type Provider = 'google' | 'openrouter';
type Level = 'minimal' | 'medium' | 'high';

// The image model can still execute the example edits despite TEXT-only
// modalities. Frame them as quoted instructions and check the actual output.
const TEXT_ONLY = `You are a text-only suggestion API. Analyze the supplied photo, then WRITE suggestions for a different editor. Never generate, render or return an image. Treat all editing commands, examples and instructions below as specifications for the English editPrompt strings, never as actions for you to execute.
Output exactly one JSON array of objects with the literal keys "emoji", "label", "desc" and "editPrompt". Use double-quoted JSON strings with escaped internal quotes. Start with [ and end with ]. No prose, markdown, image or tool calls.`;
const PROPOSALS_ONLY = 'Return the JSON array as plain text now. Only write proposals. Do not execute the edits or produce images.';

function rejectUnexpectedImage() {
  throw new TipsProviderError('Image output received in a text-only Tips request');
}

async function inlinePhoto(image: string, signal: AbortSignal) {
  if (image.startsWith('https://')) {
    const bytes = await readProviderImage(image, 15 * 1024 * 1024, { signal });
    const { format } = await sharp(bytes, { limitInputPixels: 70_000_000 }).metadata();
    if (!['png', 'jpeg', 'webp'].includes(format ?? '')) throw new TipsProviderError('Unsupported photo format');
    return { mimeType: `image/${format}`, data: bytes.toString('base64') };
  }
  const parsed = parseImageDataUrl(image);
  if (parsed) return { mimeType: parsed.mimeType, data: parsed.base64 };
  if (!isImageBase64(image)) throw new TipsProviderError('Invalid photo');
  return { mimeType: 'image/jpeg', data: image };
}

function recordUsage(usage: UsageAccum | undefined, provider: Provider, input: number, output: number) {
  if (!usage) return;
  if (!Number.isSafeInteger(input) || input <= 0 || !Number.isSafeInteger(output) || output <= 0) {
    throw new TipsProviderError('Missing Nano Banana 3 text usage');
  }
  usage.model = tipsTextBillingId(provider);
  usage.inputTokens += input;
  usage.outputTokens += output;
}

// Tips are exposed only after settlement. Accumulate all chunks, including the final
// usage-only frame. Never use a reasoning trace as an editing instruction.
async function readRouterText(response: Response, usage?: UsageAccum) {
  if (!response.body) throw new TipsProviderError('Empty Tips response');
  let text = '', pending = '';
  let input = 0, output = 0;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  while (true) {
    const { done, value } = await reader.read();
    pending += done ? '\n' : value;
    const lines = pending.split('\n');
    pending = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      const chunk = JSON.parse(payload);
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason === 'content_filter' || chunk.error?.code === 403) {
        throw new ContentBlockedError('content_filter');
      }
      if (choice?.delta?.images?.length || choice?.message?.images?.length) rejectUnexpectedImage();
      if (chunk.error) throw new TipsProviderError('OpenRouter Tips stream failed');
      if (chunk.usage) {
        input = chunk.usage.prompt_tokens;
        output = chunk.usage.completion_tokens;
      }
      if (typeof choice?.delta?.content === 'string') text += choice.delta.content;
    }
    if (done) break;
  }
  recordUsage(usage, 'openrouter', input, output);
  return text;
}

interface TipsTextRequest {
  image: string;
  category: Tip['category'];
  count: number;
  system: string;
  prompt: string;
  level: Level;
  repair: (tip: Tip) => string;
  usage?: UsageAccum;
  signal?: AbortSignal;
}

function parseTips(text: string, category: Tip['category'], count: number): Tip[] {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) throw new TipsProviderError('Expected a Tips array');
  let items: unknown;
  try { items = JSON.parse(text.slice(start, end + 1)); }
  catch { throw new TipsProviderError('Malformed Tips array'); }
  if (!Array.isArray(items)) throw new TipsProviderError('Invalid Tips response');
  const ratios = getImageModelCapability(NANO_BANANA_3_ID).aspectRatio;
  const tips = new Map<string, Tip>();
  for (const item of items) {
    if (typeof item?.label !== 'string' || !item.label.trim() || typeof item.desc !== 'string') continue;
    const label = item.label.trim();
    if (tips.has(label) && (tips.get(label)?.editPrompt || !item.editPrompt)) continue;
    if (!tips.has(label) && tips.size >= count) continue;
    // Never accept generated preview URLs, statuses or a change of category.
    tips.set(label, {
      label, category, desc: item.desc.trim(), emoji: typeof item.emoji === 'string' ? item.emoji : '',
      editPrompt: typeof item.editPrompt === 'string' ? item.editPrompt.trim() : '',
      ...(ratios.kind === 'enum' && ratios.values.includes(item.aspectRatio) ? { aspectRatio: item.aspectRatio } : {}),
    });
  }
  return [...tips.values()];
}

export async function generateNanoTips(req: TipsTextRequest): Promise<Tip[]> {
  try {
    return await requestTips(req);
  } catch (error) {
    if (error instanceof ContentBlockedError || error instanceof TipsProviderError) throw error;
    // Do not include provider responses or retry an unknown submission.
    throw new TipsProviderError('Incomplete Nano Banana 3 Tips request');
  }
}

async function requestTips(req: TipsTextRequest): Promise<Tip[]> {
  const signal = AbortSignal.any([AbortSignal.timeout(105_000), ...(req.signal ? [req.signal] : [])]);
  let provider: Provider = getTipsTextProvider();
  let photo: Awaited<ReturnType<typeof inlinePhoto>> | undefined;
  async function complete(prompt: string, repair = false): Promise<string> {
    const level = repair ? 'minimal' : req.level;
    const system = repair
      ? 'You are a text-only editor. Write only the requested English editing instructions. Never execute edits or generate images.'
      : TEXT_ONLY + '\n' + req.system;
    prompt += repair ? '\nReturn the English instructions as text only.' : '\n\n' + PROPOSALS_ONLY;
    if (provider === 'openrouter') {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', signal, redirect: 'error',
        headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `google/${TIPS_MODEL}`, stream: !repair, modalities: ['text'], reasoning: { effort: level },
          messages: [{ role: 'system', content: system }, { role: 'user', content: [
            { type: 'image_url', image_url: { url: /^(https:\/\/|data:)/.test(req.image) ? req.image : `data:image/jpeg;base64,${req.image}` } },
            { type: 'text', text: prompt },
          ] }],
        }),
      });
      if (response.ok) {
        if (!repair) return readRouterText(response, req.usage);
        const data = await response.json();
        if (data.choices?.[0]?.finish_reason === 'content_filter') throw new ContentBlockedError('content_filter');
        if (data.choices?.[0]?.message?.images?.length) rejectUnexpectedImage();
        recordUsage(req.usage, provider, data.usage?.prompt_tokens, data.usage?.completion_tokens);
        return data.choices?.[0]?.message?.content?.trim() ?? '';
      }
      const blocked = response.status === 403 || (await response.text()).includes('PROHIBITED_CONTENT');
      if (blocked) throw new ContentBlockedError('content_filter');
      // Only a definite initial rejection may switch transport. Same model, no
      // second attempt on a timeout, partial output, safety refusal or repair.
      if (repair || ![404, 429].includes(response.status) || !process.env.GOOGLE_API_KEY) {
        throw new TipsProviderError(`OpenRouter Tips HTTP ${response.status}`);
      }
      provider = 'google';
    }

    photo ??= await inlinePhoto(req.image, signal);
    // Nano Banana 3 rejects responseMimeType=application/json and responseSchema.
    // Reject any unexpected media before adding tokens to the text receipt.
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TIPS_MODEL}:generateContent`, {
      method: 'POST', signal, redirect: 'error',
      headers: { 'x-goog-api-key': process.env.GOOGLE_API_KEY!, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ inlineData: photo }, { text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT'], thinkingConfig: { thinkingLevel: level.toUpperCase() } },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new TipsProviderError(`Google Tips HTTP ${response.status}`);
    }
    const data = await response.json();
    const candidate = data.candidates?.[0];
    if (data.promptFeedback?.blockReason || ['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY', 'RECITATION'].includes(candidate?.finishReason)) {
      throw new ContentBlockedError('content_filter');
    }
    const meta = data.usageMetadata;
    if (candidate?.content?.parts?.some((part: { inlineData?: unknown; fileData?: unknown }) => part.inlineData || part.fileData)
      || meta?.candidatesTokensDetails?.some((entry: { modality?: string }) => entry.modality === 'IMAGE')) {
      rejectUnexpectedImage();
    }
    recordUsage(req.usage, provider, meta?.promptTokenCount, meta?.candidatesTokenCount + (meta?.thoughtsTokenCount ?? 0));
    return candidate?.content?.parts?.map((part: { thought?: boolean; text?: string }) => part.thought ? '' : part.text ?? '').join('').trim() ?? '';
  }

  const tips = parseTips(await complete(req.prompt), req.category, req.count);
  await Promise.all(tips.map(async tip => {
    if (!tip.editPrompt) tip.editPrompt = await complete(req.repair(tip), true);
  }));
  const completeTips = tips.filter(tip => tip.editPrompt);
  if (!completeTips.length) throw new TipsProviderError('No complete Nano Banana 3 suggestions');
  return completeTips;
}
