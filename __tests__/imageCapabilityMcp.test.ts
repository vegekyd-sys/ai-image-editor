// @vitest-environment node
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ generate: vi.fn(), backend: vi.fn(), upload: vi.fn(), requireCredits: vi.fn(), debit: vi.fn(), tokenDebit: vi.fn(), admin: vi.fn() }));
vi.mock('@/lib/supabase/storage', async original => ({ ...await original<typeof import('@/lib/supabase/storage')>(), uploadImage: state.upload }));
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: state.admin }));
vi.mock('@/lib/billing/api-keys', () => ({ validateApiKey: async () => ({ userId: 'test-user', keyId: 'test-key' }) }));
vi.mock('@/lib/billing/credits', () => ({
  isBillingEnabled: async () => true,
  checkBalance: async () => ({ ok: true, balance: 100, cost: 3 }),
  requireCredits: state.requireCredits,
  deductCredits: state.debit,
  deductByTokens: state.tokenDebit,
  recordSubscriptionUsage: vi.fn(),
}));
vi.mock('@/lib/billing/token-rates', async original => ({ ...await original<typeof import('@/lib/billing/token-rates')>(), getTokenRate: async (model_id: string) => ({ model_id, markup: 2 }) }));
vi.mock('@/lib/billing/pricing', () => ({
  getToolPrice: async () => ({ credits: 3, isFree: false }),
  resolveToolName: (_tool: string, model: string) => `generate_image_${model}`,
}));
vi.mock('@/lib/models', async original => ({ ...await original<typeof import('@/lib/models')>(), getBackend: state.backend }));
vi.mock('@/lib/skills/rotate-camera', () => ({ rotateCamera: vi.fn() }));
vi.mock('@/lib/skills/write-video-script', () => ({ writeVideoScript: vi.fn() }));
vi.mock('@/lib/skills/create-video', () => ({ createVideo: vi.fn() }));
vi.mock('@/lib/skills/get-video-status', () => ({ getVideoStatus: vi.fn() }));
vi.mock('@/lib/skills/analyze-video', () => ({ analyzeVideo: vi.fn() }));
vi.mock('@/lib/skills/create-audio', () => ({ createAudio: vi.fn() }));
vi.mock('@/lib/skills/get-music-status', () => ({ getMusicStatus: vi.fn() }));
vi.mock('fs', async original => ({ ...await original<typeof import('fs')>(), mkdirSync: () => { throw new Error('serverless'); }, writeFileSync: () => { throw new Error('serverless'); } }));

import { POST } from '@/app/api/mcp/route';
import { ImageProviderRefusalError } from '@/lib/models/image-provider-refusal';

async function callImage(args: Record<string, unknown>) {
  const response = await POST(new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: { Authorization: 'Bearer mk_live_test', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'makaron_edit_image', arguments: { editPrompt: 'A red ceramic mug.', ...args } } }),
  }));
  return { response, payload: await response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.admin.mockReturnValue({});
  state.requireCredits.mockResolvedValue({ ok: true });
  state.debit.mockResolvedValue({ charged: 3, remaining: 97 });
  state.tokenDebit.mockResolvedValue({ charged: 7, remaining: 93 });
  state.generate.mockImplementation(async req => ({ image: 'data:image/png;base64,YQ==', provider: 'supplier',
    ...(req.model !== 'qwen-spicy' ? { usage: { modelId: req.model === 'gemini-2.1' ? 'google/gemini-nano-banana-2.1' : req.model === 'gemini-3' ? 'gemini-nano-banana-3' : req.model, inputTokens: 4, outputTokens: 5, providerCostUsd: 0.0336 } } : {}),
  }));
  state.backend.mockImplementation(id => ({ id, canHandle: () => true, generate: state.generate }));
});

describe('R16–R19: MCP HTTP → shared image Skill → selected provider → billing', () => {
  it.each([
    [{}, 'gpt-image-2.6-flare', 6],
    [{ model: 'seedream-5.5', outputFormat: 'png', background: 'transparent' }, 'seedream-5.5', 4],
    [{ model: 'seedream-5.5', imageResolution: '2K' }, 'seedream-5.5', 6],
    [{ model: 'seedream-5.5', imageResolution: '3K', aspectRatio: '16:9' }, 'seedream-5.5', 13],
    [{ model: 'gpt-image-2.6-flare' }, 'gpt-image-2.6-flare', 6],
    [{ model: 'gpt-image-2.6-sunburst', background: 'transparent' }, 'gpt-image-2.6-sunburst', 6],
    [{ aspectRatio: '8:1' }, 'gemini-3', 10],
    [{ imageResolution: '4K' }, 'gpt-image-2.6-flare', 48],
    [{ imageResolution: '4K', aspectRatio: '1:1' }, 'gemini-3', 26],
    [{ imageResolution: '4K', aspectRatio: '1:1', background: 'transparent' }, 'gemini-3', 26],
    [{ model: 'gpt-image-2.6-flare', isNsfw: true }, 'qwen-spicy', 3],
    [{ model: 'unknown-model' }, 'gpt-image-2.6-flare', 6],
    [{ background: 'transparent', aspectRatio: '8:1' }, 'gemini-3', 10],
    [{ model: 'nano-banana', imageRequestId: '72e821f0-d151-47b3-8f49-d22270e47150' }, 'gemini-3', 10],
    [{ model: 'gemini-2.1' }, 'gemini-2.1', 7],
    [{ isNsfw: true, aspectRatio: '8:1', imageResolution: '8K', background: 'transparent' }, 'qwen-spicy', 3],
  ] satisfies [Record<string, unknown>, string, number][])('keeps preflight and actual execution aligned for %j', async (args, model, quote) => {
    if (model === 'gemini-3') state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    const { response, payload } = await callImage(args);
    expect(payload.result.isError).not.toBe(true);
    expect(payload.result.content[0].text).toContain(`model: ${model}`);
    expect(state.backend).toHaveBeenCalledExactlyOnceWith(model);
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.generate).toHaveBeenCalledWith(expect.objectContaining({ model }));
    expect(state.requireCredits).toHaveBeenCalledWith('test-user', quote);
    expect(state.tokenDebit.mock.calls.length + state.debit.mock.calls.length).toBe(1);
    expect(response.headers.get('X-Credits-Charged')).toBe(model === 'qwen-spicy' ? '3' : '7');
  });

  it.each([
    { model: 'gpt-image-2.6-flare', aspectRatio: '8:1' },
    { isNsfw: true, image: 'data:image/png;base64,YQ==', aspectRatio: '1:1' },
  ])('relaxes incompatible %j before quoting and submitting', async args => {
    state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    const { payload } = await callImage(args);
    expect(payload.result.isError).not.toBe(true);
    expect(state.requireCredits).toHaveBeenCalledTimes(1);
    expect(state.backend).toHaveBeenCalledTimes(1);
    const expected = args.isNsfw ? 'qwen-spicy' : 'gemini-3';
    expect(state.backend).toHaveBeenCalledWith(expected);
    if (args.isNsfw) expect(state.generate.mock.calls[0][0].aspectRatio).toBeUndefined();
    expect(state.tokenDebit.mock.calls.length + state.debit.mock.calls.length).toBe(1);
  });

  it.each([[undefined, 3, .0075], ['high', 6, .015]] as const)('delivers the explicit FLUX %s tier and settles the BFL receipt', async (imageQuality, credits, unitPrice) => {
    const model = 'flux-3.1-image';
    const taskId = 'flux-31-test';
    state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    const flux31BoundingBoxes = [{ description: 'red ceramic mug', box: { x_min: .1, y_min: .2, x_max: .6, y_max: .8 } }];
    const original = 'data:image/jpeg;base64,YQ==';
    state.generate.mockResolvedValueOnce({ image: original, taskId, provider: 'bfl',
      usage: { modelId: model, inputTokens: 0, outputTokens: 0, providerCostUsd: unitPrice } });

    const { payload } = await callImage({ model, imageQuality, flux31BoundingBoxes, imageRequestId: '72e821f0-d151-47b3-8f49-d22270e67950' });
    expect(state.requireCredits).toHaveBeenCalledExactlyOnceWith('test-user', credits);
    expect(state.generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model, imageQuality, flux31BoundingBoxes,
      flux31Journal: expect.objectContaining({ claim: expect.any(Function), save: expect.any(Function) }) }));
    expect(state.tokenDebit).toHaveBeenCalledTimes(1);
    expect(state.tokenDebit.mock.calls[0].at(-1)).toBe(unitPrice);
    expect(state.debit).not.toHaveBeenCalled();
    expect(payload.result.content[0].text).toContain(imageQuality === 'high' ? 'Provider: bfl; provider model: flux-3.1-image/quality' : 'Provider: bfl; provider model: flux-3.1-image/fast');
    expect(payload.result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg', data: 'YQ==' });
    expect(state.upload).not.toHaveBeenCalled();
  });

  it('delivers the native Auto 8K original by link and settles Google usage once', async () => {
    state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    state.upload.mockResolvedValue('https://example.org/native-8k');
    const image = 'data:image/jpeg;base64,YQ==';
    state.generate.mockResolvedValueOnce({ image, taskId: 'nano-8k', provider: 'google',
      usage: { modelId: 'gemini-nano-banana-3', inputTokens: 32, outputTokens: 11401, providerCostUsd: 0.3407 } });
    const { response, payload } = await callImage({ imageResolution: '8K', imageRequestId: 'e31ed197-bdd5-4faf-b34a-0beb2968e4a7' });
    expect(payload.result.isError).not.toBe(true);
    expect(state.requireCredits).toHaveBeenCalledExactlyOnceWith('test-user', 72);
    expect(state.generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'gemini-3', imageResolution: '8K',
      nanoBanana3Journal: expect.objectContaining({ claim: expect.any(Function), save: expect.any(Function) }) }));
    expect(payload.result.content[1]).toMatchObject({ type: 'resource_link', mimeType: 'image/jpeg', uri: 'https://example.org/native-8k' });
    expect(state.upload).toHaveBeenCalledWith(expect.anything(), 'test-user', 'mcp-nano-banana-3', 'nano-8k.png', image);
    expect(state.upload.mock.invocationCallOrder[0]).toBeLessThan(state.tokenDebit.mock.invocationCallOrder[0]);
    expect(state.tokenDebit).toHaveBeenCalledTimes(1);
    expect(state.tokenDebit.mock.calls[0].at(-1)).toBe(0.3407);
    expect(response.headers.get('X-Credits-Charged')).toBe('7');
  });

  it.each(['depth', 'normal'])('delivers one %s PNG on the selected model and settles once', async nanoBananaTask => {
    state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    state.upload.mockResolvedValue('https://example.org/map.png');
    state.generate.mockResolvedValueOnce({ image: 'data:image/png;base64,YQ==', taskId: 'map', provider: 'google',
      usage: { modelId: 'gemini-nano-banana-3', inputTokens: 200, outputTokens: 2000, providerCostUsd: 0.06 } });
    const { payload } = await callImage({ image: 'https://example.org/base.jpg', nanoBananaTask, model: 'gemini-3',
      imageRequestId: 'e31ed197-bdd5-4faf-b34a-0beb2968e4a7' });
    expect(payload.result.isError).not.toBe(true);
    expect(state.generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ nanoBananaTask, model: 'gemini-3',
      image: 'https://example.org/base.jpg', imageResolution: '2K', imageReasoningEffort: 'high', outputFormat: 'png' }));
    expect(payload.result.content[1]).toMatchObject({ type: 'resource_link', mimeType: 'image/png', uri: 'https://example.org/map.png' });
    expect(state.tokenDebit).toHaveBeenCalledTimes(1);
  });

  it('returns ordered PNG layer assets and charges the batch once', async () => {
    state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    state.upload.mockImplementation(async (_db, _user, _folder, name) => `https://example.org/${name}`);
    const png = async (background: string) => 'data:image/png;base64,' + (await sharp({
      create: { width: 32, height: 48, channels: 4, background },
    }).png().toBuffer()).toString('base64');
    const background = await png('#ffffff');
    const subject = await png('#ff000088');
    state.generate.mockResolvedValueOnce({
      image: background, images: [background, subject], taskId: 'nano-png', provider: 'google',
      usage: { modelId: 'gemini-nano-banana-3', inputTokens: 32, outputTokens: 1200, providerCostUsd: 0.032 },
    });

    const { payload } = await callImage({ model: 'gemini-3', image: background,
      nanoBananaTask: 'layers', imageRequestId: '72e821f0-d151-47b3-8f49-d22270e67950' });
    expect(payload.result.structuredContent).toMatchObject({
      kind: 'image_layers', format: 'png', canvas: { width: 32, height: 48 },
      assets: [
        { id: 'layer_0', url: 'https://example.org/nano-png-layer-1.png' },
        { id: 'layer_1', url: 'https://example.org/nano-png-layer-2.png' },
      ],
      layers: [
        { id: 'layer_0', role: 'background', z: 0, x: 0, y: 0, width: 32, height: 48 },
        { id: 'layer_1', role: 'foreground', z: 1, x: 0, y: 0, width: 32, height: 48 },
      ],
    });
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.tokenDebit).toHaveBeenCalledTimes(1);
  });

  it('returns the SVG original, named parent groups and actual editable fields', async () => {
    state.admin.mockReturnValue({ storage: { from: () => ({}) } });
    state.upload.mockResolvedValue('https://example.org/card.svg');
    const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120">
      <g id="layer-card"><rect width="140" height="100"/>
      <g id="layer-logo"><circle cx="80" cy="32" r="10"/></g>
      <text x="10" y="65">MINT</text></g></svg>`);
    state.generate.mockResolvedValueOnce({
      image: `data:image/svg+xml;base64,${bytes.toString('base64')}`, taskId: 'nano-svg', provider: 'google',
      usage: { modelId: 'gemini-nano-banana-3', inputTokens: 32, outputTokens: 1200, providerCostUsd: 0.032 },
    });
    const { payload } = await callImage({ model: 'gemini-3', outputFormat: 'svg',
      independentSvgParts: [{ id: 'layer-logo', label: 'Logo' }],
      imageRequestId: '72e821f0-d151-47b3-8f49-d22270e67950' });

    expect(payload.result.structuredContent).toMatchObject({
      kind: 'image_layers', format: 'svg', canvas: { width: 160, height: 120 },
      assets: [{ id: 'svg', url: 'https://example.org/card.svg', mimeType: 'image/svg+xml' }],
      svg: { compatibleCanvas: true, groups: [
        { id: 'layer-card', parentId: null }, { id: 'layer-logo', parentId: 'layer-card' },
      ], editables: [
        { label: 'card', type: 'image' }, { label: 'MINT', type: 'text', text: 'MINT' }, { label: 'Logo', type: 'image' },
      ], missingParts: [] },
    });
    expect(state.generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: expect.stringContaining('layer-logo — Logo') }));
    expect(state.tokenDebit).toHaveBeenCalledTimes(1);
  });

  it('rejects publishing to a project the authenticated caller does not own', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle };
    state.admin.mockReturnValue({ from: () => query });
    const { payload } = await callImage({ model: 'gemini-3', outputFormat: 'svg',
      projectId: '11111111-1111-4111-8111-111111111111',
      imageRequestId: '72e821f0-d151-47b3-8f49-d22270e67950' });
    expect(payload.result.isError).toBe(true);
    expect(query.eq).toHaveBeenCalledWith('user_id', 'test-user');
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.requireCredits).not.toHaveBeenCalled();
  });

  it('does not submit or settle when preflight reports insufficient balance', async () => {
    state.requireCredits.mockResolvedValue({ ok: false });
    const { payload } = await callImage({ aspectRatio: '8:1' });
    expect(payload.result.isError).toBe(true);
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.tokenDebit).not.toHaveBeenCalled();
  });

  it('does not retry, switch, or settle after an unknown paid failure', async () => {
    state.generate.mockRejectedValue(new Error('timeout'));
    const { payload } = await callImage({});
    expect(payload.result.isError).toBe(true);
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.backend).toHaveBeenCalledTimes(1);
    expect(state.tokenDebit).not.toHaveBeenCalled();
    expect(state.debit).not.toHaveBeenCalled();
  });
});

it('MCP preserves all MJ candidates and charges the batch once', async () => {
  const images = ['YQ==', 'Yg==', 'Yw==', 'ZA=='].map(data => `data:image/png;base64,${data}`);
  state.generate.mockResolvedValue({ image: images[0], images, taskId: 'mj-accepted', provider: 'evolink', usage: { modelId: 'mj-v8.2', inputTokens: 10, outputTokens: 12, providerCostUsd: .0801 } });
  const { payload } = await callImage({ model: 'mj-v8.2' });
  expect(payload.result.isError).not.toBe(true);
  expect(payload.result.content.filter((item: any) => item.type === 'image')).toHaveLength(4);
  expect(state.requireCredits).toHaveBeenCalledWith('test-user', 18);
  expect(state.tokenDebit).toHaveBeenCalledTimes(1);
  expect(state.debit).not.toHaveBeenCalled();
});

it('MCP keeps one logical result/debit after a character refusal and preflights Nano separately', async () => {
  state.generate.mockImplementation(async req => {
    if (req.model === 'gpt-image-2.6-flare') throw new ImageProviderRefusalError('openai', 'moderation_blocked');
    return { image: 'data:image/png;base64,YQ==', provider: 'openrouter', usage: { modelId: 'google/gemini-nano-banana-2.1', inputTokens: 10, outputTokens: 20, providerCostUsd: 0.036 } };
  });
  const { response, payload } = await callImage({ benignCharacterContent: true });
  expect(payload.result.isError).not.toBe(true);
  expect(payload.result.content[0].text).toContain('model: gemini-2.1');
  expect(state.requireCredits).toHaveBeenCalledTimes(2);
  expect(state.requireCredits).toHaveBeenLastCalledWith('test-user', 7);
  expect(state.generate).toHaveBeenCalledTimes(2);
  expect(state.tokenDebit).toHaveBeenCalledTimes(1);
  expect(state.debit).not.toHaveBeenCalled();
  expect(response.headers.get('X-Credits-Charged')).toBe('7');
});

it('MCP does not fund the alternate from the first model balance check alone', async () => {
  state.generate.mockRejectedValue(new ImageProviderRefusalError('openai', 'moderation_blocked'));
  state.requireCredits.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
  const { payload } = await callImage({ benignCharacterContent: true });
  expect(payload.result.isError).toBe(true);
  expect(state.generate).toHaveBeenCalledOnce();
  expect(state.tokenDebit).not.toHaveBeenCalled();
});

it.each(['png', 'jpeg'])('returns a link for a large Seedream %s original before deducting credits', async format => {
  const original = `data:image/${format};base64,${'A'.repeat(4_000_000)}`;
  state.generate.mockResolvedValue({ image: original, taskId: 'accepted-55', provider: 'evolink',
    usage: { modelId: 'seedream-5.5', inputTokens: 0, outputTokens: 0, providerCostUsd: 0.064 } });
  state.upload.mockResolvedValueOnce('https://example.org/original');
  const args = { model: 'seedream-5.5', imageResolution: '3K', outputFormat: format };
  const { payload } = await callImage(args);
  expect(payload.result.content).toHaveLength(2);
  expect(payload.result.content[1]).toMatchObject({ type: 'resource_link', mimeType: `image/${format}`, uri: 'https://example.org/original' });
  expect(payload.result.content[0].text).toContain('accepted-55');
  expect(state.upload).toHaveBeenCalledWith({}, 'test-user', 'mcp-seedream55', 'accepted-55.png', original);
  expect(state.upload.mock.invocationCallOrder[0]).toBeLessThan(state.tokenDebit.mock.invocationCallOrder[0]);

  state.tokenDebit.mockClear();
  state.upload.mockResolvedValueOnce(null);
  const failed = await callImage(args);
  expect(failed.payload.result.isError).toBe(true);
  expect(failed.payload.result.content[0].text).toContain('accepted-55');
  expect(state.tokenDebit).not.toHaveBeenCalled();
});
