function sceneAssetMediaUrl(source: string): URL | undefined {
  try {
    const url = new URL(source);
    if ((url.origin === 'https://scenes-ai.com' || url.origin === 'https://www.scenes-ai.com')
      && !url.username && !url.password && /^\/v1\/assets\/[^/]+\/media$/.test(url.pathname)) {
      return url;
    }
  } catch { /* Relative and local media use their own delivery paths. */ }
}

export function getSceneImagePreviewUrl(source: string, size: 'thumb' | 'canvas'): string | undefined {
  const url = sceneAssetMediaUrl(source);
  if (!url) return;
  url.searchParams.delete('download');
  url.searchParams.set('preview', size);
  return url.href;
}

export function getSceneImageDownloadUrl(source: string): string | undefined {
  const url = sceneAssetMediaUrl(source);
  if (!url) return;
  url.searchParams.delete('preview');
  url.searchParams.set('download', 'true');
  return url.href;
}
