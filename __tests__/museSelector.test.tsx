import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ModelSelector from '@/components/ModelSelector'
import { LocaleProvider } from '@/lib/i18n'

afterEach(cleanup)

it('offers explicit Muse Video 2 at 720p without changing Auto', async () => {
  const model = vi.fn(), auto = vi.fn(), resolution = vi.fn()
  render(<LocaleProvider initialLocale="zh">
    <ModelSelector preferredModel="auto" onModelChange={vi.fn()} videoAuto
      onVideoAutoChange={auto} onVideoModelChange={model} onVideoResolutionChange={resolution} />
  </LocaleProvider>)
  fireEvent.click(screen.getByTestId('model-selector'))
  fireEvent.click(await screen.findByRole('tab', { name: /视频|Video/ }))
  expect(model).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Muse Video 2'))
  expect(auto).toHaveBeenCalledWith(false)
  expect(model).toHaveBeenCalledWith('muse-video-2')
  expect(resolution).toHaveBeenCalledWith('720p')
})
