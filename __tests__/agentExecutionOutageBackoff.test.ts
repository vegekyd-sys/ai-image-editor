// @vitest-environment node
import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText } from 'ai';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentStreamEvent } from '@/lib/agent';
import { dispatchAgentExecutionAttempt } from '@/lib/agent-execution-dispatch';
import { runAgentExecutionAttempt } from '@/lib/agent-execution-runner';
import { stopAgentRun } from '@/lib/agent-run-stop';
import { classifyModelTermination } from '@/lib/agent-terminal';

const modelStream = vi.hoisted(() => vi.fn<() => AsyncGenerator<AgentStreamEvent>>());
vi.mock('@/lib/agent', () => ({ runMakaronAgent: modelStream, prefetchAgentPrompt: vi.fn() }));
vi.mock('@/lib/agent-context', () => ({ buildPromptContext: async () => ({
  fullPrompt: 'synthetic prompt', history: [], snapshotImages: [], contextStats: {}, currentSnapshotIndex: 0,
}) }));
vi.mock('@/lib/agentDualWriter', () => ({ AgentDualWriter: class {
  initializeSequence = vi.fn();
  beginContinuationTurn = vi.fn();
  persistHeartbeat = vi.fn(async () => {});
  processAndEnqueue = vi.fn();
  flush = vi.fn();
} }));
vi.mock('@/lib/agent-perf', () => ({ AgentPerf: class { mark = vi.fn(); span = () => vi.fn(); } }));
vi.mock('@/lib/agent-execution-dispatch', () => ({ dispatchAgentExecutionAttempt: vi.fn(async () => true) }));
vi.mock('@/lib/openai-direct', () => ({ refreshOpenAIDirectBudget: vi.fn() }));
vi.mock('@/lib/studio-run', () => ({ WorkspaceStudioRunStore: class { async listRuns() { return []; } } }));
vi.mock('@/lib/billing/credits', () => ({ recordAgentTokenUsage: vi.fn(), deductWebSearchCalls: vi.fn() }));

type Row = Record<string, unknown>;
const origin = 'https://test.example';
const start = Date.parse('2026-12-11T04:27:44Z');

function executionFixture(maxAttempts = 40, requestedAgentModel = 'deepseek-flash') {
  const run = {
    id: 'run', status: 'running', project_id: 'project', user_id: 'user', prompt: 'synthetic prompt',
    attempt_count: 0, input_version: 0, lease_token: null as string | null,
    next_attempt_at: new Date(start).toISOString() as string | null,
    lease_expires_at: null as string | null,
    metadata: { executionRequest: { origin, requestedAgentModel, codexSubscriptionAllowed: false } },
    execution_policy: { durable: true, maxAttempts },
  };
  const tables: Record<string, Row[]> = {
    agent_runs: [run], agent_attempts: [], agent_context_snapshots: [], agent_run_inputs: [],
  };
  const admin = {
    // Match the date and lease predicates of claim_agent_execution_for_origin.
    async rpc() {
      if (run.status !== 'running'
        || (run.next_attempt_at && Date.parse(run.next_attempt_at) > Date.now())
        || (run.lease_expires_at && Date.parse(run.lease_expires_at) > Date.now())) return { data: [] };
      run.attempt_count++;
      run.next_attempt_at = null;
      run.lease_token = `lease-${run.attempt_count}`;
      run.lease_expires_at = new Date(Date.now() + 180_000).toISOString();
      return { data: [{ ...run, attempt_no: run.attempt_count, run_id: run.id }] };
    },
    from(table: string) {
      const rows = tables[table];
      const filters: Array<(row: Row) => boolean> = [];
      let changes: Row | undefined;
      let inserted: Row | undefined;
      let descending = false;
      let limit = Infinity;
      const execute = () => {
        if (inserted) {
          const row = { id: `${table}-${rows.length + 1}`, ...inserted };
          rows.push(row);
          return [row];
        }
        const selected = rows.filter(row => filters.every(filter => filter(row)));
        if (descending) selected.reverse();
        return selected.slice(0, limit).map(row => ({ ...Object.assign(row, changes) }));
      };
      const builder = {
        select: () => builder,
        eq(key: string, value: unknown) { filters.push(row => row[key] === value); return builder; },
        neq(key: string, value: unknown) { filters.push(row => row[key] !== value); return builder; },
        lt(key: string, value: number) { filters.push(row => Number(row[key]) < value); return builder; },
        in(key: string, values: unknown[]) { filters.push(row => values.includes(row[key])); return builder; },
        order(_key: string, options: { ascending: boolean }) { descending = !options.ascending; return builder; },
        limit(value: number) { limit = value; return builder; },
        insert(input: Row) { inserted = input; return builder; },
        update(input: Row) { changes = input; return builder; },
        async single() { return { data: execute()[0] ?? null, error: null }; },
        async maybeSingle() { return builder.single(); },
        then(resolve: (result: { data: Row[]; error: null }) => void) { resolve({ data: execute(), error: null }); },
      };
      return builder;
    },
  };
  vi.useFakeTimers();
  vi.setSystemTime(start);
  return {
    run, tables,
    attempt: () => runAgentExecutionAttempt(run.id, { admin: admin as never, origin, timelineVersion: 1 }),
    stop: () => stopAgentRun(admin as never, run.id, run.user_id),
  };
}

function mockDeepSeek(responses: Array<number | string>, options: {
  provider?: string; errorMessage?: string; committedTool?: boolean;
} = {}) {
  const calls: number[] = [];
  const fetch = vi.fn(async () => {
    calls.push((Date.now() - start) / 1000);
    const status = responses.shift();
    if (typeof status === 'number' && status !== 200) {
      return Response.json({ error: {
        message: options.errorMessage ?? 'Synthetic upstream failure mentioning 500 and 503',
      } }, { status });
    }
    const finish = {
      id: 'synthetic', created: 1, model: 'deepseek-flash',
      choices: [{ index: 0, delta: { content: 'Recovered' }, finish_reason: status === 200 ? 'stop' : status }],
    };
    return new Response(`data: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const model = createDeepSeek({ apiKey: 'mock-key', fetch }).chat('deepseek-flash');
  modelStream.mockImplementation(async function* () {
    if (options.committedTool && calls.length === 0) {
      yield { type: 'tool_result', tool: 'write_file', output: { success: true } };
    }
    const result = streamText({ model, prompt: 'synthetic prompt', maxRetries: 0, onError() {} });
    let assessment;
    for await (const part of result.fullStream) {
      if (part.type !== 'error' && part.type !== 'finish') continue;
      if (assessment) continue;
      assessment = classifyModelTermination({
        provider: options.provider ?? 'deepseek',
        finalStepTextChars: 0, finalStepToolCalls: 0, finalStepDeliveredArtifact: false,
        ...(part.type === 'error'
          ? { sawFinish: false, streamError: part.error }
          : { sawFinish: true, finishReason: part.finishReason, rawFinishReason: part.rawFinishReason }),
      });
    }
    if (!assessment) throw new Error('Mock stream produced no terminal event');
    if (assessment.ok) yield { type: 'done' };
    else yield {
      type: 'error', code: assessment.code, recoverable: assessment.retryable, message: 'synthetic failure',
      checkpoint: {
        providerOutageStatus: assessment.providerOutageStatus,
        errorDetail: assessment.detail,
        draftPath: 'project/drafts/saved.json',
      },
    };
  });
  return calls;
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('spaces three zero-token DeepSeek 503s and completes from the persisted handoff when healthy', async () => {
  const { run, tables, attempt } = executionFixture();
  const calls = mockDeepSeek([503, 503, 503, 200]);
  const delays: number[] = [];
  const earlyClaims: boolean[] = [];
  let result = await attempt();
  for (let index = 0; index < 3; index++) {
    expect(result).toMatchObject({ status: 'handed_off', terminalCode: 'stream_error' });
    expect(run.lease_token).toBeNull();
    const due = Date.parse(run.next_attempt_at!);
    delays.push((due - Date.now()) / 1000);
    vi.setSystemTime(Date.now() + 1000);
    const early = await attempt();
    earlyClaims.push(early.claimed);
    if (!early.claimed) vi.setSystemTime(due);
    result = early.claimed ? early : await attempt();
  }
  expect({ calls, delays, earlyClaims }).toEqual({
    calls: [0, 60, 180, 420], delays: [60, 120, 240], earlyClaims: [false, false, false],
  });
  expect(dispatchAgentExecutionAttempt).not.toHaveBeenCalled();
  expect(tables.agent_context_snapshots[0]).toMatchObject({ content: {
    artifacts: [{ kind: 'composition_draft', path: 'project/drafts/saved.json' }],
  } });
  expect(result.status).toBe('completed');
  expect(run).toMatchObject({ status: 'completed', next_attempt_at: null, attempt_count: 4 });
});

it('backs off HTTP 500 after a committed tool and a stop prevents resumption', async () => {
  const { run, tables, attempt, stop } = executionFixture();
  const calls = mockDeepSeek([500], { committedTool: true });
  expect((await attempt()).status).toBe('handed_off');
  expect(tables.agent_attempts[0]).toMatchObject({ metadata: {
    committedTools: ['write_file'], providerOutageStatus: 500,
  } });
  const due = Date.parse(run.next_attempt_at!);
  expect(due - start).toBe(60_000);
  expect(await stop()).toBe(true);
  vi.setSystemTime(due);
  expect(await attempt()).toMatchObject({ claimed: false });
  expect(run).toMatchObject({ status: 'aborted', next_attempt_at: null });
  expect(calls).toEqual([0]);
});

it('caps consecutive backoff at four minutes and respects the existing attempt budget', async () => {
  const { run, attempt } = executionFixture(5);
  const calls = mockDeepSeek([503, 500, 503, 500, 503]);
  for (const delay of [60, 120, 240, 240]) {
    expect((await attempt()).status).toBe('handed_off');
    const due = Date.parse(run.next_attempt_at!);
    expect(due - Date.now()).toBe(delay * 1000);
    vi.setSystemTime(due);
  }
  expect((await attempt()).status).toBe('failed');
  expect(run).toMatchObject({ status: 'failed', next_attempt_at: null, attempt_count: 5 });
  expect(dispatchAgentExecutionAttempt).not.toHaveBeenCalled();
  expect(calls).toEqual([0, 60, 180, 420, 660]);
});

it('keeps a concurrent claim out while a scheduled retry is working and applies queued input on success', async () => {
  const { run, tables, attempt } = executionFixture();
  const calls = mockDeepSeek([503, 200]);
  await attempt();
  const due = run.next_attempt_at;
  // The append RPC changes input_version and preserves an existing next_attempt_at.
  run.input_version++;
  tables.agent_run_inputs.push({ id: 'input', run_id: run.id, content: 'synthetic follow-up', status: 'pending' });
  expect((await attempt()).claimed).toBe(false);
  expect(tables.agent_run_inputs[0].status).toBe('pending');
  vi.setSystemTime(Date.parse(due!));
  const results = await Promise.all([attempt(), attempt()]);
  expect(results.filter(result => result.claimed).map(result => result.status)).toEqual(['completed']);
  expect(tables.agent_run_inputs[0]).toMatchObject({ status: 'applied', applied_attempt_id: 'agent_attempts-2' });
  expect(calls).toEqual([0, 60]);
});

it.each([
  { status: 400, code: 'stream_error', outcome: 'handed_off' },
  { status: 400, code: 'reference_image_unavailable', outcome: 'failed',
    errorMessage: 'messages[2].content[1]: Failed to download image from https://test.example/503' },
  { status: 429, code: 'stream_error', outcome: 'handed_off' },
  { status: '503', code: 'provider_error', outcome: 'handed_off' },
  { status: 503, code: 'stream_error', outcome: 'handed_off', provider: 'openrouter', model: 'gpt-5.6-sol' },
])('keeps $provider $status / $code on its original $outcome path', async ({ status, code, outcome, provider, model, errorMessage }) => {
  const { run, attempt } = executionFixture(40, model);
  mockDeepSeek([status], { provider, errorMessage });
  expect(await attempt()).toMatchObject({ status: outcome, terminalCode: code });
  if (outcome === 'handed_off') {
    expect(run.next_attempt_at).toBe(new Date(start).toISOString());
    expect(dispatchAgentExecutionAttempt).toHaveBeenCalledTimes(1);
  } else {
    expect(dispatchAgentExecutionAttempt).not.toHaveBeenCalled();
  }
  expect(run.metadata).not.toMatchObject({ lastHandoff: { providerOutageRetry: true } });
});
