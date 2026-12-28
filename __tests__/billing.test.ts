import { describe, it, expect, vi, beforeEach } from 'vitest';
import { seededMediaPrices, seededTokenRates } from './helpers/media-prices';

// Mock Supabase before importing billing modules
const mockFrom = vi.fn();
const mockRpc = vi.fn();
const mockSupabaseAdmin = {
  from: mockFrom,
  rpc: mockRpc,
};

vi.mock('@/lib/supabase/service', () => ({
  getSupabaseAdmin: () => mockSupabaseAdmin,
}));

// Default: billing enabled for all tests
const billingSettingsChain = {
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  single: vi.fn().mockResolvedValue({ data: { value: 'true' }, error: null }),
};

// Helper to set up chain mocking for Supabase queries
function mockQuery(data: unknown, error: unknown = null) {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data, error }),
    insert: vi.fn().mockResolvedValue({ data: null, error: null }),
    update: vi.fn().mockReturnThis(),
    upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
    order: vi.fn().mockResolvedValue({ data: data ?? [], error }),
  };
  return chain;
}

// ─── token-rates.ts tests ───────────────────────────────────────

// Wrap mockFrom to always handle app_settings (billing enabled)
const originalMockFrom = mockFrom;
function setupBillingMock() {
  const prevImpl = originalMockFrom.getMockImplementation();
  mockFrom.mockImplementation((table: string) => {
    if (table === 'app_settings') return billingSettingsChain;
    if (prevImpl) return prevImpl(table);
    return mockQuery(null);
  });
}

describe('token-rates', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    setupBillingMock();
  });

  it('tokensToCredits computes correctly for Opus', async () => {
    const { tokensToCredits } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'us.anthropic.claude-opus-4-6-v1',
      display_name: 'Claude Opus 4.6',
      input_per_1m: 15,
      output_per_1m: 75,
      markup: 2.0,
      is_active: true,
    };

    // 15K input + 1K output
    // Cost = (15000/1M * 15) + (1000/1M * 75) = 0.225 + 0.075 = 0.30
    // Credits = ceil(0.30 * 2.0 / 0.01) = ceil(60) = 60
    const credits = tokensToCredits(rate, 15000, 1000);
    expect(credits).toBe(60);
  });

  it('providerCostToCredits uses actual routed cost and markup', async () => {
    const { providerCostToCredits } = await import('@/lib/billing/token-rates');
    expect(providerCostToCredits(0.01193466, 2)).toBe(3);
    expect(providerCostToCredits(0, 2)).toBe(0);
  });

  it('tokensToCredits computes correctly for Gemini Flash (cheap)', async () => {
    const { tokensToCredits } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'gemini-3.1-flash-image-preview',
      display_name: 'Gemini 3.1 Flash',
      input_per_1m: 0.10,
      output_per_1m: 0.40,
      markup: 2.0,
      is_active: true,
    };

    // 3K input + 1K output (typical tips call)
    // Cost = (3000/1M * 0.10) + (1000/1M * 0.40) = 0.0003 + 0.0004 = 0.0007
    // Credits = ceil(0.0007 * 2.0 / 0.01) = ceil(0.14) = 1
    const credits = tokensToCredits(rate, 3000, 1000);
    expect(credits).toBe(1);
  });

  it('tokensToCredits uses image-output pricing for Nano Banana 2 Lite images', async () => {
    const { tokensToCredits } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'google/gemini-3.1-flash-lite-image',
      display_name: 'OR Nano Banana 2 Lite',
      input_per_1m: 0.25,
      output_per_1m: 30.00,
      markup: 2.0,
      is_active: true,
    };

    // Similar to real tips preview logs: 1.5K input + 3K image output tokens.
    // Cost ~= $0.0904, with 2x markup -> 19 credits.
    const credits = tokensToCredits(rate, 1539, 3030);
    expect(credits).toBe(19);
  });

  it('tokensToCredits returns minimum 1 for non-zero usage', async () => {
    const { tokensToCredits } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'test',
      display_name: 'Test',
      input_per_1m: 0.01,
      output_per_1m: 0.01,
      markup: 1.0,
      is_active: true,
    };

    // Very tiny usage → cost rounds to 0, but should be minimum 1
    const credits = tokensToCredits(rate, 1, 1);
    expect(credits).toBe(1);
  });

  it('tokensToCredits returns 0 for zero tokens', async () => {
    const { tokensToCredits } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'test',
      display_name: 'Test',
      input_per_1m: 15,
      output_per_1m: 75,
      markup: 2.0,
      is_active: true,
    };

    const credits = tokensToCredits(rate, 0, 0);
    expect(credits).toBe(0);
  });

  it('tokensToCredits respects custom markup', async () => {
    const { tokensToCredits } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'test',
      display_name: 'Test',
      input_per_1m: 10,
      output_per_1m: 50,
      markup: 3.0, // 3x markup
      is_active: true,
    };

    // 10K input + 2K output
    // Cost = (10000/1M * 10) + (2000/1M * 50) = 0.1 + 0.1 = 0.2
    // Cost = (10000/1M * 10) + (2000/1M * 50) = 0.1 + 0.1 = 0.2
    // Credits = ceil(0.2 * 3.0 / 0.01) = ~60 (may be 60 or 61 due to fp)
    const credits = tokensToCredits(rate, 10000, 2000);
    expect(credits).toBeGreaterThanOrEqual(60);
    expect(credits).toBeLessThanOrEqual(61);
  });

  // ─── cache-aware breakdown ─────────────────────────────────────

  it('tokensToCreditsBreakdown: noCache-only equals legacy tokensToCredits', async () => {
    const { tokensToCredits, tokensToCreditsBreakdown } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'anthropic.claude-sonnet-4-6',
      display_name: 'Sonnet 4.6',
      input_per_1m: 3,
      output_per_1m: 15,
      cache_read_per_1m: 0.3,
      cache_write_per_1m: 3.75,
      markup: 2,
      is_active: true,
    };
    const legacy = tokensToCredits(rate, 50000, 2000);
    const breakdown = tokensToCreditsBreakdown(rate, { noCacheInput: 50000, cacheRead: 0, cacheWrite: 0, output: 2000 });
    expect(breakdown).toBe(legacy);
  });

  it('tokensToCreditsBreakdown: cacheRead uses 0.1× rate', async () => {
    const { tokensToCreditsBreakdown } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'anthropic.claude-sonnet-4-6',
      display_name: 'Sonnet 4.6',
      input_per_1m: 3,
      output_per_1m: 15,
      cache_read_per_1m: 0.3,
      cache_write_per_1m: 3.75,
      markup: 2,
      is_active: true,
    };
    // 100K cacheRead only → cost = 100000/1M * 0.3 * 2 = 0.06 → 6 credits
    const credits = tokensToCreditsBreakdown(rate, { noCacheInput: 0, cacheRead: 100000, cacheWrite: 0, output: 0 });
    expect(credits).toBe(6);
  });

  it('tokensToCreditsBreakdown: cacheWrite uses 1.25× rate', async () => {
    const { tokensToCreditsBreakdown } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'anthropic.claude-sonnet-4-6',
      display_name: 'Sonnet 4.6',
      input_per_1m: 3,
      output_per_1m: 15,
      cache_read_per_1m: 0.3,
      cache_write_per_1m: 3.75,
      markup: 2,
      is_active: true,
    };
    // 100K cacheWrite only → cost = 100000/1M * 3.75 * 2 = 0.75 → 75 credits
    const credits = tokensToCreditsBreakdown(rate, { noCacheInput: 0, cacheRead: 0, cacheWrite: 100000, output: 0 });
    expect(credits).toBe(75);
  });

  it('tokensToCreditsBreakdown: mixed realistic 4-step turn', async () => {
    const { tokensToCreditsBreakdown } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'anthropic.claude-sonnet-4-6',
      display_name: 'Sonnet 4.6',
      input_per_1m: 3,
      output_per_1m: 15,
      cache_read_per_1m: 0.3,
      cache_write_per_1m: 3.75,
      markup: 2,
      is_active: true,
    };
    // noCache 87694 × $3/M = $0.263082
    // cacheRead 40635 × $0.3/M = $0.01219
    // cacheWrite 13545 × $3.75/M = $0.05079
    // output 600 × $15/M = $0.009
    // Total = $0.33507, × 2 markup = $0.67014 → 68 credits (ceil)
    const credits = tokensToCreditsBreakdown(rate, { noCacheInput: 87694, cacheRead: 40635, cacheWrite: 13545, output: 600 });
    expect(credits).toBe(68);
  });

  it('tokensToCreditsBreakdown: NULL cache rates fall back to input_per_1m', async () => {
    const { tokensToCreditsBreakdown } = await import('@/lib/billing/token-rates');
    const rate = {
      model_id: 'gemini-3.1-flash-image-preview',
      display_name: 'Gemini Flash',
      input_per_1m: 0.1,
      output_per_1m: 30,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: 2,
      is_active: true,
    };
    // With fallback: cacheRead 10000 × $0.1/M = $0.001; × 2 = $0.002 → ceil = 1 credit (min)
    const credits = tokensToCreditsBreakdown(rate, { noCacheInput: 0, cacheRead: 10000, cacheWrite: 0, output: 0 });
    expect(credits).toBe(1);
  });

  it('getTokenRate returns null for unknown model', async () => {
    const chain = mockQuery([]);
    mockFrom.mockReturnValue(chain);
    chain.order = vi.fn().mockResolvedValue({ data: [], error: null });

    const { getTokenRate, invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
    invalidateTokenRateCache();

    const rate = await getTokenRate('nonexistent-model');
    expect(rate).toBeNull();
  });

  it('getTokenRate finds exact match', async () => {
    const rates = [
      { model_id: 'us.anthropic.claude-opus-4-6-v1', display_name: 'Opus', input_per_1m: 15, output_per_1m: 75, markup: 2, is_active: true },
    ];
    const chain = mockQuery(rates);
    mockFrom.mockReturnValue(chain);
    chain.order = vi.fn().mockResolvedValue({ data: rates, error: null });

    const { getTokenRate, invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
    invalidateTokenRateCache();

    const rate = await getTokenRate('us.anthropic.claude-opus-4-6-v1');
    expect(rate).not.toBeNull();
    expect(rate!.display_name).toBe('Opus');
  });

  it('includes the exact Gemini vision-bridge rate used by DeepSeek', async () => {
    const chain = mockQuery([]);
    mockFrom.mockReturnValue(chain);
    chain.order = vi.fn().mockResolvedValue({ data: seededTokenRates(), error: null });

    const { getTokenRate, invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
    invalidateTokenRateCache();

    const rate = await getTokenRate('gemini-3-flash-preview');
    expect(rate).toMatchObject({
      input_per_1m: 0.5,
      output_per_1m: 3,
      cache_read_per_1m: 0.05,
      cache_write_per_1m: 0.5,
    });
  });

  it('includes the migrated Grok 4.6 OpenRouter rate', async () => {
    const chain = mockQuery([]);
    mockFrom.mockReturnValue(chain);
    chain.order = vi.fn().mockResolvedValue({ data: seededTokenRates(), error: null });

    const { getTokenRate, invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
    invalidateTokenRateCache();

    const rate = await getTokenRate('x-ai/grok-4.6');
    expect(rate).toMatchObject({
      display_name: 'Grok 4.6',
      input_per_1m: 2,
      output_per_1m: 6,
      cache_read_per_1m: 0.5,
      cache_write_per_1m: 0,
      markup: 2,
    });
  });

  it('uses the exact Grok 4.7 OpenRouter rate', async () => {
    mockFrom.mockReturnValue(mockQuery(seededTokenRates()));
    const { getTokenRate } = await import('@/lib/billing/token-rates');

    expect(await getTokenRate('x-ai/grok-4.7')).toMatchObject({
      display_name: 'Grok 4.7',
      input_per_1m: 2,
      output_per_1m: 6,
      cache_read_per_1m: 0.5,
      cache_write_per_1m: 0,
      markup: 2,
    });

    mockFrom.mockReturnValue(mockQuery([{
      ...seededTokenRates().find(rate => rate.model_id === 'x-ai/grok-4.6'),
      model_id: 'x-ai/grok-4',
    }]));
    expect(await getTokenRate('x-ai/grok-4.7')).toBeNull();
  });

  it('includes the migrated GPT-5.6 Terra rate and bills its usage', async () => {
    const chain = mockQuery([]);
    mockFrom.mockReturnValue(chain);
    chain.order = vi.fn().mockResolvedValue({ data: seededTokenRates(), error: null });

    const {
      getTokenRate,
      invalidateTokenRateCache,
      tokensToCreditsBreakdown,
    } = await import('@/lib/billing/token-rates');
    invalidateTokenRateCache();

    const rate = await getTokenRate('gpt-5.6-terra');
    expect(rate).toMatchObject({
      input_per_1m: 2.5,
      output_per_1m: 15,
      cache_read_per_1m: 0.25,
      cache_write_per_1m: 3.125,
      markup: 2,
    });
    expect(tokensToCreditsBreakdown(rate!, {
      noCacheInput: 1_000_000,
      cacheRead: 0,
      cacheWrite: 0,
      output: 1_000_000,
    })).toBe(3500);
    expect(tokensToCreditsBreakdown(rate!, {
      noCacheInput: 0,
      cacheRead: 100_000,
      cacheWrite: 0,
      output: 0,
    })).toBe(5);
    expect(tokensToCreditsBreakdown(rate!, {
      noCacheInput: 0,
      cacheRead: 0,
      cacheWrite: 100_000,
      output: 0,
    })).toBe(63);
    expect(tokensToCreditsBreakdown(rate!, {
      noCacheInput: 1_000_000,
      cacheRead: 1_000_000,
      cacheWrite: 1_000_000,
      output: 1_000_000,
    })).toBe(4175);
  });
});

// ─── credits.ts tests ───────────────────────────────────────────

describe('credits', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    setupBillingMock();
  });

  describe('subscription usage logging', () => {
    it('records Codex usage at zero credits without touching the balance', async () => {
      const insert = vi.fn().mockResolvedValue({ data: null, error: null });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'usage_logs') return { insert };
        return table === 'app_settings' ? billingSettingsChain : mockQuery(null);
      });

      const { recordSubscriptionUsage } = await import('@/lib/billing/credits');
      await recordSubscriptionUsage(
        'user-1',
        'codex-subscription',
        'agent',
        'gpt-5.6-terra',
        {
          inputTokens: 123,
          outputTokens: 45,
          cacheReadTokens: 67,
          cacheWriteTokens: 0,
        },
      );

      expect(insert).toHaveBeenCalledWith({
        user_id: 'user-1',
        api_key_id: null,
        tool_name: 'agent',
        model_used: 'gpt-5.6-terra:codex-subscription',
        credits_charged: 0,
        input_tokens: 123,
        output_tokens: 45,
        cache_read_tokens: 67,
        cache_write_tokens: 0,
        duration_ms: null,
        source: 'app',
        run_id: null,
        project_id: null,
      });
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('records Grok MCP usage at zero credits even when billing is disabled', async () => {
      const insert = vi.fn().mockResolvedValue({ data: null, error: null });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'usage_logs') return { insert };
        return table === 'app_settings'
          ? {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({ data: { value: 'false' }, error: null }),
            }
          : mockQuery(null);
      });

      const { recordSubscriptionUsage } = await import('@/lib/billing/credits');
      await recordSubscriptionUsage(
        'user-1',
        'grok-subscription',
        'makaron_create_video',
        'grok-imagine-video',
        { durationMs: 321, apiKeyId: 'api-key-1' },
      );

      expect(insert).toHaveBeenCalledWith(expect.objectContaining({
        model_used: 'grok-imagine-video:grok-subscription',
        credits_charged: 0,
        source: 'mcp',
        api_key_id: 'api-key-1',
        duration_ms: 321,
      }));
      expect(mockFrom).not.toHaveBeenCalledWith('credit_balances');
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('routes Agent subscription tokens to the zero-cost ledger', async () => {
      const insert = vi.fn().mockResolvedValue({ data: null, error: null });
      mockFrom.mockImplementation((table: string) => table === 'usage_logs'
        ? { insert }
        : mockQuery(null));

      const { recordAgentTokenUsage } = await import('@/lib/billing/credits');
      const result = await recordAgentTokenUsage({
        userId: 'user-1',
        provider: 'grok-subscription',
        modelId: 'grok-4.7',
        inputTokens: 500,
        outputTokens: 30,
        cacheReadTokens: 20,
        cacheWriteTokens: 10,
        cacheWriteTelemetryComplete: false,
      });

      expect(result).toEqual({ charged: 0, remaining: 0 });
      expect(insert).toHaveBeenCalledWith(expect.objectContaining({
        tool_name: 'agent',
        model_used: 'grok-4.7:grok-subscription',
        credits_charged: 0,
        input_tokens: 500,
        output_tokens: 30,
        cache_read_tokens: 20,
        cache_write_tokens: null,
      }));
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('keeps ordinary Agent API providers on paid token billing', async () => {
      const rates = [{
        model_id: 'openai/gpt-5.6-terra',
        display_name: 'GPT-5.6 Terra',
        input_per_1m: 2.5,
        output_per_1m: 15,
        markup: 2,
        is_active: true,
      }];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });
      mockRpc.mockResolvedValue({ data: 98, error: null });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { recordAgentTokenUsage } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();
      const result = await recordAgentTokenUsage({
        userId: 'user-1',
        provider: 'openrouter',
        modelId: 'openai/gpt-5.6-terra',
        inputTokens: 1_000,
        outputTokens: 100,
      });

      expect(result.charged).toBeGreaterThan(0);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_user_id: 'user-1',
        p_amount: result.charged,
        p_model_used: 'openai/gpt-5.6-terra',
      }));
    });
  });

  describe('requireCredits', () => {
    it('returns ok when balance is sufficient', async () => {
      const chain = mockQuery({ balance: 100 });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : chain);

      const { requireCredits } = await import('@/lib/billing/credits');
      const result = await requireCredits('user-1', 5);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.balance).toBe(100);
      }
    });

    it('returns 402 response when balance is insufficient', async () => {
      const chain = mockQuery({ balance: 2 });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : chain);

      const { requireCredits } = await import('@/lib/billing/credits');
      const result = await requireCredits('user-1', 5);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.balance).toBe(2);
        expect(result.response.status).toBe(402);
        const body = await result.response.json();
        expect(body.error).toBe('insufficient_credits');
        expect(body.balance).toBe(2);
        expect(body.needed).toBe(5);
      }
    });

    it('initializes a missing balance through the atomic welcome-credit RPC', async () => {
      const chain = mockQuery(null);
      chain.single
        .mockResolvedValueOnce({ data: null, error: { code: 'PGRST116', message: 'No rows' } })
        .mockResolvedValueOnce({ data: { balance: 500 }, error: null })
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : chain);
      mockRpc.mockResolvedValue({ data: { granted: true, balance: 500 }, error: null });

      const { requireCredits } = await import('@/lib/billing/credits');
      const result = await requireCredits('user-1', 1);
      expect(result.ok).toBe(true);
      expect(mockRpc).toHaveBeenCalledWith('claim_welcome_credits', {
        p_user_id: 'user-1',
        p_credits: 500,
        p_channel: 'legacy_auto',
      });
    });

    it('fails closed when the balance read fails', async () => {
      const chain = mockQuery(null, { code: '08006', message: 'connection failure' });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : chain);

      const { requireCredits } = await import('@/lib/billing/credits');
      await expect(requireCredits('user-1', 1)).rejects.toThrow('Could not read credit balance');
      expect(mockRpc).not.toHaveBeenCalledWith('claim_welcome_credits', expect.anything());
    });
  });

  describe('deductByTokens', () => {
    it('rejects unknown token prices without guessing or charging', async () => {
      const ratesChain = mockQuery([]);

      mockRpc.mockResolvedValue({ data: 50, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });
      ratesChain.order = vi.fn().mockResolvedValue({ data: [], error: null });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      await expect(deductByTokens('user-1', 'agent', 'unknown-model', 1000, 500)).rejects.toThrow('not configured');
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('deducts correct credits and logs usage with tokens', async () => {
      const rates = [
        { model_id: 'us.anthropic.claude-opus-4-6-v1', display_name: 'Opus', input_per_1m: 15, output_per_1m: 75, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });

      mockRpc.mockResolvedValue({ data: 40, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      const result = await deductByTokens('user-1', 'agent', 'us.anthropic.claude-opus-4-6-v1', 15000, 1000);
      expect(result.charged).toBe(60);
      expect(result.remaining).toBe(40);

      // Verify deduct_and_log RPC was called with correct params (deduct + log in one transaction)
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', {
        p_user_id: 'user-1',
        p_amount: 60,
        p_tool_name: 'agent',
        p_model_used: 'us.anthropic.claude-opus-4-6-v1',
        p_input_tokens: 15000,
        p_output_tokens: 1000,
        p_duration_ms: null,
        p_source: 'app',
        p_api_key_id: null,
        p_cache_read_tokens: null,
        p_cache_write_tokens: null,
        p_run_id: null,
        p_project_id: null,
      });
    });

    it('keeps unreported GPT-5.6 cache writes conservative and stores telemetry as unknown', async () => {
      const rates = [{
        model_id: 'gpt-5.6-terra',
        display_name: 'GPT-5.6 Terra',
        input_per_1m: 2.5,
        output_per_1m: 15,
        cache_read_per_1m: 0.25,
        cache_write_per_1m: 3.125,
        markup: 2,
        is_active: true,
      }];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });
      mockRpc.mockResolvedValue({ data: 50, error: null });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      const result = await deductByTokens(
        'user-1',
        'agent',
        'gpt-5.6-terra',
        100_000,
        0,
        undefined,
        undefined,
        { cacheRead: 0, cacheWrite: 0, cacheWriteTelemetryComplete: false },
      );

      expect(result.charged).toBe(50);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_cache_read_tokens: 0,
        p_cache_write_tokens: null,
      }));
    });
  });

  describe('deductCredits with null apiKeyId', () => {
    it('works for App users without API key', async () => {
      const pricingData = [{ tool_name: 'create_video', supplier_cost: 0.56, credits: 112, is_free: false }];
      const pricingChain = {
        select: vi.fn().mockResolvedValue({ data: pricingData, error: null }),
      };

      mockRpc.mockResolvedValue({ data: 888, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'credit_pricing') return pricingChain;
        return mockQuery(null);
      });

      const { invalidatePricingCache, getToolPrice } = await import('@/lib/billing/pricing');
      invalidatePricingCache();

      const price = await getToolPrice('create_video');
      expect(price).not.toBeNull();
      expect(price!.credits).toBe(112);

      const { deductCredits } = await import('@/lib/billing/credits');

      const result = await deductCredits('user-1', null, 'create_video');
      expect(result.charged).toBe(112);
      expect(result.remaining).toBe(888);

      // Verify deduct_and_log RPC has null api_key_id and 'app' source
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_api_key_id: null,
        p_source: 'app',
      }));
    });

    it('charges Seed TTS voiceover as a fixed per-task action', async () => {
      const pricingData = [{ tool_name: 'create_voiceover', supplier_cost: 0, credits: 2, is_free: false }];
      const pricingChain = {
        select: vi.fn().mockResolvedValue({ data: pricingData, error: null }),
      };

      mockRpc.mockResolvedValue({ data: 123, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'credit_pricing') return pricingChain;
        return mockQuery(null);
      });

      const { invalidatePricingCache } = await import('@/lib/billing/pricing');
      invalidatePricingCache();

      const { deductCredits } = await import('@/lib/billing/credits');
      const result = await deductCredits('user-1', null, 'create_voiceover', 'seed-tts-2.0');

      expect(result.charged).toBe(2);
      expect(result.remaining).toBe(123);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_user_id: 'user-1',
        p_amount: 2,
        p_tool_name: 'create_voiceover',
        p_model_used: 'seed-tts-2.0',
        p_source: 'app',
        p_api_key_id: null,
      }));
    });

    it('rejects missing voiceover prices without using an invisible built-in price', async () => {
      const pricingChain = {
        select: vi.fn().mockResolvedValue({ data: [], error: null }),
      };

      mockRpc.mockResolvedValue({ data: 456, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'credit_pricing') return pricingChain;
        return mockQuery(null);
      });

      const { invalidatePricingCache } = await import('@/lib/billing/pricing');
      invalidatePricingCache();

      const { deductCredits } = await import('@/lib/billing/credits');
      await expect(deductCredits('user-1', null, 'create_voiceover', 'seed-tts-2.0')).rejects.toThrow('not configured');
      expect(mockRpc).not.toHaveBeenCalled();
    });
  });

  describe('deductByTokens with MCP source', () => {
    it('marks source as mcp when apiKeyId is provided', async () => {
      const rates = [
        { model_id: 'gemini-3.1-flash-image-preview', display_name: 'Flash', input_per_1m: 0.10, output_per_1m: 0.40, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });

      mockRpc.mockResolvedValue({ data: 900, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      await deductByTokens('user-1', 'tips', 'gemini-3.1-flash-image-preview', 5000, 1000, undefined, 'api-key-123');

      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_source: 'mcp',
        p_api_key_id: 'api-key-123',
      }));
    });
  });

  describe('deductFixedCredits', () => {
    it('deducts exact amount and logs correctly', async () => {
      mockRpc.mockResolvedValue({ data: 500, error: null });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(null));

      const { deductFixedCredits } = await import('@/lib/billing/credits');
      const result = await deductFixedCredits('user-1', 110, 'create_video', 'kling-v3-omni', 5000);

      expect(result.charged).toBe(110);
      expect(result.remaining).toBe(500);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', {
        p_user_id: 'user-1',
        p_amount: 110,
        p_tool_name: 'create_video',
        p_model_used: 'kling-v3-omni',
        p_input_tokens: null,
        p_output_tokens: null,
        p_duration_ms: 5000,
        p_source: 'app',
        p_api_key_id: null,
        p_cache_read_tokens: null,
        p_cache_write_tokens: null,
        p_run_id: null,
        p_project_id: null,
      });
    });

    it('skips when credits is 0', async () => {
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(null));

      const { deductFixedCredits } = await import('@/lib/billing/credits');
      const result = await deductFixedCredits('user-1', 0, 'create_video');

      expect(result.charged).toBe(0);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('reserves fixed credits with one atomic RPC on the established-user fast path', async () => {
      mockRpc.mockResolvedValue({ data: 390, error: null });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(null));

      const { reserveFixedCredits } = await import('@/lib/billing/credits');
      const result = await reserveFixedCredits('user-1', 110, 'create_video', 'minimax-h3-max');

      expect(result).toEqual({ charged: 110, remaining: 390 });
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_user_id: 'user-1',
        p_amount: 110,
        p_tool_name: 'create_video',
        p_model_used: 'minimax-h3-max',
      }));
      const fromCalls = mockFrom.mock.calls.map((call: string[]) => call[0]);
      expect(fromCalls).not.toContain('credit_balances');
    });

    it('rejects an atomic overdraft without touching balance tables', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: {
          code: 'P0001',
          message: 'insufficient_credits: balance=93, required=322',
        },
      });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(null));

      const {
        deductFixedCredits,
        InsufficientCreditsError,
      } = await import('@/lib/billing/credits');

      await expect(
        deductFixedCredits('user-1', 322, 'create_video', 'seedance-fast'),
      ).rejects.toEqual(new InsufficientCreditsError(93, 322));

      const fromCalls = mockFrom.mock.calls.map((call: string[]) => call[0]);
      expect(fromCalls).not.toContain('credit_balances');
      expect(fromCalls).not.toContain('usage_logs');
    });

    it('refunds only the explicitly reserved amount through the atomic RPC', async () => {
      mockRpc.mockResolvedValue({ data: 415, error: null });

      const { refundCredits } = await import('@/lib/billing/credits');
      const remaining = await refundCredits('user-1', 93, 'create_video');

      expect(remaining).toBe(415);
      expect(mockRpc).toHaveBeenCalledWith('refund_credits_and_log', {
        p_user_id: 'user-1',
        p_amount: 93,
        p_tool_name: 'create_video',
        p_source: 'app',
        p_run_id: null,
        p_project_id: null,
      });
    });
  });

  describe('Seed Audio usage billing', () => {
    it('converts EvoLink Seed Audio credits into Makaron credits with markup', async () => {
      const { seedAudioMakaronCredits } = await import('@/lib/billing/seed-audio');

      // 8s * 0.17 EvoLink credits/s = 1.36 provider credits.
      // Provider cost ~= $0.02; Makaron 2x markup => $0.04 => 4 Makaron credits.
      expect(seedAudioMakaronCredits({ providerCreditsUsed: 1.36 })).toBe(4);
      expect(seedAudioMakaronCredits({ durationSeconds: 8 })).toBe(4);
    });

    it('deducts Seed Audio as create_seed_audio using actual generated usage', async () => {
      mockRpc.mockResolvedValue({ data: 321, error: null });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(t === 'media_pricing' ? seededMediaPrices() : null));

      const { deductSeedAudioCredits } = await import('@/lib/billing/seed-audio');
      const result = await deductSeedAudioCredits('user-1', {
        durationSeconds: 8,
        providerCreditsUsed: 1.36,
        model: 'doubao-seed-audio-1-0',
        generationSeconds: 12.4,
      });

      expect(result.charged).toBe(4);
      expect(result.remaining).toBe(321);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_amount: 4,
        p_tool_name: 'create_seed_audio',
        p_model_used: 'doubao-seed-audio-1-0',
        p_duration_ms: 12400,
      }));
    });
  });

  describe('Provider-neutral audio billing', () => {
    it('settles a Suno generation once as create_suno_music, regardless of take count', async () => {
      mockRpc.mockResolvedValue({ data: 200, error: null });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(t === 'media_pricing' ? seededMediaPrices() : null));

      const { deductAudioCredits } = await import('@/lib/billing/audio');
      const result = await deductAudioCredits('user-1', {
        provider: 'sunoapi',
        model: 'suno-v6',
        providerModel: 'V6',
        generations: 1,
        generationSeconds: 26,
      }, { apiKeyId: 'key-1' });

      expect(result.charged).toBe(12);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_amount: 12,
        p_tool_name: 'create_suno_music',
        p_model_used: 'V6',
        p_duration_ms: 26000,
      }));
    });

    it('keeps Seed Audio settlement on measured usage', async () => {
      mockRpc.mockResolvedValue({ data: 300, error: null });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingSettingsChain : mockQuery(t === 'media_pricing' ? seededMediaPrices() : null));

      const { deductAudioCredits } = await import('@/lib/billing/audio');
      const result = await deductAudioCredits('user-1', {
        provider: 'evolink',
        model: 'evolink-seed-audio',
        providerModel: 'doubao-seed-audio-1-0',
        durationSeconds: 8,
        providerCreditsUsed: 1.36,
        generationSeconds: 12.4,
      });

      expect(result.charged).toBe(4);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_tool_name: 'create_seed_audio',
        p_model_used: 'doubao-seed-audio-1-0',
      }));
    });
  });

  describe('deduct_and_log RPC atomicity', () => {
    it('uses RPC when available — no fallback', async () => {
      const rates = [
        { model_id: 'us.anthropic.claude-sonnet-4-6', display_name: 'Sonnet', input_per_1m: 3, output_per_1m: 15, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });

      mockRpc.mockResolvedValue({ data: 42, error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      await deductByTokens('user-1', 'agent', 'us.anthropic.claude-sonnet-4-6', 10000, 500);

      // RPC called exactly once (deduct_and_log), no fallback queries
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith('deduct_and_log', expect.objectContaining({
        p_user_id: 'user-1',
        p_tool_name: 'agent',
      }));
      // No fallback: mockFrom should NOT be called with 'credit_balances' or 'usage_logs'
      const fromCalls = mockFrom.mock.calls.map((c: string[]) => c[0]);
      expect(fromCalls).not.toContain('credit_balances');
      expect(fromCalls).not.toContain('usage_logs');
    });

    it('fails closed when the atomic RPC is unavailable', async () => {
      const rates = [
        { model_id: 'us.anthropic.claude-sonnet-4-6', display_name: 'Sonnet', input_per_1m: 3, output_per_1m: 15, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });

      mockRpc.mockResolvedValue({
        data: null,
        error: { code: 'PGRST202', message: 'function not found' },
      });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'app_settings') return billingSettingsChain;
        if (table === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const { invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      await expect(
        deductByTokens('user-1', 'agent', 'us.anthropic.claude-sonnet-4-6', 10000, 500),
      ).rejects.toThrow('Credit deduction failed: function not found');

      const fromCalls = mockFrom.mock.calls.map((call: string[]) => call[0]);
      expect(fromCalls).not.toContain('credit_balances');
      expect(fromCalls).not.toContain('usage_logs');
    });
  });

  describe('resolveToolName', () => {
    it('strips makaron_ prefix', async () => {
      const { resolveToolName } = await import('@/lib/billing/pricing');
      expect(resolveToolName('makaron_edit_image', 'gemini')).toBe('edit_image_gemini');
    });

    it('appends model suffix for edit_image', async () => {
      const { resolveToolName } = await import('@/lib/billing/pricing');
      expect(resolveToolName('edit_image', 'qwen')).toBe('edit_image_qwen');
    });

    it('returns base name for non-edit tools', async () => {
      const { resolveToolName } = await import('@/lib/billing/pricing');
      expect(resolveToolName('create_music')).toBe('create_music');
      expect(resolveToolName('makaron_create_seed_audio')).toBe('create_seed_audio');
      expect(resolveToolName('create_voiceover')).toBe('create_voiceover');
      expect(resolveToolName('makaron_create_video')).toBe('create_video');
    });

    it('uses a separate fal SKU without changing the production Vast price', async () => {
      const { FAL_ROTATE_CAMERA_TOOL, resolveToolName } = await import('@/lib/billing/pricing');
      expect(FAL_ROTATE_CAMERA_TOOL).toBe('rotate_camera_fal');
      expect(resolveToolName('makaron_rotate_camera')).toBe(FAL_ROTATE_CAMERA_TOOL);
    });

    it('prices Spicy by generation versus edit input count', async () => {
      const { resolveToolName } = await import('@/lib/billing/pricing');
      expect(resolveToolName('makaron_edit_image', 'qwen-spicy', 0)).toBe('generate_image_qwen-spicy');
      expect(resolveToolName('makaron_edit_image', 'qwen-spicy', 1)).toBe('edit_image_qwen-spicy');
      expect(resolveToolName('makaron_edit_image', 'qwen-spicy', 2)).toBe('edit_image_qwen-spicy-2');
      expect(resolveToolName('makaron_edit_image', 'qwen-spicy', 3)).toBe('edit_image_qwen-spicy-3');
      expect(() => resolveToolName('makaron_edit_image', 'qwen-spicy', 4)).toThrow('0-3 input images');
    });
  });

  describe('getTokenRate matching', () => {
    it('strips inference profile prefix for Bedrock models', async () => {
      const rates = [
        { model_id: 'anthropic.claude-sonnet-5', display_name: 'Sonnet', input_per_1m: 2, output_per_1m: 10, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });
      mockFrom.mockImplementation((t: string) => t === 'token_rates' ? ratesChain : billingSettingsChain);

      const { getTokenRate, invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      // Inference profiles should match the base Anthropic rate row after stripping the profile prefix.
      const usRate = await getTokenRate('us.anthropic.claude-sonnet-5');
      const globalRate = await getTokenRate('global.anthropic.claude-sonnet-5');
      expect(usRate).not.toBeNull();
      expect(globalRate).not.toBeNull();
      expect(usRate!.display_name).toBe('Sonnet');
      expect(globalRate!.display_name).toBe('Sonnet');
    });

    it('matches by prefix for versioned models', async () => {
      const rates = [
        { model_id: 'gemini-3.1-flash', display_name: 'Flash', input_per_1m: 0.10, output_per_1m: 0.40, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });
      mockFrom.mockImplementation((t: string) => t === 'token_rates' ? ratesChain : billingSettingsChain);

      const { getTokenRate, invalidateTokenRateCache } = await import('@/lib/billing/token-rates');
      invalidateTokenRateCache();

      for (const prefix of ['', 'google/']) {
        for (const model of ['gemini-3.1-flash-image', 'gemini-3-pro-image', 'gemini-3.1-flash-image-preview', 'gemini-3-pro-image-preview']) {
          expect(await getTokenRate(prefix + model)).toBeNull();
          expect(await getTokenRate(prefix + model + ':text')).toBeNull();
        }
      }
      const rate = await getTokenRate('gemini-3.1-flash-latest');
      expect(rate).not.toBeNull();
      expect(rate!.display_name).toBe('Flash');
    });
  });

  describe('billing kill switch', () => {
    const billingDisabledChain = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: { value: 'false' }, error: null }),
    };

    it('requireCredits passes when billing is off, even with 0 balance', async () => {
      const chain = mockQuery({ balance: 0 });
      mockFrom.mockImplementation((t: string) => t === 'app_settings' ? billingDisabledChain : chain);

      const { requireCredits } = await import('@/lib/billing/credits');
      const result = await requireCredits('user-1', 100);
      expect(result.ok).toBe(true);
    });

    it('deductByTokens returns 0 charged when billing is off', async () => {
      const rates = [
        { model_id: 'us.anthropic.claude-opus-4-6-v1', display_name: 'Opus', input_per_1m: 15, output_per_1m: 75, markup: 2, is_active: true },
      ];
      const ratesChain = mockQuery(rates);
      ratesChain.order = vi.fn().mockResolvedValue({ data: rates, error: null });

      mockFrom.mockImplementation((t: string) => {
        if (t === 'app_settings') return billingDisabledChain;
        if (t === 'token_rates') return ratesChain;
        return mockQuery(null);
      });

      const { deductByTokens } = await import('@/lib/billing/credits');
      const result = await deductByTokens('user-1', 'agent', 'us.anthropic.claude-opus-4-6-v1', 15000, 1000);
      expect(result.charged).toBe(0);
      expect(result.remaining).toBe(0);
      // RPC should NOT have been called
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('deductCredits returns 0 charged when billing is off', async () => {
      mockFrom.mockImplementation((t: string) => {
        if (t === 'app_settings') return billingDisabledChain;
        return mockQuery(null);
      });

      const { deductCredits } = await import('@/lib/billing/credits');
      const result = await deductCredits('user-1', null, 'create_video');
      expect(result.charged).toBe(0);
      expect(mockRpc).not.toHaveBeenCalled();
    });
  });
});
