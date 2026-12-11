import { isOpenAIQuotaExhausted } from './openai-direct-state';
import type { ApplicationCompaction } from './agent-history-compaction';
import type { ModelMessage } from 'ai';
import type { AgentModelProvider } from './agent-models';
import type { SupabaseClient } from '@supabase/supabase-js';

export const EXECUTION_SCHEMA_VERSION = 1;
// Heartbeat lease, independent of the 25-minute model attempt budget.
export const DEFAULT_ATTEMPT_LEASE_SECONDS = 180;
export const DEFAULT_ATTEMPT_BUDGET_MS = 1_500_000;
export const DEFAULT_ATTEMPT_MAX_STEPS = 60;
export const DEFAULT_MAX_ATTEMPTS = 40;
export const MAX_SAME_PROVIDER_ATTEMPTS = 5;
export const MAX_CONSECUTIVE_INTERRUPTED_ATTEMPTS = 3;

export function countConsecutiveInterruptedAttempts(
  attemptsNewestFirst: ProviderAttemptObservation[],
  inputEpoch: number,
): number {
  let count = 0;
  for (const attempt of attemptsNewestFirst) {
    if (Number(attempt.metadata?.inputEpoch ?? 0) !== inputEpoch
      || attempt.terminal_code !== 'lease_expired') break;
    count += 1;
  }
  return count;
}

export interface AgentContextPolicy {
  contextWindowTokens: number;
  historySoftLimitTokens: number;
  providerClearToolUsesAtTokens: number;
  providerCompactAtTokens: number;
}

export interface ExecutionArtifactPointer {
  kind: string;
  path?: string;
  url?: string;
  label?: string;
}

export interface DurableExecutionSnapshot {
  version: 1;
  objective: string;
  acceptanceCriteria: string[];
  decisions: string[];
  completedWork: string[];
  artifacts: ExecutionArtifactPointer[];
  openQuestions: string[];
  nextAction: string;
  currentWorkUnit: string;
  attemptSummary?: string;
  checkpoint?: Record<string, unknown>;
  providerCompaction?: {
    provider?: 'anthropic' | 'openai' | 'application';
    application?: ApplicationCompaction;
    originProvider?: AgentModelProvider;
    modelId?: string;
    compactedThrough?: string;
    summary?: string;
    appliedEdits?: Array<Record<string, unknown>>;
    item?: {
      kind: 'openai.compaction';
      providerKey: string;
      itemId: string;
      encryptedContent: string;
    };
    inputTokens?: number;
  };
}

export interface DurableExecutionRef {
  leaseToken?: string;
  runId: string;
  attemptId: string;
  attemptNo: number;
  /** Infrastructure epoch claimed at attempt start; never a workflow state. */
  inputEpoch: number;
}

export interface ContextSelectionStats {
  estimatedTokens: number;
  availableTokens: number;
  selectedMessages: number;
  droppedMessages: number;
  usedSnapshot: boolean;
  compactionRequired: boolean;
}

export interface ExecutionLeaseState {
  status?: string | null;
  lease_token?: string | null;
}

export function isConfirmedExecutionLeaseLoss(input: {
  renewSucceeded: boolean;
  renewError?: unknown;
  verifyError?: unknown;
  state?: ExecutionLeaseState | null;
  expectedLeaseToken: string;
}): boolean {
  if (input.renewSucceeded) return false;
  if (input.renewError || input.verifyError || !input.state) return false;
  return input.state.status !== 'running'
    || input.state.lease_token !== input.expectedLeaseToken;
}

export function isRetryableProviderOutage(detail: unknown): boolean {
  if (typeof detail !== 'string' || !detail.trim()) return false;
  return isProviderEndpointUnreachable(detail)
    || /(?:serviceunavailableexception|bedrock.{0,120}(?:unable to process|service unavailable)|\b(?:401|403|408|429|500|502|503|504)\b|econnreset|tls connection was established|step timeout.{0,80}exceeded)/i.test(detail);
}

/**
 * The provider endpoint was never reached: no TLS session, DNS miss, refused
 * connection, or a Cloudflare tunnel that no longer exists. Unlike a stream
 * that drops mid-response, retrying the same endpoint seconds later almost
 * never succeeds (typical cause: a quick-tunnel relay URL that rotated).
 */
export function isProviderEndpointUnreachable(detail: unknown): boolean {
  if (typeof detail !== 'string' || !detail.trim()) return false;
  return /(?:cannot connect to api|before secure tls connection was established|\b(?:enotfound|econnrefused|eai_again|ehostunreach|enetunreach)\b|argo tunnel error|cloudflare tunnel error|error code:?\s*1033)/i.test(detail);
}

/** Total attempts on an unreachable subscription relay before using the API backup. */
export const MAX_UNREACHABLE_SUBSCRIPTION_ATTEMPTS = 2;
const SUBSCRIPTION_RELAY_UNREACHABLE_TTL_MS = 3 * 60_000;
const unreachableSubscriptionRelays = new Map<string, number>();

/**
 * Remember, per server process, that a subscription relay could not be reached,
 * so the next run goes straight to the API backup instead of rediscovering the
 * outage through several durable attempts. A reachable attempt clears it.
 */
export function noteSubscriptionRelayAttempt(
  provider: string,
  outcome: { terminalDetail?: unknown; reachable: boolean },
  now = Date.now(),
): void {
  if (provider !== 'codex-subscription' && provider !== 'grok-subscription') return;
  if (isProviderEndpointUnreachable(outcome.terminalDetail)) {
    unreachableSubscriptionRelays.set(provider, now + SUBSCRIPTION_RELAY_UNREACHABLE_TTL_MS);
  } else if (outcome.reachable) {
    unreachableSubscriptionRelays.delete(provider);
  }
}

export function isSubscriptionRelayRecentlyUnreachable(provider: string, now = Date.now()): boolean {
  const until = unreachableSubscriptionRelays.get(provider);
  if (until === undefined) return false;
  if (until > now) return true;
  unreachableSubscriptionRelays.delete(provider);
  return false;
}

export function resetSubscriptionRelayReachabilityForTests(): void {
  unreachableSubscriptionRelays.clear();
}

function shouldLeaveUnreachableSubscriptionRelay(
  provider: string,
  retryableFailureCount: number,
  latestFailureDetail: unknown,
): boolean {
  return isSubscriptionRelayRecentlyUnreachable(provider)
    || (
      isProviderEndpointUnreachable(latestFailureDetail)
      && retryableFailureCount >= MAX_UNREACHABLE_SUBSCRIPTION_ATTEMPTS
    );
}

export function isCodexSubscriptionTerminalFailure(detail: unknown): boolean {
  if (typeof detail !== 'string' || !detail.trim()) return false;
  return /(?:CODEX_SUBSCRIPTION_AUTH_UNAVAILABLE|UsageLimitExceeded|usage[_ -]?limit|usage_not_included|insufficient_quota|\b(?:401|403|429)\b)/i.test(detail);
}

export function isGrokSubscriptionTerminalFailure(detail: unknown): boolean {
  if (typeof detail !== 'string' || !detail.trim()) return false;
  return /(?:GROK_SUBSCRIPTION_(?:RELAY|AUTH|USER)|UsageLimitExceeded|usage[_ -]?limit|usage_not_included|insufficient_quota|\b(?:401|403|429)\b)/i.test(detail);
}

export function shouldFailoverCodexSubscriptionToApi(input: {
  requestedProvider: string;
  hasApiFallback: boolean;
  previousProviderFailover: boolean;
  retryableFailureCount: number;
  latestFailureDetail?: unknown;
}): boolean {
  return input.requestedProvider === 'codex-subscription'
    && input.hasApiFallback
    && (
      input.previousProviderFailover
      || isCodexSubscriptionTerminalFailure(input.latestFailureDetail)
      || shouldLeaveUnreachableSubscriptionRelay(
        input.requestedProvider,
        input.retryableFailureCount,
        input.latestFailureDetail,
      )
      || input.retryableFailureCount >= MAX_SAME_PROVIDER_ATTEMPTS
    );
}

/**
 * The owner's direct OpenAI key moves to the paid fallback API immediately on a
 * quota/auth refusal and after repeated retryable failures otherwise.
 */
export function shouldFailoverOpenAIDirectToApi(input: {
  requestedProvider: string;
  hasApiFallback: boolean;
  previousProviderFailover: boolean;
  retryableFailureCount: number;
  latestFailureDetail?: unknown;
}): boolean {
  return input.requestedProvider === 'openai'
    && input.hasApiFallback
    && (
      input.previousProviderFailover
      || isOpenAIQuotaExhausted(input.latestFailureDetail)
      || /invalid_api_key|incorrect api key|\b401\b/i.test(String(input.latestFailureDetail ?? ''))
      || input.retryableFailureCount >= MAX_SAME_PROVIDER_ATTEMPTS
    );
}

export function shouldFailoverGrokSubscriptionToApi(input: {
  requestedProvider: string;
  hasApiFallback: boolean;
  previousProviderFailover: boolean;
  retryableFailureCount: number;
  latestFailureDetail?: unknown;
}): boolean {
  return input.requestedProvider === 'grok-subscription'
    && input.hasApiFallback
    && (
      input.previousProviderFailover
      || isGrokSubscriptionTerminalFailure(input.latestFailureDetail)
      || shouldLeaveUnreachableSubscriptionRelay(
        input.requestedProvider,
        input.retryableFailureCount,
        input.latestFailureDetail,
      )
      || input.retryableFailureCount >= MAX_SAME_PROVIDER_ATTEMPTS
    );
}

export function isSafeToEnterSubscriptionApiFallback(
  attempts: Array<{ metadata?: Record<string, unknown> | null }>,
  inputEpoch: number,
  provider: Extract<AgentModelProvider, 'codex-subscription' | 'grok-subscription'>,
): boolean {
  return !attempts.some((attempt) => {
    const metadata = attempt.metadata;
    if (metadata?.provider !== provider || Number(metadata.inputEpoch) !== inputEpoch) return false;
    return metadata.fallbackSafety !== 'safe'
      || metadata.hadVisibleOutput === true
      || metadata.deliveredArtifact === true
      || (Array.isArray(metadata.committedTools) && metadata.committedTools.length > 0);
  });
}

export function isSafeToEnterCodexSubscriptionApiFallback(
  attempts: Array<{ metadata?: Record<string, unknown> | null }>,
  inputEpoch: number,
): boolean {
  return isSafeToEnterSubscriptionApiFallback(attempts, inputEpoch, 'codex-subscription');
}

export interface ProviderAttemptObservation {
  terminal_code?: string | null;
  metadata?: Record<string, unknown> | null;
}

// Each run keeps its existing attempt budget. Consecutive outages spread it
// out across cron ticks, while unrelated handoffs start a fresh backoff.
export function deepSeekOutageRetryDelayMs(
  attemptsNewestFirst: ProviderAttemptObservation[],
  modelId: string,
): number {
  let delay = 60_000;
  for (const attempt of attemptsNewestFirst) {
    const status = attempt.metadata?.providerOutageStatus;
    if (attempt.terminal_code !== 'stream_error' || attempt.metadata?.provider !== 'deepseek'
      || attempt.metadata?.model !== modelId || (status !== 500 && status !== 503)) break;
    delay *= 2;
    if (delay >= 240_000) break;
  }
  return delay;
}

export function countConsecutiveRetryableProviderFailures(
  attemptsNewestFirst: ProviderAttemptObservation[],
  modelId: string,
): number {
  let failures = 0;
  for (const attempt of attemptsNewestFirst) {
    if (attempt.metadata?.model !== modelId) continue;
    if (
      attempt.terminal_code !== 'stream_error'
      || !isRetryableProviderOutage(attempt.metadata?.terminalDetail)
    ) {
      break;
    }
    failures += 1;
  }
  return failures;
}

export function buildRecoverablePreflightInstruction(warning: unknown): string {
  if (typeof warning !== 'string' || !warning.trim()) return '';
  return [
    '[System recoverable preflight warning]',
    `A harness preflight check found a recoverable problem: ${warning.trim().slice(0, 2_000)}`,
    'This warning did not block the model call. Diagnose and repair the persisted artifact or source, then continue the objective. Do not ignore the warning or merely describe it.',
  ].join('\n');
}

export function getAgentContextPolicy(_modelId: string): AgentContextPolicy {
  return {
    contextWindowTokens: 1_000_000,
    historySoftLimitTokens: 420_000,
    providerClearToolUsesAtTokens: 500_000,
    providerCompactAtTokens: 650_000,
  };
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const bytes = new TextEncoder().encode(text).length;
  return Math.max(1, Math.ceil(bytes / 3.2));
}

export function estimateModelMessageTokens(message: ModelMessage): number {
  return 8 + estimateTextTokens(JSON.stringify(message));
}

export function selectModelHistoryWithinBudget(input: {
  messages: ModelMessage[];
  policy: AgentContextPolicy;
  reservedTokens?: number;
  snapshot?: DurableExecutionSnapshot | null;
}): { messages: ModelMessage[]; stats: ContextSelectionStats } {
  const reservedTokens = Math.max(0, input.reservedTokens ?? 0);
  const availableTokens = Math.max(
    8_000,
    input.policy.providerCompactAtTokens - reservedTokens - 16_000,
  );
  const estimatedTokens = input.messages.reduce(
    (sum, message) => sum + estimateModelMessageTokens(message),
    0,
  );
  return {
    // Context selection must never become an implicit lossy compactor. The
    // complete per-step budget is evaluated when system, tools and prompt are available.
    messages: input.messages,
    stats: {
      estimatedTokens,
      availableTokens,
      selectedMessages: input.messages.length,
      droppedMessages: 0,
      usedSnapshot: Boolean(input.snapshot),
      compactionRequired: estimatedTokens > availableTokens,
    },
  };
}

export function formatDurableExecutionSnapshot(snapshot: DurableExecutionSnapshot | null | undefined): string {
  if (!snapshot) return '';
  const lines = [
    '[Durable Execution Handoff]',
    `Objective: ${snapshot.objective}`,
    snapshot.acceptanceCriteria.length ? `Acceptance criteria:\n${snapshot.acceptanceCriteria.map(item => `- ${item}`).join('\n')}` : '',
    snapshot.decisions.length ? `Decisions that must be preserved:\n${snapshot.decisions.map(item => `- ${item}`).join('\n')}` : '',
    snapshot.completedWork.length ? `Completed work:\n${snapshot.completedWork.map(item => `- ${item}`).join('\n')}` : '',
    snapshot.artifacts.length ? `Durable artifacts:\n${snapshot.artifacts.map(item => `- ${item.kind}: ${item.path || item.url || item.label || 'persisted'}`).join('\n')}` : '',
    snapshot.openQuestions.length ? `Open questions:\n${snapshot.openQuestions.map(item => `- ${item}`).join('\n')}` : '',
    snapshot.attemptSummary ? `Previous attempt summary: ${snapshot.attemptSummary}` : '',
    `Next action: ${snapshot.nextAction}`,
    'Continue from this handoff. Do not repeat completed side effects or reread broad skill catalogs.',
    '',
  ];
  return `${lines.filter(Boolean).join('\n')}\n`;
}

export function normalizeExecutionSnapshot(
  value: unknown,
  fallback: Pick<DurableExecutionSnapshot, 'objective' | 'currentWorkUnit' | 'nextAction'>,
): DurableExecutionSnapshot {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const strings = (key: string) => Array.isArray(record[key])
    ? (record[key] as unknown[]).filter((item): item is string => typeof item === 'string').slice(0, 50)
    : [];
  const artifacts = Array.isArray(record.artifacts)
    ? record.artifacts.filter((item): item is ExecutionArtifactPointer => !!item && typeof item === 'object').slice(0, 50)
    : [];
  return {
    version: 1,
    objective: typeof record.objective === 'string' && record.objective.trim()
      ? record.objective
      : fallback.objective,
    acceptanceCriteria: strings('acceptanceCriteria'),
    decisions: strings('decisions'),
    completedWork: strings('completedWork'),
    artifacts,
    openQuestions: strings('openQuestions'),
    nextAction: typeof record.nextAction === 'string' && record.nextAction.trim()
      ? record.nextAction
      : fallback.nextAction,
    currentWorkUnit: typeof record.currentWorkUnit === 'string' && record.currentWorkUnit.trim()
      ? record.currentWorkUnit
      : fallback.currentWorkUnit,
    attemptSummary: typeof record.attemptSummary === 'string' ? record.attemptSummary.slice(0, 12_000) : undefined,
    checkpoint: record.checkpoint && typeof record.checkpoint === 'object'
      ? record.checkpoint as Record<string, unknown>
      : undefined,
    providerCompaction: record.providerCompaction && typeof record.providerCompaction === 'object'
      ? record.providerCompaction as DurableExecutionSnapshot['providerCompaction']
      : undefined,
  };
}

export function buildTypedCompactionMessage(
  snapshot: DurableExecutionSnapshot | null | undefined,
  modelId?: string,
  agentProvider?: AgentModelProvider,
): ModelMessage | null {
  const compaction = snapshot?.providerCompaction;
  if (compaction?.provider === 'application') return null;
  if (compaction?.modelId && modelId && compaction.modelId !== modelId) return null;
  if (compaction?.item) {
    const { providerKey, itemId, encryptedContent } = compaction.item;
    // Direct OpenAI and personal Codex both serialize under "openai". A legacy
    // record with that namespace alone has no trustworthy transport identity.
    const origin = compaction.originProvider ?? (providerKey === 'azure' ? 'azure-openai' : undefined);
    if (!compaction.modelId || compaction.modelId !== modelId || !origin || !['azure-openai', 'codex-subscription', 'openai'].includes(origin) || agentProvider !== origin || !itemId || !encryptedContent ||
        providerKey !== (origin === 'azure-openai' ? 'azure' : 'openai')) return null;
    return {
      role: 'assistant',
      content: [{
        type: 'custom',
        kind: 'openai.compaction',
        providerOptions: {
          [providerKey]: {
            type: 'compaction',
            itemId,
            encryptedContent,
          },
        },
      }],
    } as ModelMessage;
  }

  const summary = compaction?.summary?.trim();
  if (!summary) return null;
  if (agentProvider && agentProvider !== 'azure-openai') {
    return {
      role: 'assistant',
      content: [{ type: 'text', text: summary }],
    } as ModelMessage;
  }
  return {
    role: 'assistant',
    content: [{
      type: 'text',
      text: summary,
      providerOptions: { anthropic: { type: 'compaction' } },
    }],
  } as ModelMessage;
}

export function stableOperationKey(
  toolName: string,
  input: unknown,
  inputEpoch = 0,
): string {
  // Retries of the same instruction reuse side effects across attempts. A real
  // new user input advances the epoch and may intentionally repeat the tool.
  // Studio workflow stages never participate in Agent operation identity.
  const stable = (value: unknown): string => {
    if (value == null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`)
      .join(',')}}`;
  };
  const text = `${inputEpoch}\n${toolName}\n${stable(input)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193);
    h2 = Math.imul(h2 ^ text.charCodeAt(i), 0x85ebca6b);
  }
  return `${toolName}:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function shouldScheduleNextAttempt(input: {
  executionStatus: string;
  attemptNo: number;
  maxAttempts?: number;
  terminal: 'completed' | 'retryable' | 'killed' | 'failed';
}): boolean {
  return input.executionStatus === 'running'
    && input.terminal !== 'completed'
    && input.terminal !== 'failed'
    && input.attemptNo < (input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
}

export class AgentExecutionStore {
  constructor(
    private supabase: SupabaseClient,
    private userId?: string,
    private projectId?: string,
  ) {}

  async latestSnapshot(runId: string): Promise<DurableExecutionSnapshot | null> {
    const query = this.supabase
      .from('agent_context_snapshots')
      .select('content, run_id')
      .eq('run_id', runId)
      .neq('kind', 'context_compaction')
      .order('created_at', { ascending: false })
      .limit(1);
    const { data, error } = await query.maybeSingle();
    if (error || !data?.content) return null;
    return normalizeExecutionSnapshot(data.content, {
      objective: '',
      currentWorkUnit: 'agent',
      nextAction: 'Continue the unfinished objective.',
    });
  }

  async saveCompaction(runId: string, attemptId: string | undefined,
    compaction: NonNullable<DurableExecutionSnapshot['providerCompaction']>) {
    // Independent of execution checkpoints so a concurrent summary cannot roll
    // back a newer objective, operation ledger or artifact handoff.
    const id = await this.saveSnapshot({
      runId, attemptId, kind: 'context_compaction',
      snapshot: normalizeExecutionSnapshot({ providerCompaction: compaction }, {
        objective: '', currentWorkUnit: 'agent', nextAction: '',
      }), providerCompaction: compaction,
    });
    if (!id) throw new Error('Missing persisted compaction snapshot.');
  }

  async saveSnapshot(input: {
    runId: string;
    attemptId?: string;
    projectId?: string;
    kind?: string;
    sourceEventSeq?: number;
    snapshot: DurableExecutionSnapshot;
    providerCompaction?: Record<string, unknown>;
  }): Promise<string | null> {
    const tokenEstimate = estimateTextTokens(JSON.stringify(input.snapshot));
    const { data, error } = await this.supabase.from('agent_context_snapshots').insert({
      run_id: input.runId,
      attempt_id: input.attemptId,
      project_id: input.projectId || this.projectId,
      user_id: this.userId,
      version: EXECUTION_SCHEMA_VERSION,
      kind: input.kind || 'handoff',
      source_event_seq: input.sourceEventSeq,
      token_estimate: tokenEstimate,
      content: input.snapshot,
      provider_compaction: input.providerCompaction,
    }).select('id').single();
    if (error) throw new Error(`Failed to persist Agent context snapshot: ${error.message}`);
    return data?.id ?? null;
  }
}
