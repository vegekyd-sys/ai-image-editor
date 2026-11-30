const VIDEO_URL_RE = /https?:\/\/\S+\.(?:mp4|mov|webm)(?:[^\s<)]*)?/gi;
const INLINE_MEDIA_NAV_MARKER_RE = /(?:^|\n)(?:anim|snap):([A-Za-z0-9_-]+)(?=\n|$)/g;

interface InlineVideoSnapshot {
  id: string;
  videoMeta?: {
    videoUrl?: string | null;
  };
}

function stripTrailingPunctuation(url: string): string {
  return url.replace(/[),.;!?]+$/g, '');
}

export function isProviderIntermediateVideoUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'api.evolink.ai' || host.endsWith('.evolink.ai');
  } catch {
    return false;
  }
}

export function extractRenderableInlineVideoUrl(text: string): string | null {
  for (const match of text.matchAll(VIDEO_URL_RE)) {
    const url = stripTrailingPunctuation(match[0]);
    if (!isProviderIntermediateVideoUrl(url)) return url;
  }
  return null;
}

export function removeRenderableInlineVideoUrls(text: string): string {
  return text.replace(VIDEO_URL_RE, (raw, offset: number) => {
    if (text.slice(Math.max(0, offset - 2), offset) === '](') return raw;
    const url = stripTrailingPunctuation(raw);
    if (!isProviderIntermediateVideoUrl(url)) {
      return raw.slice(url.length);
    }
    return raw;
  });
}

export function removeAllInlineVideoUrls(text: string): string {
  return text.replace(VIDEO_URL_RE, (raw, offset: number) => {
    if (text.slice(Math.max(0, offset - 2), offset) === '](') return raw;
    const url = stripTrailingPunctuation(raw);
    return raw.slice(url.length);
  });
}

export function removeInlineMediaNavigationMarkers(text: string): string {
  return text.replace(INLINE_MEDIA_NAV_MARKER_RE, '').replace(/\n{3,}/g, '\n\n');
}

export function extractInlineMediaNavigationId(text: string): string | undefined {
  INLINE_MEDIA_NAV_MARKER_RE.lastIndex = 0;
  return INLINE_MEDIA_NAV_MARKER_RE.exec(text)?.[1];
}

export function resolveInlineVideoCandidate<T extends InlineVideoSnapshot>(
  content: string,
  snapshots: T[],
): { url: string; navId?: string; videoSnap?: T | null; source: 'snapshot' | 'text' } | null {
  const navId = extractInlineMediaNavigationId(content);
  const videoSnap = navId ? snapshots.find(s => s.id === navId) : null;
  const snapshotVideoUrl = videoSnap?.videoMeta?.videoUrl || undefined;

  if (snapshotVideoUrl) {
    return { url: snapshotVideoUrl, navId, videoSnap, source: 'snapshot' };
  }

  const textVideoUrl = extractRenderableInlineVideoUrl(content);
  if (!textVideoUrl) return null;
  const matched = videoSnap || snapshots.find(s => s.videoMeta?.videoUrl === textVideoUrl);
  return { url: textVideoUrl, navId: navId ?? matched?.id, videoSnap: matched, source: 'text' };
}
