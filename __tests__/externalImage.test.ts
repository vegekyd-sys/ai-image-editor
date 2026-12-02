import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { convertHeicToJpeg, isHeicImage, prepareExternalImage } from '@/lib/external-image';
import { publishExternalVideoRanges } from '@/lib/external-video-range';
import { readProviderImage } from '@/lib/provider-image-preflight';

vi.mock('@/lib/provider-image-preflight', () => ({ readProviderImage: vi.fn() }));
const download = vi.mocked(readProviderImage);
beforeEach(() => { download.mockReset().mockResolvedValue(heic); });

const heic = readFileSync('__tests__/fixtures/external-image.heic');
const sourceUrl = 'https://scenes-ai.com/v1/assets/photo/media';
const jpegUrl = 'https://cdn.makaron.app/converted.jpg';
function storage(fail = false) {
  const upload = vi.fn(async (_path: string, _buffer: Buffer, _options: unknown) => ({ error: fail ? { message: 'write failed' } : null }));
  return { upload, storage: { from: () => ({ upload, getPublicUrl: () => ({ data: { publicUrl: jpegUrl } }) }) } };
}
describe('external HEIC import', () => {
  it('decodes real HEIC bytes with the production JS decoder into a JPEG', async () => {
    expect(isHeicImage(heic)).toBe(true);
    const jpeg = await convertHeicToJpeg(heic);
    expect(await sharp(jpeg).metadata()).toMatchObject({ format: 'jpeg', width: 32, height: 24 });
    expect(isHeicImage(jpeg)).toBe(false);
  });
  it('does not mistake AVIF with a mif1 compatible brand for HEIC', () => {
    const bytes = Buffer.alloc(24);
    bytes.writeUInt32BE(24); bytes.write('ftypavif', 4); bytes.write('mif1avif', 16);
    expect(isHeicImage(bytes)).toBe(false);
  });
  it('normalizes extensionless HEIC even with a generic MIME and returns only the stored JPEG', async () => {
    const client = storage();
    expect(await prepareExternalImage({ sourceUrl, userId: 'u', projectId: 'p', supabase: client as never })).toBe(jpegUrl);
    expect(download).toHaveBeenCalledTimes(1);
    expect(client.upload.mock.calls[0]?.[0]).toMatch(/^u\/p\/imports\/[a-f0-9]+\.jpg$/);
  });
  it('stores PNGs with transparency intact', async () => {
    const client = storage();
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#00000000' } }).png().toBuffer();
    download.mockResolvedValue(png);
    await prepareExternalImage({ sourceUrl, userId: 'u', projectId: 'p', supabase: client as never });
    expect(await sharp(client.upload.mock.calls[0][1]).metadata()).toMatchObject({ format: 'png', hasAlpha: true });
    expect(client.upload.mock.calls[0][2]).toMatchObject({ contentType: 'image/png' });
  });

  it('fits a full-size opaque photo to 2048px without cropping', async () => {
    const client = storage();
    download.mockResolvedValue(await sharp({ create: { width: 3072, height: 4096, channels: 3, background: '#008800' } }).jpeg().toBuffer());
    await prepareExternalImage({ sourceUrl, userId: 'u', projectId: 'p', supabase: client as never });
    expect(await sharp(client.upload.mock.calls[0][1]).metadata()).toMatchObject({ format: 'jpeg', width: 1536, height: 2048 });
  });

  it('fails the import if download, decode or storage fails', async () => {
    await expect(prepareExternalImage({ sourceUrl, userId: 'u', projectId: 'p', supabase: storage(true) as never })).rejects.toThrow('Unable to store');
    download.mockResolvedValue(Buffer.from('<!doctype html>'));
    await expect(prepareExternalImage({ sourceUrl, userId: 'u', projectId: 'p', supabase: storage() as never })).rejects.toThrow('Unable to decode');
    download.mockRejectedValue(new Error('upstream failure'));
    await expect(prepareExternalImage({ sourceUrl, userId: 'u', projectId: 'p', supabase: storage() as never })).rejects.toThrow('Unable to download');
  });

  it('persists and returns the compatible URL, then deduplicates the original Scene URL', async () => {
    const rows: Array<Record<string, unknown>> = [];
    const client = { ...storage(), rpc: async () => ({ data: 0 }), from: () => {
      let fields = '';
      const query = {
        select: (s: string) => { fields = s; return query; }, eq: () => query,
        order: async () => ({ data: fields === 'id' ? rows.map(r => ({ id: r.id })) : rows, error: null }),
        insert: async (row: Record<string, unknown>) => { rows.push(row); return { error: null }; },
      }; return query;
    } };
    const options = { supabase: client as never, projectId: 'p', userId: 'u', ranges: [{ type: 'image' as const, source_url: sourceUrl, description: 'photo' }] };
    const [first] = await publishExternalVideoRanges(options);
    const [again] = await publishExternalVideoRanges(options);
    expect(first).toMatchObject({ url: jpegUrl, created: true });
    expect(again).toMatchObject({ url: jpegUrl, created: false, snapshotId: first.snapshotId });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ image_url: jpegUrl, metadata: { externalImageSourceUrl: sourceUrl } });
    expect(download).toHaveBeenCalledTimes(1);
  });
  it('replaces a legacy link in place on resubmission and skips the download on retry', async () => {
    const rows = [{ id: 'source-image', image_url: sourceUrl, description: 'photo', sort_order: 5, metadata: { externalImageSourceUrl: sourceUrl, retained: true } }];
    const client = { ...storage(), from: () => {
      let fields = '';
      const query = {
        select: (s: string) => { fields = s; return query; },
        eq: () => query,
        order: async () => ({ data: fields === 'id' ? [...Array.from({ length: 5 }, (_, i) => ({ id: String(i) })), { id: rows[0].id }] : rows }),
        update: (patch: Partial<typeof rows[number]>) => ({
          eq: async (_column: string, id: string) => {
            expect(id).toBe('source-image');
            Object.assign(rows[0], patch);
            return { error: null };
          },
        }),
      };
      return query;
    } };
    const options = { supabase: client as never, projectId: 'p', userId: 'u', ranges: [{ type: 'image' as const, source_url: sourceUrl, description: 'photo' }] };
    for (let attempt = 0; attempt < 2; attempt++) {
      const [result] = await publishExternalVideoRanges(options);
      expect(result).toMatchObject({ snapshotId: 'source-image', mediaIndex: 6, url: jpegUrl, created: false });
    }
    expect(rows[0]).toMatchObject({ sort_order: 5, metadata: { externalImageSourceUrl: sourceUrl, retained: true } });
    expect(download).toHaveBeenCalledTimes(1);
  });

});
