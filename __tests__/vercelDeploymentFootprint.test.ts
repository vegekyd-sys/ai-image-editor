import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';

// Use the same matcher and options as Next's collect-build-traces implementation.
const require = createRequire(import.meta.url);
const picomatch = require('next/dist/compiled/picomatch');
const ignore = require('ignore');

const root = process.cwd();
const read = (relativePath: string) => readFileSync(path.join(root, relativePath), 'utf8');

describe('Vercel deployment footprint', () => {
  it('excludes directory entries before tar can recursively reintroduce ignored files', () => {
    const matcher = ignore().add(read('.vercelignore'));
    for (const directory of ['evidence', 'testcases', 'artifacts', 'benchmarks', 'makaron-intro', 'ios', '__tests__']) {
      expect(matcher.ignores(directory), directory).toBe(true);
      expect(matcher.ignores(`${directory}/fixture.png`), directory).toBe(true);
    }
    for (const file of [
      'docs/agent-guidance/makaron-cli-entry.zh.md',
      'src/skills/makaron-mascot/assets/mascot.png',
      'public/skills/makaron-mascot/mascot.png',
      'src/app/api/e2e',
    ]) expect(matcher.ignores(file), file).toBe(false);
  });

  it('keeps local media and generated artifacts out of source uploads and function traces', () => {
    const vercelIgnore = read('.vercelignore');
    const nextConfig = read('next.config.ts');
    const localOnlyDirectories = [
      '.tmp',
      '.remotion-bundle',
      '.codex',
      'artifacts',
      'outputs',
      'screenshots',
      'mcp-output',
      'tmp',
      'testcase',
      'testcase old',
      'app-store-assets',
    ];

    for (const directory of localOnlyDirectories) {
      expect(vercelIgnore).toContain(`${directory}/`);
      expect(nextConfig).toContain(`'./${directory}/**'`);
    }
    expect(vercelIgnore).toContain('*.tsbuildinfo');
  });

  it('includes the locked native Fontkit dependency graph in font worker routes', async () => {
    const { nodeFileTrace } = require('next/dist/compiled/@vercel/nft');
    const base = realpathSync(path.join(root, 'node_modules'));
    const { fileList, warnings } = await nodeFileTrace([require.resolve('fontkit')], { base });
    expect(warnings.size).toBe(0);
    for (const route of ['/api/layerize', '/api/agent', '/api/projects/[id]/snapshots/[snapshotId]/fonts']) {
      const includes = Object.entries(nextConfig.outputFileTracingIncludes ?? {})
        .filter(([glob]) => picomatch(glob, { dot: true, contains: true })(route))
        .flatMap(([, files]) => files.map(file => path.resolve(root, file)));
      const matches = picomatch(includes);
      for (const file of fileList) {
        expect(matches(path.resolve(root, 'node_modules', file)), `${route} needs ${file}`).toBe(true);
      }
    }
  });

  it.each([
    '/api/agent',
    '/api/agent/run',
    '/api/agent/execution/[id]',
    '/api/remotion/export',
    '/api/remotion/export/[id]',
    '/api/media/materialize',
    '/api/video-snapshot/[snapshotId]',
    '/api/cron/remotion-export',
    '/api/cron/agent-executions',
    '/api/cron/video-poll',
  ])('ships the checksum implementation and dependencies for %s', (route) => {
    const includes = Object.entries(nextConfig.outputFileTracingIncludes ?? {})
      .filter(([glob]) => picomatch(glob, { dot: true, contains: true })(route))
      .flatMap(([, files]) => files);

    for (const dependency of ['@aws-crypto', '@aws-sdk/types', '@smithy', 'tslib']) {
      expect(includes).toContain(`./node_modules/${dependency}/**`);
    }

    // A package.json alone passes module resolution but fails on cold start.
    // Assert that the package's real entry file survives both tracing filters.
    const entry = './node_modules/@aws-crypto/crc32c/build/main/index.js';
    expect(picomatch(includes.map(file => path.resolve(root, file)))(path.resolve(root, entry))).toBe(true);
    const excludes = Object.entries(nextConfig.outputFileTracingExcludes ?? {})
      .filter(([glob]) => picomatch(glob, { dot: true, contains: true })(route))
      .flatMap(([, files]) => files)
      .map(file => path.resolve(root, file));
    expect(picomatch(excludes, { dot: true, contains: true })(path.resolve(root, entry))).toBe(false);
  });
});
