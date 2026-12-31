import { wrapLanguageModel, type LanguageModel } from 'ai';

// streamText's chunkMs also covers local tool execution after model-call-end.
// Keep the clock on each provider call, before the SDK merges in tool results.
export function withModelIdleTimeout(model: LanguageModel, idleMs: number) {
  if (typeof model === 'string') throw new TypeError('Expected a configured Agent provider model');
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      async wrapStream({ model, params }) {
        const idle = new AbortController();
        const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, idle.signal]) : idle.signal;
        const timer = setTimeout(() => {
          idle.abort(new DOMException(`Chunk timeout of ${idleMs}ms exceeded`, 'TimeoutError'));
        }, idleMs);
        const stop = () => clearTimeout(timer);
        try {
          const result = await model.doStream({ ...params, abortSignal: signal });
          type Part = typeof result.stream extends ReadableStream<infer T> ? T : never;
          const { readable, writable } = new TransformStream<Part, Part>({
            transform(part, controller) {
              timer.refresh();
              controller.enqueue(part);
            },
          });
          // pipeTo propagates errors to the reader and cancellation to the
          // provider. Don't await it here: the SDK must consume the stream.
          void result.stream.pipeTo(writable, { signal }).then(stop, stop);
          return { ...result, stream: readable };
        } catch (error) {
          stop();
          throw error;
        }
      },
    },
  });
}
