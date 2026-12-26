// @vitest-environment node
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { IMAGE_MODEL_IDS, isFalGptImage, resolveImageModel, type ModelId } from '@/lib/models/types';
import { formatImageCapabilitiesForAgent, ImageCapabilityError, planImageGeneration, resolveImageModelChain as resolveModelChain } from '@/lib/image-model-capabilities';
import { RETAKE_MODELS, DEFAULT_RETAKE_MODEL } from '@/lib/video-retake-contract';
import { normalizeGenerateImageMediaIndex } from '@/lib/generate-image-input';
import { fixedImageBillingSku, imageAdmissionCredits } from '@/lib/billing/image-pricing';
import { imagePricingInput } from '@/lib/billing/image-pricing-policy';
import { normalizeImageModelId } from '@/lib/image-model-capabilities';
import { flux31BoundingBoxesSchema } from '@/lib/flux31-layout';
import { NANO_BANANA_3_ID, NANO_BANANA_3_MODEL, NANO_BANANA_3_TASKS } from '@/lib/nano-banana-3-options';
import { describeIndependentSvgParts, independentSvgPartsSchema } from '@/lib/nano-banana-3-layer-options';
import { Flux31ImageError, flux31Endpoint } from '@/lib/models/flux31-image';

const { getToolPrice, getTokenRate } = vi.hoisted(() => ({ getToolPrice: vi.fn(), getTokenRate: vi.fn() }));
vi.mock('@/lib/billing/pricing', async original => ({ ...await original<typeof import('@/lib/billing/pricing')>(), getToolPrice }));
vi.mock('@/lib/billing/token-rates', async original => ({ ...await original<typeof import('@/lib/billing/token-rates')>(), getTokenRate }));

// Execute the actual factory in isolation: importing all unrelated Agent tools
// would also boot their SDKs and load every raw Markdown prompt in this test.
const source = readFileSync('src/lib/agent-tools.ts', 'utf8');
const parsed = ts.createSourceFile('agent-tools.ts', source, ts.ScriptTarget.Latest, true);
const factory = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createGenerateImageTool');
if (!factory) throw new Error('Missing generate_image factory');
const formatter = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'formatGeneratedImageForModel');
if (!formatter) throw new Error('Missing image tool model-output formatter');
const code = ts.transpileModule(formatter.getText(parsed) + '\n' + factory.getText(parsed), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

function setup(provider = 'azure') {
  const editImage = vi.fn().mockResolvedValue({ success: true, image: 'data:image/jpeg;base64,YQ==', usedModel: 'wan2.7-image', provider: 'dashscope' });
  const deductByTokens = vi.fn().mockResolvedValue({ charged: 9, remaining: 91 });
  const requireCredits = vi.fn().mockResolvedValue({ ok: true, balance: 100 });
  const deductCredits = vi.fn().mockResolvedValue({ charged: 6, remaining: 94 });
  getToolPrice.mockReset().mockResolvedValue({ credits: 6, isFree: false });
  getTokenRate.mockReset().mockResolvedValue({ model_id: 'gpt-image-2.6-flare', markup: 2, is_active: true });
  const isBillingEnabled = vi.fn().mockResolvedValue(true);
  const ctx = { supabase: {} as unknown, preferredModel: 'wan2.7-image' as ModelId | undefined, userId: 'test-user', projectId: 'test-project', currentImage: '', referenceImages: [] as string[], snapshotImages: [] as string[], generatedImages: [] as string[], lastUsedModel: undefined, isNsfw: false };
  const resolveCodexImage = vi.fn();
  const recordSubscriptionUsage = vi.fn();
  const context = vm.createContext({
    resolveCodexImage, recordSubscriptionUsage,
    tool: (definition: unknown) => definition, z, RETAKE_MODELS, DEFAULT_RETAKE_MODEL, IMAGE_MODEL_IDS, isFalGptImage, resolveImageModel, resolveModelChain, imageAdmissionCredits, imagePricingInput, fixedImageBillingSku, normalizeImageModelId,
    flux31BoundingBoxesSchema, Flux31ImageError, flux31Endpoint, NANO_BANANA_3_ID, NANO_BANANA_3_MODEL, NANO_BANANA_3_TASKS,
    createImageSubmissionJournal: () => ({ claim: async () => {}, save: async () => {} }),
    createKlingImage4Journal: () => ({ beforeKlingImage4Submit: async () => {}, onKlingImage4Receipt: async () => {} }),
    generateImageToolPrompt: '', describeIndependentSvgParts, independentSvgPartsSchema, normalizeGenerateImageMediaIndex, formatImageCapabilitiesForAgent, ImageCapabilityError, planImageGeneration,
    validateImageIndex: (images: string[], index: number) => images[index - 1] ? { idx: index - 1 } : { error: 'Invalid media index' }, getToolPrice, isBillingEnabled,
    validateFreshMediaIndex: async (current: { snapshotImages: string[] }, index: number) => current.snapshotImages[index - 1] ? { idx: index - 1 } : { error: 'Invalid media index' },
    editImage, requireCredits, deductCredits, refreshSnapshotUrls: vi.fn(), console, crypto: webcrypto,
    require: (name: string) => {
      if (name === './billing/credits') return { deductByTokens };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const create = vm.runInContext(`${code}\ncreateGenerateImageTool`, context);
  return { resolveCodexImage, recordSubscriptionUsage, tool: create({ ctx, runtime: { spec: { provider } } }), ctx, editImage, requireCredits, deductCredits, deductByTokens, getToolPrice, isBillingEnabled, getTokenRate };
}

describe('App Agent Nano Banana 3 SVG requests', () => {
  it.each(['gemini-3', undefined])('uses SVG when the Agent adds the bitmap task (%s)', async (model) => {
    const { tool, ctx, editImage, isBillingEnabled } = setup();
    isBillingEnabled.mockResolvedValue(false);
    ctx.preferredModel = undefined;
    ctx.snapshotImages = ['data:image/jpeg;base64,YQ=='];
    editImage.mockResolvedValue({ success: false, message: 'Mock provider response' });

    const result = await tool.execute({
      editPrompt: 'Split the source as an editable SVG.', media_index: 1, model,
      outputFormat: 'svg', nanoBananaTask: 'layers',
    }, { toolCallId: 'svg-case' });

    expect(result).toMatchObject({ terminal: true, message: 'Mock provider response' });
    expect(editImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      preferredModel: 'gemini-3', outputFormat: 'svg', nanoBananaTask: undefined,
    }), { currentImage: ctx.snapshotImages[0], referenceImages: undefined });
  });
});

describe('App Agent Wan execution and billing', () => {
  it('passes automatic format selection through without overriding the chosen model', async () => {
    const { tool, editImage } = setup();
    const input = tool.inputSchema.parse({ editPrompt: 'A mug.', benignCharacterContent: false, outputFormat: 'auto' });
    expect((await tool.execute(input)).success).toBe(true);
    expect(editImage.mock.calls[0][0]).toMatchObject({ preferredModel: 'wan2.7-image', outputFormat: undefined });
  });

  it('keeps the app selection over tool choice and charges once before publishing', async () => {
    const { tool, ctx, editImage, requireCredits, deductCredits } = setup();
    const result = await tool.execute({ editPrompt: 'A mug.', model: 'gemini' });
    expect(result.success).toBe(true);
    expect(editImage.mock.calls[0][0].preferredModel).toBe('wan2.7-image');
    expect(requireCredits).toHaveBeenCalledWith('test-user', 6);
    expect(deductCredits).toHaveBeenCalledTimes(1);
    expect(deductCredits).toHaveBeenCalledWith('test-user', null, 'edit_image_wan2.7-image', 'wan2.7-image', expect.any(Number));
    expect(ctx.generatedImages).toHaveLength(1);
    expect(ctx.lastUsedModel).toBe('wan2.7-image');
  });

  it('does not call the image backend when preflight fails', async () => {
    const { tool, editImage, requireCredits, deductCredits } = setup();
    requireCredits.mockResolvedValue({ ok: false, balance: 5 });
    expect(await tool.execute({ editPrompt: 'A mug.' })).toMatchObject({ success: false, error: 'insufficient_credits' });
    expect(editImage).not.toHaveBeenCalled();
    expect(deductCredits).not.toHaveBeenCalled();
  });

  it('does not bill an unsuccessful result even if a model id is present', async () => {
    const { tool, editImage, deductCredits } = setup();
    editImage.mockResolvedValue({ success: false, usedModel: 'wan2.7-image', provider: 'dashscope', message: 'No image.' });
    expect((await tool.execute({ editPrompt: 'A mug.' })).success).toBe(false);
    expect(deductCredits).not.toHaveBeenCalled();
  });

  it('rejects missing Wan pricing before contacting the provider', async () => {
    const { tool, editImage, getToolPrice, deductCredits } = setup();
    getToolPrice.mockResolvedValue(null);
    expect(await tool.execute({ editPrompt: 'A mug.' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    expect(editImage).not.toHaveBeenCalled();
    expect(deductCredits).not.toHaveBeenCalled();
  });

  it('does not require a price when the billing kill switch is off', async () => {
    const { tool, editImage, getToolPrice, isBillingEnabled, requireCredits } = setup();
    isBillingEnabled.mockResolvedValue(false);
    getToolPrice.mockResolvedValue(null);
    expect((await tool.execute({ editPrompt: 'A mug.' })).success).toBe(true);
    expect(editImage).toHaveBeenCalledTimes(1);
    expect(getToolPrice).not.toHaveBeenCalled();
    expect(requireCredits).not.toHaveBeenCalled();
  });

  it('awaits the debit and does not swallow an accounting failure', async () => {
    const { tool, ctx, deductCredits } = setup();
    deductCredits.mockRejectedValue(new Error('Ledger unavailable'));
    await expect(tool.execute({ editPrompt: 'A mug.' })).rejects.toThrow('Ledger unavailable');
    expect(ctx.generatedImages).toHaveLength(0);
  });

  it('awaits Gemini token accounting once before publishing a multi-image result', async () => {
    const { tool, ctx, editImage, deductByTokens, deductCredits } = setup();
    editImage.mockResolvedValue({ success: true, image: 'data:image/jpeg;base64,YQ==', usedModel: 'gemini',
      usage: { modelId: 'google/gemini-3.1-flash-image-preview', inputTokens: 600, outputTokens: 1120, providerCostUsd: 0.042 } });
    let release!: () => void;
    deductByTokens.mockImplementation(() => new Promise(resolve => { release = () => resolve({ charged: 9, remaining: 91 }); }));
    const pending = tool.execute({ editPrompt: 'Both cups together.' });
    await vi.waitFor(() => expect(deductByTokens).toHaveBeenCalledTimes(1));
    expect(ctx.generatedImages).toHaveLength(0);
    release();
    expect((await pending).success).toBe(true);
    expect(deductByTokens).toHaveBeenCalledWith('test-user', 'generate_image', 'google/gemini-3.1-flash-image-preview',
      600, 1120, undefined, undefined, undefined, 0.042);
    expect(deductCredits).not.toHaveBeenCalled();
    expect(ctx.generatedImages).toHaveLength(1);
  });

  it('does not swallow a Gemini accounting failure', async () => {
    const { tool, ctx, editImage, deductByTokens } = setup();
    editImage.mockResolvedValue({ success: true, image: 'data:image/jpeg;base64,YQ==', usedModel: 'gemini',
      usage: { modelId: 'google/gemini-3.1-flash-image-preview', inputTokens: 600, outputTokens: 1120 } });
    deductByTokens.mockRejectedValue(new Error('Ledger unavailable'));
    await expect(tool.execute({ editPrompt: 'Both cups.' })).rejects.toThrow('Ledger unavailable');
    expect(ctx.generatedImages).toHaveLength(0);
  });
});

describe('App Agent Qwen Spicy operation pricing', () => {
  it.each([
    { inputCount: 0, tool: 'generate_image_qwen-spicy', credits: 3 },
    { inputCount: 1, tool: 'edit_image_qwen-spicy', credits: 8 },
    { inputCount: 2, tool: 'edit_image_qwen-spicy-2', credits: 9 },
    { inputCount: 3, tool: 'edit_image_qwen-spicy-3', credits: 10 },
  ])('quotes and charges $tool for $inputCount inputs', async ({ inputCount, tool: toolName, credits }) => {
    const { tool, ctx, editImage, getToolPrice, requireCredits, deductCredits } = setup();
    ctx.preferredModel = 'qwen-spicy';
    if (inputCount > 0) ctx.currentImage = 'data:image/jpeg;base64,YQ==';
    ctx.referenceImages = Array.from({ length: Math.max(0, inputCount - 1) }, () => 'data:image/jpeg;base64,Yg==');
    getToolPrice.mockImplementation(async (name: string) => name === toolName ? { credits, isFree: false } : null);
    editImage.mockResolvedValue({ success: true, image: 'data:image/jpeg;base64,YQ==', usedModel: 'qwen-spicy', provider: 'mulerouter' });
    expect((await tool.execute({ editPrompt: 'Edit.' })).success).toBe(true);
    expect(getToolPrice).toHaveBeenCalledWith(toolName);
    expect(requireCredits).toHaveBeenCalledWith('test-user', credits);
    expect(deductCredits).toHaveBeenCalledWith('test-user', null, toolName, 'qwen-spicy', expect.any(Number));
  });
});

describe('App Agent Image 2.5 billing', () => {
  it('checks Flare pricing for a legacy Image 2 selection even on a subscription agent', async () => {
    const { tool, ctx, getTokenRate, editImage } = setup('codex-subscription');
    ctx.preferredModel = 'openai';
    getTokenRate.mockResolvedValue(null);
    expect(await tool.execute({ editPrompt: 'Product image' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    expect(getTokenRate).toHaveBeenCalledWith('gpt-image-2.6-flare');
    expect(editImage).not.toHaveBeenCalled();
  });
  it('rejects missing exact pricing before a paid call', async () => {
    const { tool, ctx, getTokenRate, editImage } = setup();
    ctx.preferredModel = 'gpt-image-2.6-flare';
    getTokenRate.mockResolvedValue(null);
    expect(await tool.execute({ editPrompt: 'A mug.' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    expect(editImage).not.toHaveBeenCalled();
  });
  it('passes exact provider cost into the ledger before publishing', async () => {
    const { tool, ctx, editImage, deductByTokens, deductCredits } = setup();
    ctx.preferredModel = 'gpt-image-2.6-flare';
    editImage.mockResolvedValue({ success: true, image: 'data:image/jpeg;base64,YQ==', usedModel: 'gpt-image-2.6-flare', provider: 'fal', usage: { modelId: 'gpt-image-2.6-flare', inputTokens: 0, outputTokens: 0, providerCostUsd: 0.0062 } });
    expect((await tool.execute({ editPrompt: 'Cup', background: 'transparent' })).success).toBe(true);
    expect(deductByTokens).toHaveBeenCalledWith('test-user', 'generate_image', 'gpt-image-2.6-flare', 0, 0, undefined, undefined, undefined, 0.0062);
    expect(deductCredits).not.toHaveBeenCalled();
  });
});


describe('optional Image 2.6 Agent billing', () => {
  it.each(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'] as const)('blocks %s before spending when its own pricing is absent', async model => {
    const { tool, ctx, getTokenRate, editImage } = setup();
    ctx.preferredModel = model;
    getTokenRate.mockResolvedValue(null);
    expect(await tool.execute({ editPrompt: 'A mug' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    expect(getTokenRate).toHaveBeenCalledWith(model);
    expect(editImage).not.toHaveBeenCalled();
  });
  it.each(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'] as const)('settles %s provider cost once before publishing', async model => {
    const { tool, ctx, getTokenRate, editImage, deductByTokens, deductCredits, requireCredits } = setup();
    ctx.preferredModel = model;
    getTokenRate.mockResolvedValue({ model_id: model, markup: 2, is_active: true });
    editImage.mockResolvedValue({ success: true, image: 'data:image/png;base64,YQ==', usedModel: model, provider: 'fal', usage: { modelId: model, inputTokens: 0, outputTokens: 0, providerCostUsd: 0.0123 } });
    expect((await tool.execute({ editPrompt: 'A mug', background: 'transparent' })).success).toBe(true);
    expect(requireCredits).toHaveBeenCalledWith('test-user', 6);
    expect(editImage.mock.calls[0][0].preferredModel).toBe(model);
    expect(deductByTokens).toHaveBeenCalledExactlyOnceWith('test-user', 'generate_image', model, 0, 0, undefined, undefined, undefined, 0.0123);
    expect(deductCredits).not.toHaveBeenCalled();
    expect(ctx.generatedImages).toHaveLength(1);
  });
});

describe('Nano Banana 2.1 Agent execution and billing', () => {
  it('rejects missing catalog pricing before generation', async () => {
    const { tool, ctx, getTokenRate, editImage } = setup();
    ctx.preferredModel = 'gemini-2.1';
    getTokenRate.mockResolvedValue(null);
    expect(await tool.execute({ editPrompt: 'Product' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    expect(getTokenRate).toHaveBeenCalledWith('google/gemini-nano-banana-2.1');
    expect(editImage).not.toHaveBeenCalled();
  });
  it('passes resolution and awaits actual supplier-cost accounting before publishing', async () => {
    const { tool, ctx, getTokenRate, editImage, deductByTokens, deductCredits, requireCredits } = setup();
    ctx.preferredModel = 'gemini-2.1';
    getTokenRate.mockResolvedValue({ model_id: 'google/gemini-nano-banana-2.1', markup: 2, is_active: true });
    editImage.mockResolvedValue({ success: true, image: 'data:image/png;base64,YQ==', usedModel: 'gemini-2.1', provider: 'openrouter', usage: { modelId: 'google/gemini-nano-banana-2.1', inputTokens: 100, outputTokens: 2520, providerCostUsd: 0.0768 } });
    expect((await tool.execute({ editPrompt: 'Product', imageResolution: '4K' })).success).toBe(true);
    expect(editImage.mock.calls[0][0]).toMatchObject({ preferredModel: 'gemini-2.1', imageResolution: '4K' });
    expect(requireCredits).toHaveBeenCalledWith('test-user', 16);
    expect(deductByTokens).toHaveBeenCalledWith('test-user', 'generate_image', 'google/gemini-nano-banana-2.1', 100, 2520, undefined, undefined, undefined, 0.0768);
    expect(deductCredits).not.toHaveBeenCalled();
    expect(ctx.generatedImages).toHaveLength(1);
  });
});


it('preflights native Flare 2K in Auto', async () => {
  const {tool,ctx,getTokenRate,requireCredits,editImage}=setup();
  ctx.preferredModel=undefined;
  getTokenRate.mockResolvedValue({model_id:'gpt-image-2.6-flare',markup:2,is_active:true});
  await tool.execute({editPrompt:'A forest scene',imageResolution:'2K'});
  expect(getTokenRate).toHaveBeenCalledWith('gpt-image-2.6-flare');
  expect(requireCredits).toHaveBeenCalledWith('test-user',24);
  expect(editImage).toHaveBeenCalledWith(expect.objectContaining({preferredModel:undefined,imageResolution:'2K'}),expect.anything());
});


describe('Image capability Agent integration cases', () => {
  it('R01/R17: Auto quotes Flare and delivers once', async () => {
    const { tool, ctx, getTokenRate, requireCredits, editImage } = setup();
    ctx.preferredModel = undefined;
    editImage.mockResolvedValue({
      success: true, image: 'image', usedModel: 'gpt-image-2.6-flare',
      usage: { modelId: 'gpt-image-2.6-flare', inputTokens: 100, outputTokens: 200, providerCostUsd: 0.03 },
    });
    expect((await tool.execute({ editPrompt: 'A portrait.' })).success).toBe(true);
    expect(getTokenRate).toHaveBeenCalledWith('gpt-image-2.6-flare');
    expect(requireCredits).toHaveBeenCalledWith('test-user', 6);
    expect(editImage).toHaveBeenCalledTimes(1);
  });
  it('R02/R17: original 8:1 banner Auto request quotes Nano before generation', async () => {
    const { tool, ctx, getTokenRate, editImage } = setup();
    ctx.preferredModel = undefined;
    ctx.snapshotImages = ['source-V'];
    getTokenRate.mockResolvedValue({ model_id: 'gemini-nano-banana-3', markup: 2 });
    await tool.execute({ editPrompt: '用参考图里的 V 生成一张超宽横幅，比例严格 8:1。', aspectRatio: '8:1', media_index: 1 }, { toolCallId: 'auto-nano-panorama' });
    expect(getTokenRate).toHaveBeenCalledWith('gemini-nano-banana-3');
    expect(editImage).toHaveBeenCalledWith(expect.objectContaining({ aspectRatio: '8:1', preferredModel: undefined }), expect.objectContaining({ currentImage: 'source-V' }));
    expect(editImage).toHaveBeenCalledTimes(1);
  });
  it('R14/R06: Agent NSFW flag overrides app preference and stays active', async () => {
    const { tool, ctx, getToolPrice, editImage } = setup();
    ctx.preferredModel = 'gpt-image-2.6-flare';
    await tool.execute({ editPrompt: 'Sensitive artwork.', isNsfw: true });
    expect(ctx.isNsfw).toBe(true);
    expect(getToolPrice).toHaveBeenCalledWith('generate_image_qwen-spicy');
    expect(editImage.mock.calls[0][0]).toMatchObject({ isNsfw: true });
    await tool.execute({ editPrompt: 'Add lighting.', isNsfw: false });
    expect(editImage.mock.calls[1][0]).toMatchObject({ isNsfw: true });
  });
  it('R13/R14/R17: incompatible Flare preference quotes Nano and continues generation', async () => {
    const { tool, ctx, editImage, getTokenRate, requireCredits, deductByTokens } = setup();
    ctx.preferredModel = 'gpt-image-2.6-flare';
    getTokenRate.mockResolvedValue({ model_id: 'gemini-nano-banana-3', markup: 2 });
    editImage.mockResolvedValue({ success: true, image: 'data:image/png;base64,YQ==', usedModel: 'gemini-3', provider: 'google',
      usage: { modelId: 'gemini-nano-banana-3', inputTokens: 100, outputTokens: 3780, providerCostUsd: 0.114 } });
    const result = await tool.execute({ editPrompt: 'Banner.', model: 'gemini-2.1', aspectRatio: '8:1', imageResolution: '4K' }, { toolCallId: 'flare-to-nano' });
    expect(result.success).toBe(true);
    expect(editImage).toHaveBeenCalledTimes(1);
    expect(getTokenRate).toHaveBeenCalledWith('gemini-nano-banana-3');
    expect(requireCredits).toHaveBeenCalledWith('test-user', 26);
    expect(deductByTokens).toHaveBeenCalledTimes(1);
  });
  it('R15: media index zero remains text-to-image, uploaded and timeline references are counted', async () => {
    const { tool, ctx, editImage, getTokenRate } = setup();
    ctx.preferredModel = undefined;
    await tool.execute({ editPrompt: 'Draw.', media_index: 0 });
    expect(editImage.mock.calls[0][1].currentImage).toBeUndefined();
    ctx.preferredModel = 'gemini-2.1';
    ctx.snapshotImages = ['base', 'timeline-reference'];
    ctx.referenceImages = Array.from({ length: 13 }, () => 'uploaded-reference');
    getTokenRate.mockClear();
    const result = await tool.execute({ editPrompt: 'Combine.', media_index: 1, reference_media_indices: [2] });
    expect(result.success).toBe(true);
    expect(getTokenRate).toHaveBeenCalledWith('gpt-image-2.6-flare');
    expect(editImage).toHaveBeenCalledTimes(2);
  });
});


describe('Midjourney Agent batch billing and timeline', () => {
  it('publishes all four candidates after one awaited batch-cost debit', async () => {
    const { tool, ctx, editImage, getTokenRate, deductByTokens, deductCredits, requireCredits } = setup();
    ctx.preferredModel = 'mj-v8.2';
    getTokenRate.mockResolvedValue({ model_id: 'mj-v8.2', markup: 2, is_active: true });
    const images = ['a', 'b', 'c', 'd'].map(value => `data:image/png;base64,${value}`);
    editImage.mockResolvedValue({ success: true, image: images[0], images, taskId: 'mj-accepted', usedModel: 'mj-v8.2', provider: 'evolink',
      usage: { modelId: 'mj-v8.2', inputTokens: 100, outputTokens: 60, providerCostUsd: .0801 } });
    const result = await tool.execute({ editPrompt: '秋天的一只咖啡杯' });
    expect(requireCredits).toHaveBeenCalledWith('test-user', 18);
    expect(deductByTokens).toHaveBeenCalledTimes(1);
    expect(deductCredits).not.toHaveBeenCalled();
    expect(ctx.generatedImages).toEqual(images);
    expect(ctx.snapshotImages).toEqual(images);
    expect(result).toMatchObject({ mediaIndices: [1, 2, 3, 4], candidateCount: 4, taskId: 'mj-accepted' });
  });
  it('blocks the paid request when MJ pricing is missing or the source requires editing', async () => {
    const { tool, ctx, editImage, getTokenRate } = setup();
    ctx.preferredModel = 'mj-v8.2';
    getTokenRate.mockResolvedValue(null);
    expect(await tool.execute({ editPrompt: 'a cup' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    ctx.snapshotImages = ['https://example.com/photo.png'];
    expect(await tool.execute({ editPrompt: 'remove background', media_index: 1 })).toMatchObject({ success: false });
    expect(editImage).not.toHaveBeenCalled();
  });
});


describe('Seedream 5.5 Agent billing integration', () => {
  it('blocks missing exact candidate pricing before any paid call', async () => {
    const {tool,ctx,getTokenRate,editImage}=setup();ctx.preferredModel='seedream-5.5';
    getTokenRate.mockResolvedValue(null);
    expect(await tool.execute({editPrompt:'Only edit the hat'})).toMatchObject({success:false,error:'pricing_unavailable'});
    expect(editImage).not.toHaveBeenCalled();
  });
  it('quotes both inputs, settles fixed provider tariff once, and persists provider identity', async () => {
    const {tool,ctx,getTokenRate,editImage,requireCredits,deductByTokens,deductCredits}=setup();ctx.preferredModel='seedream-5.5';
    ctx.snapshotImages=['https://example.com/base.png','https://example.com/ref.png'];
    getTokenRate.mockResolvedValue({model_id:'seedream-5.5',markup:2,is_active:true});
    editImage.mockResolvedValue({success:true,image:'data:image/png;base64,YQ==',usedModel:'seedream-5.5',provider:'evolink',taskId:'seedream-task',usage:{modelId:'seedream-5.5',inputTokens:0,outputTokens:0,providerCostUsd:0.0288}});
    const result = await tool.execute({editPrompt:'Only edit the hat',media_index:1,reference_media_indices:[2],imageResolution:'1K',outputFormat:'png'});
    expect(result).toMatchObject({success:true,usedModel:'seedream-5.5',provider:'evolink',providerModel:'doubao-seedream-5.5'});
    expect(JSON.stringify(tool.toModelOutput({output:result}))).toContain('Actual image model: seedream-5.5; provider: evolink');
    expect(requireCredits).toHaveBeenCalledWith('test-user',6);
    expect(deductByTokens).toHaveBeenCalledExactlyOnceWith('test-user','generate_image','seedream-5.5',0,0,undefined,undefined,undefined,0.0288);
    expect(deductCredits).not.toHaveBeenCalled();
    expect((ctx as any).generatedImageMetadata.get(0).imageGeneration).toMatchObject({model:'seedream-5.5',provider:'evolink',providerModel:'doubao-seedream-5.5'});
  });
});


describe('Kling Image 4.0 Agent billing', () => {
  it('requires the exact active rate before submission', async () => {
    const { tool, ctx, getTokenRate, editImage } = setup();
    ctx.preferredModel = 'kling-image-4.0';
    getTokenRate.mockResolvedValue({ model_id: 'other-image', markup: 2, is_active: true });
    expect(await tool.execute({ editPrompt: 'Draw.' }, { toolCallId: 'stable-call' })).toMatchObject({ success: false, error: 'pricing_unavailable' });
    expect(editImage).not.toHaveBeenCalled();
  });
  it('debits actual fal cost once before publishing the image', async () => {
    const { tool, ctx, getTokenRate, editImage, deductByTokens, deductCredits, requireCredits } = setup();
    ctx.preferredModel = 'kling-image-4.0';
    getTokenRate.mockResolvedValue({ model_id: 'kling-image-4.0', markup: 2, is_active: true });
    editImage.mockResolvedValue({ success: true, image: 'data:image/png;base64,YQ==', taskId: 'kling-task', usedModel: 'kling-image-4.0', provider: 'fal', usage: { modelId: 'kling-image-4.0', inputTokens: 0, outputTokens: 0, providerCostUsd: .0940023 } });
    const result = await tool.execute({ editPrompt: 'Draw.', imageResolution: '4K' }, { toolCallId: 'stable-call' });
    expect(requireCredits).toHaveBeenCalledWith('test-user', 19);
    expect(deductByTokens).toHaveBeenCalledExactlyOnceWith('test-user', 'generate_image', 'kling-image-4.0', 0, 0, undefined, undefined, undefined, .0940023);
    expect(deductCredits).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, usedModel: 'kling-image-4.0', providerModel: 'kling/v4/text-to-image' });
    expect(ctx.generatedImages).toHaveLength(1);
  });
  it('never debits failed or uncertain generation, so no speculative refund is issued', async () => {
    const { tool, ctx, getTokenRate, editImage, deductByTokens, deductCredits } = setup();
    ctx.preferredModel = 'kling-image-4.0';
    getTokenRate.mockResolvedValue({ model_id: 'kling-image-4.0', markup: 2, is_active: true });
    editImage.mockResolvedValue({ success: false, taskId: 'pending-task', message: 'Query the same task only.' });
    expect(await tool.execute({ editPrompt: 'Draw.', benignCharacterContent: true }, { toolCallId: 'stable-call' })).toMatchObject({ success: false, terminal: true, taskId: 'pending-task', message: 'Query the same task only.' });
    expect(deductByTokens).not.toHaveBeenCalled(); expect(deductCredits).not.toHaveBeenCalled();
    expect(ctx.generatedImages).toHaveLength(0);
  });
});

it('uses the actual subscription receipt, never the Flare API debit, for eligible Auto', async () => {
  const { tool, ctx, resolveCodexImage, recordSubscriptionUsage, editImage, requireCredits, deductByTokens, deductCredits } = setup();
  ctx.preferredModel = undefined;
  const expected = 'gpt-image-2.6-flare';
  resolveCodexImage.mockResolvedValue({ userId: ctx.userId, expected, tier: 'gpt-image-2.6-flare' });
  editImage.mockResolvedValue({ success: true, image: 'image', usedModel: expected, provider: 'codex-subscription',
    usage: { modelId: expected, inputTokens: 11, outputTokens: 22, provider: 'codex-subscription' } });
  expect(await tool.execute({ editPrompt: 'A mug.' })).toMatchObject({ success: true, usedModel: expected, providerModel: expected });
  expect(recordSubscriptionUsage).toHaveBeenCalledExactlyOnceWith(ctx.userId, 'codex-subscription', 'generate_image', expected,
    expect.objectContaining({ inputTokens: 11, outputTokens: 22 }));
  expect(requireCredits).not.toHaveBeenCalled();
  expect(deductByTokens).not.toHaveBeenCalled();
  expect(deductCredits).not.toHaveBeenCalled();
});
