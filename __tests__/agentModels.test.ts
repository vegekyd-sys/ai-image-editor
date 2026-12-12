import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_MODEL_IDS,
  CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES,
  GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE,
  defaultsToCodexSubscription,
  getCodexSubscriptionAllowedUserIds,
  isCodexSubscriptionAllowedUser,
  normalizeAgentModelPreference,
  normalizeRequestedAgentModelPreference,
  resolveCodexSubscriptionFallbackProvider,
  resolveGPT56AgentProvider,
  resolveGPT56AgentProviderForUser,
  resolveAgentModelSpec,
  resolveAgentModelSpecForUser,
  shouldRequireAgentCredits,
} from '@/lib/agent-models';
import {
  createAgentModelRuntime,
  createAzureAgentPromptCacheKey,
  getAgentProviderTools,
  getAgentProviderOptions,
  resolveAzureOpenAIWebSearchMaxCalls,
} from '@/lib/agent-model-runtime';

describe('agent model catalog', () => {
  it('keeps the published CLI model catalog compatible with older releases', () => {
    expect(AGENT_MODEL_IDS).toEqual([
      'gpt-6-luna',
      'gpt-6.3-astra',
      'gpt-6-sol',
      'gpt-6.1-sol',
      'gpt-5.6-terra',
      'gpt-5.6-sol',
      'gpt-5.6-luna',
      'grok-4.7',
      'deepseek-v4-pro',
      'deepseek-flash',
    ]);
  });

  it('routes Sol 6.1 to the exact model and retains high reasoning with old unsupported overrides', () => {
    const old = { key: process.env.OPENROUTER_API_KEY, owner: process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID,
      azure: process.env.OPENROUTER_AGENT_REASONING_EFFORT, codex: process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT };
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
    process.env.OPENROUTER_AGENT_REASONING_EFFORT = 'minimal';
    process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT = 'none';
    try {
      const api = createAgentModelRuntime('gpt-6.1-sol', 'sol61-api');
      const plan = createAgentModelRuntime('gpt-6.1-sol-codex-subscription', 'sol61-plan', undefined, 'owner-id', true);
      expect(api.spec).toMatchObject({ provider: 'openrouter', providerModelId: 'openai/gpt-6.1-sol', billingModelId: 'openai/gpt-6.1-sol' });
      expect(plan.spec).toMatchObject({ provider: 'codex-subscription', providerModelId: 'gpt-6.1-sol' });
      expect(getAgentProviderOptions(api)).toMatchObject({ openai: { forceReasoning: true, reasoningEffort: 'high' } });
      expect(getAgentProviderOptions(plan)).toMatchObject({ openai: { forceReasoning: true, reasoningEffort: 'high' } });
      expect(createAzureAgentPromptCacheKey('gpt-6.1-sol', 'test')).toMatch(/^mk-sol-/);
    } finally {
      for (const [key, value] of Object.entries({ OPENROUTER_API_KEY: old.key, CODEX_SUBSCRIPTION_OWNER_USER_ID: old.owner,
        OPENROUTER_AGENT_REASONING_EFFORT: old.azure, CODEX_SUBSCRIPTION_REASONING_EFFORT: old.codex })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('keeps OpenRouter on application compaction and keeps the direct OpenAI threshold', () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key');
    try {
      const routed = createAgentModelRuntime('gpt-5.6-sol', 'project', 'azure-openai');
      const direct = createAgentModelRuntime('gpt-5.6-sol', 'project', 'openai');
      expect(getAgentProviderOptions(routed, { compactAtTokens: 650_000 }).openai.contextManagement).toBeUndefined();
      expect(getAgentProviderOptions(direct, { compactAtTokens: 650_000 }).openai.contextManagement)
        .toEqual([{ type: 'compaction', compactThreshold: 650_000 }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('maps GPT-5.6 product ids to OpenRouter by default', () => {
    expect(resolveAgentModelSpec('gpt-5.6-sol')).toMatchObject({
      provider: 'openrouter',
      providerModelId: 'openai/gpt-5.6-sol',
      billingModelId: 'openai/gpt-5.6-sol',
    });
    expect(resolveAgentModelSpec('gpt-5.6-terra').providerModelId)
      .toBe('openai/gpt-5.6-terra');
    expect(resolveAgentModelSpec('gpt-5.6-luna').providerModelId)
      .toBe('openai/gpt-5.6-luna');
    expect(resolveAgentModelSpec('grok-4.7').providerModelId)
      .toBe('x-ai/grok-4.7');
    expect(resolveAgentModelSpec('deepseek-v4-pro').providerModelId)
      .toBe('deepseek-v4-pro');
  });

  it('sends GPT-6 reasoning options through OpenRouter Responses', () => {
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'test-key';
    try {
      const runtime = createAgentModelRuntime('gpt-6-luna', 'project-gpt6');
      expect(runtime.spec).toMatchObject({ provider: 'openrouter', providerModelId: 'openai/gpt-6-luna' });
      expect(getAgentProviderOptions(runtime)).toMatchObject({
        openai: { forceReasoning: true, reasoningEffort: 'high' },
      });
    } finally {
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
    }
  });

  it('keeps Luna at high on both API and subscription routes', () => {
    const previousOwner = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
    const previousAzureKey = process.env.OPENROUTER_API_KEY;
    const previousOpenRouterEffort = process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    const previousCodexEffort = process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT;
    process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.OPENROUTER_AGENT_REASONING_EFFORT = 'low';
    process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT = 'low';
    try {
      const api = createAgentModelRuntime('gpt-6-luna', 'project-api');
      const subscription = createAgentModelRuntime(
        'gpt-6-luna-codex-subscription', 'project-plan', undefined, 'owner-id', true,
      );
      expect(getAgentProviderOptions(api)).toMatchObject({
        openai: { forceReasoning: true, reasoningEffort: 'high' },
      });
      expect(getAgentProviderOptions(subscription)).toMatchObject({
        openai: { forceReasoning: true, reasoningEffort: 'high' },
      });
    } finally {
      if (previousOwner === undefined) delete process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = previousOwner;
      if (previousAzureKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousAzureKey;
      if (previousOpenRouterEffort === undefined) delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
      else process.env.OPENROUTER_AGENT_REASONING_EFFORT = previousOpenRouterEffort;
      if (previousCodexEffort === undefined) delete process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT;
      else process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT = previousCodexEffort;
    }
  });

  it('keeps OpenRouter GPT-5.6 routes available for legacy Azure configuration', () => {
    expect(resolveGPT56AgentProvider()).toBe('openrouter');
    expect(resolveGPT56AgentProvider('openrouter')).toBe('openrouter');
    expect(resolveGPT56AgentProvider('azure')).toBe('openrouter');
    expect(resolveGPT56AgentProvider('azure-openai')).toBe('openrouter');
    expect(resolveGPT56AgentProvider('unexpected-provider')).toBe('openrouter');

    for (const id of ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'] as const) {
      expect(resolveAgentModelSpec(id, undefined, 'openrouter')).toMatchObject({
        id,
        provider: 'openrouter',
        providerModelId: `openai/${id}`,
        billingModelId: `openai/${id}`,
        supportsImageInput: true,
      });
    }
  });

  it('migrates both Astra 6.2 preferences to the matching 6.3 path', () => {
    expect(normalizeRequestedAgentModelPreference('gpt-6.2-astra')).toBe('gpt-6.3-astra');
    expect(normalizeRequestedAgentModelPreference('gpt-6.2-astra-codex-subscription')).toBe('gpt-6.3-astra-codex-subscription');
    expect(resolveAgentModelSpec('auto', 'openai/gpt-6.2-astra').id).toBe('gpt-6.3-astra');
  });

  it.each(['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra'] as const)(
    'passes %s through older API and subscription contracts',
    (id) => {
      expect(normalizeRequestedAgentModelPreference(id)).toBe(id);
      expect(normalizeRequestedAgentModelPreference(`${id}-codex-subscription`)).toBe(`${id}-codex-subscription`);
      expect(resolveAgentModelSpec('auto', `openai/${id}`).id).toBe(id);
      expect(resolveAgentModelSpec(id, undefined, 'azure-openai')).toMatchObject({
        id, provider: 'openrouter', providerModelId: `openai/${id}`, billingModelId: `openai/${id}`,
      });
      expect(resolveAgentModelSpec(id, undefined, 'codex-subscription')).toMatchObject({
        id, provider: 'codex-subscription', providerModelId: id,
      });
    },
  );

  it('keeps the same product model ids when Codex subscription is selected', () => {
    expect(resolveGPT56AgentProvider('codex')).toBe('codex-subscription');
    expect(resolveGPT56AgentProvider('chatgpt')).toBe('codex-subscription');
    expect(resolveCodexSubscriptionFallbackProvider('openrouter')).toBe('openrouter');
    expect(resolveCodexSubscriptionFallbackProvider('codex-subscription')).toBe('openrouter');

    for (const id of ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'] as const) {
      expect(resolveAgentModelSpec(id, undefined, 'codex-subscription')).toMatchObject({
        id,
        provider: 'codex-subscription',
        providerModelId: id,
        billingModelId: id,
      });
    }
  });

  it('keeps GPT-5.6 on OpenRouter by default and uses Codex only for explicit plan options', () => {
    const previousOwner = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
    process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
    try {
      expect(resolveAgentModelSpecForUser(
        'gpt-5.6-terra',
        undefined,
        'owner-id',
        'azure-openai',
      )).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'openrouter',
      });
      for (const [preference, modelId] of [
        [CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES[0], 'gpt-6-luna'],
        [CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES[1], 'gpt-6-sol'],
        [CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES[2], 'gpt-6.1-sol'],
        [CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES[3], 'gpt-5.6-terra'],
        [CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES[4], 'gpt-5.6-sol'],
        [CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES[5], 'gpt-5.6-luna'],
      ] as const) {
        expect(resolveAgentModelSpecForUser(
          preference,
          undefined,
          'owner-id',
          'azure-openai',
        )).toMatchObject({
          id: modelId,
          provider: 'codex-subscription',
        });
        expect(normalizeAgentModelPreference(preference)).toBe(preference);
      }
    } finally {
      if (previousOwner === undefined) delete process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = previousOwner;
    }
  });

  it('defaults only the configured allowlist Auto route to the Codex subscription', () => {
    const previousOwner = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
    const previousAllowed = process.env.CODEX_SUBSCRIPTION_ALLOWED_USER_IDS;
    const previousDefault = process.env.AGENT_MODEL;
    process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
    process.env.CODEX_SUBSCRIPTION_ALLOWED_USER_IDS = ' test-user-id, second-test-id, test-user-id ';
    process.env.AGENT_MODEL = 'gpt-5.6-terra';
    try {
      expect([...getCodexSubscriptionAllowedUserIds()].sort()).toEqual([
        'owner-id',
        'second-test-id',
        'test-user-id',
      ]);
      expect(isCodexSubscriptionAllowedUser('test-user-id')).toBe(true);
      expect(defaultsToCodexSubscription(undefined, 'owner-id')).toBe(true);
      expect(defaultsToCodexSubscription('auto', 'owner-id')).toBe(true);
      expect(defaultsToCodexSubscription('auto', 'test-user-id')).toBe(true);
      expect(defaultsToCodexSubscription('gpt-5.6-terra', 'owner-id')).toBe(false);
      expect(defaultsToCodexSubscription('auto', 'someone-else')).toBe(false);

      expect(resolveAgentModelSpecForUser(
        undefined,
        undefined,
        'owner-id',
        'azure-openai',
      )).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'codex-subscription',
      });
      expect(resolveAgentModelSpecForUser(
        'auto',
        undefined,
        'owner-id',
        'azure-openai',
      )).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'codex-subscription',
      });
      expect(resolveAgentModelSpecForUser(
        'gpt-5.6-terra',
        undefined,
        'owner-id',
        'azure-openai',
      )).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'openrouter',
      });
      expect(resolveAgentModelSpecForUser(
        'auto',
        undefined,
        'test-user-id',
        'azure-openai',
      )).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'codex-subscription',
      });
      expect(resolveAgentModelSpecForUser(
        'auto',
        undefined,
        'someone-else',
        'azure-openai',
      )).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'openrouter',
      });
    } finally {
      if (previousOwner === undefined) delete process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = previousOwner;
      if (previousAllowed === undefined) delete process.env.CODEX_SUBSCRIPTION_ALLOWED_USER_IDS;
      else process.env.CODEX_SUBSCRIPTION_ALLOWED_USER_IDS = previousAllowed;
      if (previousDefault === undefined) delete process.env.AGENT_MODEL;
      else process.env.AGENT_MODEL = previousDefault;
    }
  });

  it('moves retired configured models to the Flash default without using a personal plan', () => {
    const previousDefault = process.env.AGENT_MODEL;
    const previousOwner = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
    try {
      process.env.AGENT_MODEL = 'us.anthropic.claude-sonnet-5';
      process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
      expect(defaultsToCodexSubscription('auto', 'owner-id', 'owner-id')).toBe(false);
      expect(resolveAgentModelSpecForUser('auto', process.env.AGENT_MODEL, 'owner-id', 'azure-openai', true))
        .toMatchObject({ id: 'deepseek-flash', provider: 'deepseek' });
    } finally {
      if (previousDefault === undefined) delete process.env.AGENT_MODEL;
      else process.env.AGENT_MODEL = previousDefault;
      if (previousOwner === undefined) delete process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = previousOwner;
    }
  });

  it('does not require Makaron Agent credits for the owner-funded Codex route', () => {
    expect(shouldRequireAgentCredits('codex-subscription')).toBe(false);
    expect(shouldRequireAgentCredits('grok-subscription')).toBe(false);
    expect(shouldRequireAgentCredits('azure-openai')).toBe(true);
    expect(shouldRequireAgentCredits('openrouter')).toBe(true);
    expect(shouldRequireAgentCredits('deepseek')).toBe(true);
  });

  it('keeps the Grok API and personal SuperGrok routes distinct and allowlisted', () => {
    const previous = {
      url: process.env.GROK_SUBSCRIPTION_RELAY_URL,
      secret: process.env.GROK_SUBSCRIPTION_RELAY_SECRET,
      owner: process.env.GROK_SUBSCRIPTION_OWNER_USER_ID,
    };
    process.env.GROK_SUBSCRIPTION_RELAY_URL = 'https://relay.example.test';
    process.env.GROK_SUBSCRIPTION_RELAY_SECRET = 'test-secret';
    process.env.GROK_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
    try {
      expect(resolveAgentModelSpec('grok-4.7')).toMatchObject({
        id: 'grok-4.7',
        provider: 'openrouter',
        providerModelId: 'x-ai/grok-4.7',
      });
      expect(resolveAgentModelSpecForUser(
        GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE,
        undefined,
        'owner-id',
      )).toMatchObject({
        id: 'grok-4.7',
        provider: 'grok-subscription',
        providerModelId: 'grok-4.7',
        billingModelId: 'grok-4.7',
      });
      expect(resolveAgentModelSpecForUser(
        GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE,
        undefined,
        'other-user',
      )).toMatchObject({
        id: 'grok-4.7',
        provider: 'openrouter',
        providerModelId: 'x-ai/grok-4.7',
      });
      const runtime = createAgentModelRuntime(
        GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE,
        'grok-project',
        undefined,
        'owner-id',
      );
      expect(typeof runtime.model === 'string' ? runtime.model : runtime.model.provider)
        .toBe('grok-subscription.chat');
      expect(getAgentProviderOptions(runtime)).toEqual({
        openai: { parallelToolCalls: false },
      });
      expect(normalizeAgentModelPreference(GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE))
        .toBe(GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE);
      expect(resolveAgentModelSpecForUser(
        GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE, undefined, 'database-only-user', undefined, true,
      ).provider).toBe('grok-subscription');
      expect(resolveAgentModelSpecForUser(
        GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE, undefined, 'owner-id', undefined, false,
      ).provider).toBe('openrouter');
    } finally {
      if (previous.url === undefined) delete process.env.GROK_SUBSCRIPTION_RELAY_URL;
      else process.env.GROK_SUBSCRIPTION_RELAY_URL = previous.url;
      if (previous.secret === undefined) delete process.env.GROK_SUBSCRIPTION_RELAY_SECRET;
      else process.env.GROK_SUBSCRIPTION_RELAY_SECRET = previous.secret;
      if (previous.owner === undefined) delete process.env.GROK_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.GROK_SUBSCRIPTION_OWNER_USER_ID = previous.owner;
    }
  });

  it('limits the personal Codex subscription to its owner and explicit allowlist', () => {
    expect(resolveGPT56AgentProviderForUser({
      configuredProvider: 'codex-subscription',
      userId: 'owner-id',
      ownerUserId: 'owner-id',
    })).toBe('codex-subscription');
    expect(resolveGPT56AgentProviderForUser({
      configuredProvider: 'codex-subscription',
      userId: 'database-user-id',
      ownerUserId: 'owner-id',
      dynamicallyAllowed: true,
    })).toBe('codex-subscription');
    expect(resolveGPT56AgentProviderForUser({
      configuredProvider: 'codex-subscription',
      userId: 'test-user-id',
      ownerUserId: 'owner-id',
      allowedUserIds: 'test-user-id',
      dynamicallyAllowed: false,
    })).toBe('openrouter');
    expect(resolveGPT56AgentProviderForUser({
      configuredProvider: 'codex-subscription',
      userId: 'test-user-id',
      ownerUserId: 'owner-id',
      allowedUserIds: 'test-user-id,second-test-id',
    })).toBe('codex-subscription');
    expect(resolveGPT56AgentProviderForUser({
      configuredProvider: 'codex-subscription',
      userId: 'someone-else',
      ownerUserId: 'owner-id',
      fallbackProvider: 'openrouter',
    })).toBe('openrouter');
    expect(() => resolveGPT56AgentProviderForUser({
      configuredProvider: 'codex-subscription',
      userId: 'owner-id',
      ownerUserId: '',
    })).toThrow('CODEX_SUBSCRIPTION_OWNER_USER_ID is required');
  });

  it('creates a Codex subscription Responses runtime without changing the Agent model', () => {
    const previousOwner = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
    const previousEffort = process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT;
    process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner-id';
    process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT = 'high';
    try {
      const runtime = createAgentModelRuntime(
        'gpt-5.6-terra',
        'private-project',
        'codex-subscription',
        'owner-id',
      );
      expect(runtime.spec).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'codex-subscription',
        providerModelId: 'gpt-5.6-terra',
      });
      expect(typeof runtime.model === 'string' ? runtime.model : runtime.model.provider)
        .toBe('codex-subscription.responses');
      expect(getAgentProviderOptions(runtime)).toEqual({
        openai: {
          parallelToolCalls: false,
          store: false,
          promptCacheKey: createAzureAgentPromptCacheKey('gpt-5.6-terra', 'private-project'),
          reasoningEffort: 'high',
        },
      });
      expect(resolveAgentModelSpecForUser(
        'gpt-5.6-terra',
        undefined,
        'someone-else',
        'codex-subscription',
      ).provider).toBe('openrouter');
    } finally {
      if (previousOwner === undefined) delete process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = previousOwner;
      if (previousEffort === undefined) delete process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT;
      else process.env.CODEX_SUBSCRIPTION_REASONING_EFFORT = previousEffort;
    }
  });

  it('lets a durable failover override an Azure environment without changing product model', () => {
    const previousAzureKey = process.env.AZURE_OPENAI_API_KEY;
    const previousOpenRouterKey = process.env.OPENROUTER_API_KEY;
    const previousProvider = process.env.GPT56_AGENT_PROVIDER;
    process.env.AZURE_OPENAI_API_KEY = 'stale-azure-key';
    process.env.OPENROUTER_API_KEY = 'openrouter-key';
    process.env.GPT56_AGENT_PROVIDER = 'azure-openai';
    try {
      const runtime = createAgentModelRuntime('gpt-5.6-terra', 'project-a', 'openrouter');
      expect(runtime.spec).toMatchObject({
        id: 'gpt-5.6-terra',
        provider: 'openrouter',
        providerModelId: 'openai/gpt-5.6-terra',
      });
    } finally {
      if (previousAzureKey === undefined) delete process.env.AZURE_OPENAI_API_KEY;
      else process.env.AZURE_OPENAI_API_KEY = previousAzureKey;
      if (previousOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousOpenRouterKey;
      if (previousProvider === undefined) delete process.env.GPT56_AGENT_PROVIDER;
      else process.env.GPT56_AGENT_PROVIDER = previousProvider;
    }
  });

  it('defaults auto to DeepSeek Flash and ignores retired Claude AGENT_MODEL values', () => {
    expect(resolveAgentModelSpec('auto').id).toBe('deepseek-flash');
    expect(resolveAgentModelSpec('auto', 'gpt-5.6-luna').id).toBe('gpt-5.6-luna');
    expect(resolveAgentModelSpec(undefined, 'us.anthropic.claude-sonnet-5').id)
      .toBe('deepseek-flash');
  });

  it('falls invalid client preferences back to auto', () => {
    expect(normalizeAgentModelPreference('arbitrary/provider-model')).toBe('auto');
  });

  it.each(['grok-4.5', 'x-ai/grok-4.5', 'grok-4.6', 'x-ai/grok-4.6'])(
    'migrates the legacy %s API preference to Grok 4.7',
    (legacy) => {
      expect(normalizeAgentModelPreference(legacy)).toBe('grok-4.7');
      expect(normalizeRequestedAgentModelPreference(legacy)).toBe('grok-4.7');
      expect(resolveAgentModelSpec('auto', legacy)).toMatchObject({
        id: 'grok-4.7',
        provider: 'openrouter',
        billingModelId: 'x-ai/grok-4.7',
      });
    },
  );

  it.each(['grok-4.5-grok-subscription', 'grok-4.6-grok-subscription'])(
    'migrates the legacy %s preference to the Grok 4.7 plan',
    (legacy) => {
      expect(normalizeAgentModelPreference(legacy)).toBe(GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE);
      expect(normalizeRequestedAgentModelPreference(legacy)).toBe(GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE);
      expect(normalizeRequestedAgentModelPreference('grok-4.7')).toBe('grok-4.7');
    },
  );

  it('rolls retired Claude requests to Auto/Flash but still rejects unknown API ids', () => {
    expect(normalizeRequestedAgentModelPreference('sonnet-5')).toBe('auto');
    expect(normalizeRequestedAgentModelPreference('us.anthropic.claude-opus-4-6-v1')).toBe('auto');
    expect(normalizeRequestedAgentModelPreference('arbitrary/provider-model')).toBeNull();
    expect(resolveAgentModelSpec(
      normalizeRequestedAgentModelPreference('sonnet-5') ?? undefined,
    ).id).toBe('deepseek-flash');
  });

  it('marks DeepSeek as text-only so image analysis uses the vision helper', () => {
    expect(resolveAgentModelSpec('deepseek-v4-pro').supportsImageInput).toBe(false);
  });


  it('fails clearly when explicit OpenRouter backup credentials are missing', () => {
    const previousKey = process.env.OPENROUTER_API_KEY;
    const previousProvider = process.env.GPT56_AGENT_PROVIDER;
    delete process.env.OPENROUTER_API_KEY;
    process.env.GPT56_AGENT_PROVIDER = 'openrouter';
    try {
      expect(() => createAgentModelRuntime('gpt-5.6-terra', 'project-a'))
        .toThrow('OPENROUTER_API_KEY is required');
    } finally {
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
      if (previousProvider === undefined) delete process.env.GPT56_AGENT_PROVIDER;
      else process.env.GPT56_AGENT_PROVIDER = previousProvider;
    }
  });

  it('uses the product reasoning default for OpenRouter GPT-5.6 models', () => {
    const previousKey = process.env.OPENROUTER_API_KEY;
    const previousEffort = process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    const previousProvider = process.env.GPT56_AGENT_PROVIDER;
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.GPT56_AGENT_PROVIDER = 'azure-openai';
    delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    try {
      const runtime = createAgentModelRuntime('gpt-5.6-terra', 'project-a');
      expect(getAgentProviderOptions(runtime)).toEqual({
        openai: {
          forceReasoning: true,
          parallelToolCalls: false,
          maxToolCalls: 2,
          store: false,
          promptCacheKey: createAzureAgentPromptCacheKey('gpt-5.6-terra', 'project-a'),
          reasoningEffort: 'medium',
        },
      });
    } finally {
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
      if (previousEffort === undefined) delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
      else process.env.OPENROUTER_AGENT_REASONING_EFFORT = previousEffort;
      if (previousProvider === undefined) delete process.env.GPT56_AGENT_PROVIDER;
      else process.env.GPT56_AGENT_PROVIDER = previousProvider;
    }
  });

  it('preserves each GPT-5.6 reasoning default on OpenRouter', () => {
    const previousKey = process.env.OPENROUTER_API_KEY;
    const previousProvider = process.env.GPT56_AGENT_PROVIDER;
    const previousEffort = process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.GPT56_AGENT_PROVIDER = 'openrouter';
    delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    try {
      expect(getAgentProviderOptions(createAgentModelRuntime('gpt-5.6-terra', 'project-a')))
        .toMatchObject({ openai: { reasoningEffort: 'medium' } });
      expect(getAgentProviderOptions(createAgentModelRuntime('gpt-5.6-sol', 'project-a')))
        .toMatchObject({ openai: { reasoningEffort: 'high' } });
      expect(getAgentProviderOptions(createAgentModelRuntime('gpt-5.6-luna', 'project-a')))
        .toMatchObject({ openai: { reasoningEffort: 'low' } });
    } finally {
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
      if (previousProvider === undefined) delete process.env.GPT56_AGENT_PROVIDER;
      else process.env.GPT56_AGENT_PROVIDER = previousProvider;
      if (previousEffort === undefined) delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
      else process.env.OPENROUTER_AGENT_REASONING_EFFORT = previousEffort;
    }
  });

  it('exposes native web search to OpenRouter and Codex subscription runtimes', () => {
    const previousAzureKey = process.env.AZURE_OPENAI_API_KEY;
    const previousOpenRouterKey = process.env.OPENROUTER_API_KEY;
    const previousEnabled = process.env.AGENT_WEB_SEARCH_ENABLED;
    const previousOwner = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = 'owner';
    delete process.env.AGENT_WEB_SEARCH_ENABLED;
    try {
      expect(Object.keys(getAgentProviderTools(
        createAgentModelRuntime('gpt-5.6-sol', 'project-a'),
      ))).toEqual(['web_search']);
      expect(Object.keys(getAgentProviderTools(
        createAgentModelRuntime('gpt-6-sol', 'project-a'),
      ))).toEqual(['web_search']);
      const subscriptionAuto = createAgentModelRuntime('gpt-6-luna-codex-subscription', 'project-a', 'azure-openai', 'owner', true);
      expect(subscriptionAuto.spec.provider).toBe('codex-subscription');
      expect(Object.keys(getAgentProviderTools(subscriptionAuto))).toEqual(['web_search']);
      expect(getAgentProviderTools(
        createAgentModelRuntime('grok-4.7', 'project-a'),
      )).toEqual({});
      process.env.AGENT_WEB_SEARCH_ENABLED = 'false';
      expect(getAgentProviderTools(subscriptionAuto)).toEqual({});
      expect(getAgentProviderTools(
        createAgentModelRuntime('gpt-5.6-luna', 'project-a'),
      )).toEqual({});
    } finally {
      if (previousAzureKey === undefined) delete process.env.AZURE_OPENAI_API_KEY;
      else process.env.AZURE_OPENAI_API_KEY = previousAzureKey;
      if (previousOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousOpenRouterKey;
      if (previousEnabled === undefined) delete process.env.AGENT_WEB_SEARCH_ENABLED;
      else process.env.AGENT_WEB_SEARCH_ENABLED = previousEnabled;
      if (previousOwner === undefined) delete process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID;
      else process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID = previousOwner;
    }
  });

  it('caps Azure provider-executed searches per response', () => {
    expect(resolveAzureOpenAIWebSearchMaxCalls(undefined)).toBe(2);
    expect(resolveAzureOpenAIWebSearchMaxCalls('0')).toBe(1);
    expect(resolveAzureOpenAIWebSearchMaxCalls('99')).toBe(5);
  });

  it('uses a stable, project-scoped Azure cache key without exposing the project id', () => {
    const first = createAzureAgentPromptCacheKey('gpt-5.6-terra', 'private-project-id');
    const repeated = createAzureAgentPromptCacheKey('gpt-5.6-terra', 'private-project-id');
    const otherProject = createAzureAgentPromptCacheKey('gpt-5.6-terra', 'other-project-id');
    const otherTier = createAzureAgentPromptCacheKey('gpt-5.6-sol', 'private-project-id');

    expect(first).toBe(repeated);
    expect(first).not.toBe(otherProject);
    expect(first).not.toBe(otherTier);
    expect(first).not.toContain('private-project-id');
    expect(first.length).toBeLessThanOrEqual(64);
  });

  it('fails clearly instead of falling back to an unrelated OpenAI key', () => {
    const previous = process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    try {
      expect(() => createAgentModelRuntime('deepseek-v4-pro', 'project-a'))
        .toThrow('DEEPSEEK_API_KEY is required');
    } finally {
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = previous;
    }
  });

  it('keeps Grok on its independent medium default instead of leaking Anthropic effort', () => {
    const previousOpenRouterKey = process.env.OPENROUTER_API_KEY;
    const previousAnthropicEffort = process.env.AGENT_REASONING_EFFORT;
    const previousOpenRouterEffort = process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.AGENT_REASONING_EFFORT = 'max';
    delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
    try {
      const runtime = createAgentModelRuntime('grok-4.7', 'project-a');
      expect(getAgentProviderOptions(runtime))
        .toMatchObject({ openrouter: { reasoning: { effort: 'medium' } } });
    } finally {
      if (previousOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousOpenRouterKey;
      if (previousAnthropicEffort === undefined) delete process.env.AGENT_REASONING_EFFORT;
      else process.env.AGENT_REASONING_EFFORT = previousAnthropicEffort;
      if (previousOpenRouterEffort === undefined) delete process.env.OPENROUTER_AGENT_REASONING_EFFORT;
      else process.env.OPENROUTER_AGENT_REASONING_EFFORT = previousOpenRouterEffort;
    }
  });
});

describe('DeepSeek V4.1 Flash', () => {
  it('selects the official multimodal model as the Auto default', () => {
    expect(normalizeRequestedAgentModelPreference('deepseek-flash')).toBe('deepseek-flash');
    expect(resolveAgentModelSpec('deepseek-flash')).toMatchObject({provider: 'deepseek', providerModelId: 'deepseek-flash', billingModelId: 'deepseek/deepseek-flash', supportsImageInput: true});
    expect(resolveAgentModelSpec('auto').id).toBe('deepseek-flash');
  });
});
