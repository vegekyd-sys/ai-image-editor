import type { AgentSnapshotIndexRow } from './agent-media-index';
import { VIDEO_PLACEHOLDER_IMAGE } from './editor/timeline-derivations';
import { resolveMediaMarkersInString, resolveMediaMarkersInValue } from './media-markers';

export function bindCompositionMedia(
  code: string,
  props: unknown,
  snapshotImages: string[],
  rows: AgentSnapshotIndexRow[] = [],
): { code: string; props: Record<string, unknown> | undefined } | { error: string } {
  const pending = new Set<string>();
  const unavailable = new Set<string>();
  const sourceForMarker = (index: number) => {
    const url = snapshotImages[index - 1];
    const row = rows[index - 1];
    const status = row?.type === 'video' ? row.video_meta?.status : undefined;
    if (status === 'processing' || (url === VIDEO_PLACEHOLDER_IMAGE && (!row || row.type === 'video'))) {
      const markers = status === 'failed' || status === 'abandoned' ? unavailable : pending;
      markers.add(`<<<media_${index}>>>`);
      return undefined;
    }
    return url;
  };
  const resolvedCode = resolveMediaMarkersInString(code, sourceForMarker);
  const resolvedProps = resolveMediaMarkersInValue(props, sourceForMarker) as Record<string, unknown> | undefined;

  const diagnostics: string[] = [];
  if (pending.size) {
    diagnostics.push(`Video media still processing or waiting for a playable source (${[...pending].join(', ')}). Keep the source and markers. Once the existing video is ready, retry the same composition input before requesting a preview.`);
  }
  if (unavailable.size) {
    diagnostics.push(`Video media unavailable because the existing task ended without a playable source (${[...unavailable].join(', ')}). Continue with an authorized ready source or report the blocked media.`);
  }
  if (diagnostics.length) return { error: `${diagnostics.join(' ')} The previous composition draft is preserved.` };
  return { code: resolvedCode, props: resolvedProps };
}
