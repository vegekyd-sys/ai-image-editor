export const MAX_AUTO_VIDEO_SECONDS = 45;
export const AUTO_VIDEO_TOO_LONG = 'Auto supports one generated video up to 45 seconds. Plan a segmented video for longer requests.';

/**
 * Shared by the web, Agent, MCP and standalone CLI. Only a requested output
 * duration for new generation participates in this default.
 * @param {{duration?: number | null, operation?: string | null}} options
 * @returns {{model: 'kling-4-flash' | 'seedance-2.5-eco' | 'happywan'} | {error: string}}
 */
export function selectAutoVideoModel({ duration, operation }) {
  if ((operation && operation !== 'generate') || duration == null || duration <= 20) {
    return { model: 'kling-4-flash' };
  }
  if (duration <= 30) return { model: 'seedance-2.5-eco' };
  if (duration <= MAX_AUTO_VIDEO_SECONDS) return { model: 'happywan' };
  return { error: AUTO_VIDEO_TOO_LONG };
}
