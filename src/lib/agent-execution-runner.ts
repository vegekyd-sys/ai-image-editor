import { refreshOpenAIDirectBudget } from './openai-direct';
import { recoverLateVideo, loadMediaRepair, hasNewerAgentTurn } from './agent-media-repair';
import { canRunAgentExecution, resolveAgentExecutionWorkerOrigin } from './agent-execution-origin';
import type { SupabaseClient } from '@supabase/supabase-js';
import { prefetchAgentPrompt, runMakaronAgent, type AgentStreamEvent } from './agent';
import { AgentDualWriter } from './agentDualWriter';
import { AgentPerf } from './agent-perf';
import { buildAgentRecoveryContext, buildPromptContext } from './agent-context';
import { loadInterruptedAgentCheckpoint } from './agent-interruption-checkpoint';
import { isStudioResumeRequest } from './studio-run/resume';
import { getSupabaseAdmin } from './supabase/service';
import { recordAgentAttemptUsage } from './agent-attempt-usage';
import { billingAttributionFromRunMetadata, enterBillingAttribution } from './billing/attribution';
import {
  ASTRA_CODEX_PLAN_PREFERENCE,
  normalizeRequestedAgentModelPreference,
  resolveAgentModelSpec,
  resolveAgentModelSpecForUser,
  resolveCodexSubscriptionFallbackProvider,
  resolveOpenAIDirectFallbackProvider,
  type AgentModelPreference,
} from './agent-models';
import {
  AgentExecutionStore,
  buildRecoverablePreflightInstruction,
  countConsecutiveRetryableProviderFailures,
  DEFAULT_ATTEMPT_BUDGET_MS,
  DEFAULT_ATTEMPT_LEASE_SECONDS,
  countConsecutiveInterruptedAttempts,
  MAX_CONSECUTIVE_INTERRUPTED_ATTEMPTS,
  DEFAULT_ATTEMPT_MAX_STEPS,
  DEFAULT_MAX_ATTEMPTS,
  getAgentContextPolicy,
  isConfirmedExecutionLeaseLoss,
  isSafeToEnterSubscriptionApiFallback,
  MAX_SAME_PROVIDER_ATTEMPTS,
  noteSubscriptionRelayAttempt,
  shouldFailoverCodexSubscriptionToApi,
  shouldFailoverGrokSubscriptionToApi,
  shouldFailoverOpenAIDirectToApi,
  normalizeExecutionSnapshot,
  shouldScheduleNextAttempt,
  type DurableExecutionSnapshot,
  type ExecutionLeaseState,
} from './agent-execution';
import { dispatchAgentExecutionAttempt } from './agent-execution-dispatch';
import type { SkillLaunchContext } from './skill-launch-context';
import { normalizeLocale, translate } from './locales';
import {
  formatPendingAgentInputs,
  loadPendingAgentInputs,
  markAgentRunInputsApplied,
} from './agent-run-admission';
import { isDynamicCodexSubscriptionUserAllowed } from './codex-subscription-allowlist';

interface ExecutionRequest {
  locale?: string;
  preferredModel?: string;
  requestedAgentModel?: AgentModelPreference;
  videoModel?: string;
  videoResolution?: import('@/types').VideoResolution;
  videoAuto?: boolean;
  skillLaunchContext?: SkillLaunchContext;
  currentSnapshotIndex?: number;
  selectedElement?: import("./editor/element-edit").SelectedElement;
  hasAnnotation?: boolean;
  isDraft?: boolean;
  referenceImageCount?: number;
  uploadedVideoCount?: number;
  turnMediaCount?: number;
  turnMediaSnapshotIds?: string[];
  isNsfw?: boolean;
  audioAttachments?: Array<{ audioUrl: string; title?: string; duration?: number; trackIndex?: number }>;
  codexSubscriptionAllowed?: boolean;
  origin?: string;
  image?: string;
  snapshotImages?: string[];
  currentDesign?: Record<string, unknown>;
  currentDesignPath?: string;
}

interface ExecutionPolicy {
  durable: true;
  attemptBudgetMs: number;
  attemptMaxSteps: number;
  leaseSeconds: number;
  maxAttempts: number;
  maxTotalInputTokens: number;
}

interface AgentRunRecord {
  current_work_unit?: string;
  started_at?: string;
  id: string;
  project_id: string;
  user_id: string;
  status: string;
  objective?: string | null;
  prompt?: string | null;
  acceptance_criteria?: unknown;
  execution_policy?: unknown;
  attempt_count?: number;
  total_input_tokens?: number;
  total_output_tokens?: number;
  input_version?: number;
  metadata?: Record<string, unknown> | null;
}

interface ClaimedExecution {
  run_id: string;
  lease_token: string;
  attempt_no: number;
  user_id: string;
  project_id: string;
  objective: string;
  acceptance_criteria: unknown;
  execution_policy: unknown;
  metadata: Record<string, unknown> | null;
}

export interface AgentAttemptResult {
  claimed: boolean;
  runId: string;
  attemptId?: string;
  attemptNo?: number;
  status?: 'completed' | 'handed_off' | 'failed' | 'aborted';
  terminalCode?: string;
}

async function wait(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function readExecutionLeaseState(
  admin: SupabaseClient,
  runId: string,
  attempts = 2,
): Promise<{ state: ExecutionLeaseState | null; error?: unknown }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const { data, error } = await admin
        .from('agent_runs')
        .select('status, lease_token')
        .eq('id', runId)
        .maybeSingle();
      if (!error && data) return { state: data as ExecutionLeaseState };
      lastError = error || new Error(`Agent execution ${runId} was not returned`);
    } catch (error) {
      lastError = error;
    }
    if (attempt + 1 < attempts) await wait(150 * (attempt + 1));
  }
  return { state: null, error: lastError };
}

async function renewExecutionLease(input: {
  admin: SupabaseClient;
  runId: string;
  leaseToken: string;
  leaseSeconds: number;
}): Promise<boolean> {
  let renewError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const leaseUntil = new Date(Date.now() + input.leaseSeconds * 1000).toISOString();
      const { data, error } = await input.admin
        .from('agent_runs')
        .update({ lease_expires_at: leaseUntil })
        .eq('id', input.runId)
        .eq('status', 'running')
        .eq('lease_token', input.leaseToken)
        .select('id')
        .maybeSingle();
      if (!error && data) return true;
      renewError = error;
    } catch (error) {
      renewError = error;
    }
    if (attempt === 0) await wait(150);
  }

  const verification = await readExecutionLeaseState(input.admin, input.runId);
  const lost = isConfirmedExecutionLeaseLoss({
    renewSucceeded: false,
    renewError: undefined,
    verifyError: verification.error,
    state: verification.state,
    expectedLeaseToken: input.leaseToken,
  });
  if (lost) {
    console.warn(`[agent-execution] confirmed lease loss for ${input.runId}`);
    return false;
  }

  console.warn('[agent-execution] lease renewal was inconclusive; keeping the active attempt alive', renewError || verification.error);
  return true;
}

function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value)))
    : fallback;
}

export function normalizeExecutionPolicy(value: unknown): ExecutionPolicy {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    durable: true,
    attemptBudgetMs: numberInRange(record.attemptBudgetMs, DEFAULT_ATTEMPT_BUDGET_MS, 60_000, 1_500_000),
    attemptMaxSteps: numberInRange(record.attemptMaxSteps, DEFAULT_ATTEMPT_MAX_STEPS, 1, 60),
    leaseSeconds: numberInRange(record.leaseSeconds, DEFAULT_ATTEMPT_LEASE_SECONDS, 60, 300),
    maxAttempts: numberInRange(record.maxAttempts, DEFAULT_MAX_ATTEMPTS, 1, 100),
    maxTotalInputTokens: numberInRange(record.maxTotalInputTokens, 12_000_000, 100_000, 50_000_000),
  };
}

async function resolveActiveStudioWorkflowStage(
  admin: SupabaseClient,
  run: AgentRunRecord,
): Promise<string | undefined> {
  try {
    const { WorkspaceStudioRunStore } = await import('./studio-run');
    const store = new WorkspaceStudioRunStore(admin, run.user_id);
    const studioRun = (await store.listRuns(run.project_id)).find(item => (
      item.agentRunId === run.id && item.status === 'running'
    ));
    return studioRun?.currentStage || undefined;
  } catch { /* generic executions do not need Studio state */ }
  return undefined;
}

function artifactPointers(checkpoint: Record<string, unknown> | undefined) {
  if (!checkpoint) return [];
  const values = [
    ['composition_draft', checkpoint.draftPath],
    ['streamed_code', checkpoint.streamedCodePath],
    ['studio_state', checkpoint.studioRunStatePath],
    ['preview', checkpoint.previewUrl],
  ] as const;
  const scalarPointers = values.flatMap(([kind, value]) => typeof value === 'string' && value
    ? [{ kind, ...(value.startsWith('http') ? { url: value } : { path: value }) }]
    : []);
  const compositionParts = Array.isArray(checkpoint.compositionPartPaths)
    ? checkpoint.compositionPartPaths.filter((value): value is string => typeof value === 'string')
    : [];
  return [
    ...scalarPointers,
    ...compositionParts.map(path => ({ kind: 'composition_part', path })),
  ];
}

async function buildHandoffSnapshot(input: {
  store: AgentExecutionStore;
  run: AgentRunRecord;
  claim: ClaimedExecution;
  terminal?: Extract<AgentStreamEvent, { type: 'error' }> | null;
  attemptText: string;
  providerCompaction?: DurableExecutionSnapshot['providerCompaction'];
}): Promise<DurableExecutionSnapshot> {
  const previous = await input.store.latestSnapshot(input.run.id);
  const checkpoint = input.terminal?.checkpoint as Record<string, unknown> | undefined;
  const acceptanceCriteria = Array.isArray(input.run.acceptance_criteria)
    ? input.run.acceptance_criteria.filter((item): item is string => typeof item === 'string')
    : previous?.acceptanceCriteria ?? [];
  const nextAction = checkpoint?.studioRunStage === 'composition' && checkpoint?.draftPath
    ? `Resume Studio Run at composition from ${checkpoint.draftPath}. Inspect the persisted draft before deciding the next action. If it carries __makaronScaffold: true or the numbered composition workspace is not ready, continue the existing parts until write_file reports compositionWorkspace.status="ready"; use its designPath directly and never submit the structural scaffold. If it is a complete non-scaffold draft with persisted Draft Gate evidence, reuse that exact evidence and call studio_run put_artifact without repeating valid generation, preview, or publish work.`
    : checkpoint?.studioRunStage
      ? `Resume Studio Run at ${checkpoint.studioRunStage}; load its persisted stage artifacts and complete that stage.`
    : checkpoint?.draftPath
      ? `Resume from ${checkpoint.draftPath} and complete the pending modification.`
      : previous?.nextAction || 'Continue the unfinished objective from durable artifacts and avoid repeated side effects.';
  const attemptSummary = input.attemptText.trim().slice(-12_000);
  return normalizeExecutionSnapshot({
    objective: input.run.objective || input.claim.objective || input.run.prompt || previous?.objective,
    acceptanceCriteria,
    decisions: previous?.decisions,
    completedWork: previous?.completedWork,
    artifacts: [
      ...(previous?.artifacts ?? []),
      ...artifactPointers(checkpoint),
    ],
    openQuestions: previous?.openQuestions,
    currentWorkUnit: 'agent',
    nextAction,
    attemptSummary: attemptSummary || previous?.attemptSummary,
    checkpoint,
    providerCompaction: input.providerCompaction || previous?.providerCompaction,
  }, {
    objective: input.run.objective || input.claim.objective || input.run.prompt || 'Complete the requested Agent task.',
    currentWorkUnit: 'agent',
    nextAction,
  });
}

async function finishAttempt(
  admin: SupabaseClient,
  attemptId: string,
  status: string,
  data: Record<string, unknown>,
) {
  const { metadata: metadataPatch, ...columns } = data;
  let metadata: Record<string, unknown> | undefined;
  if (metadataPatch && typeof metadataPatch === 'object') {
    const { data: current } = await admin.from('agent_attempts').select('metadata').eq('id', attemptId).maybeSingle();
    metadata = {
      ...((current?.metadata as Record<string, unknown> | null) || {}),
      ...(metadataPatch as Record<string, unknown>),
    };
  }
  await admin.from('agent_attempts').update({
    status,
    ended_at: new Date().toISOString(),
    ...columns,
    ...(metadata ? { metadata } : {}),
  }).eq('id', attemptId).eq('status', 'running');
}

export async function runAgentExecutionAttempt(
  runId: string,
  options: {
    admin?: SupabaseClient;
    workerId?: string;
    origin?: string;
    controller?: ReadableStreamDefaultController;
    encoder?: TextEncoder;
    requestOverrides?: Partial<ExecutionRequest>;
    preloadedRun?: AgentRunRecord;
    timelineVersion?: number;
    initialClaim?: {
      attemptId: string;
      leaseToken: string;
      workerId: string;
    };
  } = {},
): Promise<AgentAttemptResult> {
  const perf = new AgentPerf('agent-execution-attempt', { runId });
  const admin = options.admin ?? getSupabaseAdmin();
  const endRunLoad = perf.span('load_run');
  const { data: runData } = options.preloadedRun?.id === runId
    ? { data: options.preloadedRun }
    : await admin.from('agent_runs').select('*').eq('id', runId).maybeSingle();
  endRunLoad({ found: !!runData });
  const run = runData as AgentRunRecord | null;
  if (!run || run.status !== 'running') return { claimed: false, runId };
  // Every credit debit/refund performed by this attempt (Agent tokens, tools,
  // video reservations) is attributed to the run for per-run usage reporting.
  enterBillingAttribution(billingAttributionFromRunMetadata(
    run.metadata as Record<string, unknown> | null,
    { runId, projectId: run.project_id },
  ));
  const workerOrigin = resolveAgentExecutionWorkerOrigin(options.origin);
  const taskOrigin = typeof run.metadata?.executionOwnerOrigin === 'string'
    ? run.metadata.executionOwnerOrigin
    : (run.metadata?.executionRequest as ExecutionRequest | undefined)?.origin;
  if (!canRunAgentExecution(taskOrigin, workerOrigin)) {
    perf.mark('execution_origin_mismatch', { taskOrigin: taskOrigin || null, workerOrigin });
    return { claimed: false, runId };
  }
  const inputVersionAtAttemptStart = run.input_version || 0;
  const mediaRepair = run.current_work_unit === 'media_repair' ? await loadMediaRepair(admin, run) : undefined;
  if (run.current_work_unit === 'media_repair' && (!mediaRepair || await hasNewerAgentTurn(admin, run.project_id, run.user_id, mediaRepair))) {
    // A foreground question can overlap a wake. Let the next cron tick
    // reassess it once we know whether that turn actually edited the project.
    if (mediaRepair) {
      const { data: active, error } = await admin.from('agent_runs').select('id')
        .eq('user_id', run.user_id).eq('project_id', run.project_id).eq('status', 'running')
        .gt('started_at', mediaRepair.startedAt).limit(1);
      if (error || active?.length) return { claimed: false, runId };
    }
    await admin.from('agent_runs').update({ status: 'completed', current_work_unit: 'completed',
      next_attempt_at: null, ended_at: new Date().toISOString(), lease_token: null, lease_owner: null, lease_expires_at: null })
      .eq('id', runId).eq('status', 'running').eq('current_work_unit', 'media_repair')
      .eq('metadata->>mediaWakeId', run.metadata?.mediaWakeId).eq('input_version', inputVersionAtAttemptStart)
      .or(`lease_token.is.null,lease_expires_at.lt.${new Date().toISOString()}`);
    return { claimed: false, runId };
  }

  const policy = normalizeExecutionPolicy(run.execution_policy);
  if ((run.total_input_tokens || 0) >= policy.maxTotalInputTokens) {
    const { data: stopped, error } = await admin.from('agent_runs').update({
      status: 'failed',
      ended_at: new Date().toISOString(),
      lease_token: null,
      lease_expires_at: null,
      metadata: {
        ...(run.metadata || {}),
        terminal: { code: 'execution_token_budget_exhausted', recoverable: true },
      },
    }).eq('id', runId).eq('status', 'running')
      .or(`lease_token.is.null,lease_expires_at.lt.${new Date().toISOString()}`)
      .select('id').maybeSingle();
    if (error) throw new Error(`Failed to close budget-exhausted Agent execution: ${error.message}`);
    return stopped ? { claimed: false, runId, status: 'failed', terminalCode: 'execution_token_budget_exhausted' }
      : { claimed: false, runId };
  }

  const workerId = options.workerId || `worker-${crypto.randomUUID()}`;
  let claim: ClaimedExecution | undefined;
  if (options.initialClaim && options.preloadedRun?.id === runId) {
    claim = {
      run_id: runId,
      lease_token: options.initialClaim.leaseToken,
      attempt_no: 1,
      user_id: run.user_id,
      project_id: run.project_id,
      objective: run.objective || run.prompt || '',
      acceptance_criteria: run.acceptance_criteria,
      execution_policy: run.execution_policy,
      metadata: run.metadata || null,
    };
    perf.mark('claim_execution_preclaimed', { workerId: options.initialClaim.workerId });
  } else {
    const endClaim = perf.span('claim_execution');
    const { data: claimData, error: claimError } = await admin.rpc('claim_agent_execution_for_origin', {
      p_origin: workerOrigin,
      p_run_id: runId,
      p_worker_id: workerId,
      p_lease_seconds: policy.leaseSeconds,
    });
    endClaim({ ok: !claimError });
    if (claimError) throw new Error(`Failed to claim Agent execution: ${claimError.message}`);
    claim = (Array.isArray(claimData) ? claimData[0] : claimData) as ClaimedExecution | undefined;
  }
  if (!claim) return { claimed: false, runId };
  // Between the read and the lease claim a foreground turn can finish,
  // or another failed video on this run can become the next wake. Never
  // execute or bill a stale attempt using a different wake's lease.
  if (claim.metadata?.mediaWakeId !== run.metadata?.mediaWakeId) {
    await admin.from('agent_runs').update({ lease_token: null, lease_owner: null,
      lease_expires_at: null, next_attempt_at: new Date().toISOString() })
      .eq('id', runId).eq('status', 'running').eq('lease_token', claim.lease_token);
    return { claimed: false, runId };
  }

  let persistAttemptHeartbeat: () => Promise<unknown> = async () => undefined;
  const modelAbortController = new AbortController();
  let leaseHeartbeatInFlight: Promise<void> | null = null;
  const runLeaseHeartbeat = () => {
    if (leaseHeartbeatInFlight || modelAbortController.signal.aborted) return;
    leaseHeartbeatInFlight = (async () => {
      const stillOwned = await renewExecutionLease({
        admin,
        runId,
        leaseToken: claim.lease_token,
        leaseSeconds: policy.leaseSeconds,
      });
      if (!stillOwned && !modelAbortController.signal.aborted) {
        modelAbortController.abort('Execution lease lost');
      }
      if (stillOwned) await persistAttemptHeartbeat();
    })().catch(error => {
      // A transient heartbeat failure must not kill a healthy model stream.
      // The next interval retries while the existing multi-minute lease remains valid.
      console.warn('[agent-execution] heartbeat failed; will retry', error);
    }).finally(() => {
      leaseHeartbeatInFlight = null;
    });
  };
  const leaseHeartbeat = setInterval(runLeaseHeartbeat, 10_000);

  // Renew throughout preparation as well as model/tool execution.
  try {
    // A platform kill cannot close its attempt row. Once this worker owns the
    // execution lease, all older running attempts are definitively superseded.
    // finishAttempt only updates running rows, so a late old worker cannot
    // overwrite this terminal state.
    if (claim.attempt_no > 1) {
      const endInterruptPrior = perf.span('interrupt_prior_attempts');
      await admin.from('agent_attempts').update({
        status: 'interrupted',
        ended_at: new Date().toISOString(),
        terminal_code: 'lease_expired',
      }).eq('run_id', runId).eq('status', 'running');
      endInterruptPrior();
    } else {
      perf.mark('interrupt_prior_attempts_skipped', { reason: 'first_attempt' });
    }

    if (mediaRepair?.kind === 'video' && mediaRepair.reconcile) {
      mediaRepair.recoveredUrl = await recoverLateVideo(admin, {
        runId, userId: run.user_id, projectId: run.project_id, leaseToken: claim.lease_token,
        inputEpoch: inputVersionAtAttemptStart, repair: mediaRepair,
      }).catch(() => undefined);
    }
    const workUnit = mediaRepair ? 'media_repair' : 'agent';
    const endAttemptSetup = perf.span('attempt_setup', { attemptNo: claim.attempt_no });
    let activeStudioWorkflowStage: string | undefined;
    let pendingInputs: Awaited<ReturnType<typeof loadPendingAgentInputs>> = [];
    let attemptId: string;
    let attemptReady: Promise<void>;
    if (options.initialClaim && claim.attempt_no === 1) {
      attemptId = options.initialClaim.attemptId;
      // Reserve the ID up front so model/context preparation can proceed while
      // the ledger insert crosses the network. Tool calls happen much later and
      // still require this row before any durable mutation is allowed.
      attemptReady = Promise.resolve(admin.from('agent_attempts').insert({
        id: attemptId,
        run_id: runId,
        user_id: run.user_id,
        attempt_no: claim.attempt_no,
        work_unit_key: workUnit,
        status: 'running',
        lease_token: claim.lease_token,
        metadata: { inputEpoch: inputVersionAtAttemptStart },
      })).then(({ error }) => {
        if (error) throw new Error(`Failed to create inline Agent attempt: ${error.message}`);
      });
      endAttemptSetup({ activeStudioWorkflowStage: null, parallel: true });
    } else {
      const [, , attemptResult, loadedPendingInputs] = await Promise.all([
        claim.attempt_no > 1
          ? resolveActiveStudioWorkflowStage(admin, run).then(value => { activeStudioWorkflowStage = value; })
          : Promise.resolve(),
        claim.attempt_no > 1
          ? admin.from('agent_runs').update({ current_work_unit: workUnit }).eq('id', runId).eq('lease_token', claim.lease_token)
          : Promise.resolve({ error: null }),
        admin.from('agent_attempts').insert({
          run_id: runId,
          user_id: run.user_id,
          attempt_no: claim.attempt_no,
          work_unit_key: workUnit,
          status: 'running',
          lease_token: claim.lease_token,
          metadata: { inputEpoch: inputVersionAtAttemptStart },
        }).select('id').single(),
        loadPendingAgentInputs(admin, runId),
      ]);
      pendingInputs = loadedPendingInputs;
      endAttemptSetup({ activeStudioWorkflowStage: activeStudioWorkflowStage || null });
      const { data: attempt, error: attemptError } = attemptResult;
      if (attemptError || !attempt?.id) throw new Error(`Failed to create Agent attempt: ${attemptError?.message || 'missing id'}`);
      attemptId = attempt.id as string;
      attemptReady = Promise.resolve();
    }

    let scaffoldResult: Awaited<ReturnType<typeof import('./studio-composition-scaffold')['ensureStudioCompositionScaffold']>> | undefined;
    let scaffoldWarning: string | undefined;

    const request = {
      ...(((run.metadata || {}).executionRequest || {}) as ExecutionRequest),
      ...(options.requestOverrides || {}),
    } satisfies ExecutionRequest;
    const requestedAgentModel = normalizeRequestedAgentModelPreference(request.requestedAgentModel) ?? undefined;
    // The start route resolved this authorization immediately before creating
    // the trusted run. Reuse it within the same run instead of repeating the
    // allowlist DB read milliseconds later; older/recovered rows still fail
    // closed through the live lookup.
    const codexSubscriptionAllowed = typeof request.codexSubscriptionAllowed === 'boolean'
      ? request.codexSubscriptionAllowed
      : await isDynamicCodexSubscriptionUserAllowed(run.user_id, admin);
    await refreshOpenAIDirectBudget();
    const requestedModel = resolveAgentModelSpecForUser(
      requestedAgentModel,
      process.env.AGENT_MODEL,
      run.user_id,
      undefined,
      codexSubscriptionAllowed,
    );
    const { data: previousAttempts } = claim.attempt_no > 1
      ? await admin
          .from('agent_attempts')
          .select('attempt_no, terminal_code, metadata')
          .eq('run_id', runId)
          .lt('attempt_no', claim.attempt_no)
          .order('attempt_no', { ascending: false })
          .limit(policy.maxAttempts)
      : { data: [] };
    const typedPreviousAttempts = (previousAttempts || []) as Array<{
      attempt_no: number;
      terminal_code?: string | null;
      metadata?: Record<string, unknown> | null;
    }>;
    const executionStore = new AgentExecutionStore(admin, run.user_id, run.project_id);
    const continuation = claim.attempt_no > 1;
    const previousSnapshot = continuation ? await executionStore.latestSnapshot(runId) : undefined;
    const interruptionCount = countConsecutiveInterruptedAttempts(typedPreviousAttempts, inputVersionAtAttemptStart);
    const interruptedCheckpoint = interruptionCount > 0
      ? await loadInterruptedAgentCheckpoint({
        supabase: admin, runId, projectId: run.project_id, userId: run.user_id, snapshot: previousSnapshot,
      })
      : undefined;
    if (interruptionCount >= MAX_CONSECUTIVE_INTERRUPTED_ATTEMPTS) {
      const terminal = {
        code: 'execution_repeated_interruptions',
        recoverable: true,
        checkpoint: interruptedCheckpoint,
        message: translate(normalizeLocale(request.locale, 'en'), 'agent.error.repeatedInterruptions'),
      };
      await attemptReady;
      // Recovery can stop before the normal writer/model is initialized. Persist
      // the explanation in the conversation as well as on the run row, so the
      // live editor and a reopened project both show why execution ended.
      const failureWriter = new AgentDualWriter(
        runId, admin, run.user_id, run.project_id, options.controller, options.encoder,
      );
      await failureWriter.initializeSequence();
      await failureWriter.beginContinuationTurn();
      await failureWriter.processAndEnqueue({ type: 'error', ...terminal });
      await failureWriter.flush();
      await finishAttempt(admin, attemptId, 'failed', { terminal_code: terminal.code });
      const { error } = await admin.from('agent_runs').update({
        status: 'failed', ended_at: new Date().toISOString(), current_work_unit: 'failed',
        lease_token: null, lease_owner: null, lease_expires_at: null, next_attempt_at: null,
        metadata: { ...(run.metadata || {}), terminal },
      }).eq('id', runId).eq('status', 'running').eq('lease_token', claim.lease_token);
      if (error) throw new Error(`Failed to pause repeatedly interrupted execution: ${error.message}`);
      return { claimed: true, runId, attemptId, attemptNo: claim.attempt_no, status: 'failed', terminalCode: terminal.code };
    }
    modelAbortController.signal.throwIfAborted();
    if (!mediaRepair && activeStudioWorkflowStage === 'composition') {
      try {
        const { ensureStudioCompositionScaffold } = await import('./studio-composition-scaffold');
        scaffoldResult = await ensureStudioCompositionScaffold({
          projectId: run.project_id,
          userId: run.user_id,
          supabase: admin,
          agentRunId: run.id,
        });
        if (scaffoldResult.created && scaffoldResult.elapsedMs > 90_000) {
          scaffoldWarning = `Composition scaffold exceeded the 90s durable-output SLA (${scaffoldResult.elapsedMs}ms)`;
        }
      } catch (error) {
        scaffoldWarning = error instanceof Error ? error.message : String(error);
        console.error('[agent-execution] composition scaffold unavailable; continuing without it:', error);
      }
    }
    const requestedProviderAttempts = requestedModel.provider === 'grok-subscription'
      ? typedPreviousAttempts.filter(item => item.metadata?.provider === 'grok-subscription')
      : typedPreviousAttempts;
    const latestRequestedProviderAttempt = requestedProviderAttempts
      .find(item => item.metadata?.model === requestedModel.id);
    const requestedProviderFailureCount = countConsecutiveRetryableProviderFailures(
      requestedProviderAttempts,
      requestedModel.id,
    );
    const previousProviderFailover = typedPreviousAttempts.some(item => {
      const failover = item.metadata?.providerFailover;
      const fromProvider = failover && typeof failover === 'object' && 'fromProvider' in failover
        ? failover.fromProvider
        : undefined;
      return Boolean(
        failover
        && typeof failover === 'object'
        && 'from' in failover
        && failover.from === requestedModel.id
        && (
          !['codex-subscription', 'grok-subscription'].includes(requestedModel.provider)
          || fromProvider === requestedModel.provider
        ),
      );
    });
    const failoverProvider = requestedModel.provider === 'codex-subscription'
      ? resolveCodexSubscriptionFallbackProvider()
      : requestedModel.provider === 'openai'
      ? resolveOpenAIDirectFallbackProvider()
      : 'openrouter';
    const hasFailoverCredential = failoverProvider === 'openai'
      ? Boolean(process.env.OPENAI_API_KEY?.trim())
      : Boolean(process.env.OPENROUTER_API_KEY?.trim());
    const latestFailureDetail = latestRequestedProviderAttempt?.metadata?.terminalDetail;
    const subscriptionFallbackSafe = requestedModel.provider === 'codex-subscription'
      || requestedModel.provider === 'grok-subscription'
      ? isSafeToEnterSubscriptionApiFallback(
          typedPreviousAttempts,
          inputVersionAtAttemptStart,
          requestedModel.provider,
        )
      : false;
    const providerFailover = requestedModel.provider === 'codex-subscription'
      ? shouldFailoverCodexSubscriptionToApi({
          requestedProvider: requestedModel.provider,
          hasApiFallback: requestedAgentModel !== ASTRA_CODEX_PLAN_PREFERENCE
            && hasFailoverCredential && subscriptionFallbackSafe,
          previousProviderFailover,
          retryableFailureCount: requestedProviderFailureCount,
          latestFailureDetail,
        })
      : requestedModel.provider === 'grok-subscription'
      ? shouldFailoverGrokSubscriptionToApi({
          requestedProvider: requestedModel.provider,
          hasApiFallback: hasFailoverCredential && subscriptionFallbackSafe,
          previousProviderFailover,
          retryableFailureCount: requestedProviderFailureCount,
          latestFailureDetail,
        })
      : requestedModel.provider === 'openai'
      ? shouldFailoverOpenAIDirectToApi({
          requestedProvider: requestedModel.provider,
          hasApiFallback: hasFailoverCredential,
          previousProviderFailover,
          retryableFailureCount: requestedProviderFailureCount,
          latestFailureDetail,
        })
      : false;
    const providerRetry = (requestedModel.provider === 'openai'
      || requestedModel.provider === 'codex-subscription'
      || requestedModel.provider === 'grok-subscription')
      && !providerFailover
      && requestedProviderFailureCount > 0;
    const sameProviderAttempt = Math.min(
      MAX_SAME_PROVIDER_ATTEMPTS,
      requestedProviderFailureCount + 1,
    );
    const effectiveAgentModel = providerFailover ? requestedModel.id : requestedAgentModel;
    const resolvedModel = providerFailover
      ? resolveAgentModelSpec(requestedModel.id, undefined, failoverProvider)
      : requestedModel;
    const baseAttemptPrompt = mediaRepair
      ? `[Background media failure] Recover only the failed ${mediaRepair.kind} from this original request: ${run.objective || run.prompt || ''}`
      : continuation
      ? `[System durable continuation] Resume execution ${runId}, attempt ${claim.attempt_no}. ${previousSnapshot?.nextAction || 'Continue the unfinished objective from durable artifacts.'}`
      : (run.objective || claim.objective || run.prompt || 'Continue the requested task.');
    const preflightInstruction = buildRecoverablePreflightInstruction(scaffoldWarning);
    const pendingInputInstruction = formatPendingAgentInputs(pendingInputs);
    const interruptionContext = interruptedCheckpoint
      ? buildAgentRecoveryContext('continue', { terminal: { recoverable: true, checkpoint: interruptedCheckpoint } })
      : '';
    const attemptPrompt = [baseAttemptPrompt, interruptionContext, preflightInstruction, pendingInputInstruction]
      .filter(Boolean)
      .join('\n\n');

    const firstMessageId = typeof run.metadata?.firstMessageId === 'string' ? run.metadata.firstMessageId : undefined;
    const writer = new AgentDualWriter(
      runId,
      admin,
      run.user_id,
      run.project_id,
      options.controller,
      options.encoder,
      continuation ? undefined : firstMessageId,
    );
    persistAttemptHeartbeat = () => writer.persistHeartbeat();
    const writerReady = (async () => {
      const endWriterReady = perf.span('writer_ready');
      if (continuation) {
        await writer.initializeSequence();
        await writer.beginContinuationTurn();
        await writer.persistHeartbeat();
      } else {
        // A new run has no persisted events, so seq=0 is already known. Reserve
        // the heartbeat sequence synchronously, but keep its DB round-trip out
        // of the first model request's critical path.
        void writer.persistHeartbeat().catch(error => {
          console.warn('[agent-execution] initial inline heartbeat failed', error);
        });
      }
      endWriterReady();
    })();
    const projectPromise = options.timelineVersion !== undefined
      ? Promise.resolve({ data: { timeline_version: options.timelineVersion }, error: null })
      : Promise.resolve(admin.from('projects').select('timeline_version').eq('id', run.project_id).single());
    // Prompt workspace reads do not depend on conversation context. Start
    // them first so both read-only paths overlap ahead of the model request.
    const promptPrefetch = prefetchAgentPrompt(admin, run.user_id, run.project_id);
    const endContext = perf.span('build_prompt_context');
    modelAbortController.signal.throwIfAborted();
    const ctx = await buildPromptContext(run.project_id, admin, run.user_id, {
      userMessage: attemptPrompt,
      currentSnapshotIndex: request.currentSnapshotIndex,
      hasAnnotation: request.hasAnnotation,
      isDraft: request.isDraft,
      // A repair has no new uploads. Replaying the original batch can select
      // newer outputs and run billable analysis before tool guards apply.
      ...(!mediaRepair && {
        referenceImageCount: request.referenceImageCount,
        uploadedVideoCount: request.uploadedVideoCount,
        turnMediaCount: request.turnMediaCount,
        turnMediaSnapshotIds: request.turnMediaSnapshotIds,
      }),
      audioAttachments: request.audioAttachments,
      currentRunId: runId,
      // Attempt 1 already has the original objective in userMessage. Keep the
      // verbose durable snapshot out of that model request; recovered attempts
      // receive the full typed continuation context.
      executionRunId: continuation ? runId : undefined,
      contextPolicy: getAgentContextPolicy(resolvedModel.id),
      agentModelId: resolvedModel.id,
      agentModelProvider: resolvedModel.provider,
      supportsImageInput: resolvedModel.supportsImageInput,
      durableContinuation: continuation,
      executionObjective: run.objective || claim.objective || run.prompt || undefined,
      executionAcceptanceCriteria: run.acceptance_criteria,
    });
    endContext({
      promptChars: ctx.fullPrompt.length,
      historyTurns: ctx.history.length,
      mediaCount: ctx.snapshotImages.length,
    });
    const attemptMetadataPromise = attemptReady.then(() => admin.from('agent_attempts').update({
      input_token_estimate: ctx.contextStats.estimatedTokens,
      metadata: {
        context: ctx.contextStats,
        executionOrigin: workerOrigin,
        workerId,
        deploymentId: process.env.VERCEL_DEPLOYMENT_ID || null,
        model: resolvedModel.id,
        provider: resolvedModel.provider,
        requestedModel: requestedModel.id,
        inputEpoch: inputVersionAtAttemptStart,
        fallbackSafety: 'pending',
        ...(providerRetry ? {
          providerRetry: {
            model: requestedModel.id,
            attempt: sameProviderAttempt,
            maxAttempts: MAX_SAME_PROVIDER_ATTEMPTS,
            reason: String(latestRequestedProviderAttempt?.metadata?.terminalDetail || 'provider unavailable'),
          },
        } : {}),
        ...(providerFailover ? {
          providerFailover: {
            from: requestedModel.id,
            to: resolvedModel.id,
            fromProvider: requestedModel.provider,
            toProvider: resolvedModel.provider,
            reason: String(latestRequestedProviderAttempt?.metadata?.terminalDetail || 'provider unavailable'),
          },
        } : {}),
        ...(scaffoldResult ? { compositionScaffold: scaffoldResult } : {}),
        ...(scaffoldWarning ? { compositionScaffoldWarning: scaffoldWarning } : {}),
      },
    }).eq('id', attemptId));
    const [, projectResult, , attemptMetadataResult] = await Promise.all([
      writerReady,
      projectPromise,
      attemptReady,
      attemptMetadataPromise,
    ]);
    const { error: attemptMetadataError } = attemptMetadataResult;
    if (attemptMetadataError) {
      throw new Error(
        `Failed to persist Agent attempt provider safety boundary: ${attemptMetadataError.message}`,
      );
    }

    if (scaffoldResult?.created) {
      await writer.processAndEnqueue({
        type: 'status',
        text: request.locale === 'en'
          ? `Composition scaffold saved in ${scaffoldResult.elapsedMs}ms; applying the original Director guidance...`
          : `Composition 结构骨架已在 ${scaffoldResult.elapsedMs}ms 内保存，正在按原始 Director 指导完成画面...`,
      });
    }
    if (scaffoldWarning) {
      await writer.processAndEnqueue({
        type: 'status',
        text: request.locale === 'en'
          ? `Composition preflight found a recoverable issue and passed it to the Agent: ${scaffoldWarning.slice(0, 500)}`
          : `Composition 预检发现可修复问题，已交给 Agent 继续处理：${scaffoldWarning.slice(0, 500)}`,
      });
    }
    if (providerRetry) {
      await writer.processAndEnqueue({
        type: 'status',
        text: request.locale === 'en'
          ? `The requested model connection was interrupted; retrying ${requestedModel.id} (${sameProviderAttempt}/${MAX_SAME_PROVIDER_ATTEMPTS}) before provider failover...`
          : `原模型连接中断，正在继续尝试 ${requestedModel.id}（第 ${sameProviderAttempt}/${MAX_SAME_PROVIDER_ATTEMPTS} 次），达到上限后才切换备用模型...`,
      });
    }
    if (providerFailover) {
      await writer.processAndEnqueue({
        type: 'status',
        text: request.locale === 'en'
          ? `${requestedModel.provider} is unavailable; continuing this durable run with the same ${resolvedModel.id} model through the ${resolvedModel.provider} API backup...`
          : `${requestedModel.provider} 暂不可用，当前 durable run 已通过 ${resolvedModel.provider} API 备用线路继续使用同一 ${resolvedModel.id} 模型...`,
      });
    }

    const { data: project } = projectResult;
    const timelineVersion = Number(project?.timeline_version ?? 1);
    perf.mark('model_start', { model: resolvedModel.id, provider: resolvedModel.provider });

    // The inline first attempt can use in-memory media/design that has not
    // reached Storage yet. A recovered attempt deliberately falls back to the
    // persisted project context, which is normally available by lease expiry.
    const attemptSnapshotImages = request.snapshotImages?.length
      ? request.snapshotImages
      : ctx.snapshotImages;
    const attemptCurrentSnapshotIndex = Math.max(
      0,
      Math.min(
        request.currentSnapshotIndex ?? ctx.currentSnapshotIndex,
        Math.max(attemptSnapshotImages.length - 1, 0),
      ),
    );
    const attemptImage = request.image
      || attemptSnapshotImages[attemptCurrentSnapshotIndex]
      || ctx.snapshotImages[ctx.currentSnapshotIndex]
      || '';

    let sawDone = false;
    let terminal: Extract<AgentStreamEvent, { type: 'error' }> | null = null;
    let attemptText = '';
    let providerCompaction: DurableExecutionSnapshot['providerCompaction'];
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let providerCostUsd: number | undefined;
    let webSearchCalls = 0;
    let billingModel = resolvedModel.billingModelId;
    let billingProvider = resolvedModel.provider;
    let attemptHadVisibleOutput = false;
    let attemptDeliveredArtifact = false;
    const attemptCommittedTools = new Set<string>();
    const attemptSafetyMetadata = () => ({
      model: resolvedModel.id,
      provider: resolvedModel.provider,
      requestedModel: requestedModel.id,
      inputEpoch: inputVersionAtAttemptStart,
      fallbackSafety: !attemptHadVisibleOutput
        && !attemptDeliveredArtifact
        && attemptCommittedTools.size === 0
        ? 'safe'
        : 'blocked',
      hadVisibleOutput: attemptHadVisibleOutput,
      deliveredArtifact: attemptDeliveredArtifact,
      committedTools: [...attemptCommittedTools].sort(),
    });

    try {
      for await (const event of runMakaronAgent(
        ctx.fullPrompt,
        attemptImage,
        run.project_id,
        {
          mediaRepair,
          deliverySurface: billingAttributionFromRunMetadata(run.metadata, { runId: run.id }).source === 'app' ? 'app' : 'external',
          locale: request.locale,
          preferredModel: request.preferredModel as any,
          agentModel: effectiveAgentModel,
          agentProvider: resolvedModel.provider === 'deepseek' ? undefined : resolvedModel.provider,
          videoModel: request.videoModel,
          videoResolution: request.videoResolution,
          videoAuto: request.videoAuto,
          skillLaunchContext: request.skillLaunchContext,
          audioAttachments: ctx.audioAttachments,
          snapshotImages: attemptSnapshotImages,
          explicitMediaIndices: ctx.explicitMediaIndices,
          nativeVisionImages: request.image && resolvedModel.supportsImageInput
            ? [ctx.nativeVisionImages.find(image => (
                !request.hasAnnotation && !request.isDraft
                && image.mediaIndex === attemptCurrentSnapshotIndex + 1
                && ctx.snapshotImages[attemptCurrentSnapshotIndex] === request.image
              )) || {
                source: request.image,
                ...(!request.hasAnnotation && !request.isDraft
                  ? { mediaIndex: attemptCurrentSnapshotIndex + 1 }
                  : {}),
              }]
            : ctx.nativeVisionImages,
          currentSnapshotIndex: attemptCurrentSnapshotIndex,
          isNsfw: request.isNsfw,
          supabase: admin,
          userId: run.user_id,
          codexSubscriptionAllowed,
          currentDesign: request.currentDesign as typeof ctx.currentDesign || ctx.currentDesign,
          currentDesignPath: request.currentDesignPath || ctx.currentDesignPath,
          selectedElement: request.selectedElement,
          history: ctx.history,
          timelineVersion,
          abortSignal: modelAbortController.signal,
          attemptBudgetMs: policy.attemptBudgetMs,
          maxSteps: policy.attemptMaxSteps,
          applicationCompaction: ctx.applicationCompaction,
          historyForProviderSwitch: ctx.historyForProviderSwitch,
          toolCallRuns: ctx.toolCallRuns,
          historyBoundary: ctx.historyBoundary,
          recoverDeepSeekHistory: typedPreviousAttempts.some(attempt =>
            attempt.terminal_code === 'context_length_exceeded' && attempt.metadata?.inputEpoch === inputVersionAtAttemptStart
          ),
          execution: {
            leaseToken: claim.lease_token,
            runId,
            attemptId,
            attemptNo: claim.attempt_no,
            inputEpoch: inputVersionAtAttemptStart,
          },
          studioWorkflowStage: activeStudioWorkflowStage,
          studioResumeAuthorized: isStudioResumeRequest(pendingInputs.at(-1)?.content || run.prompt || ''),
          agentRunId: runId,
          promptPrefetch,
          perf,
        },
      )) {
        if (event.type === 'content') {
          attemptText += event.text;
          if (event.text.trim()) attemptHadVisibleOutput = true;
        }
        if (
          event.type === 'reasoning_start'
          || (event.type === 'reasoning' && Boolean(event.text.trim()))
          || event.type === 'new_turn'
          || event.type === 'tool_call'
          || event.type === 'coding'
          || (event.type === 'code_stream' && Boolean(event.text))
          || event.type === 'image_analyzed'
          || event.type === 'capture_frame'
          || event.type === 'preview_frame_captured'
        ) {
          attemptHadVisibleOutput = true;
        }
        if (
          event.type === 'image'
          || event.type === 'animation_task'
          || event.type === 'video_snapshot'
          || event.type === 'render'
          || event.type === 'composition'
          || event.type === 'design'
        ) {
          attemptHadVisibleOutput = true;
          attemptDeliveredArtifact = true;
        }
        if (event.type === 'tool_result') {
          const output = event.output && typeof event.output === 'object'
            ? event.output as Record<string, unknown>
            : undefined;
          const succeeded = output?.success !== false
            && output?.status !== 'failed'
            && !(output?.error && output?.success !== true);
          if (succeeded) attemptCommittedTools.add(event.tool);
        }
        if (event.type === 'done') sawDone = true;
        if (event.type === 'error') {
          terminal = event;
          continue;
        }
        if (event.type === 'context_compaction') {
          providerCompaction = {
            provider: event.provider,
            originProvider: event.originProvider,
            modelId: event.modelId,
            compactedThrough: event.compactedThrough,
            summary: event.summary,
            appliedEdits: event.appliedEdits,
            item: event.item,
            inputTokens: event.inputTokens,
          };
          await executionStore.saveCompaction(runId, attemptId, providerCompaction);
        }
        if (event.type === 'usage') {
          inputTokens += event.inputTokens || 0;
          outputTokens += event.outputTokens || 0;
          cacheReadTokens += event.cacheReadTokens || 0;
          cacheWriteTokens += event.cacheWriteTokens || 0;
          providerCostUsd = event.providerCostUsd;
          webSearchCalls += event.webSearchCalls ?? 0;
          billingModel = event.model || billingModel;
          billingProvider = event.provider as typeof billingProvider;
          continue;
        }
        await writer.processAndEnqueue(event);
      }
    } catch (error) {
      console.error('[agent-execution] attempt runtime error:', error);
      const locale = normalizeLocale(request.locale, 'en');
      terminal = {
        type: 'error',
        code: 'attempt_runtime_error',
        recoverable: true,
        message: locale === 'zh'
          ? (error instanceof Error ? error.message : String(error))
          : translate(locale, 'agent.error.connectionEnded'),
      };
    } finally {
      await writer.flush();
    }

    await recordAgentAttemptUsage(admin, {
      runId, userId: run.user_id, projectId: run.project_id, mediaRepair,
      source: billingAttributionFromRunMetadata(run.metadata, { runId }).source,
      provider: billingProvider, modelId: billingModel, inputTokens, outputTokens,
      cacheReadTokens, cacheWriteTokens, providerCostUsd, webSearchCalls,
    });
    const totalInputTokens = (run.total_input_tokens || 0) + inputTokens + cacheReadTokens + cacheWriteTokens;
    await admin.from('agent_runs').update({
      total_input_tokens: totalInputTokens,
      total_output_tokens: (run.total_output_tokens || 0) + outputTokens,
    }).eq('id', runId).eq('lease_token', claim.lease_token);

    const paymentError = terminal?.code === 'image_provider_payment_required' ? terminal : undefined;
    if (paymentError) {
      const snapshot = await buildHandoffSnapshot({ store: executionStore, run, claim, attemptText, providerCompaction });
      const decision = await writer.finalizeImageProviderRejection({
        leaseToken: claim.lease_token, attemptId, inputEpoch: inputVersionAtAttemptStart,
        appliedInputIds: pendingInputs.map(input => input.id),
        terminal: paymentError, inputTokens, outputTokens, attemptMetadata: attemptSafetyMetadata(),
        handoffSnapshot: {
          ...snapshot,
          nextAction: 'Handle the newly accepted user input. The previous image request was rejected with HTTP 402; do not resubmit it without an explicit new request.',
        },
      });
      if (decision === 'handed_off') {
        await dispatchAgentExecutionAttempt(runId, workerOrigin!);
      }
      if (decision !== 'aborted') noteSubscriptionRelayAttempt(resolvedModel.provider, { reachable: true });
      return {
        claimed: true, runId, attemptId, attemptNo: claim.attempt_no, status: decision,
        ...(decision === 'aborted' ? {} : { terminalCode: decision === 'handed_off' ? 'agent_input_received' : paymentError.code }),
      };
    }

    const currentLease = await readExecutionLeaseState(admin, runId, 3);
    const confirmedOwnershipLoss = isConfirmedExecutionLeaseLoss({
      renewSucceeded: false,
      verifyError: currentLease.error,
      state: currentLease.state,
      expectedLeaseToken: claim.lease_token,
    });
    if (confirmedOwnershipLoss) {
      await finishAttempt(admin, attemptId, 'aborted', {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        metadata: attemptSafetyMetadata(),
      });
      return { claimed: true, runId, attemptId, attemptNo: claim.attempt_no, status: 'aborted' };
    }
    if (!currentLease.state) {
      console.warn(`[agent-execution] could not verify final lease state for ${runId}; preserving durable handoff instead of orphaning the run`, currentLease.error);
    }

    if (sawDone && !terminal) {
      await markAgentRunInputsApplied({
        supabase: admin,
        runId,
        inputIds: pendingInputs.map(input => input.id),
        attemptId,
      });
      const previous = await executionStore.latestSnapshot(runId);
      const completedSnapshot = normalizeExecutionSnapshot({
        objective: run.objective || claim.objective || run.prompt || previous?.objective,
        acceptanceCriteria: Array.isArray(run.acceptance_criteria) ? run.acceptance_criteria : previous?.acceptanceCriteria,
        decisions: previous?.decisions,
        completedWork: [...(previous?.completedWork ?? []), `Execution ${runId} completed`],
        artifacts: previous?.artifacts,
        openQuestions: [],
        currentWorkUnit: 'completed',
        nextAction: 'Wait for the next user request; reuse relevant decisions and durable artifacts.',
        attemptSummary: attemptText.trim().slice(-12_000) || previous?.attemptSummary,
        providerCompaction: providerCompaction || previous?.providerCompaction,
      }, {
        objective: run.objective || claim.objective || run.prompt || 'Completed Agent task',
        currentWorkUnit: 'completed',
        nextAction: 'Wait for the next user request.',
      });
      await executionStore.saveSnapshot({
        runId,
        attemptId,
        projectId: run.project_id,
        kind: 'execution_completed',
        snapshot: completedSnapshot,
      });
      const { data: completedRun, error: completionError } = await admin.from('agent_runs').update({
        status: 'completed',
        current_work_unit: 'completed',
        ended_at: new Date().toISOString(),
        lease_token: null,
        lease_owner: null,
        lease_expires_at: null,
        next_attempt_at: null,
      })
        .eq('id', runId)
        .eq('status', 'running')
        .eq('lease_token', claim.lease_token)
        .eq('input_version', inputVersionAtAttemptStart)
        .select('id')
        .maybeSingle();
      if (completionError) throw new Error(`Failed to finalize Agent execution: ${completionError.message}`);
      if (completedRun) {
        noteSubscriptionRelayAttempt(resolvedModel.provider, { reachable: true });
        await finishAttempt(admin, attemptId, 'completed', {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          metadata: attemptSafetyMetadata(),
        });
        return { claimed: true, runId, attemptId, attemptNo: claim.attempt_no, status: 'completed' };
      }

      terminal = {
        type: 'error',
        code: 'agent_input_received',
        recoverable: true,
        message: 'A new instruction arrived during this Agent Run and will be handled by the next attempt.',
      };
      sawDone = false;
    }

    const canContinue = shouldScheduleNextAttempt({
      executionStatus: 'running',
      attemptNo: claim.attempt_no,
      maxAttempts: policy.maxAttempts,
      terminal: terminal?.recoverable !== false ? 'retryable' : 'failed',
    });
    if (canContinue) {
      const snapshot = await buildHandoffSnapshot({
        store: executionStore,
        run,
        claim,
        terminal,
        attemptText,
        providerCompaction,
      });
      await executionStore.saveSnapshot({
        runId,
        attemptId,
        projectId: run.project_id,
        kind: providerCompaction ? 'provider_compaction_handoff' : 'attempt_handoff',
        snapshot,
      });
      if (totalInputTokens < policy.maxTotalInputTokens) {
        await writer.processAndEnqueue({
          type: 'status',
          text: request.locale === 'en'
            ? `Attempt ${claim.attempt_no} checkpointed; continuing on the server...`
            : `第 ${claim.attempt_no} 个执行片段已保存，服务器正在继续...`,
        });
        await writer.flush();
        noteSubscriptionRelayAttempt(resolvedModel.provider, {
          terminalDetail: terminal?.checkpoint?.errorDetail,
          reachable: attemptHadVisibleOutput || inputTokens > 0 || outputTokens > 0,
        });
        await finishAttempt(admin, attemptId, 'handed_off', {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          terminal_code: terminal?.code || 'missing_terminal_event',
          metadata: {
            ...attemptSafetyMetadata(),
            ...(terminal?.checkpoint?.errorDetail
              ? { terminalDetail: terminal.checkpoint.errorDetail }
              : {}),
          },
        });
        await admin.from('agent_runs').update({
          current_work_unit: mediaRepair ? 'media_repair' : 'agent',
          next_attempt_at: new Date().toISOString(),
          lease_token: null,
          lease_owner: null,
          lease_expires_at: null,
          metadata: {
            ...(run.metadata || {}),
            lastHandoff: {
              attemptId,
              attemptNo: claim.attempt_no,
              terminalCode: terminal?.code || 'missing_terminal_event',
              nextAction: snapshot.nextAction,
            },
          },
        }).eq('id', runId).eq('status', 'running').eq('lease_token', claim.lease_token);
        // Keep the dispatch alive until the next request acknowledges scheduling.
        // A fire-and-forget fetch can be frozen when this serverless attempt ends.
        await dispatchAgentExecutionAttempt(runId, workerOrigin!);
        return {
          claimed: true,
          runId,
          attemptId,
          attemptNo: claim.attempt_no,
          status: 'handed_off',
          terminalCode: terminal?.code,
        };
      }
      terminal = {
        type: 'error',
        code: 'execution_token_budget_exhausted',
        recoverable: true,
        checkpoint: terminal?.checkpoint,
        message: translate(normalizeLocale(request.locale, 'en'), 'agent.error.executionTokenBudget'),
      };
    }

    if (terminal) await writer.processAndEnqueue(terminal);
    await writer.flush();
    await finishAttempt(admin, attemptId, 'failed', {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      terminal_code: terminal?.code || 'attempt_incomplete',
      metadata: attemptSafetyMetadata(),
    });
    await admin.from('agent_runs').update({
      status: 'failed',
      ended_at: new Date().toISOString(),
      lease_token: null,
      lease_owner: null,
      lease_expires_at: null,
      metadata: {
        ...(run.metadata || {}),
        terminal: terminal || { code: 'attempt_incomplete', recoverable: false },
      },
    }).eq('id', runId).eq('status', 'running').eq('lease_token', claim.lease_token);
    return {
      claimed: true,
      runId,
      attemptId,
      attemptNo: claim.attempt_no,
      status: 'failed',
      terminalCode: terminal?.code,
    };
  } finally {
    clearInterval(leaseHeartbeat);
    const finalHeartbeat = leaseHeartbeatInFlight;
    if (finalHeartbeat) await finalHeartbeat;
  }
}
