import { useEffect, useState } from 'react'
import { Button } from '../Button'
import { ListField, type ConfigState } from './SettingsShared'
import { MASK_WORD_MAX_CHARS, MASK_WORD_MIN_CHARS, MASK_WORDS_MAX, maskWordProblem, parseMaskWords } from '../../../../core/mask-word-rules'

type Result = Awaited<ReturnType<Window['redlog']['redaction']['testWords']>>
type T = (key: string, vars?: Record<string, string | number>) => string

// The operator's mask words (`redaction.denylist`), with a box to try them on
// a pasted line first. The capture view masks a whole token that holds a word
// and an export replaces the word itself, so the box shows both results.
// Placed inside the loot group: both say what is masked, and Settings holds
// no new group without a reason (test/settings-ia.test.ts).
export default function MaskWordsGroup({ config, setConfig, t }: {
  config: ConfigState
  setConfig: (c: ConfigState) => void
  t: T
}): JSX.Element {
  const words = config.redaction?.denylist ?? []
  const [text, setText] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  // Patterns live capture stopped this session: they no longer mask there.
  const [stopped, setStopped] = useState<string[]>([])
  useEffect(() => {
    let live = true
    // A window whose preload predates the bridge has no list to show.
    void window.redlog.redaction?.stopped?.()
      .then((r) => { if (live) setStopped(r.denylist) })
      .catch(() => { if (live) setStopped([]) })
    return () => { live = false }
  }, [words.join('\n')])

  const setWords = (next: string[]): void => {
    setResult(null)
    setConfig({ ...config, redaction: { ...config.redaction, denylist: next } })
  }
  // The list holds at most MASK_WORDS_MAX entries. An entry past that is
  // refused in the box, where the operator typed it, not dropped on save; a
  // longer list written in config.yaml is kept as it is.
  const parse = (input: string): { valid: string[]; invalid: string[] } => {
    const { valid, invalid } = parseMaskWords(input)
    const fresh = valid.filter((e) => !words.includes(e))
    const room = Math.max(0, MASK_WORDS_MAX - words.length)
    return { valid: fresh.slice(0, room), invalid: [...invalid, ...fresh.slice(room)] }
  }
  const rejectedText = (entries: string[]): string => {
    const reasons = new Set(entries.map((e) => maskWordProblem(e) ?? 'full'))
    const parts = [t('settings.maskWordsRejected', { entries: entries.join(', ') })]
    if (reasons.has('full')) parts.push(t('settings.maskWordsFull', { max: MASK_WORDS_MAX }))
    if (reasons.has('short')) parts.push(t('settings.maskWordsShort', { min: MASK_WORD_MIN_CHARS }))
    if (reasons.has('long')) parts.push(t('settings.maskWordsLong', { max: MASK_WORD_MAX_CHARS }))
    if (reasons.has('pattern')) parts.push(t('settings.maskWordsPattern'))
    if (reasons.has('unsafe')) parts.push(t('settings.maskWordsUnsafe'))
    return parts.join(' ')
  }
  const run = async (): Promise<void> => {
    setBusy(true); setFailed(false)
    try { setResult(await window.redlog.redaction.testWords(text, words)) }
    catch { setResult(null); setFailed(true) }
    finally { setBusy(false) }
  }

  return (
    <div data-testid="mask-words" className="mt-3 border-t border-redlog-border pt-2">
      <p className="text-xs font-semibold text-redlog-text">{t('settings.maskWordsGroup')}</p>
      <p className="text-xs text-redlog-text-faint mb-1">{t('settings.maskWordsHint')}</p>
      <ListField
        testId="mask-words-list"
        label={t('settings.maskWordsLabel')}
        items={words}
        onChange={setWords}
        placeholder={t('settings.maskWordsPlaceholder')}
        parse={parse}
        rejectedText={rejectedText}
      />
      {stopped.length > 0 && (
        <p role="alert" data-testid="mask-words-stopped" className="text-xs text-redlog-danger mt-1 font-mono">
          {t('settings.maskWordsStopped', { entries: stopped.join(', ') })}
        </p>
      )}
      <label htmlFor="mask-words-sample" className="text-xs text-redlog-text-dim block mt-2 mb-1">{t('settings.maskWordsTest')}</label>
      <textarea
        id="mask-words-sample"
        data-testid="mask-words-sample"
        value={text}
        onChange={(e) => { setText(e.target.value); setResult(null) }}
        rows={2}
        spellCheck={false}
        className="w-full text-xs font-mono rounded bg-redlog-elevated text-redlog-text p-2"
      />
      <Button level="secondary" onClick={run} disabled={busy || !text.trim()} data-testid="mask-words-run">
        {t('settings.maskWordsRun')}
      </Button>
      {failed && <p role="alert" className="text-xs text-redlog-danger mt-1">{t('settings.maskWordsFailed')}</p>}
      {result && (
        <div data-testid="mask-words-result" className="mt-2 text-xs space-y-1" aria-live="polite">
          {result.truncated && <p className="text-redlog-warn">{t('plugins.sample.truncated')}</p>}
          {result.skipped > 0 && <p data-testid="mask-words-skipped" className="text-redlog-warn">{t('settings.maskWordsSkipped', { count: result.skipped })}</p>}
          {result.viewStopped.length > 0 && <p role="status" className="text-redlog-warn font-mono">{t('settings.maskWordsTestStopped', { entries: result.viewStopped.join(', ') })}</p>}
          <p className="text-redlog-text-dim">{t('settings.maskWordsView', { count: result.viewSpans })}</p>
          <pre data-testid="mask-words-view" className="font-mono whitespace-pre-wrap [overflow-wrap:anywhere] bg-redlog-elevated rounded p-2">{result.view}</pre>
          <p className="text-redlog-text-dim">{t('settings.maskWordsDelivery')}</p>
          {result.delivery === null
            ? <p role="alert" data-testid="mask-words-timeout" className="text-redlog-danger">{t('settings.maskWordsTimeout')}</p>
            : <pre data-testid="mask-words-delivery" className="font-mono whitespace-pre-wrap [overflow-wrap:anywhere] bg-redlog-elevated rounded p-2">{result.delivery}</pre>}
        </div>
      )}
    </div>
  )
}
