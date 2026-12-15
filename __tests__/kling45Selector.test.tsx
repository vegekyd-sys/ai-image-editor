import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Changelog from '@/components/Changelog';
import ModelSelector from '@/components/ModelSelector';
import { LocaleProvider } from '@/lib/i18n';
import { translate } from '@/lib/locales';

afterEach(cleanup);

it('selects Kling 4.5 explicitly in draft mode and allows switching to HD', async () => {
  const auto = vi.fn();
  const model = vi.fn();
  const resolution = vi.fn();
  const view = (selected: boolean) => (
    <LocaleProvider initialLocale="zh">
      <ModelSelector
        preferredModel="auto"
        onModelChange={vi.fn()}
        videoAuto={!selected}
        videoModel={selected ? 'kling-4.5' : undefined}
        onVideoAutoChange={auto}
        onVideoModelChange={model}
        onVideoResolutionChange={resolution}
      />
    </LocaleProvider>
  );
  const { rerender } = render(view(false));
  fireEvent.click(screen.getByTestId('model-selector'));
  fireEvent.click(await screen.findByRole('tab', { name: /视频|Video/ }));
  expect(model).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Kling 4.5 Preview'));
  expect(auto).toHaveBeenCalledWith(false);
  expect(model).toHaveBeenCalledWith('kling-4.5');
  expect(resolution).toHaveBeenCalledWith('480p');
  rerender(view(true));
  expect(screen.getByTestId('model-selector').getAttribute('aria-label')).toContain('Kling 4.5 Preview 480P');
  fireEvent.click(screen.getByRole('button', { name: '1080P' }));
  expect(resolution).toHaveBeenLastCalledWith('1080p');
});

it.each(['zh', 'zh-Hant', 'ja', 'en'] as const)('shows the Kling 4.5 workflow in the %s changelog', locale => {
  render(<Changelog locale={locale} onClose={vi.fn()} />);
  const title = screen.getByText(translate(locale, 'changelog.kling45.title'));
  expect(title.parentElement?.textContent).toContain('2026-12-15');
  expect(screen.getByText(translate(locale, 'changelog.kling45.item1')).textContent).toContain('45');
  expect(screen.getByText(translate(locale, 'changelog.kling45.item2')).textContent).toMatch(/480p.*1080p/);
});
