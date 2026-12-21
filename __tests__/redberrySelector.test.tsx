import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ModelSelector from '@/components/ModelSelector'
import { LocaleProvider } from '@/lib/i18n'

afterEach(cleanup)
it.each(['zh', 'zh-Hant', 'en', 'ja'])('offers both Redberry models and distinct Turbo 4K modes in %s', locale => {
  localStorage.setItem('locale', locale)
  const model = vi.fn()
  const change = vi.fn()
  render(<LocaleProvider><ModelSelector preferredModel="auto" onModelChange={vi.fn()} videoAuto={false}
    videoModel="redberry-1.0-turbo" videoResolution="720p" onVideoModelChange={model} onVideoResolutionChange={change} /></LocaleProvider>)
  fireEvent.click(screen.getByTestId('model-selector'))
  fireEvent.click(screen.getAllByRole('tab')[1])
  expect(screen.getByText('Redberry 1.0 Turbo')).toBeTruthy()
  expect(screen.queryByText(/^480p$/i)).toBeNull()
  expect(screen.getByRole('button', { name: /^1080p$/i })).toBeTruthy()
  fireEvent.click(screen.getByText('4K SDR'))
  expect(change).toHaveBeenCalledWith('4k')
  fireEvent.click(screen.getByText('4K HDR'))
  expect(change).toHaveBeenCalledWith('4k-hdr')
  fireEvent.click(screen.getByText('Redberry 1.0'))
  expect(model).toHaveBeenCalledWith('redberry-1.0')
  expect(change).toHaveBeenLastCalledWith('720p')
})
