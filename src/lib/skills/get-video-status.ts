import { redberryTaskModel } from '../redberry-contract'
import { happyWanTaskProvider } from '../happywan-contract'
import { VideoTaskLookupUnavailable } from '../video-provider-error';

export interface GetVideoStatusInput {
  taskId: string;
  userId?: string;
}

export interface GetVideoStatusResult {
  draftExpiresAt?: number;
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
    if (taskId.startsWith('sd26-')) return await (await import('../evolink-seedance26')).pollSeedance26(taskId, input.userId);
    if (taskId.startsWith('muse2-')) return await (await import('../fal-muse')).pollMuse(taskId, input.userId);
    if (taskId.startsWith('k45-')) return await (await import('../kling45')).pollKling45(taskId, input.userId);
    if (taskId.startsWith('video-retake-')) {
      return await (await import('../video-retake')).advanceVideoRetake(taskId, input.userId);
    }
    if (taskId.startsWith('video-pipeline-')) {
      const { advanceVideoPipeline } = await import('../video-upscale-pipeline');
      return await advanceVideoPipeline(taskId, input.userId);
    }
    // Route by taskId prefix: task-unified-* = Evolink, mr-wan30-* = MuleRouter Wan, cgt-* = SeeDance Volcengine, sync3-* = Sync Lipsync v3, xai-* = Grok, google-omni-* = Gemini Omni, minimax-h3-* = MiniMax H3
    const isEvolink = taskId.startsWith('task-unified-');
    const isMuleRouter = taskId.startsWith('mr-wan30-');
    const isSeedance = isEvolink || taskId.startsWith('cgt-');
    const isXai = taskId.startsWith('xai-');
    const isGoogleOmni = taskId.startsWith('google-omni-');
    const isMinimax = taskId.startsWith('minimax-h3-');
    const isFalH3Max = taskId.startsWith('fal-h3max-');
    const isSyncLipsync = taskId.startsWith('sync3-');

    if (isSyncLipsync) {
      const { getSyncLipsyncTask } = await import('../sync-lipsync');
      const result = await getSyncLipsyncTask(taskId);
      return {
        success: result.status !== 'failed',
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message: result.status === 'completed'
          ? 'Lip-sync rendering completed!'
          : result.status === 'failed'
            ? `Lip-sync rendering failed: ${result.error || 'Unknown error'}`
            : 'Lip-sync video is rendering.',
      };
    }

    if (isMuleRouter) {
      const { getMuleRouterVideoTask } = await import('../mulerouter-video');
      const result = await getMuleRouterVideoTask(taskId);
      return {
        success: result.status !== 'failed',
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message: result.status === 'completed'
          ? 'Wan video rendering completed!'
          : result.status === 'failed'
            ? `Wan video rendering failed: ${result.error || 'Unknown error'}`
            : 'Wan video is rendering.',
      };
    }

    if (isXai) {
      const { getXaiVideoTask } = await import('../xai-video');
      const result = await getXaiVideoTask(taskId, input.userId);

      let message: string;
      switch (result.status) {
        case 'pending': message = 'Grok video task is queued.'; break;
        case 'processing': message = `Grok video is rendering${result.progress != null ? ` (${result.progress}%)` : ''}. It is usually around 30-40 seconds.`; break;
        case 'completed': message = `Grok video rendering completed${result.costUsd != null ? ` (reported cost $${result.costUsd.toFixed(4)})` : ''}!`; break;
        case 'failed': message = `Grok video rendering failed: ${result.error || 'Unknown error'}`; break;
      }

      return {
        success: true,
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message,
      };
    }

    if (isGoogleOmni) {
      const { getGoogleOmniVideoTask } = await import('../google-omni-video');
      const result = await getGoogleOmniVideoTask(taskId);
      return {
        success: result.status !== 'failed',
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        // This synchronous API cannot retrieve a task by ID alone. Missing
        // local output is not evidence of a failed (and refundable) generation.
        queryFailed: result.status === 'failed',
        message: result.status === 'completed'
          ? 'Gemini Omni video completed.'
          : `Gemini Omni standalone task cannot be re-fetched from taskId alone: ${result.error || 'missing provider URL'}`,
      };
    }

    if (isMinimax) {
      const { getMinimaxVideoTask } = await import('../minimax-video');
      const result = await getMinimaxVideoTask(taskId);
      return {
        success: result.status !== 'failed',
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message: result.status === 'completed'
          ? 'MiniMax H3 video rendering completed!'
          : result.status === 'failed'
            ? `MiniMax H3 video rendering failed: ${result.error || 'Unknown error'}`
            : 'MiniMax H3 video is rendering.',
      };
    }

    if (redberryTaskModel(taskId)) {
      const result = await (await import('../miorouter-redberry')).getRedberryTask(taskId);
      return { ...result, success: result.status !== 'failed', message: result.error ?? `Redberry: ${result.status}` };
    }
    if (happyWanTaskProvider(taskId)) {
      const { getHappyWanVideoTask } = await import('../modelstudio-happywan');
      const result = await getHappyWanVideoTask(taskId);
      return { ...result, success: result.status !== 'failed',
        message: result.error ?? (result.status === 'completed' ? 'HappyWan video completed.' : 'HappyWan video is rendering.') };
    }

    if (isFalH3Max) {
      const { getFalH3MaxVideoTask } = await import('../fal-h3-max-video');
      const result = await getFalH3MaxVideoTask(taskId);
      const label = taskId.startsWith('fal-h3max-reference-') ? 'FAL H3 Max' : 'fal H3 Turbo';
      return {
        success: result.status !== 'failed',
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message: result.status === 'completed'
          ? `${label} video rendering completed!`
          : result.status === 'failed'
            ? `${label} video rendering failed: ${result.error || 'Unknown error'}`
            : `${label} video is rendering.`,
      };
    }

    if (isEvolink) {
      const { getEvolinkTask } = await import('../evolink');
      const result = await getEvolinkTask(taskId);

      let message: string;
      switch (result.status) {
        case 'pending': message = 'Video task is queued.'; break;
        case 'processing': message = 'Video is rendering. This typically takes 3-5 minutes.'; break;
        case 'completed': message = 'Video rendering completed!'; break;
        case 'failed': message = `Video rendering failed: ${result.error || 'Unknown error'}`; break;
      }

      return {
        success: true,
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message,
      };
    }

    if (isSeedance) {
      const { getSeedanceTask } = await import('../seedance');
      const result = await getSeedanceTask(taskId);

      let message: string;
      switch (result.status) {
        case 'pending':
          message = 'Video task is queued.';
          break;
        case 'processing':
          message = 'Video is rendering. This typically takes 3-5 minutes.';
          break;
        case 'completed':
          message = 'Video rendering completed!';
          break;
        case 'failed':
          message = `Video rendering failed: ${result.error || 'Unknown error'}`;
          break;
      }

      return {
        success: true,
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message,
      };
    }

    // Fallback: piapi/kling-style task ids.
    const provider = process.env.ANIMATE_PROVIDER || 'kling';

    if (provider === 'piapi') {
      const { getKlingTask: getKlingTaskPiAPI } = await import('../piapi');
      const result = await getKlingTaskPiAPI(taskId);

      let message: string;
      switch (result.status) {
        case 'pending':
          message = 'Video task is queued.';
          break;
        case 'processing':
          message = 'Video is rendering. This typically takes 3-5 minutes.';
          break;
        case 'completed':
          message = 'Video rendering completed!';
          break;
        case 'failed':
          message = `Video rendering failed: ${result.error || 'Unknown error'}`;
          break;
      }

      return {
        success: true,
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message,
      };
    } else {
      const { getKlingTask } = await import('../kling');
      const result = await getKlingTask(taskId);

      let message: string;
      switch (result.status) {
        case 'pending':
          message = 'Video task is queued.';
          break;
        case 'processing':
          message = 'Video is rendering. This typically takes 3-5 minutes.';
          break;
        case 'completed':
          message = 'Video rendering completed!';
          break;
        case 'failed':
          message = `Video rendering failed: ${result.error || 'Unknown error'}`;
          break;
      }

      return {
        success: true,
        status: result.status,
        videoUrl: result.videoUrl,
        error: result.error,
        message,
      };
    }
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
