#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCloudDeploymentFootprint } from './measure-deployment-footprint.mjs';

export const checksumRoutes = [
  'agent',
  'agent/run',
  'agent/execution/[id]',
  'remotion/export',
  'remotion/export/[id]',
  'media/materialize',
  'video-snapshot/[snapshotId]',
  'cron/remotion-export',
  'cron/agent-executions',
  'cron/video-poll',
];
export const videoMediaRoutes = ['audio', 'audio/seed-1.5', 'agent', 'agent/run', 'agent/run/[id]', 'animate', 'animate/[taskId]', 'video-snapshot', 'video-snapshot/[snapshotId]', 'cron/video-poll', 'mcp'];
export function checkVideoMediaRuntime(root = process.cwd(), routes = videoMediaRoutes) {
  for (const route of routes) {
    const manifest = path.join(root, '.next/server/app/api', route, 'route.js.nft.json');
    if (!existsSync(manifest)) throw new Error(`/api/${route}: missing video runtime trace`);
    const { files } = JSON.parse(readFileSync(manifest, 'utf8'));
    const entry = files?.find(file => file.replaceAll('\\', '/').endsWith('/ffmpeg-static/ffmpeg'));
    if (!entry || !existsSync(path.resolve(path.dirname(manifest), entry))) throw new Error(`/api/${route}: missing ffmpeg runtime binary`);
  }
  return routes.length;
}

export function checkFontMatchingRuntime(root = process.cwd(), routes = ['layerize', 'agent', 'projects/[id]/snapshots/[snapshotId]/fonts']) {
  for (const route of routes) {
    const manifest = path.join(root, '.next/server/app/api', route, 'route.js.nft.json');
    if (!existsSync(manifest)) throw new Error(`/api/${route}: missing font runtime trace`);
    const { files } = JSON.parse(readFileSync(manifest, 'utf8'));
    for (const suffix of ['/fontkit/dist/node/index.js', '/unicode-properties/data.trie']) {
      const entry = files?.find(file => file.replaceAll('\\', '/').endsWith(suffix));
      if (!entry || !existsSync(path.resolve(path.dirname(manifest), entry))) throw new Error(`/api/${route}: missing font runtime ${suffix}`);
    }
  }
  return routes.length;
}

// Vercel packages these traced files. A package.json alone lets resolution
// succeed during the build, then crashes the function on its first request.
export function checkServerRuntime(root = process.cwd(), routes = checksumRoutes) {
  const failures = [];
  for (const route of routes) {
    const manifest = path.join(root, '.next/server/app/api', route, 'route.js.nft.json');
    if (!existsSync(manifest)) {
      failures.push(`/api/${route}: missing build trace`);
      continue;
    }
    const { files } = JSON.parse(readFileSync(manifest, 'utf8'));
    const entry = files?.find(file => file.replaceAll('\\', '/').endsWith('/@aws-crypto/crc32c/build/main/index.js'));
    if (!entry || !existsSync(path.resolve(path.dirname(manifest), entry))) {
      failures.push(`/api/${route}: missing @aws-crypto/crc32c runtime entry`);
    }
  }
  if (failures.length) throw new Error(`Server runtime packaging check failed:\n${failures.join('\n')}`);
  return routes.length;
}

export function checkLocalCampaignExclusion(root = process.cwd()) {
  const apiRoot = path.join(root, '.next/server/app/api');
  let checked = 0;
  for (const relative of readdirSync(apiRoot, { recursive: true })) {
    if (typeof relative !== 'string' || !relative.endsWith('.nft.json')) continue;
    const manifest = path.join(apiRoot, relative);
    const { files } = JSON.parse(readFileSync(manifest, 'utf8'));
    for (const file of files || []) {
      const resolved = path.relative(root, path.resolve(path.dirname(manifest), file)).replaceAll('\\', '/');
      if (resolved.startsWith('marketing/')) throw new Error(`Local campaign data entered a server bundle: ${relative}`);
    }
    checked++;
  }
  return checked;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(`Local campaign exclusion: ${checkLocalCampaignExclusion()} API traces contain no local marketing records.`);
    console.log(`Server runtime packaging: ${checkServerRuntime()} API traces include the CRC32C entry.`);
    console.log(`Font matching runtime: ${checkFontMatchingRuntime()} API traces include Fontkit and its Unicode binary data.`);
    console.log(`Video media runtime: ${checkVideoMediaRuntime()} API traces include FFmpeg.`);
    if (process.env.VERCEL === '1' && process.env.REMOTION_RENDERER?.trim() !== 'local') {
      const { routes } = checkCloudDeploymentFootprint();
      console.log(`Cloud footprint: ${routes.length} API traces below 220 MB, without local renderer build tools; largest ${(routes[0].bytes / 1e6).toFixed(2)} MB (${routes[0].route}).`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
