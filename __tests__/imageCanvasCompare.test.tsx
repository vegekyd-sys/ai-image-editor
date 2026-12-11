import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ImageCanvas from '@/components/ImageCanvas';

vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/lib/i18n', () => ({ useLocale: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps the current image mounted while Before decodes and restores it on release', async () => {
  vi.useFakeTimers();
  const before = 'data:image/jpeg;base64,YmVmb3Jl';
  const after = 'data:image/jpeg;base64,YWZ0ZXI=';
  let finishDecode: () => void = () => {};
  const decoded = new Promise<void>(resolve => { finishDecode = resolve; });

  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(512);
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(512);
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
    return this.getAttribute('src') === before ? decoded : Promise.resolve();
  });

  const { container } = render(
    <ImageCanvas projectId="compare" timeline={[after]} currentIndex={0}
      onIndexChange={vi.fn()} isEditing={false} previousImage={before} />,
  );
  const canvas = container.querySelector('[data-project-canvas]')!;
  const currentImage = container.querySelector('img[alt="preview"]')!;
  const bridge = container.querySelector('[data-canvas-preview-bridge]');

  await act(async () => { fireEvent.load(currentImage); });
  fireEvent.mouseDown(canvas, { button: 0 });
  act(() => { vi.advanceTimersByTime(200); });

  expect(container.querySelector('img[alt="preview"]')).toBe(currentImage);
  expect(currentImage.classList.contains('opacity-100')).toBe(true);
  expect(screen.queryByText('Before')).toBeNull();

  await act(async () => { finishDecode(); });
  expect(screen.getByText('Before')).toBeTruthy();
  expect(container.querySelector('img[alt="preview"]')).toBe(currentImage);
  expect(container.querySelector('[data-canvas-preview-bridge]')).toBe(bridge);

  fireEvent.mouseUp(canvas);
  expect(screen.queryByText('Before')).toBeNull();
  expect(container.querySelector('img[alt="preview"]')).toBe(currentImage);
  expect(currentImage.classList.contains('opacity-100')).toBe(true);
});
