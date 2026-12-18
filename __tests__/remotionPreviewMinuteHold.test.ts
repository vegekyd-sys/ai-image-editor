// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignPayload } from '@/types';
import { minuteBoundaryIdleMs } from '@/lib/remotion-preview-session';

const state = vi.hoisted(() => ({create: vi.fn(), anchored: [] as Promise<void>[]}));
vi.mock('@vercel/sandbox', () => ({Sandbox: {create: state.create}}));
vi.mock('@remotion/vercel', () => ({renderMediaOnVercel: vi.fn()}));
vi.mock('@/lib/remotion-font-resolver', () => ({resolveRemotionFontManifestUrlForDesign: async () => ''}));
vi.mock('next/server', () => ({after: (work: Promise<void>) => { state.anchored.push(work); }}));
import { previewIdleDelay, renderDesignFrame } from '@/lib/remotion-server';

const design = {code:'function Design(){return null;}',width:1080,height:1920,props:{},animation:{fps:30,durationInSeconds:10}} as DesignPayload;
function sandbox(id: string) {
  return {
    sandboxId: id,
    stop: vi.fn(async () => undefined),
    snapshot: vi.fn(async () => ({snapshotId:'snap_test',sizeBytes:1})),
    writeFiles: vi.fn(async (_files?: unknown) => undefined),
    readFileToBuffer: vi.fn(async (_input?: unknown) => Buffer.from('jpeg')),
    runCommand: vi.fn(async (_input?: unknown) => ({kill:vi.fn(),wait:async()=>({exitCode:0})})),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.anchored.length = 0;
  vi.stubEnv('REMOTION_SNAPSHOT_ID','test-snapshot');
  vi.stubEnv('REMOTION_RENDERER','sandbox');
  vi.stubEnv('REMOTION_PREVIEW_SHARED_CACHE','true');
  vi.stubEnv('REMOTION_PREVIEW_IDLE_MS','25000');
  vi.stubEnv('REMOTION_PREVIEW_IDLE_POLICY','');
  vi.stubEnv('REMOTION_PREVIEW_DISK_CACHE','');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('minute-boundary idle window', () => {
  it('holds until six seconds before the minute that is already billed', () => {
    expect(minuteBoundaryIdleMs(10_000)).toBe(44_000);
    expect(minuteBoundaryIdleMs(40_000)).toBe(14_000);
    expect(minuteBoundaryIdleMs(70_000)).toBe(44_000);
  });
  it('stops at once when too little of the minute is left', () => {
    expect(minuteBoundaryIdleMs(52_000)).toBe(0);
    expect(minuteBoundaryIdleMs(56_000)).toBe(0);
  });
  it('treats an age within the stop latency of a boundary as past it', () => {
    expect(minuteBoundaryIdleMs(59_500)).toBe(54_500);
  });
  it('reserves time for a snapshot that must finish inside the minute', () => {
    expect(minuteBoundaryIdleMs(10_000, 6_000)).toBe(38_000);
    expect(minuteBoundaryIdleMs(46_000, 6_000)).toBe(0);
  });
});

describe('preview idle policy', () => {
  const media = 'media:' + 'a'.repeat(64);
  it('keeps a text preview VM to the boundary instead of a fixed 25 seconds', () => {
    expect(previewIdleDelay('text:x', {createdAt:0}, 10_000)).toBe(44_000);
    expect(previewIdleDelay('text:x', {createdAt:0}, 40_000)).toBe(14_000);
  });
  it('holds the first media VM, leaving room to write its disk checkpoint', () => {
    expect(previewIdleDelay(media, {createdAt:0}, 10_000)).toBe(38_000);
    expect(previewIdleDelay(media, {createdAt:0}, 48_000)).toBe(0);
  });
  it('needs no snapshot room once the VM was restored from a checkpoint', () => {
    expect(previewIdleDelay(media, {createdAt:0, resume:() => undefined}, 10_000)).toBe(44_000);
  });
  it('needs no snapshot room when the disk cache is off', () => {
    vi.stubEnv('REMOTION_PREVIEW_DISK_CACHE','off');
    expect(previewIdleDelay(media, {createdAt:0}, 10_000)).toBe(44_000);
  });
  it('restores the previous fixed window with REMOTION_PREVIEW_IDLE_POLICY=fixed', () => {
    vi.stubEnv('REMOTION_PREVIEW_IDLE_POLICY','fixed');
    expect(previewIdleDelay(media, {createdAt:0}, 10_000)).toBe(0);
    expect(previewIdleDelay(media, {createdAt:0, resume:() => undefined}, 10_000)).toBe(25_000);
    expect(previewIdleDelay('text:x', {createdAt:0}, 40_000)).toBe(25_000);
  });
});

describe('scoped preview reuse inside the billed minute', () => {
  it('reuses the VM for a follow-up 30 seconds later and stops it before the minute ends', async () => {
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
    const box = sandbox('warm'); state.create.mockResolvedValue(box);
    const createdAt = Date.now();
    await renderDesignFrame(design, 0, {sandboxScope:'user:project'});
    await vi.advanceTimersByTimeAsync(30_000);
    await renderDesignFrame(design, 30, {sandboxScope:'user:project'});
    expect(state.create).toHaveBeenCalledOnce();
    expect(box.stop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(54_000 - (Date.now() - createdAt) - 1);
    expect(box.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(box.stop).toHaveBeenCalledOnce();
    await Promise.all(state.anchored);
  });
  it('with the fixed policy the same follow-up needs a second VM', async () => {
    vi.stubEnv('REMOTION_PREVIEW_IDLE_POLICY','fixed');
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
    const first = sandbox('first'), second = sandbox('second');
    state.create.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await renderDesignFrame(design, 0, {sandboxScope:'user:fixed'});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(first.stop).toHaveBeenCalledOnce();
    await renderDesignFrame(design, 30, {sandboxScope:'user:fixed'});
    expect(state.create).toHaveBeenCalledTimes(2);
  });
  it('snapshots the first media VM before the boundary instead of right after the first batch', async () => {
    vi.stubEnv('REMOTION_PREVIEW_SHARED_CACHE','');
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
    const box = sandbox('media'); state.create.mockResolvedValue(box);
    const video = {...design, code:"function Design(){return React.createElement(Video,{src:'https://example.com/clip.mp4'});}"};
    const createdAt = Date.now();
    await renderDesignFrame(video, 0, {sandboxScope:'user:media'});
    await vi.advanceTimersByTimeAsync(20_000);
    expect(box.snapshot).not.toHaveBeenCalled();
    await renderDesignFrame(video, 30, {sandboxScope:'user:media'});
    expect(state.create).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(48_000 - (Date.now() - createdAt));
    expect(box.snapshot).toHaveBeenCalledOnce();
    await Promise.all(state.anchored);
  });
});
