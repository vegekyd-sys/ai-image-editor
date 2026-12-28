// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planImageGeneration } from '@/lib/image-model-capabilities';
import { withNanoPreviewRates } from '@/lib/billing/nano-banana-rates';
import { ContentBlockedError, TipsProviderError, generateNanoTips } from '@/lib/tips-nano-text';
import { TIPS_MODEL, TIPS_IMAGE_ID, CLASSIC_NANO_MODEL } from '@/lib/nano-banana-routing';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('Nano Banana migration boundary', () => {
  it('reuses the public classic ID, and keeps the current Auto, 2.1 and Lite paths', () => {
    const select = (model?: string) => planImageGeneration({ model, prompt: 'Rain' }).model;
    for (const prefix of ['', 'google/']) {
      for (const version of ['', '-preview']) {
        expect(select(prefix + 'gemini-3.1-flash-image' + version)).toBe('gemini');
        expect(() => select(prefix + 'gemini-3-pro-image' + version)).toThrow(/Pro/);
      }
    }
    expect(() => select('Nano Banana Pro')).toThrow(/Pro/);
    expect(select()).toBe('gpt-image-2.6-flare');
    expect(select('Nano Banana 2')).toBe('gemini');
    expect(select('Nano Banana 2.1')).toBe('gemini-2.1');
    expect(select('Nano Banana 2 Lite')).toBe('gemini-lite');
    expect(select('Nano Banana')).toBe(TIPS_IMAGE_ID);
    expect(select(TIPS_MODEL)).toBe(TIPS_IMAGE_ID);
    expect(CLASSIC_NANO_MODEL).toBe('gemini-3.1-flash-image');
  });

  it('seeds the six exact Preview rates only if missing, respecting operator changes and disabled rows', () => {
    const rows = withNanoPreviewRates([]);
    expect(rows).toHaveLength(6);
    for (const prefix of ['', 'google/']) {
      const rate = (id: string) => rows.find(row => row.model_id === prefix + id);
      expect(rate(CLASSIC_NANO_MODEL)).toMatchObject({ input_per_1m: 0.5, output_per_1m: 60 });
      expect(rate(CLASSIC_NANO_MODEL + ':text')).toMatchObject({ output_per_1m: 3 });
      expect(rate(TIPS_MODEL + ':text')).toMatchObject({ input_per_1m: 1.5, output_per_1m: 7.5 });
    }
    const existing = [{ ...rows[0], markup: 1.4 }, { ...rows[1], is_active: false }];
    expect(withNanoPreviewRates(existing)).toHaveLength(5);
    expect(withNanoPreviewRates(existing)[0].markup).toBe(1.4);
    expect(existing).toHaveLength(2);
  });
});

function input() {
  return {
    image: 'data:image/png;base64,YQ==', category: 'creative' as const, count: 2, system: 'Give two suggestions',
    prompt: 'Edit this image', repair: () => 'Return one instruction', level: 'medium' as const,
    usage: { model: '', inputTokens: 0, outputTokens: 0 },
  };
}
const entry = { label: '雨后', desc: '街边有水洼', editPrompt: 'Add a puddle.' };
const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent';
function google(text: string, finishReason = 'STOP') {
  return Response.json({
    candidates: [{ finishReason, content: { parts: [{ thought: true, text: '[]' }, { text }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 45, thoughtsTokenCount: 25 },
  });
}

describe('Nano Banana 3 text route', () => {
  it('uses TEXT-only on Google, validates output, and meters the same-model repair including thoughts', async () => {
    vi.stubEnv('TIPS_PROVIDER', 'google');
    vi.stubEnv('TIPS_MODEL', 'google/gemini-3-pro-image-preview');
    vi.stubEnv('TIPS_PREVIEW_IMAGE_MODEL', 'google/gemini-nano-banana-2.1');
    const dirty = { ...entry, category: 'wild', previewUrl: 'https://bad.example', previewStatus: 'done', aspectRatio: 'not-a-ratio' };
    const req = input();
    const data = [dirty, dirty, { label: '光', desc: '阳光照亮街边', aspectRatio: '1:1' }, { ...entry, label: '三' }];
    const fetch = vi.fn().mockResolvedValueOnce(google(JSON.stringify(data))).mockResolvedValueOnce(google('Add sunshine.'));
    vi.stubGlobal('fetch', fetch);
    const tips = await generateNanoTips(req);
    expect(tips).toEqual([{ ...entry, category: 'creative', emoji: '' },
      { category: 'creative', label: '光', desc: '阳光照亮街边', emoji: '', aspectRatio: '1:1', editPrompt: 'Add sunshine.' }]);
    expect(req.usage).toEqual({ model: 'gemini-nano-banana-3:text', inputTokens: 200, outputTokens: 140 });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [i, [url, init]] of fetch.mock.calls.entries()) {
      expect(url).toBe(endpoint);
      const body = JSON.parse(init.body);
      expect(body.generationConfig).toEqual({ responseModalities: ['TEXT'], thinkingConfig: { thinkingLevel: i ? 'MINIMAL' : 'MEDIUM' } });
      expect(body.contents[0].parts[0].inlineData.mimeType).toBe('image/png');
      expect(body.systemInstruction.parts[0].text).toContain('text-only');
      if (i === 0) expect(body.contents[0].parts[1].text).toContain('Do not execute the edits');
    }
  });

  it.each(['google', 'openrouter'])('never bills image output as Tips text on %s', async provider => {
    vi.stubEnv('TIPS_PROVIDER', provider);
    const text = JSON.stringify([entry]);
    const image = { inlineData: { mimeType: 'image/png', data: 'YQ==' } };
    const response = provider === 'google'
      ? Response.json({
          candidates: [{ content: { parts: [{ text }, image] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 2240, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 2240 }] },
        })
      : new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: text, images: [image] } }], usage: { prompt_tokens: 100, completion_tokens: 2240 } }) + '\n\n');
    const fetch = vi.fn().mockResolvedValueOnce(response);
    vi.stubGlobal('fetch', fetch);
    const req = input();
    await expect(generateNanoTips(req)).rejects.toThrow(/Image output/);
    expect(req.usage).toEqual({ model: '', inputTokens: 0, outputTokens: 0 });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([404, 429])('keeps the model after an initial HTTP %s transport rejection', async status => {
    vi.stubEnv('TIPS_PROVIDER', 'openrouter');
    vi.stubEnv('GOOGLE_API_KEY', 'test');
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status })).mockResolvedValueOnce(google(JSON.stringify([entry])));
    vi.stubGlobal('fetch', fetch);
    const req = input();
    expect(await generateNanoTips(req)).toHaveLength(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body).model).toBe('google/gemini-nano-banana-3');
    expect(fetch.mock.calls[1][0]).toBe(endpoint);
    expect(req.usage.model).toBe('gemini-nano-banana-3:text');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['blocked', 'missing-receipt', 'timeout', 'bad-json', 'router-safety', 'router-server'])('stops after %s', async problem => {
    vi.stubEnv('TIPS_PROVIDER', problem.startsWith('router') ? 'openrouter' : 'google');
    vi.stubEnv('GOOGLE_API_KEY', 'test');
    const fetch = vi.fn();
    if (problem === 'blocked') fetch.mockResolvedValue(google('[]', 'SAFETY'));
    if (problem === 'missing-receipt') fetch.mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify([entry]) }] } }] }));
    if (problem === 'timeout') fetch.mockRejectedValue(new Error('timeout'));
    if (problem === 'bad-json') fetch.mockResolvedValue(google('invalid'));
    if (problem === 'router-safety') fetch.mockResolvedValue(new Response(null, { status: 403 }));
    if (problem === 'router-server') fetch.mockResolvedValue(new Response(null, { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    await expect(generateNanoTips(input())).rejects.toBeInstanceOf(
      ['blocked', 'router-safety'].includes(problem) ? ContentBlockedError : TipsProviderError,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });
});
