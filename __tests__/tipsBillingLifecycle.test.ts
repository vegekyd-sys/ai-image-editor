// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { Tip } from '@/types';
import { ContentBlockedError, type UsageAccum } from '@/lib/gemini';

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  debit: vi.fn(),
  readBalance: vi.fn(),
  after: [] as (() => Promise<void>)[],
  model: 'google/gemini-3.1-flash-image',
}));
vi.mock('next/server', async (original) => ({
  ...await original<typeof import('next/server')>(),
  after: (work: () => Promise<void>) => { mocks.after.push(work); },
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' } } } }) },
  }),
}));
vi.mock('@/lib/gemini', () => ({
  streamTipsByCategory: mocks.generate,
  ContentBlockedError: class extends Error {},
}));
vi.mock('@/lib/workspace', () => ({ getSkill: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      switch (table) {
        case 'app_settings':
          return { select: () => ({ eq: () => ({ single: async () => ({ data: { value: 'true' } }) }) }) };
        case 'credit_balances':
          return { select: () => ({ eq: () => ({ single: mocks.readBalance }) }) };
        case 'user_profiles':
          return { select: () => ({ eq: () => ({ single: async () => ({ data: { is_agent: false } }) }) }) };
        case 'token_rates':
          return {
            select: () => ({ eq: () => ({ order: async () => ({
              data: [mocks.model, 'gemini-3.1-flash-image'].map(model => ({
                model_id: model + ':text', input_per_1m: 0.5, output_per_1m: 3, markup: 2, is_active: true,
              })),
            }) }) }),
          };
        case 'credit_pricing':
          return { select: async () => ({ data: [{ tool_name: 'tips', credits: 2, is_free: false }] }) };
        default:
          throw new Error(`Unexpected table: ${table}`);
      }
    },
    rpc(name: string, params: unknown) {
      if (name === 'expire_apple_trial_credits') return { error: null };
      if (name === 'deduct_and_log') return mocks.debit(params);
      throw new Error(`Unexpected RPC: ${name}`);
    },
  }),
}));

import { POST } from '@/app/api/tips/route';
import { invalidateBillingCache } from '@/lib/billing/credits';

const categories = ['enhance', 'creative', 'wild', 'captions'] as const;
const debitLog: number[] = [];
let balance: number;

beforeEach(() => {
  vi.resetAllMocks();
  invalidateBillingCache();
  mocks.after.length = 0;
  balance = 4;
  debitLog.length = 0;
  mocks.readBalance.mockImplementation(async () => ({ data: { balance } }));
  mocks.debit.mockImplementation(async ({ p_amount: amount }: { p_amount: number }) => {
    // Models the balance check, debit and usage log of one atomic RPC.
    if (amount > balance) return {
      error: { code: 'P0001', message: `insufficient_credits: balance=${balance}, required=${amount}` },
    };
    balance -= amount;
    debitLog.push(amount);
    return { data: balance, error: null };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function request(category: Tip['category'] = 'enhance', signal?: AbortSignal) {
  return new NextRequest('http://localhost/api/tips', {
    method: 'POST',
    body: JSON.stringify({ image: 'data:image/png;base64,YQ==', category }),
    signal,
  });
}

function tip(category: Tip['category'] = 'enhance'): Tip {
  return { label: category, desc: 'A suggestion', emoji: '✨', category, editPrompt: 'Brighten the image.' };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function applyUsage(usage: UsageAccum) {
  Object.assign(usage, { inputTokens: 2_000, outputTokens: 1_700, model: `${mocks.model}:text` });
}

describe('Tips route settlement', () => {
  it('delivers only settled Tips when four classifications pass preflight together', async () => {
    vi.stubEnv('MOCK_AI', 'false');
    vi.stubEnv('TIPS_PROVIDER', 'openrouter');
    vi.stubEnv('TIPS_MODEL', 'google/gemini-3-pro-image-preview');
    vi.stubEnv('OPENROUTER_API_KEY', 'test-only');
    vi.stubEnv('GOOGLE_API_KEY', '');
    const allGenerating = deferred();
    const provider = vi.fn(async (url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toMatchObject({ model: mocks.model, modalities: ['text'] });
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      const index = provider.mock.calls.length - 1;
      if (index === categories.length - 1) allGenerating.resolve();
      await allGenerating.promise;
      const content = JSON.stringify([tip(categories[index])]);
      const completion = { choices: [{ delta: { content } }] };
      const metering = { choices: [], usage: { prompt_tokens: 2_000, completion_tokens: index < 2 ? 200 : 1_700 } };
      return new Response(`data: ${JSON.stringify(completion)}\n\ndata: ${JSON.stringify(metering)}\n\ndata: [DONE]\n\n`);
    });
    vi.stubGlobal('fetch', provider);
    const { streamTipsByCategory } = await vi.importActual<typeof import('@/lib/gemini')>('@/lib/gemini');
    mocks.generate.mockImplementation(streamTipsByCategory);

    const results = await Promise.all(categories.map(async category => {
      const response = await POST(request(category));
      return { category, status: response.status, contentType: response.headers.get('content-type'), body: await response.text() };
    }));
    // Drain the old implementation's after() work so the regression compares
    // delivery with the final ledger, including its failed post-response debit.
    await Promise.all(mocks.after.map(work => work()));

    expect(mocks.readBalance).toHaveBeenCalledTimes(4);
    expect(mocks.generate).toHaveBeenCalledTimes(4);
    expect(provider).toHaveBeenCalledTimes(4);
    expect(mocks.debit.mock.calls.map(([params]) => params.p_amount)).toEqual([1, 1, 2, 2]);
    expect(debitLog).toEqual([1, 1, 2]);
    expect(balance).toBe(0);
    expect(results.map(result => result.status)).toEqual([200, 200, 200, 402]);
    for (const result of results.slice(0, 3)) {
      expect(result.contentType).toBe('text/event-stream');
      expect(JSON.parse(result.body.split('data: ')[1].trim())).toEqual(tip(result.category));
    }
    expect(results[3].contentType).toBe('application/json');
    expect(JSON.parse(results[3].body)).toEqual({
      error: 'insufficient_credits', balance: 0, needed: 2, action: 'topup',
      message: 'Insufficient credits.', upgradeUrl: 'https://www.makaron.app/dashboard',
    });
  });

  it.each([true, false])('waits for the debit before sending headers (token usage: %s)', async (tokens) => {
    const settling = deferred();
    const releaseDebit = deferred();
    const debit = mocks.debit.getMockImplementation()!;
    mocks.debit.mockImplementationOnce(async params => {
      settling.resolve();
      await releaseDebit.promise;
      return debit(params);
    });
    mocks.generate.mockImplementation(async function* (...args: unknown[]) {
      yield { ...tip(), editPrompt: '' };
      yield tip();
      if (tokens) applyUsage(args[7] as UsageAccum);
    });

    let responded = false;
    const pendingResponse = POST(request()).then(response => { responded = true; return response; });
    await settling.promise;
    expect(responded).toBe(false);
    releaseDebit.resolve();

    const response = await pendingResponse;
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`data: ${JSON.stringify(tip())}\n\ndata: [DONE]\n\n`);
    expect(mocks.debit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      p_amount: 2,
      p_model_used: tokens ? `${mocks.model}:text` : null,
      p_input_tokens: tokens ? 2_000 : null,
      p_output_tokens: tokens ? 1_700 : null,
    }));
  });

  it('reports the balance snapshot from the rejected debit, even after a top-up', async () => {
    balance = 1;
    const debit = mocks.debit.getMockImplementation()!;
    mocks.debit.mockImplementationOnce(async params => {
      const result = await debit(params);
      balance = 10;
      return result;
    });
    mocks.generate.mockImplementation(async function* () { yield tip(); });
    const response = await POST(request());

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: 'insufficient_credits', balance: 1, needed: 2 });
    expect(mocks.readBalance).toHaveBeenCalledOnce();
    expect(mocks.debit).toHaveBeenCalledOnce();
    expect(debitLog).toEqual([]);
  });

  it('still rejects insufficient preflight before starting generation', async () => {
    balance = 0;
    const response = await POST(request());
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: 'insufficient_credits', balance: 0, needed: 1 });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.debit).not.toHaveBeenCalled();
  });

  it('returns a terminal error with no Tips when a committed debit loses its acknowledgement', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const debit = mocks.debit.getMockImplementation()!;
    mocks.debit.mockImplementationOnce(async params => {
      await debit(params);
      throw new Error('debit acknowledgement lost');
    });
    mocks.generate.mockImplementation(async function* (...args: unknown[]) {
      applyUsage(args[7] as UsageAccum);
      yield tip();
    });

    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'tips_settlement_failed', retryable: false });
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(mocks.debit).toHaveBeenCalledOnce();
    expect(debitLog).toEqual([2]);
  });

  it.each(['empty', 'partial'] as const)('returns an empty SSE without charging for %s output', async (output) => {
    mocks.generate.mockImplementation(async function* (...args: unknown[]) {
      applyUsage(args[7] as UsageAccum);
      if (output === 'partial') yield { ...tip(), editPrompt: '' };
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('data: [DONE]\n\n');
    expect(mocks.debit).not.toHaveBeenCalled();
  });

  it('discards buffered suggestions and keeps the blocked marker when the provider blocks content', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.generate.mockImplementation(async function* () {
      yield tip();
      throw new ContentBlockedError('filtered content');
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('data: [BLOCKED]\n\n');
    expect(mocks.debit).not.toHaveBeenCalled();
  });

  it.each([true, false])('handles upstream failure after usable output=%s', async (usable) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.generate.mockImplementation(async function* () {
      yield { ...tip(), editPrompt: '' };
      if (usable) yield tip();
      throw new Error('provider stream interrupted');
    });
    const response = await POST(request());
    if (usable) {
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(`data: ${JSON.stringify(tip())}\n\ndata: [DONE]\n\n`);
      expect(debitLog).toEqual([2]);
    } else {
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ retryable: true });
      expect(mocks.debit).not.toHaveBeenCalled();
    }
  });

  it('skips the debit when the client aborts during generation', async () => {
    const abort = new AbortController();
    mocks.generate.mockImplementation(async function* () {
      yield tip();
      abort.abort();
    });
    const response = await POST(request('enhance', abort.signal));
    expect(response.status).toBe(499);
    expect(await response.text()).toBe('');
    expect(mocks.debit).not.toHaveBeenCalled();
  });

  it('lets an in-flight debit finish once if the client aborts during settlement', async () => {
    const abort = new AbortController();
    const debit = mocks.debit.getMockImplementation()!;
    mocks.debit.mockImplementationOnce(params => {
      abort.abort();
      return debit(params);
    });
    mocks.generate.mockImplementation(async function* () { yield tip(); });
    await POST(request('enhance', abort.signal));
    expect(mocks.debit).toHaveBeenCalledOnce();
    expect(debitLog).toEqual([2]);
  });
});
