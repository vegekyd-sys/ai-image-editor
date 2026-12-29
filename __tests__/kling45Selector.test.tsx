import { waitFor, cleanup, fireEvent, render, screen } from '@testing-library/react';
import AnimateSheet from '@/components/AnimateSheet';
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

it('opens references explicitly and submits the same nine ordered images as quoted', async () => {
  const open = vi.fn();
  const selector = render(<LocaleProvider initialLocale="en">
    <ModelSelector preferredModel="auto" onModelChange={vi.fn()} videoAuto={false}
      videoModel="kling-4.5" onOpenKlingReferences={open} />
  </LocaleProvider>);
  fireEvent.click(screen.getByTestId('model-selector'));
  fireEvent.click(await screen.findByRole('tab', { name: /Video/ }));
  fireEvent.click(screen.getByText(/Use images as references/));
  expect(open).toHaveBeenCalledOnce();
  selector.unmount();

  const images = Array.from({length: 9}, (_, i) => 'https://cdn.makaron.app/' + i + '.png');
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ credits: 66 }));
  vi.stubGlobal('fetch', fetcher);
  try {
    render(<LocaleProvider initialLocale="en">
      <AnimateSheet snapshots={images.map((imageUrl, i) => ({id:String(i), image:imageUrl, imageUrl, tips:[], messageId:''}))}
        projectId="test" onClose={vi.fn()} onStateChange={vi.fn()}
        animationState={{referenceMode:true, prompt:'@Image9 meets @Image1', userHint:'', taskId:null, videoUrl:null,
          status:'ready', imageUrls:[], duration:5, videoModel:'kling-4.5', videoResolution:'480p', error:null, pollSeconds:0}} />
    </LocaleProvider>);
    const button = screen.getByRole('button', {name:/Generate video/}) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(screen.getByText('@Image9')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('collage');
    fireEvent.click(button);
    expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toMatchObject({imageCount:9, imageWorkflow:'reference-to-video'});
    expect(JSON.parse(String(fetcher.mock.calls[1][1].body))).toMatchObject({imageUrls:images, imageWorkflow:'reference-to-video', maxCredits:66});
  } finally { vi.unstubAllGlobals(); }
});

it.each(['zh', 'zh-Hant', 'ja', 'en'] as const)('warns only for multiple references in %s', async locale => {
  const images = ['https://cdn.makaron.app/a.png', 'https://cdn.makaron.app/b.png'];
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ credits: 40 })));
  try {
    render(<LocaleProvider initialLocale={locale}>
      <AnimateSheet snapshots={images.map((imageUrl, i) => ({id:String(i), image:imageUrl, imageUrl, tips:[], messageId:''}))}
        projectId="test" onClose={vi.fn()} onStateChange={vi.fn()}
        animationState={{referenceMode:true, prompt:'@Image1', userHint:'', taskId:null, videoUrl:null,
          status:'ready', imageUrls:[], duration:3, videoModel:'kling-4.5', videoResolution:'480p', error:null, pollSeconds:0}} />
    </LocaleProvider>);
    expect(screen.getByRole('note').textContent).toBe(translate(locale, 'animate.k45.collage'));
    const toggle = screen.getByRole('checkbox');
    fireEvent.click(toggle);
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByText(translate(locale, 'animate.k45.frames'))).toBeTruthy();
    fireEvent.click(toggle);
    fireEvent.click(screen.getAllByText('×')[1]);
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByText(translate(locale, 'animate.k45.restore')));
    expect(screen.getByRole('note')).toBeTruthy();
  } finally { vi.unstubAllGlobals(); }
});

it.each(['zh', 'zh-Hant', 'ja', 'en'] as const)('explains reference roles, opening collage and separate HD conversion in %s', locale => {
  render(<Changelog locale={locale} onClose={vi.fn()} />);
  const title = screen.getByText(translate(locale, 'changelog.kling45References.title'));
  expect(title.parentElement?.textContent).toContain('2026-12-30');
  expect(screen.getByText(translate(locale, 'changelog.kling45References.item1')).textContent).toMatch(/@Image1.*@Image2.*@Image3/);
  expect(screen.getByText(translate(locale, 'changelog.kling45References.item2')).textContent).toMatch(/拼貼|拼贴|コラージュ|collage/);
  expect(screen.getByText(translate(locale, 'changelog.kling45References.item3')).textContent).toMatch(/480p.*1080p/);
});
