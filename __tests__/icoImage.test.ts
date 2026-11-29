// @vitest-environment node
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { convertIcoToPng, normalizeInlineIcon } from '@/lib/ico-image';
import { prepareExternalImage } from '@/lib/external-image';
import { prepareAgentImageTransport } from '@/lib/agent-image-transport';
import { buildNativeVisionUserContent, selectNativeVisionImages } from '@/lib/agent-image-analysis';
import * as reader from '@/lib/provider-image-preflight';

const icon = readFileSync('src/app/favicon.ico');
const url = 'https://www.makaron.app/favicon.ico';
const png = () => convertIcoToPng(icon);

describe('ICO reference images', () => {
  it('preserves every pixel of the 256px transparent frame in the real multi-size favicon', async () => {
    const output = await png();
    expect(await sharp(output).metadata()).toMatchObject({ format: 'png', width: 256, height: 256, hasAlpha: true });
    const largestOffset = icon.readUInt32LE(6 + 5 * 16 + 12);
    expect((await sharp(output).raw().toBuffer()).equals(await sharp(icon.subarray(largestOffset)).raw().toBuffer())).toBe(true);
  });

  it('decodes a bitmap-backed ICO and checks dimensions before decoding', async () => {
    const bmpIcon = Buffer.alloc(22 + 40 + 4 + 4);
    bmpIcon.writeUInt16LE(1, 2); bmpIcon.writeUInt16LE(1, 4);
    bmpIcon[6] = bmpIcon[7] = 1;
    bmpIcon.writeUInt32LE(48, 14); bmpIcon.writeUInt32LE(22, 18);
    bmpIcon.writeUInt32LE(40, 22); bmpIcon.writeInt32LE(1, 26); bmpIcon.writeInt32LE(2, 30);
    bmpIcon.writeUInt16LE(1, 34); bmpIcon.writeUInt16LE(32, 36);
    bmpIcon.set([2, 3, 4, 195], 62);
    expect([...(await sharp(await convertIcoToPng(bmpIcon)).raw().toBuffer())]).toEqual([4, 3, 2, 195]);
    bmpIcon.writeInt32LE(999_999, 26);
    await expect(convertIcoToPng(bmpIcon)).rejects.toThrow();
  });

  it('normalizes an ICO upload even if the uploader labels it JPEG', async () => {
    expect(await normalizeInlineIcon(`data:image/jpeg;base64,${icon.toString('base64')}`)).toBe(`data:image/png;base64,${(await png()).toString('base64')}`);
  });

  it('detects an extensionless import by bytes and saves verified complete 206 input as PNG', async () => {
    const upload = vi.fn(async () => ({ error: null }));
    const stored = 'https://cdn.makaron.app/stored.png';
    const supabase = { storage: { from: () => ({ upload, getPublicUrl: () => ({ data: { publicUrl: stored } }) }) } };
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(icon.subarray(0, 4096), { status: 206 }))
      .mockResolvedValueOnce(new Response(icon, { status: 206, headers: { 'content-range': `bytes 0-${icon.length - 1}/${icon.length}` } }));
    const options = { sourceUrl: 'https://example.test/icon', userId: 'u', projectId: 'p', supabase: supabase as never, fetchImpl };
    expect(await prepareExternalImage(options)).toBe(stored);
    expect(upload).toHaveBeenCalledWith(expect.stringMatching(/^u\/p\/imports\/[a-f0-9]+\.png$/), await png(), { contentType: 'image/png', upsert: true });
    fetchImpl.mockResolvedValueOnce(new Response(icon.subarray(0, 4096))).mockResolvedValueOnce(new Response(icon.subarray(0, 4096), { status: 206 }));
    await expect(prepareExternalImage(options)).rejects.toThrow('complete ICO');
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('presents a saved ICO snapshot to the model as PNG beside the original instruction', async () => {
    const fetchIcon = vi.spyOn(reader, 'readProviderImage').mockResolvedValue(icon);
    try {
      const snapshot = { id: 'legacy', image_url: url };
      const selected = selectNativeVisionImages([snapshot], { supportsImageInput: true, currentSnapshotIndex: 0 });
      const prepared = await prepareAgentImageTransport(selected);
      expect(buildNativeVisionUserContent('Describe the icon', prepared)).toEqual([
        { type: 'text', text: 'Describe the icon' }, { type: 'text', text: 'Image attached for <<<media_1>>>:' },
        { type: 'file', mediaType: 'image/png', data: { type: 'data', data: (await png()).toString('base64') } },
      ]);
      expect(snapshot.image_url).toBe(url);
      await prepareAgentImageTransport(prepared);
      expect(fetchIcon).toHaveBeenCalledTimes(1);
    } finally { fetchIcon.mockRestore(); }
  });
});
