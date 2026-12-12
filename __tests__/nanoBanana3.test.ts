// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { planImageGeneration } from '@/lib/image-model-capabilities';
import { buildNanoBanana3Request, nanoBanana3Backend, nanoBanana3Usage } from '@/lib/models/nano-banana-3';
import { validateGeneratedSvg } from '@/lib/models/gpt-image-output';

const prompt = 'Edit the lettering.';
const pngUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;

describe('Nano Banana 3 native contracts', () => {
  it('preserves ordinary Auto and chooses exact compatible 8K/custom canvas requests', () => {
    expect(planImageGeneration({ prompt }).model).toBe('gpt-image-2.6-flare');
    expect(planImageGeneration({ prompt, imageResolution: '8K', background: 'transparent' }).model).toBe('gemini-3');
    expect(planImageGeneration({ prompt, imageResolution: '1024x768' }).model).toBe('gemini-3');
    expect(planImageGeneration({ prompt, model: 'gemini-nano-banana-3', outputFormat: 'svg', image: 'base' }).model).toBe('gemini-3');
    expect(() => planImageGeneration({ prompt, model: 'gemini-3', outputFormat: 'jpeg', background: 'transparent' })).toThrow();
    expect(() => planImageGeneration({ prompt, model: 'gemini-3', imageResolution: '1024x768', aspectRatio: '16:9' })).toThrow();
  });

  it.each(['depth', 'normal'] as const)('builds a single source %s PNG with shared defaults', async nanoBananaTask => {
    const image = pngUrl(await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gray' } }).png().toBuffer());
    const input = { image, prompt: 'Follow real folds.', nanoBananaTask };
    const plan = planImageGeneration(input);
    expect(plan.request).toMatchObject({ model: 'gemini-3', outputFormat: 'png', imageResolution: '2K', imageReasoningEffort: 'high' });
    const body = await buildNanoBanana3Request(plan.request);
    expect(body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '2K' });
    expect(body.generation_config).toEqual({ thinking_level: 'high' });
    expect(body.input.map(part => part.type)).toEqual(['image', 'text']);
    expect(body.input[1]).toMatchObject({ text: expect.stringContaining('Follow real folds.') });
    expect(body.input[1]).toMatchObject({ text: expect.stringContaining(nanoBananaTask === 'normal' ? '1-nx' : '1.83 yellow') });
    const small = await buildNanoBanana3Request({ ...input, imageResolution: '1K', imageReasoningEffort: 'medium' });
    expect(small.response_format.image_size).toBe('1K');
    expect(small.generation_config.thinking_level).toBe('medium');
    for (const overrides of [{ image: undefined }, { references: [{ role: 'ref', url: image }] },
      { maskImage: image }, { imageResolution: '8K' }, { outputFormat: 'jpeg' as const }, { outputFormat: 'svg' as const },
      { aspectRatio: '1:1' }, { background: 'transparent' as const }, { model: 'gemini-2.1' }]) {
      expect(() => planImageGeneration({ ...input, ...overrides })).toThrow();
    }
  });

  it('uses the correct native configuration for custom dimensions and input-only upscale', async () => {
    const custom = await buildNanoBanana3Request({ prompt, imageResolution: '1024X768' });
    expect(custom.generation_config.image_config?.image_size).toBe('1024x768');
    expect(custom.response_format).not.toHaveProperty('image_size');
    const image = pngUrl(await sharp({ create: { width: 8, height: 8, channels: 3, background: 'black' } }).png().toBuffer());
    const upscale = await buildNanoBanana3Request({ image, prompt, nanoBananaTask: 'upscale' });
    expect(upscale.generation_config.image_config?.task).toBe('upscale');
    expect(upscale.input.map(part => part.type)).toEqual(['image']);
    expect(upscale.response_format.image_size).toBe('2K');
  });

  it('reports the server-region rejection and submits the SVG request only once', async () => {
    const provider = vi.fn().mockResolvedValue(Response.json({
      error: { code: 'invalid_request', message: 'User location is not supported for the API use.' },
    }, { status: 400 }));
    vi.stubEnv('GOOGLE_API_KEY', 'test-key');
    vi.stubGlobal('fetch', provider);
    try {
      await expect(nanoBanana3Backend.generate({ prompt, outputFormat: 'svg' }))
        .rejects.toThrow('does not support the server’s network location');
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    { response: 'not-json', error: 'Google responded, but its response could not be read' },
    { response: JSON.stringify({
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: 'AAAB' }] }],
    }), error: 'Google returned a flattened PNG preview only. No editable SVG canvas was created.' },
    { response: JSON.stringify({
      status: 'completed',
      steps: [{ type: 'model_output', content: [{
        type: 'image', mime_type: 'image/svg+xml',
        data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>').toString('base64'),
      }] }],
    }), error: 'Google returned an SVG that could not pass Makaron’s SVG validation' },
  ])('reports $error after a single submission', async ({ response, error }) => {
    const provider = vi.fn().mockResolvedValue(new Response(response));
    const journal = { claim: vi.fn(), save: vi.fn() };
    vi.stubEnv('GOOGLE_API_KEY', 'test-key');
    vi.stubGlobal('fetch', provider);
    try {
      await expect(nanoBanana3Backend.generate({ prompt, outputFormat: 'svg', nanoBanana3Journal: journal }))
        .rejects.toThrow(error);
      expect(provider).toHaveBeenCalledTimes(1);
      expect(JSON.parse(provider.mock.calls[0][1].body).generation_config.image_config.task).toBe('svg_layering');
      expect(journal.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'submitting' }));
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('accepts an aligned background and one transparent subject', async () => {
    const background = await sharp({ create: { width: 32, height: 32, channels: 3, background: 'white' } }).png().toBuffer();
    const subject = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#ff800080' } }).png().toBuffer();
    vi.stubEnv('GOOGLE_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      status: 'completed',
      steps: [{ type: 'model_output', content: [background, subject].map(png => ({
        type: 'image', mime_type: 'image/png', data: png.toString('base64'),
      })) }],
      usage: {
        total_input_tokens: 200,
        total_output_tokens: 2240,
        output_tokens_by_modality: [{ modality: 'image', tokens: 2240 }],
      },
    })));
    try {
      const result = await nanoBanana3Backend.generate({ image: pngUrl(background), prompt, nanoBananaTask: 'layers' });
      expect(result.images).toEqual([pngUrl(background), pngUrl(subject)]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('pairs a real binary mask with the base and rejects colored masks before submission', async () => {
    const create = (background: string) => sharp({ create: { width: 8, height: 8, channels: 3, background } }).png();
    const image = pngUrl(await create('white').toBuffer());
    const white = await sharp({ create: { width: 4, height: 8, channels: 3, background: 'white' } }).png().toBuffer();
    const maskImage = pngUrl(await create('black').composite([{ input: white, left: 0, top: 0 }]).toBuffer());
    const req = await buildNanoBanana3Request({ image, maskImage, prompt });
    expect(req.input.slice(0, 2)).toMatchObject([
      { annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] },
      { annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
    ]);
    await expect(buildNanoBanana3Request({ image, maskImage: pngUrl(await create('red').toBuffer()), prompt })).rejects.toThrow('black or white');
  });

  it('meters text and image separately and refuses unknown image usage', () => {
    const usage = { total_input_tokens: 1000, total_output_tokens: 1300, total_thought_tokens: 400,
      output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }, { modality: 'text', tokens: 180 }] };
    expect(nanoBanana3Usage(usage)).toMatchObject({ inputTokens: 1000, outputTokens: 1700, providerCostUsd: 0.03945 });
    expect(() => nanoBanana3Usage({ ...usage, output_tokens_by_modality: [] })).toThrow('metered image usage');
  });

  it('accepts pure-vector SVG with fully metered text and zero image tokens', () => {
    const usage = { total_input_tokens: 100, total_output_tokens: 2000, total_thought_tokens: 500,
      output_tokens_by_modality: [{ modality: 'text', tokens: 2000 }] };
    expect(nanoBanana3Usage(usage, undefined, 'layered').providerCostUsd).toBeCloseTo(0.0189);
    expect(() => nanoBanana3Usage(usage)).toThrow('metered image usage');
    const { output_tokens_by_modality: _modalities, ...vector } = usage;
    expect(nanoBanana3Usage(vector, undefined, 'vector').providerCostUsd).toBeCloseTo(0.0189);
    expect(() => nanoBanana3Usage(vector, undefined, 'layered')).toThrow('metered image usage');
    expect(() => nanoBanana3Usage({ ...usage, output_tokens_by_modality: [] }, undefined, 'layered')).toThrow('metered image usage');
  });

  it('retains layered SVG text and raster content with local-only styling', () => {
    const raster = '<image href="data:image/png;base64,AAAB"/>';
    const shell = (value: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${value}</svg>`);
    const safe = validateGeneratedSvg(shell('<style>@import url("https://fonts.googleapis.com/css2?family=Jost");.title {font-family:Jost,sans-serif}</style><g><text class="title">Coffee</text>'+raster+'</g>'), { embeddedRaster: true });
    expect(safe).toContain('<text');
    expect(validateGeneratedSvg(shell('<filter id="edge"><feMorphology operator="erode" radius="1"/></filter>'), { embeddedRaster: true })).toContain('feMorphology');
    expect(safe).toContain(raster);
    expect(safe).not.toContain('@import');
    expect(() => validateGeneratedSvg(shell(raster))).toThrow();
    expect(() => validateGeneratedSvg(shell('<image href="https://example.com/image.png"/>'), { embeddedRaster: true })).toThrow();
    const clothFilter = '<filter><feImage href="data:image/png;base64,AAAB" result="cloth"/><feDisplacementMap in2="cloth" scale="34"/></filter>';
    expect(validateGeneratedSvg(shell(clothFilter), { embeddedRaster: true })).toContain('feDisplacementMap');
    expect(() => validateGeneratedSvg(shell(clothFilter.replace('data:image/png;base64,AAAB', 'https://example.com/cloth.png')), { embeddedRaster: true })).toThrow();
    expect(() => validateGeneratedSvg(shell('<style>.title{fill:url(https://example.com/a)}</style>'), { embeddedRaster: true })).toThrow();
    expect(() => validateGeneratedSvg(shell(`<rect style='fill:image-set("https://example.com/a" 1x)'/>`), { embeddedRaster: true })).toThrow();
  });
});
