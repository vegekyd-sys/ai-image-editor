const VIDEO_DECODE_PATTERNS = [
  /cannot decode/i,
  /could not be decoded/i,
  /failed to decode/i,
  /decoder.*(?:failed|unsupported)/i,
  /unsupported (?:video )?codec/i,
  /no video track found/i,
];

const INFRASTRUCTURE_PATTERNS = [
  /status code (?:400|401|403|404) is not ok/i,
  /snapshot not found/i,
  /could not get credentials from oidc context/i,
  /vercel sandbox.*(?:authorization|permission|unavailable)/i,
];

export type RemotionPreviewFailure = {
  error: string;
  code?: 'composition_video_decode' | 'composition_interpolate_range' | 'remotion_preview_infrastructure';
  diagnostic?: string;
};

/**
 * Classify known preview failures so the Agent can distinguish authored
 * timing errors from resource and infrastructure failures.
 */
export function remotionPreviewFailure(message: string, prefix: string): RemotionPreviewFailure {
  const error = `${prefix}: ${message}`;
  if (/\binputRange must be strictly monotonically increasing\b/i.test(message)) {
    return {
      code: 'composition_interpolate_range',
      error: `${error}\nPatch the interpolate call that produced this range. For a subtitle fade, size the fade-in and fade-out to the actual cue length or use two positive-width ranges. Keep the cue text and timing, using full opacity on a 1–2 frame cue if needed for readability. Preserve input/output pairing and easing. Re-preview the affected frames on the patched draft before publishing or exporting.`,
    };
  }
  if (INFRASTRUCTURE_PATTERNS.some(pattern => pattern.test(message))) {
    return {
      error: 'Preview service is temporarily unavailable. Preserve the current composition and generated assets; do not copy, replace, or regenerate media based on this preview failure.',
      code: 'remotion_preview_infrastructure',
      diagnostic: error,
    };
  }

  if (!VIDEO_DECODE_PATTERNS.some(pattern => pattern.test(message))) {
    return { error };
  }

  return {
    error,
    code: 'composition_video_decode',
  };
}
