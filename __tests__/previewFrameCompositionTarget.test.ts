// @vitest-environment node
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTools } from '@/lib/agent-tools';

const stubs = vi.hoisted(() => ({
  renderDesignFrame: vi.fn(),
  renderDesignFrames: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('@/lib/remotion-server', () => stubs);
vi.mock('@/lib/workspace', () => stubs);

const published = {
  code: 'function Design() { return <div>Published</div> }',
  width: 320, height: 180, animation: { fps: 24, durationInSeconds: 4 },
};
const video = 'https://example.org/video.mp4';

function timeline(poster: string | null = '', urls = [video, poster || '', '']) {
  const rows = [
    { type: 'video', image_url: 'poster.jpg', video_meta: { status: 'completed', videoUrl: video } },
    { type: null, image_url: poster, design_path: 'project/published.json' },
    { type: 'video', image_url: '', video_meta: { status: 'failed' } },
  ];
  const getPublicUrl = vi.fn(() => ({ data: { publicUrl: 'https://example.org/published.json' } }));
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockResolvedValue({ data: rows }),
  };
  const ctx = {
    userId: 'owner', projectId: 'project', snapshotImages: urls, currentSnapshotIndex: 1,
    __lastDesignPayload: { ...published, code: 'unrelated draft' },
    supabase: { from: () => query, storage: { from: () => ({ getPublicUrl }) } },
  };
  const tools = createTools(ctx as any, { spec: { provider: 'test', supportsImageInput: true } } as any);
  return { preview: tools.preview_frame.execute as any, edit: tools.generate_image.execute as any, getPublicUrl, query, ctx };
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(published)));
  const image = await sharp({ create: { width: 320, height: 180, channels: 3, background: 'blue' } }).jpeg().toBuffer();
  stubs.renderDesignFrame.mockResolvedValue(image);
  stubs.renderDesignFrames.mockResolvedValue([image, image]);
  stubs.writeFile.mockResolvedValue({ success: true, storageUrl: 'https://example.org/frame.jpg' });
});
afterEach(() => { vi.unstubAllGlobals(); });

it.each(['', null, 'poster.jpg'])('previews the indexed composition with poster %j', async poster => {
  const { preview, getPublicUrl, ctx } = timeline(poster);
  const result = await preview({ media_index: 2, timestamps: [0.5, 2.5] });
  expect(result).toMatchObject({ source: 'composition-contact-sheet', frames: [12, 60] });
  expect(getPublicUrl).toHaveBeenCalledWith('owner/workspace/project/published.json');
  expect(stubs.renderDesignFrames).toHaveBeenCalledWith(published, [12, 60], expect.anything());
  expect(ctx.snapshotImages).toEqual([video, poster || '', '']);
  expect(await sharp(Buffer.from(result.base64Data, 'base64')).metadata()).toMatchObject({ format: 'jpeg' });
});

it('finds a newly published posterless composition without enabling image edits', async () => {
  const { preview, edit, ctx } = timeline(null, [video]);
  expect(await preview({ media_index: 2, timestamp: 1 })).toMatchObject({ source: 'composition', frame: 24 });
  expect(stubs.renderDesignFrame).toHaveBeenCalledWith(published, 24, expect.anything());
  expect(ctx.snapshotImages).toEqual([video, '', '']);
  expect(await edit({ media_index: 2, editPrompt: 'edit' })).toEqual({ success: false, message: 'No image at this index' });
});

it('honors an explicit design_path over the timeline and cached draft', async () => {
  const { preview, query } = timeline();
  const explicit = { ...published, code: 'explicit draft' };
  stubs.readFile.mockResolvedValue({ content: JSON.stringify(explicit) });
  expect(await preview({ media_index: 2, design_path: 'explicit.json', frame: 1 })).toMatchObject({ source: 'composition' });
  expect(query.select).not.toHaveBeenCalled();
  expect(stubs.renderDesignFrame).toHaveBeenCalledWith(explicit, 1, expect.anything());
});

it.each([0, 1.5, 3, 4])('rejects invalid or empty target %s without rendering another composition', async index => {
  const { preview, getPublicUrl } = timeline();
  expect((await preview({ media_index: index, frame: 0 })).error).toBeTruthy();
  expect(getPublicUrl).not.toHaveBeenCalled();
  expect(stubs.renderDesignFrame).not.toHaveBeenCalled();
});
