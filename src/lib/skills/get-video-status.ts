import { videoProviderFor, type VideoProvider, type VideoProviderId } from '../video-providers'
import { VideoTaskLookupUnavailable } from '../video-provider-error';

export interface GetVideoStatusInput {
  taskId: string;
  userId?: string;
}

export interface GetVideoStatusResult {
  success: boolean;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  videoUrl?: string;
  error?: string;
  queryFailed?: boolean;
  queryUnavailable?: boolean;
  baseVideoUrl?: string;
  stage?: string;
  requestedResolution?: '720p' | '1080p' | '2k' | '4k';
  actualResolution?: '480p' | '720p' | '1080p' | '2k' | '4k';
  enhancementStatus?: 'processing' | 'completed' | 'failed';
  message: string;
  /** Measured output size, when the job knows it. */
  width?: number
  height?: number
}

type ProviderResult = Awaited<ReturnType<VideoProvider['query']>>;

/** Providers that name themselves in their status; the rest share the generic wording. */
const NAMED_RENDERS: Partial<Record<VideoProviderId, string>> = {
  mulerouter: 'MuleRouter Wan video',
  minimax: 'MiniMax H3 video',
};

function namedStatus(name: string, result: ProviderResult, doneName = name): GetVideoStatusResult {
  return {
    success: result.status !== 'failed',
    status: result.status as GetVideoStatusResult['status'],
    videoUrl: result.videoUrl,
    error: result.error,
    message: result.status === 'completed'
      ? `${doneName} rendering completed!`
      : result.status === 'failed'
        ? `${doneName} rendering failed: ${result.error || 'Unknown error'}`
        : `${name} is rendering.`,
  };
}

function genericStatus(result: ProviderResult, messages: { pending: string; processing: string; completed: string; failed: string }): GetVideoStatusResult {
  return {
    success: true,
    status: result.status as GetVideoStatusResult['status'],
    videoUrl: result.videoUrl,
    error: result.error,
    message: messages[result.status as keyof typeof messages],
  };
}

function describeVideoStatus(provider: VideoProvider, taskId: string, result: ProviderResult): GetVideoStatusResult {
  const failed = `rendering failed: ${result.error || 'Unknown error'}`;
  switch (provider.id) {
    case 'retake':
    case 'pipeline':
      return result as GetVideoStatusResult;
    case 'sync':
      return namedStatus('Lip-sync video', result, 'Lip-sync');
    case 'fal-h3max':
      return namedStatus(`${taskId.startsWith('fal-h3max-reference-') ? 'FAL H3 Max' : 'fal H3 Turbo'} video`, result);
    case 'happywan':
      return { ...result, success: result.status !== 'failed',
        message: result.error ?? (result.status === 'completed' ? 'HappyWan video completed.' : 'HappyWan video is rendering.') } as GetVideoStatusResult;
    case 'google-omni':
      return {
        success: result.status !== 'failed',
        status: result.status as GetVideoStatusResult['status'],
        videoUrl: result.videoUrl,
        error: result.error,
        // This synchronous API cannot retrieve a task by ID alone. Missing
        // local output is not evidence of a failed (and refundable) generation.
        queryFailed: result.status === 'failed',
        message: result.status === 'completed'
          ? 'Gemini Omni video completed.'
          : `Gemini Omni standalone task cannot be re-fetched from taskId alone: ${result.error || 'missing provider URL'}`,
      };
    case 'xai': {
      const { progress, costUsd } = result as { progress?: number | null; costUsd?: number | null };
      return genericStatus(result, {
        pending: 'Grok video task is queued.',
        processing: `Grok video is rendering${progress != null ? ` (${progress}%)` : ''}. It is usually around 30-40 seconds.`,
        completed: `Grok video rendering completed${costUsd != null ? ` (reported cost $${costUsd.toFixed(4)})` : ''}!`,
        failed: `Grok video ${failed}`,
      });
    }
    default: {
      const name = NAMED_RENDERS[provider.id];
      return name ? namedStatus(name, result) : genericStatus(result, {
        pending: 'Video task is queued.',
        processing: 'Video is rendering. This typically takes 3-5 minutes.',
        completed: 'Video rendering completed!',
        failed: `Video ${failed}`,
      });
    }
  }
}

export async function getVideoStatus(input: GetVideoStatusInput): Promise<GetVideoStatusResult> {
  const { taskId } = input;

  if (!taskId) {
    return {
      success: false,
      status: 'failed',
      message: 'Task ID is required.',
    };
  }

  try {
    const provider = videoProviderFor(taskId);
    return describeVideoStatus(provider, taskId, await provider.query(taskId, { userId: input.userId }));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[get_video_status error]', msg);
    return {
      success: false,
      status: 'failed',
      message: `Failed to query video status: ${msg}`,
      queryFailed: true,
      ...(e instanceof VideoTaskLookupUnavailable ? { queryUnavailable: true } : {}),
    };
  }
}
