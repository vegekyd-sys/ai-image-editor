import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { buildFlux31ImageRequest, estimateFlux31ImageCredits, flux31ImageBackend } from '@/lib/models/flux31-image';
import { planImageGeneration } from '@/lib/image-model-capabilities';
import { getBackend } from '@/lib/models';
import { getImageModels } from '@/lib/model-registry';

const readImage = vi.hoisted(() => vi.fn());
vi.mock('@/lib/provider-image-preflight', () => ({ readProviderImage: readImage }));

const model = 'flux-3.1-image';
const task = 'flux31-test';
const poll = `https://api.us10.bfl.ai/v1/get_result?id=${task}`;
const asset = 'https://delivery.us10.bfl.ai/test.jpg';
const target = { x_min: .5, y_min: .2, x_max: .8, y_max: .4 };
const placement = { label: 'cup', description: 'red cup', box: target };
const image = 'https://example.com/source.jpg';

beforeEach(() => vi.stubEnv('BFL_API_KEY', 'test-key'));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); readImage.mockReset(); });

describe('FLUX 3.1 Image', () => {
  it('uses native BFL layout and ordered edit references while keeping Auto unchanged', () => {
    expect(planImageGeneration({ prompt: 'scene' }).model).toBe('gpt-image-2.6-flare');
    expect(buildFlux31ImageRequest({ prompt: 'A red cup <cup>', flux31BoundingBoxes: [placement] })).toEqual({
      endpoint: 'flux-3.1-image/fast',
      body: { mode: 'fast', prompt: 'A red cup <cup>', resolution: '1k', aspect_ratio: '1:1', output_format: 'jpeg',
        bounding_boxes: [{ id: 'cup', desc: 'red cup', bbox: [.2, .5, .4, .8] }] },
    });
    expect(buildFlux31ImageRequest({ prompt: 'Move <cup>', image, imageQuality: 'high',
      references: [{ url: 'https://example.com/ref.png', role: 'reference' }],
      flux31BoundingBoxes: [{ label: 'cup', description: 'red cup', source_image_index: 0, source_box: target,
        target_box: { ...target, x_min: .4 } }], imageResolution: '4K', outputFormat: 'png',
    })).toEqual({
      endpoint: 'flux-3.1-image/quality',
      body: { prompt: 'Move <cup>', mode: 'quality', images: [image, 'https://example.com/ref.png'],
        resolution: '4k', aspect_ratio: 'match_first_image', output_format: 'png',
        bounding_boxes: [{ id: 'cup', desc: 'red cup', from: 'ref_image_0', src_bbox: [.2, .5, .4, .8], tgt_bbox: [.2, .4, .4, .8] }] },
    });
  });

  it('replaces Z-Image Turbo in the picker and retires its paid route', () => {
    expect(getImageModels().find(choice => choice.id === model)?.speedLabelKey).toBe('model.flux31Image.badge');
    expect(getImageModels().find(choice => choice.id === 'z-image-turbo')).toBeUndefined();
    expect(getBackend('z-image-turbo' as Parameters<typeof getBackend>[0])).toBeUndefined();
    expect(() => planImageGeneration({ prompt: 'scene', model: 'z-image-turbo' })).toThrow('Z-Image Turbo was retired');
  });

  it('checks resolution pricing without using discounted launch rates for admission', () => {
    expect(estimateFlux31ImageCredits({}, 2)).toBe(3);
    expect(estimateFlux31ImageCredits({ imageQuality: 'high' }, 2)).toBe(6);
    expect(estimateFlux31ImageCredits({ imageQuality: 'low', imageResolution: '2K' }, 2)).toBe(8);
    expect(estimateFlux31ImageCredits({ imageQuality: 'high', imageResolution: '4K' }, 2)).toBe(56);
  });

  it('fails before submission on bad geometry, wrong routes and unsupported settings', () => {
    expect(() => planImageGeneration({ prompt: 'scene', flux31BoundingBoxes: [placement] })).toThrow('explicit FLUX');
    expect(() => planImageGeneration({ model, prompt: 'scene', background: 'transparent' })).toThrow('transparent output');
    expect(() => planImageGeneration({ model, prompt: 'scene', imageResolution: '3K' })).toThrow('imageResolution');
    expect(() => planImageGeneration({ model, prompt: 'scene', imageQuality: 'medium' })).toThrow('imageQuality');
    expect(() => buildFlux31ImageRequest({ prompt: 'scene', flux31BoundingBoxes: [{ ...placement, box: { ...target, x_min: .95 } }] })).toThrow('positive area');
    expect(() => buildFlux31ImageRequest({ prompt: 'scene', flux31BoundingBoxes: [{ description: 'cup', source_image_index: 0, source_box: target }] })).toThrow('existing input image');
  });

  it('claims once, inlines a small original and settles BFL credits without a Fal pricing call', async () => {
    const events: string[] = [];
    const original = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#ff0000' } }).jpeg().toBuffer();
    readImage.mockResolvedValue(original);
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => { events.push('POST'); return Response.json({ id: task, polling_url: poll, cost: .75 }); })
      .mockResolvedValueOnce(Response.json({ status: 'Ready', id: task, result: { sample: asset } }));
    vi.stubGlobal('fetch', fetcher);
    const result = await flux31ImageBackend.generate({ prompt: 'scene', image, flux31Journal: {
      claim: async () => { events.push('claim'); },
      save: async receipt => { events.push(receipt.status); },
    } });
    expect(events).toEqual(['claim', 'POST', 'IN_QUEUE', 'COMPLETED']);
    expect(result).toMatchObject({ taskId: task, provider: 'bfl', usage: { modelId: model, providerCostUsd: .0075 } });
    expect(result.image).toBe(`data:image/jpeg;base64,${original.toString('base64')}`);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toBe('https://api.bfl.ai/v1/flux-3.1-image');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ mode: 'fast', images: [original.toString('base64')] });
    expect(fetcher.mock.calls[1][0]).toBe(poll);
    expect(readImage.mock.calls[1][2]).toMatchObject({ bflAsset: true });
  });

  it('does not resubmit an ambiguous paid POST', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('socket reset'));
    vi.stubGlobal('fetch', fetcher);
    await expect(flux31ImageBackend.generate({ prompt: 'scene', flux31Journal: {
      claim: async () => undefined, save: async () => undefined,
    } })).rejects.toThrow('saved request');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the BFL key on BFL-controlled polling origins', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ id: task, polling_url: 'https://elsewhere.example/v1/get_result?id='+task, cost: .75 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(flux31ImageBackend.generate({ prompt: 'scene', flux31Journal: {
      claim: async () => undefined, save: async () => undefined,
    } })).rejects.toThrow('verifiable polling URL');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
