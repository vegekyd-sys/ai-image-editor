import { describe, expect, it } from 'vitest';
import {
  classifyModelTermination,
  describeModelStreamError,
  resolvePersistedRunStatus,
  shouldStopAfterTerminalToolFailure,
} from '@/lib/agent-terminal';

describe('agent terminal semantics', () => {
  it('accepts an explicit provider stop even when the final step has no new text', () => {
    expect(classifyModelTermination({
      sawFinish: true,
      finishReason: 'stop',
      finalStepTextChars: 0,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
    })).toEqual({ ok: true, retryable: false });
  });

  it.each(['length', 'error', 'other'] as const)('retries the technical %s termination', (finishReason) => {
    expect(classifyModelTermination({
      sawFinish: true,
      finishReason,
      finalStepTextChars: 12,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
    })).toMatchObject({ ok: false, retryable: true });
  });

  it('keeps nested transport details for the next attempt', () => {
    const cause = Object.assign(new Error('socket disconnected before TLS'), { code: 'ECONNRESET' });
    const error = Object.assign(new Error('fetch failed'), { cause });
    const detail = describeModelStreamError(error);
    expect(detail).toContain('fetch failed');
    expect(detail).toContain('ECONNRESET');
    expect(classifyModelTermination({
      sawFinish: false,
      finalStepTextChars: 0,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
      streamError: error,
    })).toMatchObject({ ok: false, retryable: true, code: 'stream_error', detail });
  });

  it.each([
    ['deepseek', 400, 'reference_image_unavailable', false],
    ['deepseek', 503, 'stream_error', true],
    ['openrouter', 400, 'stream_error', true],
  ])('handles %s image download error with status %i', (provider, statusCode, code, retryable) => {
    const streamError = Object.assign(new Error(
      'messages[2].content[1]: Failed to download image from https://example.com/image?token=private',
    ), { statusCode });
    const assessment = classifyModelTermination({
      sawFinish: false,
      finalStepTextChars: 0,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
      provider,
      streamError,
    });
    expect(assessment).toMatchObject({ ok: false, retryable, code });
    if (!retryable) expect(assessment.detail).not.toContain('token=private');
  });

  it.each([
    ['deepseek', 400, 'reference_image_unavailable', false],
    ['deepseek', 503, 'stream_error', true],
    ['openrouter', 400, 'stream_error', true],
  ])('handles %s unsupported reference image with status %i', (provider, statusCode, code, retryable) => {
    const message = '.messages[2].content[2]: You have uploaded an unsupported image. Please make sure your image is valid and in a supported image format. (request_id: sample)';
    const assessment = classifyModelTermination({
      sawFinish: false,
      finalStepTextChars: 0,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
      provider,
      streamError: Object.assign(new Error(message), { statusCode }),
    });
    expect(assessment).toMatchObject({ ok: false, retryable, code });
    if (!retryable) expect(assessment.detail).not.toContain('request_id');
  });

  it.each([
    ['deepseek', 400, '.messages[6].content[2]: ', '8192', 'reference_image_unavailable', false],
    ['deepseek', 400, '.messages[6].content[2]: ', '4,096', 'reference_image_unavailable', false],
    ['deepseek', 503, '.messages[6].content[2]: ', '8192', 'stream_error', true],
    ['openrouter', 400, '.messages[6].content[2]: ', '8192', 'stream_error', true],
    ['deepseek', 400, 'request body: ', '8192', 'stream_error', true],
  ])('handles %s status %i and prefix %s when the image exceeds %s pixels', (provider, statusCode, prefix, maxSide, code, retryable) => {
    const message = `${prefix}The image is too large to process: its width and height must each be at most ${maxSide} pixels. (request_id: redacted)`;
    const assessment = classifyModelTermination({
      sawFinish: false,
      finalStepTextChars: 0,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
      provider,
      streamError: Object.assign(new Error(message), { statusCode }),
    });
    expect(assessment).toMatchObject({ ok: false, retryable, code });
    if (!retryable) expect(assessment.detail).not.toContain('request_id');
  });

  it('accepts a clean model final reply without consulting workflow state', () => {
    expect(classifyModelTermination({
      sawFinish: true,
      finishReason: 'stop',
      finalStepTextChars: 12,
      finalStepToolCalls: 0,
      finalStepDeliveredArtifact: false,
    })).toEqual({ ok: true, retryable: false });
  });

  it('accepts a completed final tool action and rejects an unfinished tool turn', () => {
    expect(classifyModelTermination({
      sawFinish: true,
      finishReason: 'tool-calls',
      finalStepTextChars: 0,
      finalStepToolCalls: 1,
      finalStepDeliveredArtifact: true,
    })).toEqual({ ok: true, retryable: false });
    expect(classifyModelTermination({
      sawFinish: true,
      finishReason: 'tool-calls',
      finalStepTextChars: 0,
      finalStepToolCalls: 1,
      finalStepDeliveredArtifact: false,
    })).toMatchObject({ ok: false, retryable: true, code: 'unfinished_tool_turn' });
  });

  it('stops only a terminal tool failure, not a repairable tool result', () => {
    expect(shouldStopAfterTerminalToolFailure({
      toolResults: [{
        toolName: 'generate_animation',
        output: { success: false, retryable: false, repairable: true, terminal: false },
      }],
    })).toBe(false);
    expect(shouldStopAfterTerminalToolFailure({
      toolResults: [{
        toolName: 'generate_animation',
        output: { success: false, retryable: false, terminal: true },
      }],
    })).toBe(true);
  });

  it('never persists completed without explicit done evidence', () => {
    expect(resolvePersistedRunStatus({ currentStatus: 'running', sawDone: false, sawError: false })).toBe('failed');
    expect(resolvePersistedRunStatus({ currentStatus: 'running', sawDone: true, sawError: true })).toBe('failed');
    expect(resolvePersistedRunStatus({ currentStatus: 'running', sawDone: true, sawError: false })).toBe('completed');
    expect(resolvePersistedRunStatus({ currentStatus: 'aborted', sawDone: false, sawError: false })).toBe('aborted');
  });
});
