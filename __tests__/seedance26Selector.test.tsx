import Changelog from '@/components/Changelog'
import { translate } from '@/lib/locales'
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

it.each(['zh', 'zh-Hant', 'ja', 'en'] as const)('shows the new Seedance example and default in %s', locale => {
  render(<Changelog locale={locale} onClose={vi.fn()} />)
  const title = screen.getByText(translate(locale, 'changelog.seedance26.title'))
  expect(title.parentElement?.textContent).toContain('2026-12-19')
  screen.getByText(translate(locale, 'changelog.seedance26.item1'))
  expect(screen.getByText(translate(locale, 'changelog.seedance26.item2')).textContent).toContain('Retake')
  expect(screen.getByText(translate(locale, 'changelog.seedance26.item3')).textContent).toMatch(/Flash.*720p.*4K/)
})
