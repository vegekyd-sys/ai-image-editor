export interface AgentSnapshotIndexRow {
  id?: string | null;
  image_url?: string | null;
  design_path?: string | null;
  type?: string | null;
  video_meta?: Record<string, unknown> | null;
}

/** Blank composition posters still occupy a Timeline Media Index slot. */
export function initializeAgentSnapshotUrls(urls: string[] | undefined, currentImage: string): string[] {
  return urls ? [...urls] : currentImage ? [currentImage] : [];
}

export function snapshotUrlForAgent(row: AgentSnapshotIndexRow, fallback = ''): string {
  if (row.type === 'video') {
    const videoUrl = row.video_meta?.videoUrl;
    if (typeof videoUrl === 'string' && videoUrl) return videoUrl;
  }
  return row.image_url || fallback;
}

export function rebuildAgentSnapshotUrls(
  rows: AgentSnapshotIndexRow[],
  existing: string[],
): string[] {
  const indexed = rows.map((row, index) => snapshotUrlForAgent(row, existing[index] || ''));
  return [...indexed, ...existing.slice(rows.length)];
}

export function findSnapshotMediaIndex(
  rows: AgentSnapshotIndexRow[],
  snapshotId: string | undefined,
): number | undefined {
  if (!snapshotId) return undefined;
  const index = rows.findIndex(row => row.id === snapshotId);
  return index >= 0 ? index + 1 : undefined;
}

export function pinAgentMediaUrl(
  existing: string[],
  mediaIndex: number,
  mediaUrl: string,
): string[] {
  if (!Number.isInteger(mediaIndex) || mediaIndex < 1 || !mediaUrl) return [...existing];
  const next = [...existing];
  while (next.length < mediaIndex) next.push('');
  next[mediaIndex - 1] = mediaUrl;
  return next;
}

/** Timeline types remain authoritative for extensionless external media URLs. */
export function partitionCompositionMediaRefs(
  refs: number[],
  urls: string[],
  rows: AgentSnapshotIndexRow[],
): { stillMediaRefs: number[]; skippedVideoRefs: number[] } {
  const stillMediaRefs: number[] = [];
  const skippedVideoRefs: number[] = [];
  for (const ref of refs) {
    const row = rows[ref - 1];
    const video = row ? row.type === 'video' : /\.(mp4|mov|webm)(?:\?|$)/i.test(urls[ref - 1] || '');
    (video ? skippedVideoRefs : stillMediaRefs).push(ref);
  }
  return { stillMediaRefs, skippedVideoRefs };
}
