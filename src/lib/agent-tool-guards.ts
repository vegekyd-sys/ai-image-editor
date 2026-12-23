import { getSupabaseAdmin } from './supabase/service';
import { hasNewerAgentTurn } from './agent-media-repair';
import { stableOperationKey } from './agent-execution';
import type { AgentContext } from './agent-tools';
import { normalizeImageModelId } from './image-model-capabilities';
import { NANO_BANANA_3_ID } from './nano-banana-3-options';
import { hasLiveVideoStatus, isSettledVideoStatus, locateSnapshotMediaIndex, refreshAsyncVideoStatus, withCurrentMediaIndex } from './agent-async-video-status';

export const DURABLE_IDEMPOTENT_TOOLS = new Set([
  'generate_image',
  'edit_element',
  'generate_animation',
  'retake_video',
  'upscale_video',
  'rotate_camera',
  'generate_audio',
  'prepare_visual_asset',
]);

export const DURABLE_INPUT_GUARDED_TOOLS = new Set([
  ...DURABLE_IDEMPOTENT_TOOLS,
  // The export tool claims its own operation after resolving the actual revision.
  'materialize_media',
  'studio_run',
  'publish_draft',
  'separate_svg_layer',
  'write_file',
  'write_code_file',
  'run_code',
  'preview_frame',
  'inspect_retake',
  'delete_file',
  'execution_checkpoint',
]);

export function blockedDuringExportRepair(name: string) {
  return DURABLE_IDEMPOTENT_TOOLS.has(name) || ['decompose_image', 'separate_svg_layer', 'web_search'].includes(name);
}

export function allowedInMediaRepair(tool: string, kind: 'video' | 'export') {
  if (kind === 'video') return false;
  return ['read_file', 'list_files', 'write_code_file', 'run_code', 'preview_frame', 'publish_draft', 'materialize_media'].includes(tool);
}

export function wrapDurableInputAwareTools(
  tools: Record<string, any>,
  ctx: AgentContext,
): Record<string, any> {
  for (const [toolName, definition] of Object.entries(tools)) {
    if ((!ctx.mediaRepair && !DURABLE_INPUT_GUARDED_TOOLS.has(toolName) && !blockedDuringExportRepair(toolName)) || typeof definition?.execute !== 'function') continue;
    const execute = definition.execute.bind(definition);
    definition.execute = async (input: unknown, executionOptions?: unknown) => {
      if (ctx.exportState?.blocked) return ctx.exportState.blocked;
      if (ctx.mediaRepair && (!allowedInMediaRepair(toolName, ctx.mediaRepair.kind)
        || ctx.abortSignal?.aborted || await hasNewerAgentTurn(ctx.supabase, ctx.projectId, ctx.userId!, ctx.mediaRepair))) {
        return { success: false, blocked: true, error: 'Automatic recovery cannot perform this action. Preserve the current project and do not start a paid task.' };
      }
      if (ctx.exportState?.repairing && blockedDuringExportRepair(toolName)) {
        return { success: false, blocked: true, error: 'Reuse existing assets during export repair. Do not start another paid generation.' };
      }
      if (!ctx.execution || !ctx.supabase || !ctx.userId || !DURABLE_INPUT_GUARDED_TOOLS.has(toolName)) return execute(input, executionOptions);
      const { data: runState, error } = await ctx.supabase
        .from('agent_runs')
        .select('status, input_version, lease_token')
        .eq('id', ctx.execution!.runId)
        .eq('user_id', ctx.userId)
        .maybeSingle();
      const currentInputVersion = Number(runState?.input_version || 0);
      if (
        error
        || runState?.status !== 'running'
        || (ctx.execution!.leaseToken !== undefined && runState?.lease_token !== ctx.execution!.leaseToken)
        || currentInputVersion > ctx.execution!.inputEpoch
      ) {
        if (error) {
          console.warn(`[agent-execution] input-version guard failed before ${toolName}: ${error.message}`);
        }
        return {
          success: false,
          terminal: true,
          errorCode: error ? 'agent_state_unverified'
            : runState?.status !== 'running' ? 'agent_run_stopped'
            : currentInputVersion > ctx.execution!.inputEpoch ? 'agent_input_received'
            : 'execution_lease_lost',
          message: error
            ? 'Could not verify the latest Agent Run input before a durable mutation. Hand off and retry safely.'
            : runState?.status !== 'running' ? 'This Agent Run has stopped. Do not perform any further mutations.'
            : currentInputVersion <= ctx.execution!.inputEpoch ? 'Another worker owns this execution lease. Stop this attempt without further mutations.'
            : 'A newer instruction arrived in this Agent Run. Stop this attempt before further durable mutations so the next attempt can continue with the new context.',
          userMessage: !error && runState?.status !== 'running' ? {
            zh: '任务已停止，已取消后续操作。', 'zh-Hant': '任務已停止，已取消後續操作。',
            en: 'The task has stopped. Further operations are cancelled.', ja: 'タスクは停止しました。以降の操作を中止しました。',
          } : (error || currentInputVersion <= ctx.execution!.inputEpoch) ? {
            zh: '当前执行权限已失效，正在安全退出。', 'zh-Hant': '目前執行權限已失效，正在安全退出。',
            en: 'This attempt no longer has verified execution ownership. Stopping safely.', ja: '実行権限を確認できなくなったため、安全に停止します。',
          } : {
            zh: '已收到更新指令，正在从当前进度切换，不会继续执行旧目标。',
            'zh-Hant': '已收到更新指令，正在從目前進度切換，不會繼續執行舊目標。',
            ja: '新しい指示を受信しました。これまでの進行状況から切り替えます。',
            en: 'A newer instruction was received. Switching from the current progress without continuing the old target.',
          },
        };
      }
      return execute(input, executionOptions);
    };
  }
  return tools;
}

export function wrapDurableIdempotentTools(
  tools: Record<string, any>,
  ctx: AgentContext,
): Record<string, any> {
  if (!ctx.execution || !ctx.supabase || !ctx.userId) return tools;
  for (const [toolName, definition] of Object.entries(tools)) {
    if (!DURABLE_IDEMPOTENT_TOOLS.has(toolName) || typeof definition?.execute !== 'function') continue;
    const execute = definition.execute.bind(definition);
    definition.execute = async (input: unknown, executionOptions?: unknown) => {
      const { runId, attemptId, attemptNo, inputEpoch } = ctx.execution!;
      const image = input as { model?: string; outputFormat?: string; nanoBananaTask?: string } | null;
      const model = ctx.preferredModel || image?.model;
      const nanoSvg = toolName === 'generate_image' && image?.outputFormat === 'svg'
        && (normalizeImageModelId(model) === NANO_BANANA_3_ID || (!model && image.nanoBananaTask === 'layers'));
      const workUnitKey = nanoSvg ? `nano-banana-svg:${inputEpoch}` : 'agent';
      const submissionUnverified = {
        success: false, terminal: true, errorCode: 'nano_banana_svg_submission_unverified',
        message: 'An earlier attempt sent this SVG request or could not verify submission. The resumed run did not send it again.',
        userMessage: {
          zh: '先前的 SVG 请求已提交或结果尚待确认，恢复任务时已拦截重复提交。',
          'zh-Hant': '先前的 SVG 請求已提交或結果尚待確認，恢復任務時已攔截重複提交。',
          en: 'An earlier SVG submission was already made or remains unverified. A second submission was blocked during recovery.',
          ja: '以前の SVG リクエストは送信済み、または送信状況を確認できないため、復旧時の重複送信をブロックしました。',
        },
      };
      if (nanoSvg && attemptNo > 1) {
        // The model can reword a request after handoff, so the full-input
        // operation hash alone cannot prove that a provider call is new.
        const { data: prior, error: priorError } = await ctx.supabase.from('agent_operations')
          .select('id').eq('run_id', runId).eq('user_id', ctx.userId).eq('work_unit_key', workUnitKey)
          .or('status.eq.running,and(status.eq.failed,external_task_id.not.is.null)')
          .neq('attempt_id', attemptId).limit(1);
        if (priorError || prior?.length) return submissionUnverified;
      }
      const operationKey = stableOperationKey(toolName, input, inputEpoch);
      const { data, error } = await ctx.supabase.rpc('claim_agent_operation', {
        p_run_id: runId,
        p_attempt_id: attemptId,
        p_user_id: ctx.userId,
        p_work_unit_key: workUnitKey,
        p_operation_key: operationKey,
        p_tool_name: toolName,
      });
      if (error) {
        console.warn(`[agent-execution] operation ledger unavailable for ${toolName}: ${error.message}`);
        if (toolName === 'generate_animation') {
          return { success: false, terminal: true, blocked: true, error: 'Video submission cannot be verified. Do not retry or start a second generation.' };
        }
        return nanoSvg ? submissionUnverified : execute(input, executionOptions);
      }
      const claim = Array.isArray(data) ? data[0] : data;
      if (!claim?.claimed) {
        if (claim?.operation_status === 'completed' && claim?.operation_result != null) {
          let result = typeof claim.operation_result === 'object' ? claim.operation_result : { result: claim.operation_result };
          if (hasLiveVideoStatus(result)) {
            const { getVideoStatus } = await import('./skills/get-video-status');
            result = await refreshAsyncVideoStatus(result, taskId => getVideoStatus({ taskId, userId: ctx.userId! }));
            // Persist the final state so later replays neither re-advance nor
            // re-publish a finished task (publishing replaces its video_meta).
            if (isSettledVideoStatus(result) && claim.operation_id) {
              const { data: settled, error: settleError } = await ctx.supabase.from('agent_operations')
                .update({ result, updated_at: new Date().toISOString() })
                .eq('id', claim.operation_id).eq('user_id', ctx.userId)
                .select('id');
              if (settleError || !settled?.length) {
                console.warn(`[agent-execution] could not persist settled ${toolName} status: ${settleError?.message ?? 'no row updated'}`);
              }
            }
          }
          if (toolName === 'retake_video') {
            result = await withCurrentMediaIndex(result, snapshotId => locateSnapshotMediaIndex(ctx, snapshotId));
          }
          return {
            ...result,
            reused: true,
            operationKey,
          };
        }
        return {
          success: true,
          reused: true,
          operationKey,
          status: claim?.operation_status || 'running',
          message: `The identical ${toolName} operation is already ${claim?.operation_status || 'running'}. Do not submit it again; continue from its persisted project result or wait for reconciliation.`,
        };
      }

      const operationId = claim.operation_id as string;
      try {
        const result = await execute(input, executionOptions);
        const record: Record<string, unknown> = result && typeof result === 'object'
          ? result as Record<string, unknown>
          : { value: result };
        const failed = record.success === false || record.status === 'failed' || Boolean(record.error);
        const watchVideo = !failed && toolName === 'generate_animation' && record.taskId && record.snapshotId;
        const receipt = {
          status: failed ? 'failed' : 'completed',
          result: watchVideo ? { ...record, asyncEpoch: inputEpoch } : record,
          external_task_id: record.taskId || record.jobId || record.snapshotId || null,
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        if (watchVideo) {
          // Repeat only the idempotent receipt write. A transport failure
          // must never turn the provider submission into a retryable claim.
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const saved = await getSupabaseAdmin().from('agent_operations').update(receipt)
                .eq('id', operationId).eq('run_id', runId).eq('user_id', ctx.userId);
              if (!saved?.error) break;
            } catch { /* leave the original claim in place */ }
            if (attempt) console.warn('[agent] Video receipt unavailable', operationId);
          }
        } else {
          await ctx.supabase.from('agent_operations').update(receipt).eq('id', operationId);
        }
        return { ...record, operationKey };
      } catch (error) {
        await ctx.supabase.from('agent_operations').update({
          status: 'failed',
          result: { error: error instanceof Error ? error.message : String(error) },
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq('id', operationId);
        throw error;
      }
    };
  }
  return tools;
}
