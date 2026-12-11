import { type DesignPayload, type Snapshot } from '@/types';
import { getOptimizedUrl, getThumbnailUrl } from '@/lib/supabase/storage';
import { snapFromTimeline } from './timeline-utils';
import { isFixedCanvasDesign } from './design-layer-state';
import { getDecodedImageSize } from '@/lib/image/presentation';

export function shouldAutoFetchSnapshotTips(snapshot: Snapshot | undefined, readOnly = false): boolean {
  return !!snapshot && !readOnly && snapshot.tips.length === 0 && snapshot.type !== 'video'
    && (!snapshot.designPath || !!snapshot.design)
    && !snapshot.design?.animation && !isFixedCanvasDesign(snapshot.design);
}

export const VIDEO_TIMELINE_SENTINEL = '__VIDEO__';
export const VIDEO_PLACEHOLDER_IMAGE = '/video-placeholder.png';

export function getInitialEditorViewMode({
  isDesktop,
  hasGuiContent,
}: {
  isDesktop: boolean;
  hasGuiContent: boolean;
}): 'gui' | 'cui' {
  return !isDesktop && !hasGuiContent ? 'cui' : 'gui';
}

export function getSnapshotTimelineImage(
  snapshot: Snapshot | undefined,
  snapshotIndex: number,
  viewIndex: number,
): string {
  if (!snapshot) return '';

  // IndexedDB/base64 cache should win: it is already local and avoids network cost.
  if (snapshot.image && !snapshot.image.startsWith('http')) return snapshot.image;

  const url = snapshot.image || snapshot.imageUrl || '';
  if (!url) return '';

  // Published design posters are already compressed JPEGs. Reuse the same URL in
  // canvas and CUI rather than waiting for another cold image transformation.
  if ((snapshot.design || snapshot.designPath) && /\.jpe?g(?:[?#]|$)/i.test(url)) return url;

  // Current snapshot and neighbors: high-quality WebP. Distant snapshots: thumbnail.
  if (Math.abs(snapshotIndex - viewIndex) <= 1) return getOptimizedUrl(url);
  return getThumbnailUrl(url, 800, 75);
}

export function getChatImagePreview(snapshot: Snapshot | undefined, source: string, isPanel?: boolean): string {
  if (snapshot?.design || snapshot?.designPath) return getSnapshotTimelineImage(snapshot, 0, 0);
  if (snapshot?.previewDisplayImage) return snapshot.previewDisplayImage;
  const image = snapshot?.image || source;
  if (!image.startsWith('http')) return image;
  const canvasSource = getOptimizedUrl(image);
  if (getDecodedImageSize(canvasSource)) return canvasSource;
  return getThumbnailUrl(source || image, isPanel ? 680 : 1024, 75, 2000, 'contain');
}

export function buildImageTimeline({
  snapshots,
  draftImage,
  draftParentIndex,
  hasAnyAnimation,
  viewIndex,
}: {
  snapshots: Snapshot[];
  draftImage: string | null;
  draftParentIndex: number | null;
  hasAnyAnimation: boolean;
  viewIndex: number;
}): string[] {
  const timeline = snapshots.map((snapshot, index) =>
    getSnapshotTimelineImage(snapshot, index, viewIndex),
  );

  if (draftImage !== null && draftParentIndex !== null) {
    timeline.splice(draftParentIndex + 1, 0, draftImage);
  }

  if (hasAnyAnimation) timeline.push(VIDEO_TIMELINE_SENTINEL);
  return timeline;
}

export function buildDesignsMap(
  snapshots: Snapshot[],
  draftParentIndex: number | null,
): Map<number, DesignPayload> {
  const map = new Map<number, DesignPayload>();
  const hasDraft = draftParentIndex !== null;

  snapshots.forEach((snapshot, snapshotIndex) => {
    if (!snapshot.design) return;
    const timelineIndex = hasDraft && snapshotIndex > draftParentIndex ? snapshotIndex + 1 : snapshotIndex;
    map.set(timelineIndex, snapshot.design);
  });

  return map;
}

export function shouldShowCanvasPlaceholder({
  timeline,
  viewIndex,
  isViewingVideoV2,
  hasRenderableDesign,
}: {
  timeline: string[];
  viewIndex: number;
  isViewingVideoV2: boolean;
  hasRenderableDesign: boolean;
}): boolean {
  const currentEntry = timeline[viewIndex] ?? timeline[0] ?? '';
  return timeline.length === 0
    || (timeline.length === 1 && !currentEntry && !isViewingVideoV2 && !hasRenderableDesign);
}

export function getNearbyOptimizedPreloadUrls(
  snapshots: Snapshot[],
  viewIndex: number,
): string[] {
  return [viewIndex, viewIndex - 2, viewIndex - 1, viewIndex + 1, viewIndex + 2]
    .filter(index => index >= 0 && index < snapshots.length)
    .filter(index => !snapshots[index].image || snapshots[index].image.startsWith('http'))
    .map(index => getSnapshotTimelineImage(snapshots[index], index, viewIndex))
    .filter(Boolean);
}

export function getPreviousImageForCompare({
  snapshots,
  viewIndex,
  draftParentIndex,
  isViewingDraft,
}: {
  snapshots: Snapshot[];
  viewIndex: number;
  draftParentIndex: number | null;
  isViewingDraft: boolean;
}): string | undefined {
  let snapshot: Snapshot | undefined;

  if (isViewingDraft && draftParentIndex !== null) {
    snapshot = snapshots[draftParentIndex];
  } else {
    const snapshotIndex = snapFromTimeline(viewIndex, draftParentIndex) ?? 0;
    if (snapshotIndex > 0) snapshot = snapshots[snapshotIndex - 1];
  }

  if (!snapshot) return undefined;
  if (snapshot.image && !snapshot.image.startsWith('http')) return snapshot.image;

  const url = snapshot.image || snapshot.imageUrl || '';
  if (!url) return undefined;
  return getOptimizedUrl(url);
}
