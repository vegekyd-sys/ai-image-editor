import type { SupabaseClient } from '@supabase/supabase-js';
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import sharp from 'sharp';
import { NANO_BANANA_3_ID } from './nano-banana-3-options';
import { parseImageDataUrl } from './models/image-data-url';
import { prepareProviderNanoBananaSvg, publishNanoBananaSvg } from './publish-nano-banana-3-svg';
import { publishNanoBanana3Layers } from './nano-banana-3-layer-design';
import { uploadImage } from './supabase/storage';

type Asset = {
  id: string;
  name: string;
  url: string;
  mimeType: 'image/png' | 'image/svg+xml';
};

type ProjectPublication =
  | { status: 'published'; id: string; snapshotId: string; url: string; posterUrl: string }
  | { status: 'failed'; id: string; message: string };

export interface DirectNanoBananaLayersInput {
  taskId: string;
  requestId: string;
  format: 'png' | 'svg';
  images: string[];
  svgPreview?: Buffer;
  sourceImage?: string;
  supplierCostUsd?: number;
  projectId?: string;
  independentParts?: Array<{ id: string; label: string }>;
}

function svgGroups(svg: Buffer) {
  const root = new DOMParser().parseFromString(svg.toString('utf8'), 'image/svg+xml').documentElement;
  const groups: Array<{ id: string; parentId: string | null }> = [];
  const stack: Array<{ node: XmlElement; parentId: string | null }> = root ? [{ node: root, parentId: null }] : [];
  let truncated = false;
  while (stack.length) {
    const { node, parentId } = stack.pop()!;
    if (node.localName === 'defs') continue;
    const id = node.localName === 'g' ? node.getAttribute('id') : null;
    // The original is the full tree. Keep the inline inventory below the MCP
    // response limit even for SVGs too complex for the canvas importer.
    if (id && (id.length > 200 || groups.length >= 2_500)) {
      truncated = true;
    } else if (id) {
      groups.push({ id, parentId });
    }
    const children = Array.from(node.childNodes).filter((child): child is XmlElement => child.nodeType === 1);
    for (const child of children.reverse()) stack.push({ node: child, parentId: id && id.length <= 200 ? id : parentId });
  }
  return { groups, groupsTruncated: truncated };
}

export async function deliverDirectNanoBananaLayers(input: DirectNanoBananaLayersInput & {
  supabase: SupabaseClient; userId: string; origin: string;
}) {
  const { images, format, taskId, requestId, projectId, supabase, userId } = input;
  const mode = { kind: 'image_layers', model: NANO_BANANA_3_ID, provider: 'google', requestId, taskId, format } as const;
  let project: ProjectPublication | undefined;
  const store = async (data: string, asset: Omit<Asset, 'url'>): Promise<Asset> => {
    const url = await uploadImage(supabase, userId, projectId ?? 'mcp-nano-banana-3', asset.name, data);
    if (!url) throw new Error(`Nano Banana 3 original could not be saved. Retain task ${taskId}; do not regenerate.`);
    return { ...asset, url };
  };
  const setProject = (published: { snapshotId: string; posterUrl: string }) => {
    if (!projectId) return;
    const url = new URL(`/projects/${projectId}?snapshot=${published.snapshotId}`, input.origin).toString();
    project = { status: 'published', id: projectId, snapshotId: published.snapshotId, url, posterUrl: published.posterUrl };
  };
  const failProject = () => {
    if (projectId) project = { status: 'failed', id: projectId, message: 'The original layer assets are available. The editable project canvas could not be saved.' };
  };

  if (format === 'png') {
    const root = parseImageDataUrl(images[0] ?? '');
    if (root?.mimeType !== 'image/png' || images.length < 2) throw new Error('Expected an ordered PNG layer stack.');
    const { width, height } = await sharp(Buffer.from(root.base64, 'base64')).metadata();
    if (!width || !height) throw new Error('The layer canvas dimensions are missing.');

    let urls: string[] | undefined;
    if (projectId) {
      try {
        if (!input.sourceImage || !input.supplierCostUsd) throw new Error('The source or usage is missing.');
        const published = await publishNanoBanana3Layers({ userId, projectId, taskId, images,
          supplierCostUsd: input.supplierCostUsd, sourceImage: input.sourceImage });
        urls = published.manifest.layers.map(layer => layer.url);
        setProject(published);
      } catch {
        failProject();
      }
    }
    const assets = await Promise.all(images.map(async (data, index) => {
      const asset = { id: `layer_${index}`, name: `${taskId}-layer-${index + 1}.png`, mimeType: 'image/png' as const };
      const url = urls?.[index];
      return url ? { ...asset, url } : store(data, asset);
    }));
    return { ...mode, canvas: { width, height }, assets, project,
      layers: assets.map(({ id }, z) => ({ id, z, x: 0, y: 0, width, height, role: z === 0 ? 'background' : 'foreground' })) };
  }

  const data = parseImageDataUrl(images[0] ?? '');
  if (data?.mimeType !== 'image/svg+xml') throw new Error('Expected the original layered SVG.');
  const bytes = Buffer.from(data.base64, 'base64');
  const asset = await store(images[0], { id: 'svg', name: `${taskId}.svg`, mimeType: 'image/svg+xml' });
  const prepared = await prepareProviderNanoBananaSvg(bytes, input.svgPreview, input.independentParts).catch(() => null);
  if (projectId && prepared) {
    try {
      setProject(await publishNanoBananaSvg({ supabase, userId, projectId, snapshotId: taskId, prepared, originalUrl: asset.url }));
    } catch {
      failProject();
    }
  } else if (projectId) {
    failProject();
  }
  return {
    ...mode,
    canvas: prepared ? { width: prepared.design.width, height: prepared.design.height } : undefined,
    assets: [asset],
    svg: {
      assetId: asset.id, ...svgGroups(bytes), compatibleCanvas: !!prepared,
      editables: prepared?.design.editables?.map(({ id, label, type, propKey }) => ({
        id, label, type, ...(type === 'text' ? { text: prepared.design.props?.[propKey] } : {}),
      })),
      missingParts: prepared?.missingParts,
    },
    project,
  };
}
