// @vitest-environment node
import { stepCountIs, streamText, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { withModelIdleTimeout } from '@/lib/agent-model-idle';
import { classifyModelTermination } from '@/lib/agent-terminal';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const idleMs = 50;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const finish = (unified: 'tool-calls' | 'stop') => ({
  type: 'finish' as const, finishReason: { unified, raw: unified },
  usage: {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 3, text: 3, reasoning: 0 },
  },
});
const preview = (toolCallId: string) => ({
  type: 'tool-call' as const, toolName: 'preview_frame', toolCallId, input: '{}',
});
const settings = { prompt: 'test', maxRetries: 0, stopWhen: stepCountIs(2) };

it('keeps parallel previews paired, then streams a new model step for longer than the idle window', async () => {
  const model = new MockLanguageModelV4({ doStream: [
    { stream: new ReadableStream({ start(c) {
      c.enqueue(preview('a'));
      c.enqueue(preview('b'));
      c.enqueue(finish('tool-calls'));
      c.close();
    } }) },
    { stream: new ReadableStream({ async pull(c) {
      c.enqueue({ type: 'text-start', id: '1' });
      for (let i = 0; i < 4; i++) {
        await sleep(20);
        c.enqueue({ type: 'text-delta', id: '1', delta: 'x' });
      }
      c.enqueue({ type: 'text-end', id: '1' });
      c.enqueue(finish('stop'));
      c.close();
    } }, { highWaterMark: 0 }) },
  ] });
  const result = streamText({
    ...settings, model: withModelIdleTimeout(model, idleMs),
    tools: { preview_frame: tool({
      inputSchema: z.object({}),
      execute: async (_, { toolCallId, abortSignal }) => {
        await sleep(toolCallId === 'a' ? 10 : 120);
        abortSignal?.throwIfAborted();
        return toolCallId;
      },
    }) },
  });
  const events = Array.fromAsync(result.fullStream);
  await vi.advanceTimersByTimeAsync(250);
  const outputs = (await events).flatMap(part => part.type === 'tool-result' ? [[part.toolCallId, part.output]] : []);
  expect(outputs).toEqual([['a', 'a'], ['b', 'b']]);
  expect(model.doStreamCalls).toHaveLength(2);
  expect(await result.text).toBe('xxxx');
  expect(model.doStreamCalls.map(call => call.abortSignal?.aborted)).toEqual([false, false]);
  expect(await result.totalUsage).toMatchObject({ inputTokens: 20, outputTokens: 6 });
});

it.each(['before first chunk', 'after partial input', 'after finish'])('hands off an idle provider %s', async phase => {
  const cancel = vi.fn();
  const model = new MockLanguageModelV4({ doStream: { stream: new ReadableStream({
    start(c) {
      if (phase === 'after partial input') c.enqueue({ type: 'tool-input-start', id: 'p', toolName: 'preview_frame' });
      if (phase === 'after finish') c.enqueue(finish('stop'));
    },
    cancel,
  }) } });
  const result = streamText({ ...settings, model: withModelIdleTimeout(model, idleMs) });
  const events = Array.fromAsync(result.fullStream).catch(error => error);
  await vi.advanceTimersByTimeAsync(idleMs);
  const streamError = await events;
  expect(streamError).toMatchObject({ name: 'TimeoutError' });
  expect(model.doStreamCalls[0].abortSignal?.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  await expect(result.steps).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(classifyModelTermination({
    sawFinish: false, streamError, finalStepTextChars: 0, finalStepToolCalls: 0, finalStepDeliveredArtifact: false,
  })).toMatchObject({ code: 'stream_error', retryable: true });
});

it('propagates user cancellation through the SDK during a tool call', async () => {
  const user = new AbortController();
  const model = new MockLanguageModelV4({ doStream: { stream: new ReadableStream({ start(c) {
    c.enqueue(preview('a'));
    c.enqueue(finish('tool-calls'));
    c.close();
  } }) } });
  const result = streamText({
    ...settings, model: withModelIdleTimeout(model, idleMs), abortSignal: user.signal,
    tools: { preview_frame: tool({
      inputSchema: z.object({}),
      execute: async (_, { abortSignal }) => {
        user.abort();
        abortSignal?.throwIfAborted();
        return 'unexpected';
      },
    }) },
  });
  expect((await Array.fromAsync(result.fullStream)).at(-1)).toMatchObject({ type: 'abort' });
  expect(model.doStreamCalls).toHaveLength(1);
});

it('cancels an open provider stream immediately when the caller aborts', async () => {
  const user = new AbortController();
  const cancel = vi.fn();
  const model = new MockLanguageModelV4({ doStream: { stream: new ReadableStream({ cancel }) } });
  const result = streamText({ ...settings, model: withModelIdleTimeout(model, idleMs), abortSignal: user.signal });
  const events = Array.fromAsync(result.fullStream);
  await vi.advanceTimersByTimeAsync(1);
  user.abort();
  expect((await events).at(-1)).toMatchObject({ type: 'abort' });
  expect(cancel).toHaveBeenCalledWith(user.signal.reason);
  expect(vi.getTimerCount()).toBe(0);
});
