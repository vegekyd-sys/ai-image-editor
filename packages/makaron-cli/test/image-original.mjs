import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadImageOriginal } from '../bin/image-original.mjs';

test('recovers a truncated original with a GET-only retry of the same range', async t => {
  const original = Buffer.alloc(4 * 1024 * 1024 + 8192);
  original.fill(17, 0, 4 * 1024 * 1024);
  original.fill(201, 4 * 1024 * 1024);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.method, undefined);
    const [start, end] = options.headers.Range.slice(6).split('-').map(Number);
    calls.push(start);
    const actualEnd = Math.min(end, original.length - 1);
    const content = original.subarray(start, actualEnd + 1);
    const body = calls.length === 2 ? content.subarray(0, 100) : content;
    return new Response(body, { status: 206, headers: {
      'Content-Range': `bytes ${start}-${actualEnd}/${original.length}`, ETag: '"original"',
      'Content-Length': String(content.length),
    } });
  });
  assert.deepEqual(await downloadImageOriginal('https://example.test/original.jpg'), original);
  assert.deepEqual(calls, [0, 4 * 1024 * 1024, 4 * 1024 * 1024]);
});
