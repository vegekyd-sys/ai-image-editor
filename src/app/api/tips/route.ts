import type { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { streamTipsByCategory, ContentBlockedError, type UsageAccum } from '@/lib/gemini';
import { getSkill } from '@/lib/workspace';
import {
  isBillingEnabled, requireCredits, deductByTokens, deductCredits, insufficientCreditsResponse, isInsufficientCreditsError,
} from '@/lib/billing/credits';
import { getRequestLocale } from '@/lib/server-locale';

import { getAllTokenRates } from '@/lib/billing/token-rates';
import { getTipsTextProvider, tipsTextBillingId } from '@/lib/nano-banana-routing';
import { TipsProviderError } from '@/lib/tips-nano-text';

export const maxDuration = 120;

async function hasTipsRates() {
  const rates = await getAllTokenRates();
  const required = [tipsTextBillingId()];
  if (getTipsTextProvider() === 'openrouter' && process.env.GOOGLE_API_KEY) required.push(tipsTextBillingId('google'));
  return required.every(id => rates.some(row => row.model_id === id && Number.isFinite(row.markup) && row.markup > 0
    && Number.isFinite(row.input_per_1m) && row.input_per_1m > 0 && Number.isFinite(row.output_per_1m) && row.output_per_1m > 0));
}

function tipsResponse(body: string, timing?: string): Response {
  return new Response(body, {
    headers: {
      ...(timing ? { 'Server-Timing': timing } : {}),
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Pre-flight credit check
    const creditCheck = await requireCredits(session.user.id, 1);
    if (!creditCheck.ok) return creditCheck.response;

    const { image, category, metadata, count = 2, existingLabels, skillName } = await req.json();
    const locale = getRequestLocale(req);

    if (!image || typeof image !== 'string' || !['enhance', 'creative', 'wild', 'captions'].includes(category)
      || !Number.isInteger(count) || count < 1 || count > 8) {
      return new Response(JSON.stringify({ error: 'Invalid Tips image, category or count' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (process.env.MOCK_AI !== 'true' && await isBillingEnabled() && !await hasTipsRates()) {
      return Response.json({ error: 'pricing_unavailable', retryable: false }, { status: 503 });
    }

    // Load skill context via workspace (built-in + user skills unified)
    let skillContext: string | undefined;
    if (skillName) {
      const skill = await getSkill(skillName, supabase, session.user.id);
      if (skill?.makaron?.tipsEnabled !== false && skill?.template) {
        skillContext = skill.template;
      }
    }

    if (req.signal.aborted) return new Response(null, { status: 499 });

    const started = Date.now();
    const usageAccum: UsageAccum = { inputTokens: 0, outputTokens: 0, model: '' };
    const frames: string[] = [];
    // Wait for final model usage and keep usable Tips private until the debit commits.
    try {
      for await (const tip of streamTipsByCategory(image, category, metadata, count, existingLabels, locale, skillContext, usageAccum, req.signal)) {
        if (typeof tip.label === 'string' && tip.label.trim() && tip.category
          && typeof tip.editPrompt === 'string' && tip.editPrompt.trim()) {
          frames.push(`data: ${JSON.stringify(tip)}\n\n`);
        }
      }
    } catch (error) {
      if (error instanceof ContentBlockedError) {
        console.warn('[tips] Content blocked, sending [BLOCKED] to client');
        return tipsResponse('data: [BLOCKED]\n\n');
      }
      if (req.signal.aborted) return new Response(null, { status: 499 });
      if (error instanceof TipsProviderError) {
        console.warn('[tips] Nano Banana 2 text request failed', error.message);
        return Response.json({ error: 'tips_generation_failed', retryable: false }, { status: 503 });
      }
      if (!frames.length) throw error;
      console.error('Tips stream ended with usable suggestions:', error);
    }

    // Once the debit starts it may commit even if the connection closes.
    if (req.signal.aborted) return new Response(null, { status: 499 });
    const duration = Date.now() - started;
    const response = tipsResponse(frames.join('') + 'data: [DONE]\n\n', `tips;dur=${duration};desc="${usageAccum.model}"`);
    if (!frames.length) return response;

    try {
      if (usageAccum.inputTokens > 0 && usageAccum.model) {
        await deductByTokens(session.user.id, 'tips', usageAccum.model, usageAccum.inputTokens, usageAccum.outputTokens, duration);
      } else {
        await deductCredits(session.user.id, null, 'tips');
      }
    } catch (error) {
      if (isInsufficientCreditsError(error)) {
        return insufficientCreditsResponse(session.user.id, error.balance, error.required);
      }
      console.error('[billing] tips settlement failed:', error);
      return Response.json({ error: 'tips_settlement_failed', retryable: false }, { status: 503 });
    }
    return response;
  } catch (error) {
    console.error('Tips API error:', error);
    return Response.json({ error: 'Failed to generate tips', retryable: true }, { status: 500 });
  }
}
