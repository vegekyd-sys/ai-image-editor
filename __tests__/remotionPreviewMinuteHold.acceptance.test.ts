// @vitest-environment node
/**
 * Real Vercel Sandbox acceptance for holding preview VMs to the billed minute.
 * Skipped unless explicitly enabled; creates a few one-minute preview Sandboxes.
 * Shared checkpoints stay off, so nothing is written to the checkpoint bucket.
 *
 *   PREVIEW_MINUTE_ACCEPTANCE=1 REMOTION_SNAPSHOT_ID=snap_xxx \
 *     pnpm exec vitest run __tests__/remotionPreviewMinuteHold.acceptance.test.ts
 */
import { describe, expect, it, vi } from 'vitest';
import type { DesignPayload } from '@/types';
import type { PreviewRenderMetrics } from '@/lib/remotion-preview-metrics';

// Outside a request there is no after(); the test process keeps idle timers alive.
vi.mock('next/server', () => ({ after: () => {} }));

const enabled = process.env.PREVIEW_MINUTE_ACCEPTANCE === '1';
const design = {
  code: `function Design(){const f=useCurrentFrame();return React.createElement(AbsoluteFill,{style:{background:'#123',color:'#fff',fontSize:80,alignItems:'center',justifyContent:'center'}},'frame '+f);}`,
  width: 540, height: 960, props: {}, animation: {fps: 30, durationInSeconds: 4},
} as DesignPayload;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function render(scope: string, frame: number) {
  const { renderDesignFrame } = await import('@/lib/remotion-server');
  let metrics: PreviewRenderMetrics | undefined;
  const started = Date.now();
  const image = await renderDesignFrame(design, frame, { sandboxScope: scope, onMetrics: value => { metrics = value; } });
  return { image, metrics: metrics!, wallMs: Date.now() - started };
}

describe.skipIf(!enabled)('preview VM held to the billed minute on real Vercel Sandbox', () => {
  it('fixed policy: a follow-up 30 s later needs a second VM', async () => {
    vi.stubEnv('REMOTION_PREVIEW_SHARED_CACHE', '');
    vi.stubEnv('REMOTION_PREVIEW_IDLE_POLICY', 'fixed');
    const scope = `acceptance:fixed-${Date.now()}`;
    const first = await render(scope, 0);
    await sleep(30_000);
    const second = await render(scope, 60);
    vi.unstubAllEnvs();
    console.log('[acceptance] fixed', JSON.stringify([first, second].map(r => ({ id: r.metrics.sandboxId, reused: r.metrics.reused, wallMs: r.wallMs }))));
    expect(second.metrics.sandboxId).not.toBe(first.metrics.sandboxId);
  }, 240_000);

  it('minute policy: the same follow-up reuses the VM, which stops inside its first minute', async () => {
    vi.stubEnv('REMOTION_PREVIEW_SHARED_CACHE', '');
    vi.stubEnv('REMOTION_PREVIEW_IDLE_POLICY', '');
    const { Sandbox } = await import('@vercel/sandbox');
    const scope = `acceptance:minute-${Date.now()}`;
    const first = await render(scope, 0);
    await sleep(30_000);
    const second = await render(scope, 60);
    console.log('[acceptance] minute', JSON.stringify([first, second].map(r => ({ id: r.metrics.sandboxId, reused: r.metrics.reused, wallMs: r.wallMs, bytes: r.image.length }))));
    expect(second.metrics.sandboxId).toBe(first.metrics.sandboxId);
    expect(second.metrics.reused).toBe(true);
    expect(second.image.subarray(0, 2).toString('hex')).toBe('ffd8');

    const sandbox = await Sandbox.get({ sandboxId: first.metrics.sandboxId });
    const age = Date.now() - sandbox.createdAt.getTime();
    await sleep(Math.max(0, 59_000 - age));
    const stopped = await Sandbox.get({ sandboxId: first.metrics.sandboxId });
    console.log('[acceptance] minute stop', JSON.stringify({ status: stopped.status, checkedAtAgeMs: Date.now() - sandbox.createdAt.getTime() }));
    expect(['stopping', 'stopped']).toContain(stopped.status);
    vi.unstubAllEnvs();
  }, 240_000);
});
