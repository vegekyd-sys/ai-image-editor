// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { buildNanoBanana21Request, nanoBanana21Backend, NanoBanana21RequestError, NanoBanana21SubmissionError } from '@/lib/models/nano-banana-21';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Nano Banana 2.1 OpenRouter contract', () => {
  it('keeps all labeled references, panorama ratio and requested resolution; omits unsupported sampling', async () => {
    const body = await buildNanoBanana21Request({ image: 'https://example.com/base.png', references: [{ url: 'https://example.com/mask.png', role: 'red drawing marks the area to change' }], prompt: 'Change only the marked background.', aspectRatio: '8:1', imageResolution: '4K', thinkingEffort: 'high' });
    expect(body).toMatchObject({ resolution: '4K', aspect_ratio: '8:1' });
    expect(body.input_references).toHaveLength(2);
    expect(body.prompt).toContain('red drawing marks the area to change');
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('seed');
    expect(body).not.toHaveProperty('reasoning');
  });

  it('labels bare and mislabeled references by their actual bytes', async () => {
    const source = sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } });
    const png = (await source.clone().png().toBuffer()).toString('base64');
    const webp = (await source.webp().toBuffer()).toString('base64');
    const body = await buildNanoBanana21Request({ image: png, references: [{ url: `data:image/jpeg;base64,${webp}`, role: 'reference' }], prompt: 'Edit' });
    expect(body.input_references).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } },
      { type: 'image_url', image_url: { url: `data:image/webp;base64,${webp}` } },
    ]);
  });

  it('rejects unrecognizable inline bytes before a paid POST', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const request = nanoBanana21Backend.generate({ image: 'data:image/png;base64,aW52YWxpZA==', prompt: 'Edit' });
    await expect(request).rejects.toThrow(NanoBanana21RequestError);
    await expect(request).rejects.not.toThrow(NanoBanana21SubmissionError);
    await expect(request).rejects.toThrow('Unsupported input image format');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves an HEIF declaration for HEVC bytes and rejects AVIF bytes', async () => {
    const heic = readFileSync('__tests__/fixtures/external-image.heic').toString('base64');
    const body = await buildNanoBanana21Request({ image: `data:image/heif;base64,${heic}`, prompt: 'Edit' });
    expect(body.input_references?.[0].image_url.url).toBe(`data:image/heif;base64,${heic}`);

    const avif = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).avif().toBuffer();
    await expect(buildNanoBanana21Request({ image: `data:image/heic;base64,${avif.toString('base64')}`, prompt: 'Edit' })).rejects.toThrow('Unsupported input image format');
  });

  it('validates reference count and resolution before a paid POST', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(nanoBanana21Backend.generate({ image: 'base', references: Array.from({ length: 14 }, () => ({ url: 'ref', role: 'reference' })), prompt: 'Combine' })).rejects.toThrow('at most 14');
    await expect(nanoBanana21Backend.generate({ prompt: 'Scene', aspectRatio: '7:3' })).rejects.toThrow('aspectRatio=7:3');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('decodes output, preserves PNG and uses actual cost including input and thinking', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#765432' } }).png().toBuffer();
    const image = `data:image/png;base64,${png.toString('base64')}`;
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'request-1', data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }], usage: { prompt_tokens: 100, completion_tokens: 1300, cost: 0.0347 } }));
    vi.stubGlobal('fetch', fetch);
    const result = await nanoBanana21Backend.generate({ prompt: 'Scene' });
    expect(result).toEqual({ image, provider: 'openrouter', usage: { modelId: 'google/gemini-nano-banana-2.1', inputTokens: 100, outputTokens: 1300, providerCostUsd: 0.0347, provider: 'openrouter' } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body).resolution).toBe('1K');
  });

  it.each(['timeout', 'http', 'empty', 'corrupt', 'no-cost'])('does not repeat a paid POST after %s', async mode => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    if (mode === 'timeout') fetch.mockRejectedValue(new Error('timeout'));
    else if (mode === 'http') fetch.mockResolvedValue(Response.json({ error: {} }, { status: 503 }));
    else fetch.mockResolvedValue(Response.json({ data: mode === 'empty' ? [] : [{ b64_json: 'aW52YWxpZA==', media_type: 'image/png' }], usage: { prompt_tokens: 1, completion_tokens: 1, ...(mode === 'no-cost' ? {} : { cost: 0.04 }) } }));
    const request = nanoBanana21Backend.generate({ prompt: 'Scene' });
    await expect(request).rejects.toThrow(NanoBanana21SubmissionError);
    await expect(request).rejects.toThrow('No automatic retry');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    { status: 402, body: 'unreadable private body', source: 'unknown' },
    { status: 402, body: JSON.stringify({ error: { metadata: { limit_source: 'private injected value' } } }), source: 'unknown' },
    { status: 402, body: JSON.stringify({ error: { metadata: { limit_source: 'openrouter_key_limit' } } }), source: 'openrouter_key_limit' },
    { status: 200, body: JSON.stringify({ error: { code: 402, metadata: { limit_source: 'openrouter_credits', reason: 'weight_exceeds_budget' } } }), source: 'openrouter_credits' },
  ])('keeps only documented billing fields on status $status ($source)', async ({ status, body, source }) => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetch = vi.fn().mockResolvedValue(new Response(body, { status }));
      vi.stubGlobal('fetch', fetch);
      await expect(nanoBanana21Backend.generate({ prompt: 'private instruction' })).rejects.toMatchObject({
        contentBlocked: false, payment: { limitSource: source }, message: expect.stringContaining(source),
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });

  it('identifies invalid JSON without logging response bodies or repeating the paid POST', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi.fn().mockResolvedValue(new Response('private image response', { status: 200, headers: { 'content-type': 'text/plain', 'x-request-id': 'diag-1' } }));
    vi.stubGlobal('fetch', fetch);
    await expect(nanoBanana21Backend.generate({ prompt: 'private prompt', imageResolution: '4K' })).rejects.toThrow('response JSON');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('[gemini-2.1] failed', expect.objectContaining({ stage: 'response JSON', status: 200, requestId: 'diag-1', resolution: '4K', errorType: 'SyntaxError' }));
    expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    log.mockRestore();
  });
});
