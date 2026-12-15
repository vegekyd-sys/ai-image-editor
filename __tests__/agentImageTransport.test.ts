// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { prepareAgentImageTransport } from '@/lib/agent-image-transport';
import { buildNativeVisionUserContent, selectNativeVisionImages } from '@/lib/agent-image-analysis';
import * as reader from '@/lib/provider-image-preflight';

const url = 'https://cdn.makaron.app/storage/v1/object/public/images/test.png';
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Agent original image transport', () => {
  it('inlines byte-identical pixels and preserves Media Index; deduplicates within a turn only', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 0, 255]);
    const fetchMock = vi.fn(async () => new Response(bytes, { headers: { 'content-type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchMock);
    const input = [{ source: url, mediaIndex: 3 }, { source: url, mediaIndex: 7 }];
    const result = await prepareAgentImageTransport(input);
    expect(result).toEqual(input.map(item => ({ ...item, source: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`, transportPrepared: true })));
    expect(input[0].source).toBe(url);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await prepareAgentImageTransport(input);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps external, deceptive, inline and non-storage sources without server fetches', async () => {
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    const images = ['http://127.0.0.1/private', 'https://cdn.makaron.app.attacker.test/storage/v1/object/x', 'https://cdn.makaron.app/other.png', 'https://cdn.makaron.app@attacker.test/storage/v1/object/x', 'data:image/png;base64,AQID'].map(source => ({ source }));
    expect(await prepareAgentImageTransport(images)).toEqual(images);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends verified bytes for an imported extensionless reference with its original Media Index', async () => {
    const externalUrl = 'https://assets.example.test/v1/assets/still/media?variant=original';
    const image = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#11223380' } }).png().toBuffer();
    const download = vi.spyOn(reader, 'readProviderImage').mockResolvedValue(image);
    const snapshot = { image_url: externalUrl, metadata: { externalImageSourceUrl: externalUrl } };
    const selected = selectNativeVisionImages([{ type: 'video', image_url: url }, snapshot], {
      supportsImageInput: true, currentSnapshotIndex: 1, turnMediaCount: 2,
    });
    const prepared = await prepareAgentImageTransport(selected);
    expect(buildNativeVisionUserContent('Use this image.', prepared)).toEqual([
      { type: 'text', text: 'Use this image.' },
      { type: 'text', text: 'Image attached for <<<media_2>>>:' },
      { type: 'file', mediaType: 'image/png', data: { type: 'data', data: image.toString('base64') } },
    ]);
    expect(snapshot.image_url).toBe(externalUrl);
    expect(await prepareAgentImageTransport(prepared)).toEqual(prepared);
    expect(download).toHaveBeenCalledExactlyOnceWith(externalUrl, 8 * 1024 * 1024, { signal: expect.any(AbortSignal) });
  });

  it('keeps the original provider path for unavailable or non-image imports and for other Agent models', async () => {
    const source = 'https://assets.example.test/v1/assets/still/media';
    const selected = selectNativeVisionImages([{ image_url: source, metadata: { externalImageSourceUrl: source } }], {
      supportsImageInput: true, currentSnapshotIndex: 0,
    });
    const download = vi.spyOn(reader, 'readProviderImage')
      .mockRejectedValueOnce(new Error('HTTP 403'))
      .mockResolvedValueOnce(Buffer.from('<html>Unavailable</html>'));
    expect(await prepareAgentImageTransport(selected, undefined, false)).toEqual(selected);
    expect(download).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) {
      expect(await prepareAgentImageTransport(selected)).toEqual([{ ...selected[0], transportPrepared: true }]);
    }
    expect(download).toHaveBeenCalledTimes(2);
  });

  it.each([503, 404])('preserves provider URL fallback for HTTP %s', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })));
    expect(await prepareAgentImageTransport([{ source: url }])).toEqual([{ source: url, transportPrepared: true }]);
  });

  it('bounds the actual stream even when Content-Length is missing', async () => {
    const cancel = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); }, cancel,
    }), { headers: { 'content-type': 'image/png' } })));
    expect(await prepareAgentImageTransport([{ source: url }])).toEqual([{ source: url, transportPrepared: true }]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('never follows redirects and falls back on download rejection', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => { throw new Error('redirect or timeout'); });
    vi.stubGlobal('fetch', fetchMock);
    expect(await prepareAgentImageTransport([{ source: url }])).toEqual([{ source: url, transportPrepared: true }]);
    await prepareAgentImageTransport([{ source: url, transportPrepared: true }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
  });
});

describe('DeepSeek oversized owned stills', () => {
  const MiB = 1024 * 1024;
  const largePng = () => sharp({
    create: { width: 1800, height: 2400, channels: 3, background: '#0582dd' },
  }).png({ compressionLevel: 0 }).toBuffer();

  it.each([true, false])('sends a decodable full-frame copy with Content-Length=%s', async declared => {
    const png = await largePng();
    expect(png.length).toBeGreaterThan(8 * MiB);
    const fetchMock = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(png.subarray(0, 4));
        controller.enqueue(png.subarray(4, 7 * MiB));
        controller.enqueue(png.subarray(7 * MiB));
        controller.close();
      },
    }), { headers: {
      'content-type': 'image/png',
      ...(declared ? { 'content-length': String(png.length) } : {}),
    } }));
    vi.stubGlobal('fetch', fetchMock);
    const snapshot = { image_url: url };
    const selected = selectNativeVisionImages([snapshot], { supportsImageInput: true, currentSnapshotIndex: 0 });
    expect(await prepareAgentImageTransport(selected, undefined, false)).toEqual(selected);
    expect(fetchMock).not.toHaveBeenCalled();
    const prepared = await prepareAgentImageTransport([...selected, { source: url, mediaIndex: 3 }]);
    const content = buildNativeVisionUserContent('Test', await prepareAgentImageTransport(prepared));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(snapshot.image_url).toBe(url);
    expect(content[1]).toMatchObject({ text: 'Image attached for <<<media_1>>>:' });
    expect(content[3]).toMatchObject({ text: 'Image attached for <<<media_3>>>:' });
    expect(content[2]).toEqual(content[4]);
    const file = content[2];
    if (file.type !== 'file' || file.data instanceof URL) throw new Error('Expected inline image');
    expect(file.mediaType).toBe('image/jpeg');
    const bytes = Buffer.from(file.data.data, 'base64');
    expect(bytes.length).toBeLessThanOrEqual(2 * MiB);
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 1152, height: 1536 });
    expect([...data.subarray(0, 3)].every((v, i) => Math.abs(v - [5, 130, 221][i]) < 4)).toBe(true);
  });

  it('limits large reads to one per batch and preserves the small-image path', async () => {
    const png = await largePng();
    const cancel = vi.fn();
    const small = new Uint8Array([1, 2, 3]);
    const headers = { 'content-type': 'image/png', 'content-length': String(png.length) };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array(png), { headers }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers }))
      .mockResolvedValueOnce(new Response(small, { headers: { 'content-type': 'image/png' } })));
    const sources = [url, url + '?second', url + '?small'];
    const result = await prepareAgentImageTransport(sources.map(source => ({ source })));
    expect(result[0].source).toMatch(/^data:image\/jpeg;base64,/);
    expect(result[1].source).toBe(sources[1]);
    expect(result[2].source).toBe('data:image/png;base64,AQID');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('cancels oversize headers and streams, even if the declared size is smaller', async () => {
    const cancel = vi.fn();
    const chunk = new Uint8Array(1024 * 1024);
    chunk.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchMock = vi.fn(async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(chunk); }, cancel,
    }), { headers: { 'content-type': 'image/png', 'content-length': String(9 * MiB) } }));
    vi.stubGlobal('fetch', fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      headers: { 'content-type': 'image/png', 'content-length': String(32 * MiB + 1) },
    })));
    for (let i = 0; i < 2; i++) {
      expect((await prepareAgentImageTransport([{ source: url }]))[0].source).toBe(url);
    }
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it.each([[1, 2_000], [9, 18_000]])('bounds the download time for a %i MiB response', async (size, timeout) => {
    vi.useFakeTimers();
    try {
      const aborted = vi.fn();
      vi.stubGlobal('fetch', vi.fn(async (_url, { signal }) => new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => { aborted(); controller.error(signal.reason); });
        },
      }), { headers: { 'content-type': 'image/png', 'content-length': String(size * MiB) } })));
      const pending = prepareAgentImageTransport([{ source: url }]);
      await vi.advanceTimersByTimeAsync(timeout - 1);
      expect(aborted).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(aborted).toHaveBeenCalledTimes(1);
      expect((await pending)[0].source).toBe(url);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects over-limit dimensions before resizing', async () => {
    const png = await sharp({ create: { width: 5000, height: 4100, channels: 3, background: 'black' } }).png().toBuffer();
    const bytes = new Uint8Array(9 * MiB);
    bytes.set(png);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { headers: { 'content-type': 'image/png' } })));
    expect((await prepareAgentImageTransport([{ source: url }]))[0].source).toBe(url);
  });
});
