// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideo } from '@/lib/skills/create-video';
import { generateAnimationHarness } from './helpers/generateAnimationHarness';

const audioUrl = 'https://example.com/beat.mp3';
const wanTaskId = '11111111-1111-4111-8111-111111111111';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('video reference audio admission', () => {
  it('validates the resolved Wan request before billing and submits the corrected request once', async () => {
    vi.stubEnv('MULEROUTER_API_KEY', 'test-key');
    const providerFetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toContain('/w3.0-video/generation');
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toMatchObject({
        prompt: expect.stringContaining('Audio 1 for the rhythm'),
        reference_audios: [audioUrl],
      });
      return Response.json({ task_info: { id: wanTaskId, status: 'pending' } });
    });
    vi.stubGlobal('fetch', providerFetch);
    const h = generateAnimationHarness();
    h.createVideo.mockImplementation(createVideo);
    h.ctx.snapshotImages = [];
    h.rows.length = 0;
    h.ctx.audioAttachments = [{ audioUrl: 'https://example.com/unused.mp3' }, { audioUrl }];
    h.ctx.videoAuto = false;
    h.ctx.videoModel = 'wan-3.0';
    h.ctx.videoResolution = '1080p';
    const input = h.tool.inputSchema.parse({
      model: 'magi-2', duration: 9, audio_refs: ['audio_2'],
      story_prompt: 'Street lights\nShot 1 (9s): Street lights turn on in time with the beat.',
    });

    const invalid = await h.tool.execute(input);

    expect(invalid).toMatchObject({
      success: false,
      retryable: true,
      errorCode: 'video_invalid_request',
      message: expect.stringContaining('<<<audio_1>>>'),
    });
    expect(h.requireCredits).not.toHaveBeenCalled();
    expect(h.deductFixedCredits).not.toHaveBeenCalled();
    expect(h.refundCredits).not.toHaveBeenCalled();
    expect(h.createVideo).not.toHaveBeenCalled();
    expect(providerFetch).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();

    const valid = await h.tool.execute({ ...input, story_prompt: `${input.story_prompt} Use <<<audio_1>>> for the rhythm.` });

    expect(valid).toMatchObject({ success: true, taskId: `mr-wan30-${wanTaskId}` });
    expect(h.deductFixedCredits).toHaveBeenCalledExactlyOnceWith('test-user', 216, 'create_video', 'wan-3.0', undefined);
    expect(h.refundCredits).not.toHaveBeenCalled();
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(h.deductFixedCredits).toHaveBeenCalledBefore(providerFetch);
    expect(h.insert).toHaveBeenCalledTimes(1);
  });

  it('also rejects a missing marker before billing through createVideo directly', async () => {
    const providerFetch = vi.fn();
    vi.stubGlobal('fetch', providerFetch);
    const reserve = vi.fn();

    await expect(createVideo({
      videoModel: 'wan-3.0-prime', images: [], duration: 4,
      script: 'Open on a wide shot and follow @audio1 for pacing.',
      audioUrls: [audioUrl, 'https://example.com/second.mp3'],
      onBeforeProviderSubmit: reserve,
    })).resolves.toEqual({
      success: false,
      message: expect.stringContaining('Add <<<audio_2>>> to the story_prompt'),
    });
    expect(reserve).not.toHaveBeenCalled();
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('admits MAGI-2 feature audio without a prompt marker', async () => {
    vi.stubEnv('EVOLINK_API_KEY', 'test-key');
    const preflight = vi.spyOn(await import('@/lib/video-audio-reference-preflight'), 'validateVideoAudioReferences').mockResolvedValue();
    const providerFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'task-unified-test' }));
    vi.stubGlobal('fetch', providerFetch);
    const h = generateAnimationHarness();
    h.createVideo.mockImplementation(createVideo);
    h.ctx.snapshotImages = [];

    const result = await h.tool.execute(h.tool.inputSchema.parse({
      model: 'magi-2', duration: 4, audio_refs: [audioUrl],
      story_prompt: 'Street lights turn on in time with the beat.',
    }));

    expect(result).toMatchObject({ success: true });
    expect(preflight).toHaveBeenCalledBefore(h.deductFixedCredits);
    expect(h.deductFixedCredits).toHaveBeenCalledTimes(1);
    expect(h.deductFixedCredits).toHaveBeenCalledBefore(providerFetch);
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(providerFetch.mock.calls[0][1]?.body))).toMatchObject({ audio_urls: [audioUrl] });
    expect(h.refundCredits).not.toHaveBeenCalled();
  });
});
