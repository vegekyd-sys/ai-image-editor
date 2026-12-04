import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { buildFlux31ImageRequest, estimateFlux31ImageCredits, flux31ImageBackend, flux31Endpoint } from '@/lib/models/flux31-image';
import { planImageGeneration } from '@/lib/image-model-capabilities';

const readImage = vi.hoisted(() => vi.fn());
vi.mock('@/lib/provider-image-preflight', () => ({ readProviderImage: readImage }));

const model = 'flux-3.1-image';
const task = 'flux31-test';
const target = { x_min: .5, y_min: .2, x_max: .8, y_max: .4 };
const placement = { label: 'cup', description: 'red cup', box: target };
const image = 'https://example.com/source.jpg';

beforeEach(() => vi.stubEnv('FAL_KEY', 'test-key'));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); readImage.mockReset(); });

describe('FLUX 3.1 Image', () => {
  it('uses the two exact fal IDs and ordered edit references while keeping Auto unchanged', () => {
    expect(planImageGeneration({ prompt: 'scene' }).model).toBe('gpt-image-2.6-flare');
    expect(buildFlux31ImageRequest({ prompt: 'A red cup <cup>', flux31BoundingBoxes: [placement] })).toEqual({
      endpoint: 'blackforestlabs/flux-3.1/text-to-image',
      body: { prompt: 'A red cup <cup>', resolution: '1k', aspect_ratio: '1:1', output_format: 'jpeg', bounding_boxes: [placement] },
    });
    const move = { label: 'cup', description: 'red cup', source_image_index: 0, source_box: target, target_box: { ...target, x_min: .4 } };
    expect(buildFlux31ImageRequest({ prompt: 'Move <cup>', image,
      references: [{ url: 'https://example.com/ref.png', role: 'reference' }],
      flux31BoundingBoxes: [move], imageResolution: '4K', outputFormat: 'png',
    })).toEqual({
      endpoint: 'blackforestlabs/flux-3.1/edit-image',
      body: { prompt: 'Move <cup>', image_urls: [image, 'https://example.com/ref.png'],
        resolution: '4k', aspect_ratio: 'auto', output_format: 'png', bounding_boxes: [move] },
    });
  });

  it('offers the Fast endpoints explicitly and keeps Quality as the default', () => {
    expect(flux31Endpoint(0)).toBe('blackforestlabs/flux-3.1/text-to-image');
    expect(flux31Endpoint(1, 'high')).toBe('blackforestlabs/flux-3.1/edit-image');
    const fastEdit = buildFlux31ImageRequest({ prompt: 'Move <cup>', image, imageQuality: 'low', flux31BoundingBoxes: [placement] });
    expect(fastEdit.endpoint).toBe('blackforestlabs/flux-3.1/fast/edit-image');
    expect(fastEdit.body).toMatchObject({ image_urls: [image], bounding_boxes: [placement] });
    expect(fastEdit.body).not.toHaveProperty('quality');
    expect(estimateFlux31ImageCredits({}, 2)).toBe(6);
    expect(estimateFlux31ImageCredits({ imageQuality: 'low' }, 2)).toBe(3);
    expect(() => planImageGeneration({ model, prompt: 'scene', imageQuality: 'medium' })).toThrow('imageQuality');
  });

  it('fails closed for bad geometry, wrong routes and missing source indexes', () => {
    expect(() => planImageGeneration({ prompt: 'scene', flux31BoundingBoxes: [placement] })).toThrow('explicit FLUX');
    expect(() => planImageGeneration({ model, prompt: 'scene', background: 'transparent' })).toThrow('transparent output');
    expect(() => planImageGeneration({ model, prompt: 'scene', imageResolution: '3K' })).toThrow('imageResolution');
    expect(() => buildFlux31ImageRequest({ prompt: 'scene', flux31BoundingBoxes: [{ ...placement, box: { ...target, x_min: .95 } }] })).toThrow('positive area');
    expect(() => buildFlux31ImageRequest({ prompt: 'scene', flux31BoundingBoxes: [{ description: 'cup', source_image_index: 0, source_box: target }] })).toThrow('existing input image');
  });

  it.each([[undefined, .03], ['low', .015]] as const)('claims once and settles the exact fal billing receipt for %s', async (imageQuality, unitPrice) => {
    const endpoint = flux31Endpoint(0, imageQuality);
    const events: string[] = [];
    readImage.mockResolvedValue(await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#ff0000' } }).jpeg().toBuffer());
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ prices: [{ endpoint_id: endpoint, unit_price: unitPrice, unit: 'images', currency: 'USD' }] }))
      .mockImplementationOnce(async () => { events.push('POST'); return Response.json({ request_id: task }); })
      .mockResolvedValueOnce(Response.json({ status: 'COMPLETED', request_id: task }))
      .mockResolvedValueOnce(Response.json({ images: [{ url: 'https://v3.fal.media/test.jpg' }] }, { headers: { 'x-fal-billable-units': '1' } }));
    vi.stubGlobal('fetch', fetcher);
    const result = await flux31ImageBackend.generate({ prompt: 'scene', imageQuality, flux31Journal: {
      claim: async () => { events.push('claim'); },
      save: async receipt => { events.push(receipt.status); },
    } });
    expect(events).toEqual(['claim', 'POST', 'IN_QUEUE', 'COMPLETED']);
    expect(result).toMatchObject({ taskId: task, provider: 'fal', usage: { modelId: model, providerCostUsd: unitPrice } });
    expect(result.image).toMatch(/^data:image\/jpeg;base64,/);
    const posts = fetcher.mock.calls.filter(call => call[1]?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe(`https://queue.fal.run/${endpoint}`);
  });

  it('does not resubmit an ambiguous paid POST', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ prices: [{ endpoint_id: flux31Endpoint(0), unit_price: .03, unit: 'images', currency: 'USD' }] }))
      .mockRejectedValueOnce(new Error('socket reset'));
    vi.stubGlobal('fetch', fetcher);
    await expect(flux31ImageBackend.generate({ prompt: 'scene', flux31Journal: {
      claim: async () => undefined, save: async () => undefined,
    } })).rejects.toThrow('saved request');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
