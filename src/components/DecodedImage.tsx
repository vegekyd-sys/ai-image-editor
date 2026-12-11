'use client';
import { useState, type ImgHTMLAttributes } from 'react';
import { getDecodedImageSize } from '@/lib/image/presentation';

export function getLoadedImageSource(container: HTMLElement): string | undefined {
  const image = container.querySelector('img');
  if (image?.complete && image.naturalWidth > 0) return image.currentSrc || image.src;
}

/** Let the browser paint the card as soon as its own image is ready. */
export default function DecodedImage({ src, fallbackSrc, alt = '', style, onError, ...rest }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src?: string; fallbackSrc?: string }) {
  const [failedSource, setFailedSource] = useState<string>();
  const sourceCanFallBack = Boolean(fallbackSrc && fallbackSrc !== src);
  const source = sourceCanFallBack && failedSource === src ? fallbackSrc : src;
  const size = source ? getDecodedImageSize(source) : undefined;
  return <img {...rest} alt={alt} src={source} decoding="async" fetchPriority="high"
    onError={event => {
      if (sourceCanFallBack && source === src) setFailedSource(src);
      onError?.(event);
    }}
    style={{ ...style, ...(size ? { aspectRatio: `${size.width}/${size.height}` } : {}) }} />;
}
