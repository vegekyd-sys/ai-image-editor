import type { SupabaseClient } from '@supabase/supabase-js';
import type { MediaRepair } from './agent-media-repair';
import { recordAgentTokenUsage, deductWebSearchCalls } from './billing/credits';

export async function recordAgentAttemptUsage(admin: SupabaseClient, input: {
  runId: string; userId: string; projectId: string; source?: string; mediaRepair?: MediaRepair;
  provider: string; modelId: string; inputTokens: number; outputTokens: number;
  cacheReadTokens: number; cacheWriteTokens: number; providerCostUsd?: number; webSearchCalls: number;
}) {
  const { mediaRepair, runId, projectId, source, webSearchCalls, ...tokens } = input;
  const { userId, provider, modelId, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = tokens;
  // Automatic recovery is a service cost. A telemetry failure must never
  // fall through to token billing, web search billing or a refund.
  if (mediaRepair) {
    try {
      const { error } = await admin.from('usage_logs').insert({
        user_id: userId, run_id: runId, project_id: projectId, source,
        tool_name: 'agent_media_repair', model_used: modelId, credits_charged: 0,
        input_tokens: inputTokens, output_tokens: outputTokens,
        cache_read_tokens: cacheReadTokens, cache_write_tokens: cacheWriteTokens,
      });
      if (error) throw error;
    } catch {
      console.warn('[agent] Recovery usage telemetry unavailable', runId);
    }
    return;
  }
  if (inputTokens || outputTokens || cacheReadTokens || cacheWriteTokens) {
    await recordAgentTokenUsage(tokens).catch(error => console.error('[agent-execution] usage logging failed:', error));
  }
  if (webSearchCalls > 0) {
    await deductWebSearchCalls(userId, webSearchCalls, modelId, provider)
      .catch(error => console.error('[agent-execution] web search billing failed:', error));
  }
}
