// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { planImageGeneration } from '@/lib/image-model-capabilities';
import { CODEX_IMAGE, generateCodexImage, resolveCodexImage } from '@/lib/models/codex-image';
import { estimateModelPrice } from '@/lib/model-price-tool';
import { editImage } from '@/lib/skills/edit-image';

const { allowed, send, paid } = vi.hoisted(() => ({ allowed: vi.fn(), send: vi.fn(), paid: vi.fn() }));
vi.mock('@/lib/codex-subscription-allowlist', () => ({ isDynamicCodexSubscriptionUserAllowed: allowed }));
vi.mock('@/lib/codex-subscription', () => ({ createCodexSubscriptionFetch: () => send }));
vi.mock('@/lib/model-router', () => ({ generateImage: paid }));

const prompt = 'Pear';
const flare = 'gpt-image-2.6-flare';
const sunburst = 'gpt-image-2.6-sunburst';
const plan = planImageGeneration({ prompt });
const route = { userId: 'member', tier: flare, expected: CODEX_IMAGE } as const;
const quote = { kind: 'image', model: 'auto', image_count: 0, video_reference_count: 0, audio_reference_count: 0 } as const;
beforeEach(() => {
  vi.stubEnv('CODEX_SUBSCRIPTION_RELAY_URL', 'https://relay.invalid');
  vi.stubEnv('CODEX_SUBSCRIPTION_RELAY_SECRET', 'fixture');
  vi.stubEnv('CODEX_IMAGE_VERIFIED_TIERS', '');
  allowed.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it('quotes and admits the same Auto alias for authenticated members only', async () => {
  expect(await resolveCodexImage('member', undefined, plan)).toEqual(route);
  expect(await estimateModelPrice(quote, 'member')).toMatchObject({ credits: 0, model: CODEX_IMAGE });
  allowed.mockResolvedValue(false);
  expect(await resolveCodexImage('other', undefined, plan)).toBeUndefined();
  expect(await resolveCodexImage(undefined, undefined, plan)).toBeUndefined();
  expect((await estimateModelPrice(quote, 'other')).credits).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});
it.each([flare, sunburst] as const)('only admits verified exact tier %s and rejects a different receipt', async model => {
  const selected = planImageGeneration({ prompt, model });
  expect(await resolveCodexImage('member', model, selected)).toBeUndefined();
  vi.stubEnv('CODEX_IMAGE_VERIFIED_TIERS', model);
  const exact = await resolveCodexImage('member', model, selected);
  expect(exact?.expected).toBe(model);
  expect(await estimateModelPrice({ ...quote, model }, 'member')).toMatchObject({ credits: 0, model });
  send.mockResolvedValueOnce(await receipt(CODEX_IMAGE));
  await expect(generateCodexImage(exact!, selected.request)).rejects.toThrow(/unconfirmed/);
  send.mockResolvedValueOnce(await receipt(model));
  expect(await generateCodexImage(exact!, selected.request)).toMatchObject({ model, provider: 'codex-subscription' });
  expect(JSON.parse(send.mock.calls[1][1].body).tools[0].model).toBe(model);
});
it.each([{ aspectRatio: '16:9' }, { imageResolution: '2K' }, { imageQuality: 'high' }, { imageReasoningEffort: 'low' },
  { outputFormat: 'gif' }, { outputFormat: 'svg' }, { outputFormat: 'webp' }, { background: 'transparent' }, { isNsfw: true }] as const)(
  'keeps unsupported controls on the original route: %j', async options => {
    expect(await resolveCodexImage('member', undefined, planImageGeneration({ prompt, ...options }))).toBeUndefined();
    expect(allowed).not.toHaveBeenCalled();
  });
async function receipt(model: string) {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).png().toBuffer();
  const item = { type: 'image_generation_call', result: png.toString('base64'), status: 'completed' };
  const response = { status: 'completed', tools: [{ type: 'image_generation', model }], output: [], id: 'response-1' };
  return new Response([{ type: 'response.output_item.done', item }, { type: 'response.completed', response }]
    .map(event => 'data: ' + JSON.stringify(event)).join('\r\n\r\n'));
}
it('keeps edit input order, accepts an empty final output after item.done and identifies the actual alias', async () => {
  send.mockResolvedValueOnce(await receipt(CODEX_IMAGE));
  const base = 'https://example.com/base.png', ref = 'https://example.com/style.png';
  const result = await editImage({ editPrompt: prompt, codexImage: route }, { currentImage: base, referenceImages: [ref] });
  expect(result).toMatchObject({ success: true, usedModel: CODEX_IMAGE, usage: { modelId: CODEX_IMAGE, provider: 'codex-subscription' } });
  expect(JSON.parse(send.mock.calls[0][1].body).input[0].content.slice(1).map((x: {image_url:string}) => x.image_url)).toEqual([base, ref]);
  expect(paid).not.toHaveBeenCalled();
});
it.each([new Response(null, { status: 429 }), new Response('data: {"type":"response.failed"}'), new Response('data: [DONE]')])(
  'does not retry or switch to billed providers on failure', async response => {
    send.mockResolvedValueOnce(response);
    expect((await editImage({ editPrompt: prompt, codexImage: route }, {})).success).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    expect(paid).not.toHaveBeenCalled();
  });
