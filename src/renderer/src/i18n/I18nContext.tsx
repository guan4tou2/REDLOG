import { createContext, useContext, useEffect, useLayoutEffect, useState, useCallback, ReactNode } from 'react'
import en from './en.json'
import zhTW from './zh-TW.json'

export type Locale = 'en' | 'zh-TW'

const locales: Record<Locale, Record<string, string>> = {
  'en': en,
  'zh-TW': zhTW
}

function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem('redlog-locale')
    if (stored === 'en' || stored === 'zh-TW') return stored
  } catch { /* fall back to the system language */ }
  const nav = navigator.language
  if (nav.startsWith('zh')) return 'zh-TW'
  return 'en'
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? `{{${key}}}`))
}

interface I18nContextValue {
  locale: Locale
  setLocale: (l: Locale) => boolean
  t: (key: string, vars?: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nContextValue>(null!)

export function I18nProvider({ children }: { children: ReactNode }): JSX.Element {
  const [locale, setLocaleState] = useState<Locale>(detectLocale)

  useLayoutEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const setLocale = useCallback((l: Locale) => {
    try { localStorage.setItem('redlog-locale', l) } catch { return false }
    setLocaleState(l)
    return true
  }, [])

  const t = useCallback((key: string, vars?: Record<string, string | number>): string => {
    const str = locales[locale]?.[key] ?? locales['en'][key] ?? key
    return interpolate(str, vars)
  }, [locale])

  // The quit confirmation is drawn by the main process; it speaks the language
  // the operator chose here. `{{count}}` stays for main to fill.
  useEffect(() => {
    const send = window.redlog?.app?.setQuitText
    if (typeof send !== 'function') return
    const text = (key: string): string => locales[locale]?.[key] ?? locales['en'][key] ?? key
    send({
      title: text('quit.title'), message: text('quit.message'), terminals: text('quit.terminals'),
      proxy: text('quit.proxy'), browser: text('quit.browser'), external: text('quit.external'), externalLive: text('quit.externalLive'), stay: text('quit.stay'), quit: text('quit.quit')
    })
    window.redlog?.app?.setTrayText?.({
      show: text('tray.show'), addMarker: text('tray.addMarker'), pause: text('tray.pause'), resume: text('tray.resume'),
      toggleHud: text('tray.toggleHud'), releaseHud: text('tray.releaseHud'), quit: text('tray.quit')
    })
  }, [locale])

  return (
    <I18nContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </I18nContext.Provider>
  )
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
