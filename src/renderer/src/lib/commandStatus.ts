import type { ActivitySummary } from '../../../core/activity-contract'

type T = (key: string, vars?: Record<string, string | number>) => string

/** Signal numbers that are the same on Linux and macOS. Others are shown as a number only. */
const SIGNAL_NAMES: Record<number, string> = { 1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 6: 'SIGABRT', 9: 'SIGKILL', 11: 'SIGSEGV', 13: 'SIGPIPE', 14: 'SIGALRM', 15: 'SIGTERM' }

/** The tooltip for an exit code in the signal range (129–159), otherwise undefined.
 * 128 + N is how a shell reports a child that a signal ended. RedLog records the
 * code, not the signal, so the text says "by shell convention": it is not an observation. */
export function exitSignalHint(code: number | null | undefined, t: T): string | undefined {
  if (typeof code !== 'number' || code < 129 || code > 159) return undefined
  const n = code - 128
  const name = SIGNAL_NAMES[n]
  return name ? t('activity.result.signalNamed', { n, name }) : t('activity.result.signal', { n })
}

/** How a command Activity ended, for the list row's result position. Null for
 * everything that is not a shell command, so other kinds keep their row as is.
 * No command_end is "running or unknown", never "failed" (Spec 069 FR-013).
 * Success is the bare code "0"; it is only ever said for a recorded exit 0,
 * and a pairing state that is not known says nothing, so the two cannot be
 * mistaken for each other. A failure keeps a word beside its code. A code in
 * the signal range (129–159) is shown as the bare code, with the convention in
 * its title, because RedLog does not know whether the operator ended it on
 * purpose.
 * `text` is one short word that fits the row's result column on one line;
 * `title` is the full sentence, for the tooltip and the accessible name. */
export function activityResultLabel(item: Pick<ActivitySummary, 'kind' | 'state' | 'result'>, t: T): { text: string; title?: string; tone: 'ok' | 'fail' | 'neutral' } | null {
  if (item.kind !== 'command') return null
  if (item.result) {
    const code = item.result.exitCode
    if (code === 0) return { text: '0', tone: 'ok' }
    if (code === null) return { text: t('activity.result.endedShort'), title: t('activity.result.ended'), tone: 'neutral' }
    const signal = exitSignalHint(code, t)
    if (signal) return { text: String(code), title: signal, tone: 'neutral' }
    const failed = t('activity.result.failed', { code })
    return { text: failed, title: failed, tone: 'fail' }
  }
  if (item.state === 'call-only') return { text: t('activity.result.unfinished'), title: t('timeline.command.unfinished'), tone: 'neutral' }
  return null
}
