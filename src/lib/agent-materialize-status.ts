import type { RemotionExportJob } from './remotion-export';

type ExportStatus = Pick<RemotionExportJob,
  'id' | 'status' | 'storage_url' | 'workspace_path' | 'progress' | 'completed_at' | 'error'>;

/** Only known operator-side failures disable repair. A source 403/404 or
 * font error alone can still be fixed by changing the composition. */
export function exportInfrastructureError(raw?: string | null) {
  const error = raw || '';
  if (/Remotion render site version mismatch|Remotion render site (?:is not font-pinned|lacks ThreeCanvas support)|(?:render site|renderer|render bundle|Remotion runtime) (?:version|configuration) mismatch/i.test(error)) {
    return 'Remotion render site version or runtime mismatch. The operator must align the deployed render bundle with the application runtime.';
  }
  if (/is required when REMOTION_RENDERER|Unsupported REMOTION_LAMBDA_|Remotion .*not configured|(?:REMOTION_|AWS_)[A-Z_]+ (?:is )?(?:required|missing|not set)|Could not load credentials from any providers|InvalidAccessKeyId|SignatureDoesNotMatch|NoSuchBucket|Export media binary setup failed/i.test(error)) {
    return 'Export service configuration is missing or invalid. The operator must check the renderer, storage configuration and service credentials.';
  }
}

export const exportBlockedMessage = 'Stop export attempts for this instruction. Keep the saved draft and existing media unchanged. Report the blocker and do not claim delivery or substitute an earlier MP4.';

// Remotion may collect several download failures. Require the 404 and
// NoSuchKey in the same response, and only inspect the final key segment.
function missingAudioMarker(error: string) {
  return error.split(/\b(?:Received a status code of |HTTP )/).slice(1).some(response => {
    if (!/^404\b/.test(response)) return false;
    const key = response.match(/<Error>\s*<Code>NoSuchKey<\/Code>\s*(?:<Message>[^<]*<\/Message>\s*)?<Key>([^<]+)<\/Key>/)?.[1];
    return !!key && /(?:^|\/)(?:&lt;){3}audio_\d+(?:&gt;){3}$/i.test(key);
  });
}

/** Worker errors can include signed URLs, sandbox logs and arbitrary media metadata.
 * Return only known diagnostics, never raw substrings from the worker. */
export function exportFailureReason(raw?: string | null) {
  const error = raw || '';
  const source = error.match(/\[video source #(\d{1,5})\]/)?.[1];
  const hint = source ? ` Check video source #${source} (unique video URLs sorted lexically in code and props).` : '';
  if (/Video metadata unavailable/i.test(error)) {
    const detail = /Video metadata unavailable: audio stream only/i.test(error)
      ? 'The probe found audio but no video track.'
      : 'Check actual streams with ffprobe, including audio bindings with video extensions.';
    return `Video metadata unavailable during media preparation. ${detail}${hint} If audio-only, remux the existing audio into a supported audio container (e.g. M4A or WAV), save to a new workspace path, and replace all stale references in code and props. Preserve timing and the full mix.`;
  }
  if (/No src passed|src (?:is )?(?:empty|undefined)/i.test(error)) {
    return 'A media element has no source. Check Audio, Video and Img bindings against saved props. Restore necessary assets and guard unused empty bindings.';
  }
  if (/No frame found at position|error while playing the video/i.test(error)) {
    const image = /(?:No frame found at position [^\n]{0,80}for source |error while playing the video )[^\n]{1,1024}\.(?:png|jpe?g|webp|avif)\b/i.test(error);
    return image
      ? 'Frame extraction failed on a still image. Check Video bindings and frozen frames. Use Img for a still image or restore the intended video reference, preserving timing.'
      : 'Frame extraction failed. Check the bound video stream, clip trims and Freeze frame against the source duration.' + hint;
  }
  if (missingAudioMarker(error)) {
    return 'The renderer requested an unresolved audio marker as a file. Trace the actual Audio.src through saved code and props, including defaults and fallbacks. Before retrying, verify the original project track and replace the marker with its stable makaron-audio:UUID reference. Never guess from the current Audio Index or regenerate paid media. Report a blocker if the original track cannot be verified.';
  }
  if (/source unavailable|source HTTP|not found|404|403|failed to fetch|incomplete source download/i.test(error)) {
    return 'Source unavailable. Verify workspace files and repair missing, expired or incorrect media bindings.' + hint;
  }
  if (/audio|soundtrack/i.test(error)) return 'Audio resolution failed. Check existing track IDs, file formats and bindings in the composition.' + hint;
  if (/font/i.test(error)) return 'Font loading failed. Check the composition font family, weights and available font catalog.';
  if (/timeout|timed out|capacity|temporar|rate limit/i.test(error)) return 'Export timed out or capacity was unavailable. Retry the existing composition once if the failure is transient.';
  if (/preparation|media|codec|probe|decode/i.test(error)) return 'Media preparation failed. Inspect file availability, streams, duration and codec compatibility. Transcode existing assets if needed.' + hint;
  if (/publish|upload|storage/i.test(error)) return 'Export storage or publication failed. Verify the output location before retrying.';
  return 'MP4 render failed. Inspect the saved composition, preview representative frames and verify source bindings before retrying.';
}

export function materializeStatus(job: ExportStatus) {
  const infrastructure = job.status === 'failed' && exportInfrastructureError(job.error);
  const ready = job.status === 'completed' && Boolean(job.storage_url);
  const missingFile = job.status === 'completed' && !ready;
  return {
    success: job.status !== 'failed' && !missingFile,
    queued: job.status === 'queued' || job.status === 'rendering',
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    ...(ready ? { url: job.storage_url, workspacePath: job.workspace_path, completedAt: job.completed_at } : {}),
    ...(infrastructure ? { blocked: true, errorCode: 'export_infrastructure', error: infrastructure }
      : job.status === 'failed' ? { error: exportFailureReason(job.error) } : {}),
    ...(missingFile ? { error: 'Export finished but its file location is unavailable. Keep the existing job for reconciliation.' } : {}),
    message: infrastructure ? exportBlockedMessage : ready
      ? `MP4 export completed. Use the returned URL; do not queue another export. Job: ${job.id}`
      : missingFile
        ? `Export finished but its file location is unavailable. Do not create a duplicate. Job: ${job.id}`
        : job.status === 'failed'
        ? `MP4 export failed. This revision is not delivered. Repair it now in this task using existing assets only. Never regenerate paid media or substitute an earlier output. Verify and publish the corrected draft if requested, then call materialize_media on that revision and wait for its completed URL. Job: ${job.id}`
        : `MP4 export is ${job.status}. The existing job will update automatically; do not submit a duplicate. Job: ${job.id}`,
  };
}

function unknownMaterializeStatus(jobId: string, error: string) {
  return { success: false, jobId, status: 'unknown', error };
}

/** Replay protects the render mutation; job status must still be read live. */
export async function refreshMaterializeStatus(
  cached: Record<string, unknown>,
  owner: { userId: string; projectId: string },
  lookup: (id: string) => Promise<RemotionExportJob | null>,
) {
  if (typeof cached.jobId !== 'string') return cached;
  try {
    const job = await lookup(cached.jobId);
    if (!job || job.id !== cached.jobId || job.output_type !== 'video' || job.user_id !== owner.userId || job.project_id !== owner.projectId) {
      return unknownMaterializeStatus(cached.jobId, 'Could not verify this export job in the current project. Do not create a duplicate.');
    }
    const { url: _url, workspacePath: _path, completedAt: _completed, error: _error, ...identity } = cached;
    return {
      ...identity,
      ...materializeStatus(job),
      ...(typeof cached.studioRunPending === 'boolean' ? {
        studioRunPending: cached.studioRunPending && job.status !== 'completed' && job.status !== 'failed',
      } : {}),
      statusVerified: true,
    };
  } catch {
    return unknownMaterializeStatus(cached.jobId, 'Export status could not be refreshed. Keep the existing job and retry the status check; do not create a duplicate.');
  }
}
