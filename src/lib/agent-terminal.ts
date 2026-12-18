export type AgentFinishReason =
  | 'stop'
  | 'tool-calls'
  | 'length'
  | 'content-filter'
  | 'error'
  | 'other'
  | string;

export interface ModelTerminationObservation {
  sawFinish: boolean;
  finishReason?: AgentFinishReason;
  rawFinishReason?: string;
  finalStepTextChars: number;
  finalStepToolCalls: number;
  finalStepDeliveredArtifact: boolean;
  streamError?: unknown;
  provider?: string;
}

export interface ModelTerminationAssessment {
  ok: boolean;
  retryable: boolean;
  code?: 'context_length_exceeded' | 'reference_image_unavailable' | 'codex_model_unavailable' | 'stream_error' | 'missing_finish' | 'truncated' | 'provider_error' | 'content_filter' | 'unfinished_tool_turn' | 'attempt_budget_handoff' | 'non_retryable_tool_failure';
  detail?: string;
  providerOutageStatus?: 500 | 503;
}

export function shouldStopAfterTerminalToolFailure(input: {
  toolResults?: ReadonlyArray<{ toolName?: string; output?: unknown }>;
}): boolean {
  return Boolean(input.toolResults?.some(result => {
    if (!result.output || typeof result.output !== 'object') return false;
    const output = result.output as Record<string, unknown>;
    return output.success === false && output.terminal === true;
  }));
}

export function describeModelStreamError(error: unknown, depth = 0): string {
  if (error == null) return '';
  if (depth > 3) return '';
  if (typeof error !== 'object') return String(error);

  const record = error as Record<string, unknown>;
  const name = error instanceof Error ? error.name : typeof record.name === 'string' ? record.name : '';
  const message = error instanceof Error ? error.message : typeof record.message === 'string' ? record.message : '';
  const code = typeof record.code === 'string' ? record.code : '';
  const statusCode = typeof record.statusCode === 'number'
    ? String(record.statusCode)
    : typeof (record.$metadata as Record<string, unknown> | undefined)?.httpStatusCode === 'number'
      ? String((record.$metadata as Record<string, unknown>).httpStatusCode)
      : '';
  const own = [name, message, code && `code=${code}`, statusCode && `status=${statusCode}`].filter(Boolean).join(': ');
  const cause = describeModelStreamError(record.cause, depth + 1);
  return [own, cause && `cause=${cause}`].filter(Boolean).join(' | ') || String(error);
}

/**
 * A transport EOF is not proof that an agent finished. A real provider finish
 * event with `stop` is authoritative, even when the final step has no new
 * visible text. Workflow state and artifact heuristics never override it.
 */
export function classifyModelTermination(
  observation: ModelTerminationObservation,
): ModelTerminationAssessment {
  if (observation.streamError) {
    const error = observation.streamError as { statusCode?: unknown; message?: unknown; responseBody?: unknown };
    if (observation.provider === 'codex-subscription' && error.statusCode === 400) {
      let catalogRejected = false;
      if (typeof error.responseBody === 'string') {
        try {
          const body = JSON.parse(error.responseBody);
          catalogRejected = body?.error?.code === 'model_not_found'
            && body?.error?.subreason === 'model_not_in_accessible_catalog';
        } catch { /* Non-JSON errors continue through the usual retry assessment. */ }
      }
      if (catalogRejected || (typeof error.message === 'string'
        && /model is not supported when using Codex with a ChatGPT account/i.test(error.message))) {
        return {
          ok: false,
          retryable: false,
          code: 'codex_model_unavailable',
          detail: 'The selected model is unavailable in the Codex plan catalog (HTTP 400).',
        };
      }
    }
    // A definite input rejection is different from a timeout or truncated output.
    // Do not route on arbitrary tool text or an inferred token estimate.
    if (observation.provider === 'deepseek' && error.statusCode === 400 && typeof error.message === 'string') {
      if (/maximum context length is [\d,]+ tokens.*you requested [\d,]+ tokens/i.test(error.message)) {
        return { ok: false, retryable: false, code: 'context_length_exceeded', detail: describeModelStreamError(error) };
      }
      if (/\bmessages\[\d+\]\.content\[\d+\]:\s*(?:failed to download image|you have uploaded an unsupported image)\b/i.test(error.message)) {
        return {
          ok: false,
          retryable: false,
          code: 'reference_image_unavailable',
          detail: 'DeepSeek could not read a reference image in the request (HTTP 400).',
        };
      }
    }
    return {
      ok: false,
      retryable: true,
      code: 'stream_error',
      detail: describeModelStreamError(observation.streamError),
      // The SDK supplies this separately from response text, which can echo user input.
      ...(observation.provider === 'deepseek' && (error.statusCode === 500 || error.statusCode === 503)
        ? { providerOutageStatus: error.statusCode } : {}),
    };
  }

  if (!observation.sawFinish || !observation.finishReason) {
    return { ok: false, retryable: true, code: 'missing_finish' };
  }

  if (observation.finishReason === 'content-filter') {
    return { ok: false, retryable: false, code: 'content_filter', detail: observation.rawFinishReason };
  }
  if (observation.finishReason === 'length') {
    return { ok: false, retryable: true, code: 'truncated', detail: observation.rawFinishReason };
  }
  if (observation.finishReason === 'error' || observation.finishReason === 'other') {
    return { ok: false, retryable: true, code: 'provider_error', detail: observation.rawFinishReason };
  }

  const deliveredArtifact = observation.finalStepDeliveredArtifact;
  if (observation.finishReason === 'tool-calls' && !deliveredArtifact) {
    return { ok: false, retryable: true, code: 'unfinished_tool_turn' };
  }

  return { ok: true, retryable: false };
}

export function resolvePersistedRunStatus(input: {
  currentStatus?: string | null;
  sawDone: boolean;
  sawError: boolean;
}): 'completed' | 'failed' | 'aborted' {
  if (input.currentStatus === 'aborted') return 'aborted';
  if (input.currentStatus === 'failed') return 'failed';
  if (input.sawError || !input.sawDone) return 'failed';
  return 'completed';
}
