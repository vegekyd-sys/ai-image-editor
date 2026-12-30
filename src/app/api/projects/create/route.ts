import { isEvolinkVideoSource } from '@/lib/evolink-video-source';
import { storeEvolinkVideo } from '@/lib/evolink-video-storage.server';
import { convertHeicToJpeg, isHeicImage } from '@/lib/external-image';
import { convertIcoToPng, isIcoImage, normalizeInlineIcon } from '@/lib/ico-image';
import { after, NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/api-auth';
import { uploadImage, uploadVideo, isPermanentUrl, parseOwnedStorageObject } from '@/lib/supabase/storage';
import { readAttributionCookie, sendMetaCapiEvent } from '@/lib/marketing/meta-capi';
import sharp from 'sharp';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VideoMeta } from '@/types';
import { probeVideoMetadata, probeVideoMetadataFromUrl } from '@/lib/video-metadata';

const IMAGE_PROBE_CONCURRENCY = 8;
const MAX_VIDEO_DURATION = 900;
const MAX_VIDEO_DURATION_TOLERANCE = 1;
const MAX_VIDEO_FRAME_PIXELS = 2_086_876;
const MAX_VIDEO_DIMENSION_PROBE_BYTES = 220 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validClientProjectId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function validIdempotencyKey(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= 200);
}

async function findOwnedProject(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<{ id: string } | null> {
  const { data, error } = await supabase
    .from('projects')
    .select('id')
    .eq('id', projectId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function formatSeconds(seconds: number): string {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1).replace(/\.0$/, '');
}

// Supabase can return HTTP 400 for missing keys. A HEAD request loses that distinction.
async function probeStoredImage(url: string, signal: AbortSignal) {
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-0' }, redirect: 'error', cache: 'no-store', signal,
    });
    if (res.status === 400) {
      const body = await res.json();
      if (body?.code === 'NoSuchKey' || (String(body?.statusCode) === '404' && body?.message === 'Object not found')) {
        return 'missing';
      }
    } else {
      await res.body?.cancel();
      if (res.status === 404) return 'missing';
      if (res.status === 200 || res.status === 206) return 'available';
    }
  } catch { /* Timeout, redirect, network error or invalid error payload. */ }
  return 'unverified';
}

async function checkStoredImages(urls: (string | undefined)[]) {
  const positions = new Map<string, number>();
  for (const [index, url] of urls.entries()) {
    if (!url || positions.has(url)) continue;
    const owned = parseOwnedStorageObject(url);
    if (owned?.pathname.startsWith('/storage/v1/object/public/images/')) positions.set(url, index + 1);
  }
  if (!positions.size) return;
  const signal = AbortSignal.timeout(5000);
  const entries = [...positions].map(([url, position]) => ({ url, position }));
  // Bound concurrency and the whole batch's wait, even for repeated or very large imports.
  for (let i = 0; i < entries.length; i += IMAGE_PROBE_CONCURRENCY) {
    const batch = entries.slice(i, i + IMAGE_PROBE_CONCURRENCY);
    const results = await Promise.all(batch.map(({ url }) => probeStoredImage(url, signal)));
    const missing = results.indexOf('missing');
    if (missing !== -1) {
      return NextResponse.json({
        code: 'IMAGE_NOT_FOUND',
        error: `Image ${batch[missing].position} was not found. Re-upload it or replace its URL and try again.`,
      }, { status: 400 });
    }
    const failed = results.indexOf('unverified');
    if (failed !== -1) {
      return NextResponse.json({
        code: 'IMAGE_CHECK_FAILED',
        error: `Image ${batch[failed].position} could not be verified. Please try again later.`,
      }, { status: 503 });
    }
  }
}

async function resolveImageUrl(
  url: string,
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<string> {
  if (isPermanentUrl(url)) {
    return url;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch image: ${res.status}`);
  const input = Buffer.from(await res.arrayBuffer());
  const icon = isIcoImage(input);
  const buffer = icon ? await convertIcoToPng(input) : isHeicImage(input) ? await convertHeicToJpeg(input) : input;
  const pipeline = sharp(buffer, { failOn: 'error' })
    .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true });
  const metadata = await sharp(buffer, { failOn: 'error' }).metadata();
  const preserveAlpha = icon || Boolean(metadata.hasAlpha);
  const normalized = preserveAlpha
    ? await pipeline.png({ compressionLevel: 9 }).toBuffer()
    : await pipeline.jpeg({ quality: 92 }).toBuffer();
  const mimeType = preserveAlpha ? 'image/png' : 'image/jpeg';
  const extension = preserveAlpha ? 'png' : 'jpg';
  const base64 = `data:${mimeType};base64,${normalized.toString('base64')}`;
  const filename = `snapshot-${crypto.randomUUID()}.${extension}`;
  const storageUrl = await uploadImage(supabase, userId, projectId, filename, base64);
  if (!storageUrl) throw new Error('Failed to store normalized image');
  return storageUrl;
}

async function fillMissingVideoMetadata(
  videoUrl: string,
  current: { width?: number; height?: number; duration?: number },
): Promise<{ width?: number; height?: number; duration?: number }> {
  if (current.width && current.height && current.duration) return current;
  const probed = await probeVideoMetadataFromUrl(videoUrl, MAX_VIDEO_DIMENSION_PROBE_BYTES);
  return { width: probed?.width ?? current.width, height: probed?.height ?? current.height, duration: probed?.duration ?? current.duration };
}

function resolveMarketingSourceUrl(req: NextRequest, attribution: Record<string, unknown>): string {
  const landingPath = typeof attribution.landing_path === 'string' ? attribution.landing_path : '';
  if (landingPath.startsWith('/')) {
    try {
      return new URL(landingPath, req.url).toString();
    } catch {}
  }
  return req.headers.get('referer') || req.url;
}

async function sendCustomizeProductCapi(
  req: NextRequest,
  input: {
    userId: string;
    projectId: string;
    metaEventId?: string;
    skillId?: string;
    hasPrompt?: boolean;
  },
) {
  if (!input.metaEventId) return;
  const attribution = readAttributionCookie(req.cookies.get('mkr_attribution')?.value);
  const skillId = input.skillId || (typeof attribution.skill_id === 'string' ? attribution.skill_id : undefined);
  await sendMetaCapiEvent({
    eventName: 'CustomizeProduct',
    eventId: input.metaEventId,
    userId: input.userId,
    request: req,
    eventSourceUrl: resolveMarketingSourceUrl(req, attribution),
    customData: {
      ...attribution,
      project_id: input.projectId,
      skill_id: skillId,
      content_type: 'project',
      content_name: skillId || 'custom_project',
      has_prompt: Boolean(input.hasPrompt),
    },
  });
}

function sendCustomizeProductCapiAfter(
  req: NextRequest,
  input: {
    userId: string;
    projectId: string;
    metaEventId?: string;
    skillId?: string;
    hasPrompt?: boolean;
  },
) {
  if (!input.metaEventId) return;
  after(async () => {
    try {
      await sendCustomizeProductCapi(req, input);
    } catch (error) {
      console.warn('[projects/create] Meta CAPI event failed:', error);
    }
  });
}

async function importTemporaryVideos(admin: SupabaseClient, userId: string, videos: string[]) {
  const saved = new Map<string, string>();
  for (const url of new Set(videos)) {
    if (!isEvolinkVideoSource(url)) continue;
    try {
      saved.set(url, await storeEvolinkVideo(admin, userId, url));
    } catch {
      return NextResponse.json({ error: 'Could not save the video original. Check source availability and retry the import.' }, { status: 502 });
    }
  }
  return saved;
}

/**
 * POST /api/projects/create — Create a new project with an initial image.
 *
 * Accepts imageUrl (preferred) or imageBase64. Creates project + first snapshot.
 * Returns { projectId, snapshotId, imageUrl }.
 */
export async function POST(req: NextRequest) {
  try {
    const authResult = await authenticateRequest(req);
    if ('error' in authResult) return authResult.error;
    const { userId, supabase } = authResult.auth;

    const {
      imageUrl,
      imageBase64,
      imageUrls,
      imageBase64s,
      videoUrls,
      videoMetas,
      title,
      _addToProject,
      metaEventId,
      skillId: marketingSkillId,
      hasPrompt: marketingHasPrompt,
      clientProjectId,
      idempotencyKey,
    } = await req.json();

    if (clientProjectId !== undefined && !validClientProjectId(clientProjectId)) {
      return NextResponse.json({ error: 'clientProjectId must be a valid UUID' }, { status: 400 });
    }
    if (!validIdempotencyKey(idempotencyKey)) {
      return NextResponse.json({ error: 'Invalid idempotencyKey' }, { status: 400 });
    }

    // Support single or multiple images
    const urls: (string | undefined)[] = imageUrls || (imageUrl ? [imageUrl] : []);
    const base64s: (string | undefined)[] = imageBase64s || (imageBase64 ? [imageBase64] : []);
    const imageCount = Math.max(urls.length, base64s.length);
    const videos: string[] = videoUrls || [];
    const providedVideoMetas: Array<{ duration?: number; width?: number; height?: number } | null> = Array.isArray(videoMetas) ? videoMetas : [];

    // Add images/videos to existing project (used by CLI chat --image / --video)
    if (_addToProject && (imageCount > 0 || videos.length > 0)) {
      const existingProjectId = _addToProject as string;
      if (!validClientProjectId(existingProjectId)) {
        return NextResponse.json({ error: '_addToProject must be a valid UUID' }, { status: 400 });
      }
      const ownedProject = await findOwnedProject(supabase, userId, existingProjectId);
      if (!ownedProject) {
        return NextResponse.json({ error: 'Project not found' }, { status: 404 });
      }
      const imageError = await checkStoredImages(urls);
      if (imageError) return imageError;
      const savedVideos = await importTemporaryVideos(supabase, userId, videos);
      if (savedVideos instanceof NextResponse) return savedVideos;
      // Atomic sort_order allocation
      const { data: startSort, error: sortError } = await supabase.rpc('next_sort_order', { p_project_id: existingProjectId });
      if (sortError) throw sortError;
      let sortOrder = startSort ?? 0;

      const snapshots: { snapshotId: string; imageUrl: string; type?: string }[] = [];
      for (let i = 0; i < imageCount; i++) {
        let finalUrl = urls[i] ? await resolveImageUrl(urls[i]!, supabase, userId, existingProjectId) : undefined;
        if (!finalUrl && base64s[i]) {
          const snapId = crypto.randomUUID();
          const filename = `snapshot-${snapId}.jpg`;
          finalUrl = await uploadImage(supabase, userId, existingProjectId, filename, await normalizeInlineIcon(base64s[i]!)) || undefined;
          if (!finalUrl) continue;
        }
        if (!finalUrl) continue;
        const snapshotId = crypto.randomUUID();
        const { error: snapshotError } = await supabase.from('snapshots').insert({
          id: snapshotId, project_id: existingProjectId, image_url: finalUrl,
          tips: [], message_id: '', sort_order: sortOrder++,
        });
        if (snapshotError) throw snapshotError;
        snapshots.push({ snapshotId, imageUrl: finalUrl });
      }

      // Add video snapshots
      for (let videoIndex = 0; videoIndex < videos.length; videoIndex++) {
        const videoUrl = videos[videoIndex];
        const providedMeta = providedVideoMetas[videoIndex] || null;
        if (providedMeta?.duration && providedMeta.duration > MAX_VIDEO_DURATION + MAX_VIDEO_DURATION_TOLERANCE) {
          return NextResponse.json({ error: `Video too long (${formatSeconds(providedMeta.duration)}s). Maximum ${MAX_VIDEO_DURATION}s, with ${MAX_VIDEO_DURATION_TOLERANCE}s metadata tolerance.` }, { status: 400 });
        }
        if (providedMeta?.width && providedMeta?.height && providedMeta.width * providedMeta.height > MAX_VIDEO_FRAME_PIXELS) {
          return NextResponse.json({ error: `Video resolution too high (${providedMeta.width}x${providedMeta.height}). Maximum is <=1080p.` }, { status: 400 });
        }
        const snapshotId = crypto.randomUUID();
        let permanentUrl = savedVideos.get(videoUrl) ?? videoUrl;
        let width: number | undefined = providedMeta?.width;
        let height: number | undefined = providedMeta?.height;
        let duration: number | undefined = providedMeta?.duration;

        // Fetch + upload to our Storage if external URL
        if (!savedVideos.has(videoUrl) && !isPermanentUrl(videoUrl)) {
          try {
            const res = await fetch(videoUrl);
            if (res.ok) {
              const buffer = new Uint8Array(await res.arrayBuffer());
              try {
                const meta = probeVideoMetadata(buffer);
                width = meta.width ?? width; height = meta.height ?? height; duration = meta.duration ?? duration;
              } catch { /* non-fatal */ }
              const uploaded = await uploadVideo(supabase, userId, existingProjectId, snapshotId, buffer);
              if (uploaded) permanentUrl = uploaded;
            }
          } catch { /* use original URL */ }
        }
        ({ width, height, duration } = await fillMissingVideoMetadata(permanentUrl, { width, height, duration }));

        // Extract poster frame from video
        let posterUrl = '';
        try {
          const { extractVideoPoster } = await import('@/lib/video-poster');
          const posterBuffer = await extractVideoPoster(permanentUrl);
          const posterPath = `${userId}/${existingProjectId}/posters/${snapshotId}.jpg`;
          const { error: posterErr } = await supabase.storage.from('images').upload(posterPath, posterBuffer, { contentType: 'image/jpeg', upsert: true });
          if (!posterErr) {
            const { data: urlData } = supabase.storage.from('images').getPublicUrl(posterPath);
            posterUrl = urlData?.publicUrl || '';
          }
        } catch (e) {
          console.warn('Video poster extraction failed:', e);
        }

        const videoMeta: VideoMeta = {
          origin: 'source-upload',
          taskId: null, videoUrl: permanentUrl, ...(savedVideos.has(videoUrl) ? { providerUrl: videoUrl } : {}), prompt: '',
          sourceSnapshotIds: [], sourceUrls: [],
          status: 'completed', duration: duration ?? null, model: 'upload',
          createdAt: new Date().toISOString(), width, height,
        };
        await supabase.from('snapshots').insert({
          id: snapshotId, project_id: existingProjectId, image_url: posterUrl,
          tips: [], message_id: '', sort_order: sortOrder++,
          type: 'video', video_meta: videoMeta,
        });
        snapshots.push({ snapshotId, imageUrl: posterUrl || permanentUrl, type: 'video' });
      }

      return NextResponse.json({ projectId: existingProjectId, snapshots });
    }

    // Text-to-image: no images/videos, just create empty project (agent will generate)
    if (imageCount === 0 && videos.length === 0) {
      const projectId = clientProjectId || crypto.randomUUID();
      if (clientProjectId) {
        const existing = await findOwnedProject(supabase, userId, projectId);
        if (existing) {
          return NextResponse.json({
            projectId,
            snapshots: [],
            projectUrl: `https://www.makaron.app/projects/${projectId}`,
            idempotent: true,
          });
        }
      }
      const { error: projectError } = await supabase.from('projects').insert({ id: projectId, user_id: userId, title: title || 'Untitled', timeline_version: 2 });
      if (projectError) {
        if (clientProjectId && projectError.code === '23505') {
          const existing = await findOwnedProject(supabase, userId, projectId);
          if (existing) {
            return NextResponse.json({
              projectId,
              snapshots: [],
              projectUrl: `https://www.makaron.app/projects/${projectId}`,
              idempotent: true,
            });
          }
          return NextResponse.json({ error: 'Project ID already exists' }, { status: 409 });
        }
        return NextResponse.json({ error: projectError.message }, { status: 500 });
      }
      sendCustomizeProductCapiAfter(req, {
        userId,
        projectId,
        metaEventId,
        skillId: marketingSkillId,
        hasPrompt: marketingHasPrompt,
      });
      return NextResponse.json({
        projectId,
        snapshots: [],
        projectUrl: `https://www.makaron.app/projects/${projectId}`,
        idempotent: false,
      });
    }

    const imageError = await checkStoredImages(urls);
    if (imageError) return imageError;

    // Create project
    const projectId = clientProjectId || crypto.randomUUID();
    const savedVideos = await importTemporaryVideos(supabase, userId, videos);
    if (savedVideos instanceof NextResponse) return savedVideos;
    const { error: projectError } = await supabase.from('projects').insert({
      id: projectId,
      user_id: userId,
      title: title || 'Untitled',
      timeline_version: 2,
    });
    if (projectError) {
      return NextResponse.json({ error: projectError.message }, { status: 500 });
    }
    sendCustomizeProductCapiAfter(req, {
      userId,
      projectId,
      metaEventId,
      skillId: marketingSkillId,
      hasPrompt: marketingHasPrompt,
    });

    // Create snapshots for each image
    let sortOrder = 0;
    const snapshots: { snapshotId: string; imageUrl: string; type?: string }[] = [];
    for (let i = 0; i < imageCount; i++) {
      let finalUrl = urls[i] ? await resolveImageUrl(urls[i]!, supabase, userId, projectId) : undefined;
      if (!finalUrl && base64s[i]) {
        const snapId = crypto.randomUUID();
        const filename = `snapshot-${snapId}.jpg`;
        finalUrl = await uploadImage(supabase, userId, projectId, filename, await normalizeInlineIcon(base64s[i]!)) || undefined;
        if (!finalUrl) continue;
      }
      if (!finalUrl) continue;

      const snapshotId = crypto.randomUUID();
      const { error: snapError } = await supabase.from('snapshots').insert({
        id: snapshotId,
        project_id: projectId,
        image_url: finalUrl,
        tips: [],
        message_id: '',
        sort_order: sortOrder++,
      });
      if (!snapError) {
        snapshots.push({ snapshotId, imageUrl: finalUrl });
      }
    }

    // Create video snapshots
    for (let videoIndex = 0; videoIndex < videos.length; videoIndex++) {
      const videoUrl = videos[videoIndex];
      const providedMeta = providedVideoMetas[videoIndex] || null;
      if (providedMeta?.duration && providedMeta.duration > MAX_VIDEO_DURATION + MAX_VIDEO_DURATION_TOLERANCE) {
        return NextResponse.json({ error: `Video too long (${formatSeconds(providedMeta.duration)}s). Maximum ${MAX_VIDEO_DURATION}s, with ${MAX_VIDEO_DURATION_TOLERANCE}s metadata tolerance.` }, { status: 400 });
      }
      if (providedMeta?.width && providedMeta?.height && providedMeta.width * providedMeta.height > MAX_VIDEO_FRAME_PIXELS) {
        return NextResponse.json({ error: `Video resolution too high (${providedMeta.width}x${providedMeta.height}). Maximum is <=1080p.` }, { status: 400 });
      }
      const snapshotId = crypto.randomUUID();
      let permanentUrl = savedVideos.get(videoUrl) ?? videoUrl;
      let width: number | undefined = providedMeta?.width;
      let height: number | undefined = providedMeta?.height;
      let duration: number | undefined = providedMeta?.duration;

      if (!savedVideos.has(videoUrl) && !isPermanentUrl(videoUrl)) {
        try {
          const res = await fetch(videoUrl);
          if (res.ok) {
            const buffer = new Uint8Array(await res.arrayBuffer());
            try {
              const meta = probeVideoMetadata(buffer);
              width = meta.width ?? width; height = meta.height ?? height; duration = meta.duration ?? duration;
            } catch { /* non-fatal */ }
            const uploaded = await uploadVideo(supabase, userId, projectId, snapshotId, buffer);
            if (uploaded) permanentUrl = uploaded;
          }
        } catch { /* use original URL */ }
      }
      ({ width, height, duration } = await fillMissingVideoMetadata(permanentUrl, { width, height, duration }));

      // Extract poster frame
      let posterUrl = '';
      try {
        const { extractVideoPoster } = await import('@/lib/video-poster');
        const posterBuffer = await extractVideoPoster(permanentUrl);
        const posterPath = `${userId}/${projectId}/posters/${snapshotId}.jpg`;
        const { error: posterErr } = await supabase.storage.from('images').upload(posterPath, posterBuffer, { contentType: 'image/jpeg', upsert: true });
        if (!posterErr) {
          const { data: urlData } = supabase.storage.from('images').getPublicUrl(posterPath);
          posterUrl = urlData?.publicUrl || '';
        }
      } catch (e) {
        console.warn('Video poster extraction failed:', e);
      }

      const videoMeta: VideoMeta = {
        origin: 'source-upload',
        taskId: null, videoUrl: permanentUrl, ...(savedVideos.has(videoUrl) ? { providerUrl: videoUrl } : {}), prompt: '',
        sourceSnapshotIds: [], sourceUrls: [],
        status: 'completed', duration: duration ?? null, model: 'upload',
        createdAt: new Date().toISOString(), width, height,
      };
      const { error: snapError } = await supabase.from('snapshots').insert({
        id: snapshotId, project_id: projectId, image_url: posterUrl,
        tips: [], message_id: '', sort_order: sortOrder++,
        type: 'video', video_meta: videoMeta,
      });
      if (!snapError) {
        snapshots.push({ snapshotId, imageUrl: posterUrl || permanentUrl, type: 'video' });
      }
    }

    // Update project cover with first image (prefer non-video)
    const coverSnap = snapshots.find(s => !s.type) || snapshots[0];
    if (coverSnap) {
      await supabase.from('projects').update({
        cover_url: coverSnap.imageUrl,
      }).eq('id', projectId);
    }

    return NextResponse.json({
      projectId,
      snapshots,
      projectUrl: `https://www.makaron.app/projects/${projectId}`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
