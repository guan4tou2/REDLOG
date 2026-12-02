// A freshly spawned pane receives RedLog's own setup line from the pty
// (` source "…/shell-zsh-hook.zsh" >/dev/null 2>&1; clear`): the kernel echoes
// it and the shell redraws it until `clear` runs. That line is plumbing, not
// the operator's, so the pane does not draw what arrives before that clear.
//
// Display only. Main still writes the line, records it and forwards every byte;
// this holds the bytes back from xterm and drops the ones the clear erases.
// Whatever is held is drawn, in order, when the clear does not come (the limit,
// a shell exit, a spawn failure, a pane that takes no hook, a flood).

/** How long to wait for the clear. Covers a slow shell start (rc files, version
 *  managers: one to three seconds); past it the pane is as it was before: the
 *  setup line shows. The clear sequences below are established for
 *  TERM=xterm-256color on macOS and Linux only. The pane does not use this hold
 *  on Windows (PowerShell, Git Bash, WSL under ConPTY): it is left as it was
 *  until those sequences are recorded from a real ConPTY. */
export const SETUP_HOLD_LIMIT_MS = 3000

/** A shell that prints this much without clearing is not printing a setup line. */
export const SETUP_HOLD_MAX_CHARS = 65536

// What `clear` prints with TERM=xterm-256color, the value main sets: on macOS
// `ESC[3J ESC[H ESC[2J`, per terminfo `E3` + `clear` (`ESC[H ESC[2J`). Erase
// in display, mode 2 (screen) or 3 (scrollback), is the part that clears. A
// cursor-home right before it is kept: dropped, the cursor would stay on the
// row the setup line left it on and the prompt would not start at the top.
const CLEAR = /(?:\x1b\[(?:1;1)?H)?\x1b\[[23]J/

export interface SetupHold {
  /** Output from the pty, in arrival order. */
  push: (data: string) => void
  /** Draw what is held and stop holding. */
  release: () => void
  /** Stop the timer. Draws nothing. */
  dispose: () => void
}

export function createSetupHold(out: {
  write: (data: string, done?: () => void) => void
  /** Report `chars` as consumed to main, so the pty is not paused. */
  ack: (chars: number) => void
}): SetupHold {
  let holding = true
  let held = ''
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => release(), SETUP_HOLD_LIMIT_MS)

  const stop = (): void => {
    holding = false
    if (timer) clearTimeout(timer)
    timer = null
  }
  // Held bytes were acknowledged when they arrived, so drawing them reports nothing.
  const drawHeld = (from: number): void => {
    const rest = held.slice(from)
    held = ''
    if (rest) out.write(rest)
  }
  function release(): void {
    if (!holding) return
    stop()
    drawHeld(0)
  }

  return {
    push(data) {
      if (!holding) { out.write(data, () => out.ack(data.length)); return }
      out.ack(data.length)
      held += data
      const at = held.search(CLEAR)
      if (at >= 0) { stop(); drawHeld(at); return }
      if (held.length > SETUP_HOLD_MAX_CHARS) release()
    },
    release,
    dispose: stop
  }
}
