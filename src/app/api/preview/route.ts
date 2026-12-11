import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { parseImageDataUrl, uploadImage } from '@/lib/supabase/storage';
import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { generateImage } from '@/lib/model-router';
import { normalizeImageModelId, planImageGeneration } from '@/lib/image-model-capabilities';
import { generateTipsPreviewImageOpenRouter, TIPS_PREVIEW_IMAGE_MODEL } from '@/lib/gemini';
import { NanoBanana21RequestError, NANO_BANANA_21_MODEL } from '@/lib/models/nano-banana-21';
import { requireCredits, deductByTokens, deductCredits, isBillingEnabled } from '@/lib/billing/credits';
import { NANO_BANANA_3_ID } from '@/lib/nano-banana-3-options';
import { NanoBanana3RequestError } from '@/lib/models/nano-banana-3';
import { imageAdmissionCredits } from '@/lib/billing/image-pricing';
import { imagePricingInput } from '@/lib/billing/image-pricing-policy';
import { getTokenRate } from '@/lib/billing/token-rates';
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

    const transparent = background === 'transparent';
    const spicyFirst = isNsfw === true || (!transparent && category === 'enhance');
    const tipsModel = normalizeImageModelId(TIPS_PREVIEW_IMAGE_MODEL);
    const nano21Preview = tipsModel === 'gemini-2.1';
    const model = spicyFirst ? 'qwen-spicy' : !transparent && tipsModel === NANO_BANANA_3_ID ? NANO_BANANA_3_ID : undefined;
    const routePlan = transparent || model
      ? planImageGeneration({ image, prompt: editPrompt, aspectRatio, background, category, isNsfw, model })
      : undefined;
    if (routePlan?.model === NANO_BANANA_3_ID && await isBillingEnabled()) {
      let credits: number;
      try {
        credits = await imageAdmissionCredits(routePlan.model, imagePricingInput(routePlan.request));
      } catch {
        return Response.json({ error: 'Nano Banana 3 pricing is not configured.', code: 'pricing_unavailable' }, { status: 503 });
      }
      const check = await requireCredits(user.id, credits);
      if (!check.ok) return check.response;
    } else if (routePlan?.model.startsWith('gpt-image-2.6') && await isBillingEnabled()) {
      const rate = await getTokenRate(routePlan.model);
      if (!rate || !Number.isFinite(rate.markup) || rate.markup <= 0) {
        return Response.json({ error: 'GPT Image 2.6 pricing is not configured.', code: 'pricing_unavailable' }, { status: 503 });
      }
      const check = await requireCredits(user.id, 5);
      if (!check.ok) return check.response;
    } else if ((routePlan?.model === 'gemini-2.1' || (!transparent && !spicyFirst && nano21Preview)) && await isBillingEnabled()) {
      const rate = await getTokenRate(NANO_BANANA_21_MODEL);
      if (!rate || rate.model_id !== NANO_BANANA_21_MODEL || !Number.isFinite(rate.markup) || rate.markup <= 0) {
        return Response.json({ error: 'Nano Banana 2.1 pricing is not configured.', code: 'pricing_unavailable' }, { status: 503 });
      }
      const check = await requireCredits(user.id, Math.ceil((0.0336 + 1120 * 1.5 / 1_000_000) * rate.markup / 0.01));
      if (!check.ok) return check.response;
    } else if (!routePlan || routePlan.model === 'qwen-spicy') {
      // The first provider determines the initial quote. A failed Lite attempt
      // gets a separate Spicy preflight before the more expensive fallback.
      const toolName = spicyFirst ? 'edit_image_qwen-spicy' : 'preview';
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

    let liteResult: Awaited<ReturnType<typeof generateTipsPreviewImageOpenRouter>> = { image: null };
    let previewBlocked = false;
    if (!routePlan) {
      try {
        liteResult = await generateTipsPreviewImageOpenRouter(image, editPrompt, aspectRatio);
        if (nano21Preview && !liteResult.image) throw new NanoBanana21RequestError('Nano Banana 2.1 returned no image.');
      } catch (error) {
        if (nano21Preview && !(error instanceof NanoBanana21RequestError && error.contentBlocked)) {
          return Response.json({ error: 'Preview did not complete. Do not retry automatically.', code: 'preview_generation_failed' }, { status: 503 });
        }
        previewBlocked = nano21Preview;
        console.warn('[preview] Preview rejected; checking Spicy fallback:', error);
      }
    }
    if (!liteResult.image && !routePlan) {
      // generateImage may fall back from Gemini to Spicy. Never submit that
      // paid fallback using only the cheaper Lite preview balance check.
      const spicyPrice = await getToolPrice('edit_image_qwen-spicy');
      if (!spicyPrice) return Response.json({ error: 'Qwen Spicy pricing is unavailable', code: 'pricing_unavailable' }, { status: 503 });
      const check = await requireCredits(user.id, spicyPrice.isFree ? 0 : spicyPrice.credits);
      if (!check.ok) return check.response;
    }
    const result = liteResult.image
      ? { image: liteResult.image, model: nano21Preview ? 'gemini-2.1' as const : 'gemini' as const, fallbackUsed: false, contentBlocked: undefined, usage: liteResult.usage }
      : await generateImage(routePlan?.request ?? { image, prompt: editPrompt, aspectRatio, background, category, isNsfw, model: 'qwen-spicy' });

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
          undefined,
          undefined,
          undefined,
          'providerCostUsd' in result.usage ? result.usage.providerCostUsd : undefined,
        );
      } else if (result.image) {
        if (result.model === NANO_BANANA_3_ID) throw new Error('Nano Banana 3 usage receipt required');
        const toolName = result.model === 'gemini' ? 'preview' : `edit_image_${result.model}`;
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
      const transparentUnavailable = routePlan?.request.background === 'transparent';
      return new Response(
        JSON.stringify({
          error: transparentUnavailable
            ? 'Transparent preview is unavailable from the configured GPT Image 2.5 provider. No opaque fallback was returned.'
            : 'Failed to generate preview',
          code: transparentUnavailable ? 'transparent_provider_unavailable' : 'preview_generation_failed',
        }),
        { status: transparentUnavailable ? 503 : 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const original = result.image;
    const metadata = {
      contentBlocked: result.contentBlocked || previewBlocked || undefined,
      background: routePlan?.request.background,
      adjustments: routePlan?.adjustments,
    };
    if (!projectId || !req.headers.get('accept')?.includes('application/x-ndjson')) {
      return Response.json({ image: original, ...metadata });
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
