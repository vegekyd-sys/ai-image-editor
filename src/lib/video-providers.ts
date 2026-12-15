import { happyWanTaskProvider } from '@/lib/happywan-contract'
import type { GetVideoStatusResult } from '@/lib/skills/get-video-status'

/**
 * The one table of async video providers. Every status path (App poll, Agent
 * run poll, Agent tool, MCP, cron, legacy animate) resolves a task id here, so
 * a provider is added or fixed in exactly one place.
 */

export type VideoTaskResult = { taskId?: string; status: string; videoUrl?: string; error?: string }
  & Partial<Omit<GetVideoStatusResult, "status">>

export interface VideoQueryOptions {
  /** Task owner; Retake, pipelines and Grok subscription tasks are owner-scoped. */
  userId?: string
  /** Saved output URL. Gemini Omni runs synchronously and cannot be re-fetched by id. */
  storedVideoUrl?: string
  /** Hold the request open briefly where the provider usually finishes within it. */
  waitBriefly?: boolean
}

export type VideoProviderId =
  | 'retake' | 'pipeline' | 'mulerouter' | 'evolink' | 'seedance' | 'kling-motion' | 'xai'
  | 'google-omni' | 'minimax' | 'happywan' | 'fal-h3max' | 'sync' | 'kling'

export interface VideoProvider {
  id: VideoProviderId
  matches: (taskId: string) => boolean
  /** The provider's own result for this task. */
  query: (taskId: string, options: VideoQueryOptions) => Promise<VideoTaskResult>
  /** Makaron job that publishes its own snapshot, poster, failure and billing. */
  ownsSnapshot?: boolean
  /** Makaron job whose finished output is already in permanent storage. */
  storesOutput?: boolean
}

const prefix = (value: string) => (taskId: string) => taskId.startsWith(value)

const PROVIDERS: VideoProvider[] = [
  {
    id: 'retake', matches: prefix('video-retake-'), ownsSnapshot: true, storesOutput: true,
    query: async (taskId, { userId }) => (await import('@/lib/video-retake')).advanceVideoRetake(taskId, userId),
  },
  {
    id: 'pipeline', matches: prefix('video-pipeline-'), storesOutput: true,
    query: async (taskId, { userId }) => (await import('@/lib/video-upscale-pipeline')).advanceVideoPipeline(taskId, userId),
  },
  {
    id: 'mulerouter', matches: prefix('mr-wan30-'),
    query: async taskId => (await import('@/lib/mulerouter-video')).getMuleRouterVideoTask(taskId),
  },
  {
    id: 'evolink', matches: prefix('task-unified-'),
    query: async taskId => (await import('@/lib/evolink')).getEvolinkTask(taskId),
  },
  {
    id: 'seedance', matches: prefix('cgt-'),
    query: async taskId => (await import('@/lib/seedance')).getSeedanceTask(taskId),
  },
  {
    // The provider knows the id without Makaron's `mc-` routing prefix.
    id: 'kling-motion', matches: prefix('mc-'),
    query: async taskId => ({ ...await (await import('@/lib/kling')).getKlingMotionControlTask(taskId.slice(3)), taskId }),
  },
  {
    id: 'xai', matches: prefix('xai-'),
    query: async (taskId, { userId }) => (await import('@/lib/xai-video')).getXaiVideoTask(taskId, userId),
  },
  {
    id: 'google-omni', matches: prefix('google-omni-'),
    query: async (taskId, { storedVideoUrl }) => (await import('@/lib/google-omni-video')).getGoogleOmniVideoTask(taskId, storedVideoUrl),
  },
  {
    id: 'minimax', matches: prefix('minimax-h3-'),
    query: async taskId => (await import('@/lib/minimax-video')).getMinimaxVideoTask(taskId),
  },
  {
    id: 'happywan', matches: taskId => Boolean(happyWanTaskProvider(taskId)),
    query: async taskId => (await import('@/lib/modelstudio-happywan')).getHappyWanVideoTask(taskId),
  },
  {
    id: 'fal-h3max', matches: prefix('fal-h3max-'),
    query: async (taskId, { waitBriefly }) => {
      const fal = await import('@/lib/fal-h3-max-video')
      // H3 Turbo often finishes within one ordinary poll; holding the request
      // briefly hands the App its playback URL without extra round trips.
      return waitBriefly ? fal.waitForFalH3MaxVideoTask(taskId) : fal.getFalH3MaxVideoTask(taskId)
    },
  },
  {
    id: 'sync', matches: prefix('sync3-'),
    query: async taskId => (await import('@/lib/sync-lipsync')).getSyncLipsyncTask(taskId),
  },
  {
    // Kling-style ids, served by PiAPI when the deployment selects it.
    id: 'kling', matches: () => true,
    query: async taskId => process.env.ANIMATE_PROVIDER === 'piapi'
      ? (await import('@/lib/piapi')).getKlingTask(taskId)
      : (await import('@/lib/kling')).getKlingTask(taskId),
  },
]

export function videoProviderFor(taskId: string): VideoProvider {
  return PROVIDERS.find(provider => provider.matches(taskId)) as VideoProvider
}

/** Query a task through its provider. The result always names the task asked for. */
export async function queryVideoTask(taskId: string, options: VideoQueryOptions = {}): Promise<VideoTaskResult> {
  return { taskId, ...await videoProviderFor(taskId).query(taskId, options) }
}
