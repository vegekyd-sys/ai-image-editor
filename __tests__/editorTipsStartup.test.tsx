import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/lib/i18n';

const mocks = vi.hoisted(() => ({
  compress: vi.fn(),
  reconnect: vi.fn(), disconnect: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/hooks/useIsDesktop', () => ({ useIsDesktop: () => false }));
vi.mock('@/hooks/useAgentRun', () => ({ useAgentRun: () => ({ activeRunId: null, reconnect: mocks.reconnect, disconnect: mocks.disconnect }) }));
vi.mock('@/lib/imageUtils', () => ({ compressBase64Image: mocks.compress, compressImageFile: vi.fn(), isHeicFile: () => false }));
vi.mock('@/lib/agentStream', () => ({ streamAgent: vi.fn(async () => {}) }));
vi.mock('@/lib/babel-status', () => ({ getBabelStatus: () => ({ status: 'ready' }), subscribeBabelStatus: () => () => {} }));
vi.mock('@/lib/imageCache', () => ({ cacheImage: vi.fn(), updateCachedTips: vi.fn() }));
vi.mock('@/components/ImageCanvas', () => ({ default: ({ designSnapshotId }: { designSnapshotId?: string }) => <div data-testid="image-canvas" data-snapshot={designSnapshotId} /> }));
vi.mock('@/components/AgentChatView', () => ({ default: () => null }));
vi.mock('@/components/AgentStatusBar', () => ({ default: () => null }));
vi.mock('@/components/AnnotationToolbar', () => ({ default: () => null }));
vi.mock('@/components/CreditPopup', () => ({
  default: ({ open, balance }: { open: boolean; balance: number }) =>
    open ? <div data-testid="credit-popup">{balance}</div> : null,
}));
vi.mock('@/components/ShareButton', () => ({ default: () => null }));
vi.mock('@/components/SaveMediaDialog', () => ({ default: () => null }));
vi.mock('@/components/VideoResultCard', () => ({ default: () => null }));
import Editor from '@/components/Editor';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done });
  return { promise, resolve };
}
const source = 'data:image/png;base64,aW1hZ2U=';
const pendingImages = [source];

beforeEach(() => {
  mocks.compress.mockReset().mockResolvedValue(source);
  localStorage.clear();
  localStorage.setItem('mkr_auto_tips', 'off');
  localStorage.setItem('locale', 'zh');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ balance: 100, skills: [] })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() });

function mount(onSaveSnapshot = vi.fn()) {
  return render(<LocaleProvider initialLocale="zh"><Editor projectId="startup-project" pendingImages={pendingImages} onSaveSnapshot={onSaveSnapshot} /></LocaleProvider>);
}

function stubTipsRequests(respond: (category: string) => Response, creditSnapshot?: Promise<Response>) {
  const request = vi.fn(respond);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/tips') return request(JSON.parse(init?.body as string).category);
    if (url === '/api/billing/credits' && creditSnapshot) return creditSnapshot;
    return Response.json({ balance: 100, skills: [] });
  }));
  return request;
}

function tipsCreditError() {
  return Response.json({ error: 'insufficient_credits', balance: 1, needed: 2, action: 'topup' }, { status: 402 });
}

const cachedTip = {
  emoji: '✨', label: '已有建议', desc: '已有建议说明', category: 'enhance',
  editPrompt: 'Keep the image unchanged.', previewStatus: 'none',
} as const;

describe('new project Tips startup', () => {
  it('shows loading throughout persistence and compression before the Tips request starts', async () => {
    const saved = deferred<void>();
    const compressed = deferred<string>();
    mocks.compress.mockReturnValue(compressed.promise);
    const save = vi.fn(() => saved.promise);
    mount(save);
    await waitFor(() => expect(screen.getByTestId('editor').getAttribute('data-snapshot-count')).toBe('1'));
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).toBe('loading');
    expect(screen.queryByRole('button', { name: '重新加载修图建议' })).toBeNull();
    expect(screen.getByTestId('tips-bar').querySelector('.mkr-liquid-placeholder')).toBeTruthy();
    await act(async () => { saved.resolve(); await saved.promise });
    await waitFor(() => expect(mocks.compress).toHaveBeenCalledOnce());
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).toBe('loading');
    expect(screen.queryByRole('button', { name: '重新加载修图建议' })).toBeNull();
    const requests = vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/tips');
    expect(requests).toHaveLength(0);
  });

  it('keeps the reload action after a completed empty request, and enters loading immediately on retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/tips'
      ? new Response('data: [BLOCKED]\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json({ balance: 100, skills: [] })));
    mount();
    const reload = await screen.findByRole('button', { name: '重新加载修图建议' });
    const retryCompression = deferred<string>();
    mocks.compress.mockReturnValue(retryCompression.promise);
    fireEvent.click(reload);
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).toBe('loading');
    expect(screen.queryByRole('button', { name: '重新加载修图建议' })).toBeNull();
    warn.mockRestore();
  });

  it('starts an existing empty image snapshot in loading before its auto-fetch effect', async () => {
    const compressed = deferred<string>();
    mocks.compress.mockReturnValue(compressed.promise);
    render(<LocaleProvider initialLocale="zh"><Editor projectId="existing-project" initialSnapshots={[
      { id: 'existing-image', image: source, tips: [], messageId: '' },
    ]} /></LocaleProvider>);
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).toBe('loading');
    expect(screen.queryByRole('button', { name: '重新加载修图建议' })).toBeNull();
  });

  it('leaves cached suggestions ready without starting another request', () => {
    render(<LocaleProvider initialLocale="zh"><Editor projectId="cached-project" initialSnapshots={[
      { id: 'cached-image', image: source, messageId: '', tips: [cachedTip] },
    ]} /></LocaleProvider>);
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).toBe('ready');
    expect(screen.getByText('已有建议')).toBeTruthy();
    expect(mocks.compress).not.toHaveBeenCalled();
  });

  it('releases startup loading if image persistence fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mount(vi.fn().mockRejectedValue(new Error('Test persistence failure')));
    expect(await screen.findByRole('button', { name: '重新加载修图建议' })).toBeTruthy();
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).toBe('empty');
    log.mockRestore();
  });
});

describe('Tips credit responses', () => {
  it('opens the existing popup with the reported balance on the initial load', async () => {
    const requests = stubTipsRequests(category => category === 'enhance'
      ? tipsCreditError() : new Response('data: [BLOCKED]\n\n'));
    mount();

    expect((await screen.findByTestId('credit-popup')).textContent).toBe('1');
    await screen.findByRole('button', { name: '重新加载修图建议' });
    expect(requests).toHaveBeenCalledTimes(4);
  });

  it.each(['settlement', 'transport'] as const)('does not automatically retry a %s error and opens the popup on a manual category retry returning 402', async (failure) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let creativeAttempts = 0;
    const requests = stubTipsRequests(category => {
      if (category === 'enhance') return new Response(`data: ${JSON.stringify(cachedTip)}\n\ndata: [DONE]\n\n`);
      if (category !== 'creative') return new Response('data: [BLOCKED]\n\n');
      if (++creativeAttempts > 1) return tipsCreditError();
      if (failure === 'transport') throw new Error('Connection closed');
      return Response.json({ error: 'tips_settlement_failed', retryable: false }, { status: 503 });
    });
    mount();

    const retry = await screen.findByRole('button', { name: 'Creative ↻' });
    expect(requests).toHaveBeenCalledTimes(4);
    expect(screen.queryByTestId('credit-popup')).toBeNull();
    fireEvent.click(retry);
    expect((await screen.findByTestId('credit-popup')).textContent).toBe('1');
    expect(creativeAttempts).toBe(2);
  });

  it('retries a confirmed pre-settlement generation failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let enhanceAttempts = 0;
    const requests = stubTipsRequests(category => {
      if (category !== 'enhance') return new Response('data: [BLOCKED]\n\n');
      if (++enhanceAttempts === 1) return Response.json({ retryable: true }, { status: 500 });
      return new Response(`data: ${JSON.stringify(cachedTip)}\n\ndata: [DONE]\n\n`);
    });
    mount();

    expect(await screen.findByText(cachedTip.label, {}, { timeout: 3_000 })).toBeTruthy();
    expect(requests).toHaveBeenCalledTimes(5);
  });

  it('opens the popup on More and keeps the reported balance after a late mount-time credit read', async () => {
    const mountCredits = deferred<Response>();
    const requests = stubTipsRequests(tipsCreditError, mountCredits.promise);
    render(<LocaleProvider initialLocale="zh"><Editor projectId="cached-project" initialSnapshots={[
      { id: 'cached-image', image: source, messageId: '', tips: [cachedTip] },
    ]} /></LocaleProvider>);
    const more = screen.getByRole('button', { name: '更多' });
    fireEvent.click(more);

    expect((await screen.findByTestId('credit-popup')).textContent).toBe('1');
    await act(async () => { mountCredits.resolve(Response.json({ balance: 100 })); });
    expect(screen.getByTestId('credit-popup').textContent).toBe('1');
    expect(screen.getByText(cachedTip.label)).toBeTruthy();
    expect(more.getAttribute('aria-busy')).toBe('false');
    expect(requests).toHaveBeenCalledExactlyOnceWith('enhance');
  });
});

describe('shared project entry', () => {
  it('keeps the requested snapshot selected as the cached inventory is refreshed', async () => {
    const snapshot = (id: string) => ({ id, image: source, tips: [], messageId: '' });
    const renderProject = (ids: string[]) => <LocaleProvider initialLocale="zh"><Editor projectId="shared-project"
      readOnly initialSnapshotId="linked" initialSnapshots={ids.map(snapshot)} /></LocaleProvider>;
    const view = render(renderProject(['other', 'linked', 'last']));
    expect(screen.getByTestId('image-canvas').getAttribute('data-snapshot')).toBe('linked');
    expect(screen.getByTestId('editor').getAttribute('data-tips-status')).not.toBe('loading');
    view.rerender(renderProject(['new-first', 'other', 'linked', 'last', 'new-last']));
    await waitFor(() => expect(screen.getByTestId('image-canvas').getAttribute('data-snapshot')).toBe('linked'));
    expect(vi.mocked(fetch).mock.calls.filter(([request]) => request === '/api/tips')).toHaveLength(0);
  });
});
