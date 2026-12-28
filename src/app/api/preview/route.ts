import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { parseImageDataUrl, uploadImage } from '@/lib/supabase/storage';
import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { generateImage } from '@/lib/model-router';
import { planImageGeneration } from '@/lib/image-model-capabilities';
import { TIPS_IMAGE_ID } from '@/lib/nano-banana-routing';
import { requireCredits, deductByTokens, deductCredits, isBillingEnabled } from '@/lib/billing/credits';
import { NanoBanana3RequestError } from '@/lib/models/nano-banana-3';
import { imageAdmissionCredits } from '@/lib/billing/image-pricing';
import { imagePricingInput } from '@/lib/billing/image-pricing-policy';
import { getToolPrice } from '@/lib/billing/pricing';
import { FREE_MEDIA_ENABLED } from '@/lib/free-media-policy';

export const maxDuration = 120;

const ORIGINAL_UPLOAD_TIMEOUT_MS = 20_000;
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function previewDisplayImage(image: string): Promise<string | undefined> {
  const parsed = parseImageDataUrl(image);
  if (!parsed || !['image/png', 'image/jpeg', 'image/webp'].includes(parsed.mimeType)) return;
  try {
    const webp = await sharp(Buffer.from(parsed.base64Data, 'base64'), { limitInputPixels: 40_000_000 })
      .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88, effort: 2, alphaQuality: 100 })
      .toBuffer();
    const encoded = webp.toString('base64');
    if (encoded.length < parsed.base64Data.length) return 'data:image/webp;base64,' + encoded;
  } catch {
    // The original can still be delivered if a display conversion fails.
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const { image, editPrompt, aspectRatio, background, category, isNsfw, projectId } = await req.json();

    if (!image || !editPrompt) {
      return new Response(
        JSON.stringify({ error: 'image and editPrompt are required' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (background !== undefined && !['auto', 'opaque', 'transparent'].includes(background)) {
      return new Response(
        JSON.stringify({ error: 'background must be auto, opaque, or transparent' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (projectId !== undefined) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) {
        return Response.json({ error: 'Invalid project ID' }, { status: 400 });
      }
      const { data: project, error } = await supabase.from('projects')
        .select('id').eq('id', projectId).eq('user_id', user.id).maybeSingle();
      if (error) return Response.json({ error: 'Project could not be verified' }, { status: 503 });
      if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
    }

    // Only an explicit project safety flag can bypass Nano Banana 3. Category,
    // transparency and legacy Preview overrides never select a different model.
    const model = isNsfw === true ? 'qwen-spicy' : TIPS_IMAGE_ID;
    const routePlan = planImageGeneration({ image, prompt: editPrompt, aspectRatio, background, category, isNsfw: isNsfw === true, model });
    if (routePlan.model === TIPS_IMAGE_ID && await isBillingEnabled()) {
      let credits: number;
      try {
        credits = await imageAdmissionCredits(routePlan.model, imagePricingInput(routePlan.request));
      } catch {
        return Response.json({ error: 'Nano Banana 3 pricing is not configured.', code: 'pricing_unavailable' }, { status: 503 });
      }
      const check = await requireCredits(user.id, credits);
      if (!check.ok) return check.response;
    } else if (routePlan.model === 'qwen-spicy') {
      const toolName = 'edit_image_qwen-spicy';
      const price = await getToolPrice(toolName);
      if (!price) return Response.json({ error: `${toolName} pricing is unavailable`, code: 'pricing_unavailable' }, { status: 503 });
      const check = await requireCredits(user.id, price.isFree ? 0 : price.credits);
      if (!check.ok) return check.response;
    }

    // Mock only the provider. The free-media acceptance path still bills and delivers normally.
    if (process.env.MOCK_AI === 'true') {
      if (FREE_MEDIA_ENABLED) await deductCredits(user.id, null, 'preview');
      return Response.json({ image });
    }

    const started = Date.now();
    const result = await generateImage(routePlan.request);
    const duration = Date.now() - started;
    const timing = { 'Server-Timing': `image;dur=${duration};desc="${result.model}"` };

    // Do not return a generated image until its debit and usage log commit.
    // Token usage can be billable even when the provider returned no image.
    try {
      if (result.usage) {
        await deductByTokens(
          user.id,
          'preview',
          result.usage.modelId,
          result.usage.inputTokens,
          result.usage.outputTokens,
          duration,
          undefined,
          undefined,
          result.usage.providerCostUsd,
        );
      } else if (result.image) {
        if (result.model === TIPS_IMAGE_ID) throw new Error('Nano Banana 3 usage receipt required');
        const toolName = `edit_image_${result.model}`;
        await deductCredits(user.id, null, toolName);
      }
    } catch (error) {
      console.error('[billing] preview reconciliation required after provider response:', error);
      return Response.json({
        error: 'Preview generation completed, but billing could not be confirmed. Do not retry automatically.',
        code: 'billing_reconciliation_required',
      }, { status: 503 });
    }

    if (!result.image) {
      const transparentUnavailable = routePlan.request.background === 'transparent';
      return new Response(
        JSON.stringify({
          error: transparentUnavailable
            ? 'Transparent preview is unavailable. No opaque fallback was returned.'
            : 'Failed to generate preview',
          code: transparentUnavailable ? 'transparent_provider_unavailable' : 'preview_generation_failed',
        }),
        { status: transparentUnavailable ? 503 : 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const original = result.image;
    const metadata = {
      contentBlocked: result.contentBlocked || undefined,
      background: routePlan.request.background,
      adjustments: routePlan.adjustments,
    };
    if (!projectId || !req.headers.get('accept')?.includes('application/x-ndjson')) {
      return Response.json({ image: original, ...metadata }, { headers: timing });
    }

    // Deliver the display image as soon as it's encoded. The full-size upload
    // runs in parallel and supplies the original used for saving and editing.
    const originalUpload = createClient(AbortSignal.timeout(ORIGINAL_UPLOAD_TIMEOUT_MS))
      .then(storage => uploadImage(storage, user.id, projectId, `tip-${randomUUID()}`, original))
      .catch(() => null);
    const encoder = new TextEncoder();
    let cancelled = false;
    return new Response(new ReadableStream({
      async start(controller) {
        const send = (record: object) => {
          if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(record) + '\n'));
        };
        const displayImage = await previewDisplayImage(original);
        if (displayImage) send({ displayImage });
        send({ image: await originalUpload || original, ...metadata });
        if (!cancelled) controller.close();
      },
      cancel() { cancelled = true; },
    }), {
      headers: {
        ...timing,
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (error) {
    if (error instanceof NanoBanana3RequestError) {
      return Response.json({ error: error.message, code: 'preview_generation_failed', taskId: error.taskId }, { status: 503 });
    }
    console.error('Preview API error:', error);
    return new Response(
      JSON.stringify({ error: 'Failed to generate preview' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
