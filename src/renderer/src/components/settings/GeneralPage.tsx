import { Button } from '../Button'
import { useRef, useState, useSyncExternalStore } from 'react'
import { useI18n, type Locale } from '../../i18n'
import { confirmGraded } from '../ConfirmDialog'
import { useDisplayZone, setDisplayZone } from '../../lib/time'
import { applyDensity, resetLayoutPreferences, resolveDensity, storedDensity, subscribeDensity } from '../../lib/density'
import { UI_SCALE_KEY, UI_SCALE_OPTIONS, DEFAULT_UI_SCALE, storedUiScale, zoomFor } from '../../lib/uiScale'
import { FieldGroup } from './SettingsShared'
import { isMac, isWindows } from '../../lib/platform'
import { formatAccelerator, QUICK_MARK_ACCELERATOR, QUICK_SHOT_ACCELERATOR } from '../../lib/shortcuts'

const LOCALE_LABELS: Record<Locale, string> = {
  'en': 'English',
  'zh-TW': '繁體中文'
}

export default function GeneralPage(): JSX.Element {
  const { t, locale, setLocale } = useI18n()
  const [languageFailed, setLanguageFailed] = useState(false)

  return (
    <>
      <FieldGroup title={t('settings.language')}>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(LOCALE_LABELS) as Locale[]).map((l) => (
            <Button size="compact" level="quiet"
              key={l}
              aria-pressed={locale === l}
              onClick={() => setLanguageFailed(!setLocale(l))}
            >
              {LOCALE_LABELS[l]}
            </Button>
          ))}
        </div>
        {languageFailed && <p role="alert" className="text-xs text-redlog-danger">{t('preferences.saveFailed')}</p>}
        {/* In the language group rather than a group of its own: both say how
            this machine reads the app, and the settings page holds its group
            count (settings-ia test). */}
        <DisplayZoneControl t={t} />
      </FieldGroup>
      <FieldGroup title={t('settings.uiScale')}>
        <UiScaleControl t={t} />
      </FieldGroup>
      <FieldGroup title={t('settings.startupGroup')}>
        <div className="space-y-1.5">
          {/* The login-shell PATH probe is a no-op on Windows (login-path.ts). */}
          {!isWindows && <p className="text-xs text-redlog-text-dim">{t('settings.startupLoginPath')}</p>}
          <p className="text-xs text-redlog-text-dim">{t('settings.startupShortcuts', {
            mark: formatAccelerator(QUICK_MARK_ACCELERATOR, isMac),
            shot: formatAccelerator(QUICK_SHOT_ACCELERATOR, isMac)
          })}</p>
        </div>
      </FieldGroup>
    </>
  )
}

// Spec 038: the one zone every event time in the app is printed in. It was
// the Timeline's own picker, and no other view followed it. A viewing
// preference of this machine, like the UI scale, so it is not project config,
// and exports stay ISO 8601 whatever it is.
function DisplayZoneControl({ t }: { t: (key: string, vars?: Record<string, string | number>) => string }): JSX.Element {
  const zone = useDisplayZone()
  const [failed, setFailed] = useState(false)
  return (
    <div className="space-y-1.5 pt-2">
      <p className="text-xs text-redlog-text-dim">{t('settings.displayZone')}</p>
      <div className="flex flex-wrap gap-2">
        {(['local', 'utc'] as const).map((z) => (
          <Button size="compact" level="quiet"
            key={z}
            aria-pressed={zone === z}
            onClick={() => setFailed(!setDisplayZone(z))}
          >{t(z === 'local' ? 'settings.displayZoneLocal' : 'settings.displayZoneUtc')}</Button>
        ))}
      </div>
      {failed && <p role="alert" className="text-xs text-redlog-danger">{t('preferences.saveFailed')}</p>}
      <p className="text-xs text-redlog-text-faint">{t('settings.displayZoneHint')}</p>
    </div>
  )
}

// The ladder, its default and its storage key live in lib/uiScale — main.tsx
// applies the same value before first paint, and two copies of a default is
// one copy too many.

function UiScaleControl({ t }: { t: (key: string, vars?: Record<string, string | number>) => string }): JSX.Element {
  const [scale, setScale] = useState(storedUiScale)
  const [failed, setFailed] = useState(false)
  const density = useSyncExternalStore(subscribeDensity, storedDensity)
  const normal = useRef<HTMLButtonElement>(null)
  const percent = Math.round(scale * 100)
  const change = (next: number, reset = false): void => {
    try {
      if (reset) {
        resetLayoutPreferences()
      } else {
        localStorage.setItem(UI_SCALE_KEY, String(next))
        applyDensity(resolveDensity(next, density))
      }
    } catch {
      setFailed(true)
      return
    }
    document.body.style.setProperty('--app-zoom', String(zoomFor(next)))
    setScale(next)
    setFailed(false)
    if (reset) normal.current?.focus()
  }
  const resetLayout = async (): Promise<void> => {
    const accepted = await confirmGraded({
      title: t('preferences.resetLayout'),
      message: t('preferences.layoutImpact', { percent, defaultPercent: DEFAULT_UI_SCALE * 100 }),
      confirmLabel: t('preferences.reset')
    })
    if (accepted) change(DEFAULT_UI_SCALE, true)
  }
  return (
    <div className="flex flex-wrap gap-2 items-center">
      {UI_SCALE_OPTIONS.map((opt) => (
        <Button size="compact" level="quiet"
          key={opt.value}
          ref={opt.value === DEFAULT_UI_SCALE ? normal : undefined}
          aria-pressed={Math.abs(scale - opt.value) < 0.01}
          onClick={() => change(opt.value)}
        >{t(opt.labelKey)}</Button>
      ))}
      <span className="text-xs text-redlog-text-faint font-mono tabular-nums">{percent}%</span>
      {(scale !== DEFAULT_UI_SCALE || density !== null) && (
        <Button size="compact" level="quiet" onClick={() => void resetLayout()}>{t('preferences.resetLayout')}</Button>
      )}
      {failed && <p role="alert" className="w-full text-xs text-redlog-danger">{t('preferences.saveFailed')}</p>}
    </div>
  )
}

