import sharp from 'sharp';
import type { SupabaseClient } from '@supabase/supabase-js';
import { separateSvgSublayer } from './editor/svg-sublayers.server';
import { NANO_BANANA_3_SVG_MAX_BYTES } from './nano-banana-3-options';
import { buildNanoBananaSvgDesign } from './nano-banana-3-svg-design';
import { SVG_CANVAS_DESCRIPTION, SVG_CANVAS_ORIGINAL_PROP } from './editor/svg-canvas-design';
import { publishDesignSnapshot } from './publish-design';
import { uploadImage } from './supabase/storage';

export async function prepareNanoBananaSvg(bytes: Buffer, preview?: Buffer,
  independentParts: ReadonlyArray<{ id: string; label: string }> = [], maxBytes?: number) {
  const imported = await buildNanoBananaSvgDesign(bytes, maxBytes);
  const { original } = imported;
  let design = imported.design;
  const separatedParts: string[] = [];
  const missingParts: string[] = [];
  for (const part of independentParts) {
    const result = separateSvgSublayer(design, part.id, part.label);
    if (!result) {
      missingParts.push(part.label);
      continue;
    }
    design = result.design;
    separatedParts.push(part.label);
  }
  const renderPoster = (input: sharp.Sharp) => input.flatten({ background: '#fff' }).jpeg({ quality: 92 }).toBuffer();
  let poster: Buffer | undefined;
  if (preview) {
    const input = sharp(preview, { limitInputPixels: 4_300_000 });
    const meta = await input.metadata().catch(() => null);
    if (meta?.format === 'png' && meta.width === design.width && meta.height === design.height) {
      poster = await renderPoster(input).catch(() => undefined);
    }
  }
  poster ??= await renderPoster(sharp(original, { limitInputPixels: 4_300_000 }));
  return { original, design, poster, separatedParts, missingParts };
}

export async function publishNanoBananaSvg(input: {
  supabase: SupabaseClient; userId: string; projectId: string; snapshotId: string;
  prepared: Awaited<ReturnType<typeof prepareNanoBananaSvg>>; originalUrl?: string;
}) {
  const { supabase, userId, projectId, snapshotId, prepared } = input;
  const [posterUrl, originalUrl] = await Promise.all([
    uploadImage(supabase, userId, projectId, `nano-svg-${snapshotId}-poster.jpg`, `data:image/jpeg;base64,${prepared.poster.toString('base64')}`),
    input.originalUrl ?? uploadImage(supabase, userId, projectId, `nano-svg-${snapshotId}-original.svg`, `data:image/svg+xml;base64,${prepared.original.toString('base64')}`),
  ]);
  if (!posterUrl || !originalUrl) throw new Error('The SVG canvas assets could not be stored.');
  const design = { ...prepared.design, props: { ...prepared.design.props, [SVG_CANVAS_ORIGINAL_PROP]: originalUrl } };
  const published = await publishDesignSnapshot({ supabase, userId, projectId, snapshotId, design,
    description: SVG_CANVAS_DESCRIPTION, posterUrl, preserveExisting: true });
  return { ...published, design, originalUrl };
}

export function prepareProviderNanoBananaSvg(bytes: Buffer, preview?: Buffer,
  independentParts?: ReadonlyArray<{ id: string; label: string }>) {
  return prepareNanoBananaSvg(bytes, preview, independentParts, NANO_BANANA_3_SVG_MAX_BYTES);
}
