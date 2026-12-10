import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { getSupabaseAdmin } from './supabase/service';
import { buildLayerizeDesign, type LayerizeLayer, type LayerizeManifest } from './layerize-design';
import { renderLayerizeRasterPoster } from './layerize-poster';
import { readProviderImage } from './provider-image-preflight';
import { publishDesignSnapshot } from './publish-design';
import { validateDesign } from './design-harness';
import { normalizeDomain, parseImageDataUrl } from './supabase/storage';
import { writeFile } from './workspace';
import { retryIdempotentStorage } from './idempotent-storage-retry';

/** Publish Google's aligned PNG stack to the same editable canvas as existing split-image results. */
export async function publishNanoBanana3Layers(input: {
  userId: string;
  projectId: string;
  taskId: string;
  images: string[];
  sourceImage: string;
  supplierCostUsd: number;
}) {
  const { userId, projectId, taskId, images, supplierCostUsd, sourceImage } = input;
  const admin = getSupabaseAdmin();
  const parsedSource = parseImageDataUrl(sourceImage);
  const source = parsedSource ? Buffer.from(parsedSource.base64Data, 'base64') : await readProviderImage(sourceImage, 15 * 1024 * 1024);
  const folder = `${projectId}/layerize/${taskId}`;
  const pixels = new Map<number, Buffer>();
  const layers: LayerizeLayer[] = [];
  const storage = admin.storage.from('images');
  const save = async (name: string, bytes: Buffer, contentType: string) => {
    const path = `${userId}/workspace/${folder}/${name}`;
    const { error } = await retryIdempotentStorage(
      () => storage.upload(path, bytes, { contentType, upsert: true }),
      'nano-banana-layer-storage',
    );
    if (error) throw new Error('The generated layers could not be stored.');
    return normalizeDomain(storage.getPublicUrl(path).data.publicUrl);
  };

  for (const [z, data] of images.entries()) {
    const source = parseImageDataUrl(data);
    if (source?.mimeType !== 'image/png') throw new Error('Expected original PNG layers.');
    const bytes = Buffer.from(source.base64Data, 'base64');
    const { width, height } = await sharp(bytes).metadata();
    if (!width || !height) throw new Error('Missing layer dimensions.');
    pixels.set(z, bytes);
    layers.push({ z, name: z === 0 ? 'Background' : `Layer ${z}`, width, height, bounds: [0, 0, width, height],
      url: await save(`layer-${z}.png`, bytes, 'image/png') });
  }
  const [base] = layers;
  const manifest: LayerizeManifest = {
    version: 1, taskId, width: base.width, height: base.height,
    sourceSha256: createHash('sha256').update(source).digest('hex'), supplierCostUsd, layers,
  };
  const manifestPath = `${folder}/manifest.json`;
  const design = { ...buildLayerizeDesign(manifest), layerizeManifestPath: manifestPath };
  const validation = validateDesign(design);
  if (validation) throw new Error(validation);
  const poster = await renderLayerizeRasterPoster(manifest, pixels);
  const [posterUrl, manifestWrite] = await Promise.all([
    save('poster.jpg', poster, 'image/jpeg'),
    writeFile(manifestPath, JSON.stringify(manifest), admin, userId, 'application/json'),
  ]);
  if (!manifestWrite.success) throw new Error('The layer manifest could not be stored.');
  const published = await publishDesignSnapshot({ supabase: admin, userId, projectId, snapshotId: taskId, design,
    description: 'Layerized image', posterUrl, preserveExisting: true });
  return { ...published, design, manifest };
}
