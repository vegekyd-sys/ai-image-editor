import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import TipsBar from '@/components/TipsBar';
import { presentTips } from '@/lib/editor/tips-presentation';
import { tipsActivityReducer } from '@/lib/editor/tips-activity';
import { LocaleProvider } from '@/lib/i18n';
import type { Tip } from '@/types';

const suggestion: Tip = {
  emoji: '✨',
  label: 'Clean light',
  desc: 'Make the lighting cleaner.',
  category: 'enhance',
  editPrompt: 'Improve the light while preserving the subject.',
  previewStatus: 'none',
};
const preview = { ...suggestion, previewStatus: 'done' as const, previewImage: '/preview.jpg' };

function buttons() {
  return {
    dismiss: vi.fn(),
    commit: vi.fn(),
    retryPreview: vi.fn(),
    loadMore: vi.fn(),
    preparePreviews: vi.fn(),
    retryCategory: vi.fn(),
    retryAll: vi.fn(),
  };
}

function bar(
  options: Partial<Parameters<typeof presentTips>[0]> = {},
  props: Partial<React.ComponentProps<typeof TipsBar>> = {},
) {
  return (
    <LocaleProvider initialLocale="zh">
      <TipsBar presentation={presentTips({ tips: [], loading: false, readOnly: false, ...options })}
        isEditing={false} onTipClick={vi.fn()} previewingIndex={null} editActions={buttons()} {...props} />
    </LocaleProvider>
  );
}

describe('Tips carousel states', () => {
  it('keeps the same layout through initial loading, empty retry, and populated states', () => {
    const actions = buttons();
    const view = render(bar({ loading: true }, { editActions: actions }));
    const row = view.container.querySelector('[data-pill-row]');
    expect(row?.className).toContain('h-[86px]');
    expect(row?.querySelector('.mkr-liquid-placeholder')?.className).toContain('w-[200px] h-[72px]');
    expect(screen.queryByRole('button', { name: '重新加载修图建议' })).toBeNull();

    view.rerender(bar({}, { editActions: actions }));
    const reload = screen.getByRole('button', { name: '重新加载修图建议' });
    expect(row?.firstElementChild).toBe(reload);
    expect(reload.className).toContain('w-[200px] h-[72px]');
    fireEvent.click(reload);
    expect(actions.retryAll).toHaveBeenCalledOnce();

    view.rerender(bar({ tips: [suggestion], loading: true }, { editActions: actions }));
    expect(view.container.querySelector('[data-pill-row]')).toBe(row);
    expect(screen.getByTestId('tip-card-0').className).toContain('w-[200px] h-[72px]');
    expect(screen.getByTestId('tips-bar').getAttribute('aria-busy')).toBe('true');
  });

  it('uses the same card proportions for a visitor empty state and shows actual saved suggestions when available', () => {
    const actions = buttons();
    const onTipClick = vi.fn();
    const failed = { ...suggestion, label: 'Failed', previewStatus: 'error' as const, category: 'wild' as const };
    const view = render(bar({ readOnly: true, loading: true, tips: [failed] }, { editActions: actions, onTipClick }));
    const empty = screen.getAllByTestId('tips-empty-card');
    expect(empty[0].className).toContain('w-[200px] h-[72px]');
    expect(empty[0].textContent).toBe('');
    expect(empty[0].querySelectorAll('.mkr-liquid-placeholder-line')).toHaveLength(2);
    expect(empty[0].classList.contains('mkr-liquid-placeholder-passive')).toBe(true);
    expect(screen.getByTestId('tips-bar').getAttribute('aria-busy')).toBe('false');
    expect(screen.getByText('Wild')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Wild' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新加载修图建议' })).toBeNull();

    view.rerender(bar({ readOnly: true, tips: [failed, preview] }, { editActions: actions, onTipClick }));
    fireEvent.click(screen.getByTestId('tip-card-1'));
    expect(onTipClick).toHaveBeenCalledWith(preview, 1);
    expect(screen.queryByTestId('tip-card-0')).toBeNull();
    expect(screen.queryByTestId('tips-empty-card')).toBeNull();
    expect(screen.queryByRole('button', { name: '更多' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enhance' }));
    expect(actions.preparePreviews).not.toHaveBeenCalled();
  });

  it('fills the available editor width as the desktop panel resizes', () => {
    let width = 940;
    let resize: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return new DOMRect(0, 0, this.hasAttribute('data-pill-row') ? width : 176, 64);
    });
    try {
      const view = render(bar({ readOnly: true }, { isDesktop: true }));
      expect(screen.getAllByTestId('tips-empty-card')).toHaveLength(6);

      width = 570;
      act(() => resize?.());
      expect(screen.getAllByTestId('tips-empty-card')).toHaveLength(4);

      view.rerender(bar({}, { isDesktop: true }));
      expect(screen.getByRole('button', { name: '重新加载修图建议' }).className).toContain('w-[176px] h-[64px]');
      expect(screen.getAllByTestId('tips-empty-card')).toHaveLength(3);

      view.rerender(bar({ loading: true }, { isDesktop: true }));
      expect(view.container.querySelectorAll('.mkr-liquid-placeholder')).toHaveLength(4);
    } finally {
      bounds.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps per-card preview actions, category retry and more progress independent', () => {
    const actions = buttons();
    const onTipClick = vi.fn();
    const failed = { ...suggestion, label: 'Failed', previewStatus: 'error' as const };
    const queued = { ...suggestion, label: 'Queued', previewStatus: 'pending' as const };
    const generating = { ...suggestion, label: 'Generating', previewStatus: 'generating' as const };
    const preparing = { ...suggestion, label: 'Preparing', editPrompt: '' };
    render(bar({
      tips: [failed, preview, queued, generating, preparing, suggestion],
      failedCategories: new Set(['wild']),
      moreRequests: new Map([['enhance', 1]]),
    }, { editActions: actions, onTipClick, previewingIndex: 1 }));
    fireEvent.click(screen.getByTestId('tip-card-0'));
    expect(actions.retryPreview).toHaveBeenCalledWith(failed);
    fireEvent.click(screen.getByTestId('tip-card-1'));
    expect(actions.dismiss).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(actions.commit).toHaveBeenCalledOnce();
    for (const index of [2, 3, 4]) {
      expect((screen.getByTestId(`tip-card-${index}`) as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.click(screen.getByTestId('tip-card-5'));
    expect(onTipClick).toHaveBeenCalledWith(suggestion, 5);
    fireEvent.click(screen.getByRole('button', { name: 'Wild ↻' }));
    expect(actions.retryCategory).toHaveBeenCalledWith('wild');
    expect((screen.getByRole('button', { name: '更多' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('snapshot Tips activity', () => {
  it('keeps failures and queued requests scoped to their snapshot and category', () => {
    let state = tipsActivityReducer(new Map(), { type: 'start', snapshotId: 'a' });
    state = tipsActivityReducer(state, { type: 'fail', snapshotId: 'a', category: 'wild' });
    state = tipsActivityReducer(state, { type: 'fail', snapshotId: 'a', category: 'captions' });
    state = tipsActivityReducer(state, { type: 'start', snapshotId: 'a', category: 'wild' });
    state = tipsActivityReducer(state, { type: 'start-more', snapshotId: 'b', category: 'wild' });
    state = tipsActivityReducer(state, { type: 'start-more', snapshotId: 'b', category: 'wild' });
    state = tipsActivityReducer(state, { type: 'finish-more', snapshotId: 'b', category: 'wild' });
    state = tipsActivityReducer(state, { type: 'finish', snapshotId: 'a' });

    expect(state.get('a')?.pending).toBe(1);
    expect([...(state.get('a')?.failed ?? [])]).toEqual(['captions']);
    expect(state.get('a')?.more.size).toBe(0);
    expect(state.get('b')?.failed.size).toBe(0);
    expect(state.get('b')?.more.get('wild')).toBe(1);
    state = tipsActivityReducer(state, { type: 'finish-more', snapshotId: 'b', category: 'wild' });
    expect(state.has('b')).toBe(false);
  });
});
