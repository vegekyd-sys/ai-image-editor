import sharp from 'sharp';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildNanoBananaSvgDesign } from './nano-banana-3-svg-design';
import { SVG_CANVAS_DESCRIPTION, SVG_CANVAS_ORIGINAL_PROP } from './editor/svg-canvas-design';
import { publishDesignSnapshot } from './publish-design';
import { uploadImage } from './supabase/storage';

export async function prepareNanoBananaSvg(bytes: Buffer) {
  const { original, design } = await buildNanoBananaSvgDesign(bytes);
  const poster = await sharp(original, { limitInputPixels: 4_300_000 }).flatten({ background: '#fff' })
    .jpeg({ quality: 92 }).toBuffer();
  return { original, design, poster };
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
