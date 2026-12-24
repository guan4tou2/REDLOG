// The tmux pane a shell row was recorded in (#176), as the shell hooks send it:
// `tmux_pane` is tmux's own id for the pane (`%3`), fixed for the pane's life,
// and `tmux_target` is `session:window.pane` as tmux named it when the shell
// started. Both are the sender's words; this only decides whether they are the
// shape the hooks write, so a producer on the local API cannot put arbitrary
// text where a terminal's name goes. A row without them (every row before
// #176, and every shell outside tmux) has no pane, and every place that names
// a terminal names it exactly as it did before.

export interface TmuxPane {
  /** `%<n>`. */
  pane: string
  /** `session:window.pane`, or null when the shell could not ask tmux. */
  target: string | null
}

const PANE = /^%\d{1,9}$/
// The hooks only send a target of this shape; anything longer is not one.
const TARGET = /^[^\u0000-\u001f\u007f]{1,200}:\d{1,9}\.\d{1,9}$/u

export function tmuxPaneOf(data: Record<string, unknown> | null | undefined): TmuxPane | null {
  const pane = data?.tmux_pane
  if (typeof pane !== 'string' || !PANE.test(pane)) return null
  const target = data?.tmux_target
  return { pane, target: typeof target === 'string' && TARGET.test(target) ? target : null }
}

/** How a terminal in tmux is named: `tmux op:2.1`, or `tmux %3` when only the
 *  pane id is known. Not translated: `tmux` is the program's name. */
export function tmuxName(p: TmuxPane): string {
  return `tmux ${p.target ?? p.pane}`
}

/** Both facts, for a detail row: `op:2.1 %3`, or `%3`. */
export function tmuxDetail(p: TmuxPane): string {
  return p.target ? `${p.target} ${p.pane}` : p.pane
}
