import type { ActivitySummary } from '../../../core/activity-contract'

type T = (key: string, vars?: Record<string, string | number>) => string

/** Signal numbers that are the same on Linux and macOS. Others are shown as a number only. */
const SIGNAL_NAMES: Record<number, string> = { 1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 6: 'SIGABRT', 9: 'SIGKILL', 11: 'SIGSEGV', 13: 'SIGPIPE', 14: 'SIGALRM', 15: 'SIGTERM' }

/** A recorded exit in the signal range: 128 + N is the shell's convention for a
 * child a signal ended. It is not a failure by itself (owner, 2026-12-02). */
export function isSignalExit(code: unknown): code is number {
  return typeof code === 'number' && code >= 129 && code <= 159
}

/** A recorded exit that is drawn as a failure: a number, not 0, and outside the signal range. */
export function isFailedExit(code: unknown): boolean {
  return typeof code === 'number' && code !== 0 && !isSignalExit(code)
}

/** The tooltip for an exit code in the signal range (129–159), otherwise undefined.
 * 128 + N is bash's and zsh's convention. The POSIX hooks write `bash`, `zsh` or
 * `unknown`, the PowerShell hook writes `powershell`, and other producers may
 * write nothing. Where the shell is not one of the two, RedLog shows the code and
 * says nothing about a signal (owner, 2026-12-02): a conservative rule on the
 * recorded shell name, to be widened when a reliable environment is recorded.
 * RedLog records the code, not the signal, so the text says "by shell
 * convention": it is not an observation. */
export function exitSignalHint(code: unknown, t: T, shell?: unknown): string | undefined {
  if (!isSignalExit(code) || (shell !== 'bash' && shell !== 'zsh')) return undefined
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
 * its title when the anchor's shell is one RedLog knows, because RedLog does not
 * know whether the operator ended it on purpose.
 * `text` is one short word that fits the row's result column on one line;
 * `title` is the full sentence, for the tooltip and the accessible name. */
export function activityResultLabel(item: Pick<ActivitySummary, 'kind' | 'state' | 'result'> & Partial<Pick<ActivitySummary, 'anchor'>>, t: T): { text: string; title?: string; tone: 'ok' | 'fail' | 'neutral' } | null {
  if (item.kind !== 'command') return null
  if (item.result) {
    const code = item.result.exitCode
    if (code === 0) return { text: '0', tone: 'ok' }
    if (code === null) return { text: t('activity.result.endedShort'), title: t('activity.result.ended'), tone: 'neutral' }
    if (isSignalExit(code)) return { text: String(code), title: exitSignalHint(code, t, item.anchor?.data?.shell), tone: 'neutral' }
    const failed = t('activity.result.failed', { code })
    return { text: failed, title: failed, tone: 'fail' }
  }
  if (item.state === 'call-only') return { text: t('activity.result.unfinished'), title: t('timeline.command.unfinished'), tone: 'neutral' }
  return null
}
