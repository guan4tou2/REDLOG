import { Button } from '../Button'
import { SaveStatus } from '../Feedback'
import { useRef, useState, useSyncExternalStore } from 'react'
import { useI18n, type Locale } from '../../i18n'
import { toastUndo } from '../Toast'
import { useDisplayZone, setDisplayZone } from '../../lib/time'
import { applyDensity, resetLayoutPreferences, resolveDensity, saveDensity, storedDensity, subscribeDensity, type Density } from '../../lib/density'
import { UI_SCALE_KEY, UI_SCALE_OPTIONS, DEFAULT_UI_SCALE, storedUiScale, zoomFor } from '../../lib/uiScale'
import { SectionLabel } from '../SectionLabel'
import { isMac, isWindows } from '../../lib/platform'
import { formatAccelerator, QUICK_MARK_ACCELERATOR, QUICK_SHOT_ACCELERATOR } from '../../lib/shortcuts'

const LOCALE_LABELS: Record<Locale, string> = {
  'en': 'English',
  'zh-TW': '繁體中文'
}

const ROW = 'grid items-start gap-2 @min-[32rem]:grid-cols-[11rem_minmax(0,1fr)] @min-[32rem]:gap-4'

export default function GeneralPage(): JSX.Element {
  const { t, locale, setLocale } = useI18n()
  const [languageFailed, setLanguageFailed] = useState(false)

  return (
    <div className="@container space-y-section">
      <div className={ROW}>
        <SectionLabel className="pt-1">{t('settings.language')}</SectionLabel>
        <div role="group" aria-label={t('settings.language')} className="flex flex-wrap gap-2">
          {(Object.keys(LOCALE_LABELS) as Locale[]).map((l) => (
            <Button size="compact" level="quiet"
              key={l}
              aria-pressed={locale === l}
              onClick={() => setLanguageFailed(!setLocale(l))}
            >
              {LOCALE_LABELS[l]}
            </Button>
          ))}
          {languageFailed && <div className="w-full"><SaveStatus state="failed">{t('preferences.saveFailed')}</SaveStatus></div>}
        </div>
      </div>
      <DisplayZoneControl t={t} />
      <div className={ROW}>
        <SectionLabel className="pt-1">{t('settings.uiScale')}</SectionLabel>
        <UiScaleControl t={t} />
      </div>
      <details>
        <summary className="w-fit cursor-pointer rounded py-1.5 text-xs font-semibold text-redlog-text-dim hover:text-redlog-text pointer-coarse:min-h-[calc(44px/var(--app-zoom,0.9))]">
          {t('settings.startupGroup')}
        </summary>
        <div className="mt-1 space-y-1.5">
          {/* The login-shell PATH probe is a no-op on Windows (login-path.ts). */}
          {!isWindows && <p className="text-xs text-redlog-text-dim">{t('settings.startupLoginPath')}</p>}
          <p className="text-xs text-redlog-text-dim">{t('settings.startupShortcuts', {
            mark: formatAccelerator(QUICK_MARK_ACCELERATOR, isMac),
            shot: formatAccelerator(QUICK_SHOT_ACCELERATOR, isMac)
          })}</p>
        </div>
      </details>
    </div>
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
    <div className={ROW}>
      <SectionLabel className="pt-1">{t('settings.displayZone')}</SectionLabel>
      <div role="group" aria-label={t('settings.displayZone')} className="flex flex-wrap gap-2">
        {(['local', 'utc'] as const).map((z) => (
          <Button size="compact" level="quiet"
            key={z}
            aria-pressed={zone === z}
            onClick={() => setFailed(!setDisplayZone(z))}
          >{t(z === 'local' ? 'settings.displayZoneLocal' : 'settings.displayZoneUtc')}</Button>
        ))}
        {failed && <div className="w-full"><SaveStatus state="failed">{t('preferences.saveFailed')}</SaveStatus></div>}
        <p className="w-full text-xs text-redlog-text-faint">{t('settings.displayZoneHint')}</p>
      </div>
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
  const change = (next: number, reset = false): boolean => {
    try {
      if (reset) {
        resetLayoutPreferences()
      } else {
        localStorage.setItem(UI_SCALE_KEY, String(next))
        applyDensity(resolveDensity(next, density))
      }
    } catch {
      setFailed(true)
      return false
    }
    document.body.style.setProperty('--app-zoom', String(zoomFor(next)))
    setScale(next)
    setFailed(false)
    if (reset) normal.current?.focus()
    return true
  }
  // B9: the reset clears two values whose old ones are known (the scale and a
  // chosen density), so it happens at once and Undo puts both back, instead
  // of a dialog in front of it. A reset that failed has nothing to undo.
  const resetLayout = (): void => {
    const previous = scale
    const previousDensity = density as Density | null
    if (!change(DEFAULT_UI_SCALE, true)) return
    toastUndo(t('preferences.layoutReset', { percent, defaultPercent: DEFAULT_UI_SCALE * 100 }), () => {
      if (change(previous)) { try { saveDensity(previousDensity, previous) } catch { setFailed(true) } }
    })
  }
  return (
    <div className="space-y-2">
      <div role="group" aria-label={t('settings.uiScale')} className="flex flex-wrap gap-2">
        {UI_SCALE_OPTIONS.map(value => (
          <Button size="compact" level="quiet" className="tabular-nums"
            key={value}
            ref={value === DEFAULT_UI_SCALE ? normal : undefined}
            aria-pressed={Math.abs(scale - value) < 0.01}
            onClick={() => change(value)}
          >{Math.round(value * 100)}%</Button>
        ))}
        {!UI_SCALE_OPTIONS.includes(scale) && <span className="self-center text-xs tabular-nums">{percent}%</span>}
      </div>
      {(scale !== DEFAULT_UI_SCALE || density !== null) && (
        <Button size="compact" level="quiet" onClick={() => void resetLayout()}>{t('preferences.resetLayout')}</Button>
      )}
      {failed && <div className="w-full"><SaveStatus state="failed">{t('preferences.saveFailed')}</SaveStatus></div>}
    </div>
  )
}

