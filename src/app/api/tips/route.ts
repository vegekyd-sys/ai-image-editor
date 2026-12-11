import type { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { streamTipsByCategory, ContentBlockedError, type UsageAccum } from '@/lib/gemini';
import { getSkill } from '@/lib/workspace';
import {
  requireCredits, deductByTokens, deductCredits, insufficientCreditsResponse, isInsufficientCreditsError,
} from '@/lib/billing/credits';
import { getRequestLocale } from '@/lib/server-locale';

export const maxDuration = 60;

function tipsResponse(body: string): Response {
  return new Response(body, {
    headers: {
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

    if (!image || !category) {
      return new Response(JSON.stringify({ error: 'image and category are required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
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

    const usageAccum: UsageAccum = { inputTokens: 0, outputTokens: 0, model: '' };
    const frames: string[] = [];
    // Wait for final model usage and keep usable Tips private until the debit commits.
    try {
      for await (const tip of streamTipsByCategory(image, category, metadata, count, existingLabels, locale, skillContext, usageAccum)) {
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
      if (!frames.length) throw error;
      console.error('Tips stream ended with usable suggestions:', error);
    }

    // Once the debit starts it may commit even if the connection closes.
    if (req.signal.aborted) return new Response(null, { status: 499 });
    const response = tipsResponse(frames.join('') + 'data: [DONE]\n\n');
    if (!frames.length) return response;

    try {
      if (usageAccum.inputTokens > 0 && usageAccum.model) {
        await deductByTokens(session.user.id, 'tips', usageAccum.model, usageAccum.inputTokens, usageAccum.outputTokens);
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
