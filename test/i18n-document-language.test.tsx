// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'

const initialLang = document.documentElement.lang

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  document.documentElement.lang = initialLang
})

function LocaleSwitch(): JSX.Element {
  const { locale, setLocale, t } = useI18n()
  return <button onClick={() => setLocale(locale === 'en' ? 'zh-TW' : 'en')}>{t('common.cancel')}</button>
}

it('sets the document language from the saved locale and updates it on language changes', () => {
  localStorage.setItem('redlog-locale', 'zh-TW')
  render(<I18nProvider><LocaleSwitch /></I18nProvider>)

  expect(document.documentElement.lang).toBe('zh-TW')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(document.documentElement.lang).toBe('en')
  expect(localStorage.getItem('redlog-locale')).toBe('en')
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
})

it('sets the document language from the system preference on first use', () => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-HK')
  render(<I18nProvider><LocaleSwitch /></I18nProvider>)

  expect(document.documentElement.lang).toBe('zh-TW')
  expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
})
