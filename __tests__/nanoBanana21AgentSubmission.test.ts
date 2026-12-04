// @vitest-environment node
import type { LanguageModelV3StreamPart, LanguageModelV3Usage } from '@ai-sdk/provider';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runMakaronAgent } from '@/lib/agent';
import { resolvePersistedRunStatus } from '@/lib/agent-terminal';
import { getBackend } from '@/lib/models';

const state = vi.hoisted(() => ({
  model: undefined as MockLanguageModelV3 | undefined,
  check: vi.fn(),
  debit: vi.fn(),
}));
vi.mock('@/lib/agent-model-runtime', () => ({
  createAgentModelRuntime: () => ({
    model: state.model,
    spec: { id: 'fixture', provider: 'fixture', billingModelId: 'fixture' },
    normalizeMessages: (messages: unknown) => messages,
  }),
  getAgentProviderOptions: () => ({}),
  getAgentProviderTools: () => ({}),
  sumOpenRouterProviderCost: () => 0,
}));
vi.mock('@/lib/billing/credits', () => ({
  isBillingEnabled: async () => true,
  requireCredits: state.check,
  deductByTokens: state.debit,
  deductCredits: state.debit,
}));
vi.mock('@/lib/billing/token-rates', () => ({
  getTokenRate: async (modelId: string) => ({ model_id: modelId, markup: 2 }),
}));

const imageEdit = { media_index: 1, imageResolution: '2K', aspectRatio: '3:4', benignCharacterContent: false };
const nanoEdit = { ...imageEdit, model: 'gemini-2.1', editPrompt: 'Change the blue square to red.' };
const flareEdit = { ...imageEdit, model: 'gpt-image-2.6-flare', editPrompt: 'Color the square red and keep the background.' };
const usage: LanguageModelV3Usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 3, text: 3, reasoning: 0 },
};

function modelStep(parts: LanguageModelV3StreamPart[], reason: 'tool-calls' | 'stop') {
  return { stream: simulateReadableStream<LanguageModelV3StreamPart>({
    chunks: [{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: reason, raw: reason }, usage }],
  }) };
}

function imageStep(input: typeof nanoEdit, toolCallId: string) {
  return modelStep([{ type: 'tool-call', toolCallId, toolName: 'generate_image', input: JSON.stringify(input) }], 'tool-calls');
}

async function runEdit(base: string, prompt: string, edits: Array<typeof nanoEdit>, runId = 'fixture-run') {
  state.model = new MockLanguageModelV3({ doStream: [
    ...edits.map((input, index) => imageStep(input, `call-${index}`)),
    modelStep([
      { type: 'text-start', id: 'text' },
      { type: 'text-delta', id: 'text', delta: 'The edit is ready.' },
      { type: 'text-end', id: 'text' },
    ], 'stop'),
  ] });
  const events = [];
  for await (const event of runMakaronAgent(prompt, base, 'fixture-project', {
    locale: 'en',
    userId: 'fixture-user',
    execution: { runId, attemptId: 'fixture-attempt', attemptNo: 1, inputEpoch: 0 },
    promptPrefetch: { corePromptMode: Promise.resolve('layered'), systemPrompt: Promise.resolve('fixture') },
  })) events.push(event);
  return { events, steps: state.model.doStreamCalls.length };
}

async function fixture(status: number) {
  const jpeg = await sharp({ create: { width: 12, height: 16, channels: 3, background: 'red' } }).jpeg().toBuffer();
  const png = await sharp({ create: { width: 12, height: 16, channels: 3, background: 'blue' } }).png().toBuffer();
  const image = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  const base = `data:image/png;base64,${png.toString('base64')}`;
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (url !== 'https://openrouter.ai/api/v1/images' || options.method !== 'POST') {
      throw new Error('Unexpected outbound request in image fixture');
    }
    return Response.json({ error: { code: status, message: 'fixture provider detail' } }, { status });
  });
  vi.stubGlobal('fetch', fetch);
  const flare = getBackend('gpt-image-2.6-flare')!;
  vi.spyOn(flare, 'canHandle').mockReturnValue(true);
  const alternate = vi.spyOn(flare, 'generate').mockResolvedValue({
    image,
    provider: 'fixture',
    usage: { modelId: 'gpt-image-2.6-flare', inputTokens: 0, outputTokens: 0, providerCostUsd: 0.05 },
  });
  return { base, image, fetch, alternate };
}

beforeEach(() => {
  vi.stubEnv('OPENROUTER_API_KEY', 'fixture');
  state.check.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each([
  [400, 'image_provider_submission_failed'],
  [402, 'image_provider_payment_required'],
])('stops the real Agent tool loop after one upstream HTTP %i', async (status, code) => {
  const { base, image, fetch, alternate } = await fixture(status);
  const { events, steps } = await runEdit(base, 'Edit this image once.', [nanoEdit, flareEdit]);
  const terminal = events.find(event => event.type === 'error');
  const sawDone = events.some(event => event.type === 'done');
  expect({
    steps,
    alternateSubmissions: alternate.mock.calls.length,
    imageDebits: state.debit.mock.calls.length,
    deliveredImages: events.filter(event => event.type === 'image').length,
    completed: sawDone,
    persistedStatus: resolvePersistedRunStatus({ sawDone, sawError: Boolean(terminal) }),
  }).toEqual({
    steps: 1,
    alternateSubmissions: 0,
    imageDebits: 0,
    deliveredImages: 0,
    completed: false,
    persistedStatus: 'failed',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({
    n: 1, aspect_ratio: '3:4', resolution: '2K',
    input_references: [{ type: 'image_url', image_url: { url: base } }],
  });
  expect(terminal).toMatchObject({ code, recoverable: false });
  expect(terminal?.message).not.toContain('fixture provider detail');
  expect(events.indexOf(terminal!)).toBeGreaterThan(events.findIndex(event => event.type === 'usage'));
  expect(events).toContainEqual(expect.objectContaining({ type: 'usage', inputTokens: 10, outputTokens: 3 }));

  if (status === 400) {
    const fresh = await runEdit(base, 'Please try the edit with Flare now.', [flareEdit], 'fixture-new-request');
    expect(alternate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ image: base, aspectRatio: '3:4', imageResolution: '2K' }));
    expect(state.debit).toHaveBeenCalledTimes(1);
    expect(fresh.events).toContainEqual(expect.objectContaining({ type: 'image', image }));
    expect(fresh.events).toContainEqual(expect.objectContaining({ type: 'done' }));
  }
});

it('allows the Agent to correct a Nano Banana preflight validation error', async () => {
  const { base, fetch, alternate } = await fixture(400);
  const { events } = await runEdit(base, 'Edit this image once.', [{ ...nanoEdit, editPrompt: ' ' }, flareEdit]);
  const toolResults = events.filter(event => event.type === 'tool_result');
  expect(toolResults[0]?.output).toMatchObject({ success: false, message: expect.stringContaining('non-empty prompt') });
  expect(toolResults[0]?.output).not.toHaveProperty('terminal');
  expect(fetch).not.toHaveBeenCalled();
  expect(alternate).toHaveBeenCalledTimes(1);
  expect(state.debit).toHaveBeenCalledTimes(1);
  expect(events).toContainEqual(expect.objectContaining({ type: 'done' }));
});
