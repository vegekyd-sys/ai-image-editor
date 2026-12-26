import { randomUUID } from 'node:crypto';
import { isDynamicCodexSubscriptionUserAllowed } from '../codex-subscription-allowlist';
import { createCodexSubscriptionFetch } from '../codex-subscription';
import type { ImageGenerationPlan } from '../image-model-capabilities';
import type { GenerateImageRequest } from './types';
import { buildFalImage25Request, FalImage25RequestError } from './fal-image25';
import { prepareGptImageOutput } from './gpt-image-output';

export const CODEX_IMAGE = 'gpt-image-2-codex';
type Tier = 'gpt-image-2.6-flare' | 'gpt-image-2.6-sunburst';
export type CodexImageRoute = { userId: string; tier: Tier; expected: Tier | typeof CODEX_IMAGE };

// The signed relay currently normalizes both image tools to one alias and
// auto size/quality. Only Auto consents to that alias. Never let an explicit
// selection silently lose its version or output controls.
export async function resolveCodexImage(
  userId: string | undefined, selected: string | undefined, plan: ImageGenerationPlan,
): Promise<CodexImageRoute | undefined> {
  const { model, request: r } = plan;
  if (!userId || (model !== 'gpt-image-2.6-flare' && model !== 'gpt-image-2.6-sunburst')
    || !process.env.CODEX_SUBSCRIPTION_RELAY_URL?.trim() || !process.env.CODEX_SUBSCRIPTION_RELAY_SECRET?.trim()
    || plan.adjustments.length || r.isNsfw || r.maskImage || r.background === 'transparent'
    || (r.outputFormat && r.outputFormat !== 'png') || r.imageResolution
    || (r.aspectRatio && r.aspectRatio !== 'auto') || (r.imageQuality && r.imageQuality !== 'auto')
    || r.imageReasoningEffort) return;
  const auto = !selected || selected === 'auto';
  // Enable each exact tier only after a relay probe confirms the named tool.
  if (!auto && (selected !== model || !process.env.CODEX_IMAGE_VERIFIED_TIERS?.split(',').map(s => s.trim()).includes(model))) return;
  if (!await isDynamicCodexSubscriptionUserAllowed(userId)) return;
  return { userId, tier: model, expected: auto ? CODEX_IMAGE : model };
}

type ImageCall = { type: string; model?: string; result?: string; status?: string; id?: string };
type ImageEvent = {
  item?: ImageCall;
  type?: string;
  response?: {
    id?: string; status?: string;
    tools?: { type: string; model?: string }[];
    output?: ImageCall[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
};

export async function generateCodexImage(route: CodexImageRoute, req: GenerateImageRequest) {
  // Reuse the same validation and ordered base/reference labels as direct OpenAI.
  const { body } = buildFalImage25Request(req, route.tier);
  const send = createCodexSubscriptionFetch({ userId: route.userId, projectId: randomUUID() });
  const timeout = AbortSignal.timeout(240_000);
  const res = await send('https://codex-subscription.invalid/v1/responses', {
    method: 'POST', signal: req.signal ? AbortSignal.any([timeout, req.signal]) : timeout,
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      model: 'gpt-6-luna', stream: true, store: false,
      instructions: 'Generate one image. Preserve the supplied brief, text and ordered reference roles.',
      input: [{ role: 'user', content: [
        { type: 'input_text', text: body.prompt },
        ...(body.image_urls ?? []).map(image_url => ({ type: 'input_image', image_url, detail: 'high' })),
      ] }],
      tools: [{ type: 'image_generation', model: route.tier, output_format: 'png', background: 'opaque', size: 'auto', quality: 'auto' }],
      tool_choice: { type: 'image_generation' },
    }),
  });
  const fail = () => new FalImage25RequestError('Codex image generation unavailable or unconfirmed. No paid fallback. Do not retry automatically.');
  if (!res.ok || !res.body) throw fail();
  // Ignore partial images. Only a completed, model-confirmed receipt may settle.
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let completedItem: ImageCall | undefined;
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      const lines = (pending + (value ?? '') + (done ? '\n' : '')).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        const event: ImageEvent = JSON.parse(payload);
        if (event.type === 'response.output_item.done' && event.item?.type === 'image_generation_call') {
          if (completedItem) throw fail();
          completedItem = event.item;
        }
        if (['error', 'response.failed', 'response.incomplete'].includes(event.type ?? '')) throw fail();
        if (event.type !== 'response.completed') continue;
        const receipt = event.response;
        // Codex commonly emits the image only on output_item.done, with empty final output.
        const output = receipt?.output?.filter(item => item.type === 'image_generation_call');
        if (completedItem && output?.length && completedItem.id !== output[0].id) throw fail();
        const calls = output?.length ? output : completedItem ? [completedItem] : [];
        const tool = receipt?.tools?.find(t => t.type === 'image_generation');
        if (receipt?.status !== 'completed' || tool?.model !== route.expected || calls?.length !== 1
          || (calls[0].model && calls[0].model !== route.expected) || (calls[0].status && calls[0].status !== 'completed')
          || !calls[0].result) throw fail();
        const image = await prepareGptImageOutput(Buffer.from(calls[0].result, 'base64'), req.outputFormat, req.background);
        return { image, model: route.expected, provider: 'codex-subscription' as const, taskId: receipt.id,
          usage: { modelId: route.expected, provider: 'codex-subscription' as const,
            inputTokens: receipt.usage?.input_tokens ?? 0, outputTokens: receipt.usage?.output_tokens ?? 0 } };
      }
      if (done || pending.length > 72_000_000) throw fail();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
