import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ModelSelector from '@/components/ModelSelector'
import { LocaleProvider } from '@/lib/i18n'

afterEach(cleanup)

it.each(['', ' Flash'])('offers explicit Seedance 2.6%s at 720p without changing Auto', async suffix => {
  const model = vi.fn(), auto = vi.fn(), resolution = vi.fn()
  render(<LocaleProvider initialLocale="zh">
    <ModelSelector preferredModel="auto" onModelChange={vi.fn()} videoAuto
      onVideoAutoChange={auto} onVideoModelChange={model} onVideoResolutionChange={resolution} />
  </LocaleProvider>)
  const trigger = screen.getByTestId('model-selector')
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(110, 720, 32, 32))
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('tab', { name: /视频|Video/ }))
  expect(model).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Seedance 2.6' + suffix))
  expect(auto).toHaveBeenCalledWith(false)
  expect(model).toHaveBeenCalledWith(suffix ? 'seedance-2.6-flash' : 'seedance-2.6')
  expect(resolution).toHaveBeenCalledWith('720p')
})
