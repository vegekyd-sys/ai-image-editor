import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { checkServerRuntime, checkVideoMediaRuntime, checkFontMatchingRuntime } = require('../scripts/check-server-runtime.mjs');
const roots: string[] = [];

function fixture(files: string[], entryExists = true) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'makaron-runtime-'));
  roots.push(root);
  const dir = path.join(root, '.next/server/app/api/video-snapshot/[snapshotId]');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'route.js.nft.json'), JSON.stringify({ files }));
  if (entryExists) {
    const entry = path.join(root, 'node_modules/@aws-crypto/crc32c/build/main/index.js');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, 'exports.crc32c = () => 0;');
  }
  return root;
}

afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('server runtime packaging gate', () => {
  const route = ['video-snapshot/[snapshotId]'];
  const entry = '../../../../../../node_modules/@aws-crypto/crc32c/build/main/index.js';

  it('accepts a traced executable entry', () => {
    expect(checkServerRuntime(fixture([entry]), route)).toBe(1);
  });

  it('rejects the production failure where only package.json was traced', () => {
    const root = fixture(['../../../../../../node_modules/@aws-crypto/crc32c/package.json']);
    expect(() => checkServerRuntime(root, route)).toThrow('missing @aws-crypto/crc32c runtime entry');
  });

  it('rejects an entry listed in the trace but absent from disk', () => {
    expect(() => checkServerRuntime(fixture([entry], false), route)).toThrow('missing @aws-crypto/crc32c runtime entry');
  });

  it('rejects missing API build traces', () => {
    expect(() => checkServerRuntime(fixture([entry]), ['cron/video-poll'])).toThrow('missing build trace');
  });
  it('requires the actual FFmpeg binary for video pipeline delivery', () => {
    expect(() => checkVideoMediaRuntime(fixture([entry]), route)).toThrow('missing ffmpeg runtime binary');
    const binary = '../../../../../../node_modules/ffmpeg-static/ffmpeg';
    const root = fixture([entry, binary]);
    const file = path.join(root, 'node_modules/ffmpeg-static/ffmpeg');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'binary fixture');
    expect(checkVideoMediaRuntime(root, route)).toBe(1);
  });
  const fontFiles = ['fontkit/dist/node/index.js', 'unicode-properties/data.trie'];
  const fontEntries = fontFiles.map(file => `../../../../../../node_modules/${file}`);

  it.each(fontFiles)('rejects a missing %s even when listed in the trace', missing => {
    const root = fixture(fontEntries);
    for (const relative of fontFiles) {
      if (relative === missing) continue;
      const file = path.join(root, 'node_modules', relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'runtime fixture');
    }
    expect(() => checkFontMatchingRuntime(root, route)).toThrow(`missing font runtime /${missing}`);
  });

  it('requires files on disk to also be included in the font worker trace', () => {
    const root = fixture([]);
    for (const relative of fontFiles) {
      const file = path.join(root, 'node_modules', relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'runtime fixture');
    }
    expect(() => checkFontMatchingRuntime(root, route)).toThrow('missing font runtime');
    const manifest = path.join(root, '.next/server/app/api', route[0], 'route.js.nft.json');
    writeFileSync(manifest, JSON.stringify({ files: fontEntries }));
    expect(checkFontMatchingRuntime(root, route)).toBe(1);
  });
});
