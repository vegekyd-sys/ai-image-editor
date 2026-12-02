// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const network = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('node:https', () => ({ get: network.get }));
import { readProviderImage } from '@/lib/provider-image-preflight';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('download timeout')), ms);
    return controller.signal;
  });
  network.get.mockImplementation((_url, options, callback) => {
    const request = new EventEmitter();
    options.signal.addEventListener('abort', () => request.emit('error', options.signal.reason));
    setTimeout(() => {
      const response = Object.assign(new EventEmitter(), {
        statusCode: 200, headers: {},
        destroy(this: EventEmitter, error?: Error) { if (error) this.emit('error', error); },
      });
      callback(response);
      setTimeout(() => { response.emit('data', Buffer.from('video')); response.emit('end'); }, 16_000);
    }, 0);
    return request;
  });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); network.get.mockReset(); });

it('reads a legitimate video body that takes longer than the image deadline', async () => {
  const result = readProviderImage('https://cdn.makaron.app/source.mp4', 100, { mediaType: 'video' });
  await vi.advanceTimersByTimeAsync(16_001);
  expect((await result).toString()).toBe('video');
});

it('keeps the shorter deadline for ordinary images', async () => {
  const assertion = expect(readProviderImage('https://cdn.makaron.app/source.jpg', 100)).rejects.toThrow('download timeout');
  await vi.advanceTimersByTimeAsync(15_001);
  await assertion;
});

it('keeps the video size limit even with the longer deadline', async () => {
  const assertion = expect(readProviderImage('https://cdn.makaron.app/source.mp4', 3, { mediaType: 'video' })).rejects.toThrow('too large');
  await vi.advanceTimersByTimeAsync(16_001);
  await assertion;
});

function respondOnce(statusCode: number, headers: Record<string, string>) {
  network.get.mockImplementationOnce((_url, _options, callback) => {
    const request = new EventEmitter();
    setTimeout(() => {
      const response = Object.assign(new EventEmitter(), { statusCode, headers, destroy() {} });
      callback(response);
      setTimeout(() => { response.emit('data', Buffer.from('video')); response.emit('end'); }, 0);
    }, 0);
    return request;
  });
}

it('accepts a 206 that carries the complete object (R2 cache tier)', async () => {
  respondOnce(206, { 'content-range': 'bytes 0-4/5', 'content-length': '5' });
  const result = readProviderImage('https://cdn.makaron.app/source.mp4', 100, { mediaType: 'video' });
  await vi.advanceTimersByTimeAsync(1);
  expect((await result).toString()).toBe('video');
});

it.each(['bytes 0-3/5', 'bytes 1-4/5', ''])('rejects a truly partial 206 (%s)', async contentRange => {
  respondOnce(206, contentRange ? { 'content-range': contentRange } : {});
  const assertion = expect(readProviderImage('https://cdn.makaron.app/source.mp4', 100, { mediaType: 'video' })).rejects.toThrow('unavailable');
  await vi.advanceTimersByTimeAsync(1);
  await assertion;
});

it('follows a public-domain redirect only for external imports', async () => {
  const source = 'https://media.example.com/photo';
  respondOnce(307, { location: 'https://cdn.example.com/photo?capability=fixture' });
  respondOnce(200, {});
  const result = readProviderImage(source, 100, { externalImport: true });
  await vi.advanceTimersByTimeAsync(10);
  expect((await result).toString()).toBe('video');
  expect(network.get.mock.calls.map(([url]) => String(url))).toEqual([source, 'https://cdn.example.com/photo?capability=fixture']);

  respondOnce(307, { location: 'https://cdn.example.com/photo' });
  const failure = expect(readProviderImage(source, 100)).rejects.toThrow('unavailable');
  await vi.advanceTimersByTimeAsync(10);
  await failure;
  expect(network.get).toHaveBeenCalledTimes(3);
});

it('validates the destination before opening a redirected connection', async () => {
  respondOnce(307, { location: 'https://127.0.0.1/photo' });
  const failure = expect(readProviderImage('https://media.example.com/photo', 100, { externalImport: true })).rejects.toThrow('Not a public');
  await vi.advanceTimersByTimeAsync(10);
  await failure;
  expect(network.get).toHaveBeenCalledTimes(1);
});
