import { describe, it, expect } from 'vitest'
import { requires } from './helpers/requires'
import { findShellTarget, runZsh, startCollector, hookPath, type CapturedEvent } from './helpers/zsh-pty'
import { activationCommand, BASH_HOOK_SOURCE } from '../src/renderer/src/lib/terminalActivation'

// #175. The verification line an operator pastes has to work in a tab that
// was open before the hook was installed, which is the common case: they
// installed from RedLog and went back to the terminal they had. Measured on
// real shells before this was written:
//   - `source <hook> && echo redlog-ok-N` on one line records nothing, in zsh
//     or bash: the line's own preexec / DEBUG-trap moment has passed before
//     the hook exists.
//   - a two-line paste is one line to a shell with bracketed paste, so the
//     same thing happens.
// zsh: the line sources the hook and `print -z` puts the nonce command on the
// next prompt; one more Enter sends it. bash: source the hook, and the next
// line is recorded.

const target = findShellTarget()
const listen = requires('listen')
const describeShell = target ? listen.describe : describe.skip
const NONCE = 'c0ffee12'
const ended = (events: CapturedEvent[]): string[] => events
  .filter((e) => e.agentType === 'shell' && e.data.subtype === 'command_end')
  .map((e) => String(e.data.command ?? ''))

describeShell('the verification line works in a tab opened before the install', () => {
  for (const hooked of [false, true]) {
    it(`zsh, ${hooked ? 'hook already loaded' : 'old tab'}`, async () => {
      const hook = hookPath(target!, 'shell-zsh-hook.zsh')
      const line = activationCommand(NONCE, 'zsh', { reload: true }).replace('~/.redlog/shell-hook.zsh', hook)
      const c = await startCollector('t')
      try {
        await runZsh(target!, {
          rc: hooked ? `source ${hook}` : '',
          commands: [{ line, until: `redlog-ok-${NONCE}`, timeout: 10 }, { raw: '\r' }, { line: 'echo done-marker', until: 'done-marker', timeout: 10 }],
          redlog: { port: c.port, token: 't' }, timeoutSeconds: 20
        })
        const lines = ended(c.events)
        // The nonce arrives either way: on the pasted line itself when the
        // hook was loaded, on the queued line when it was not.
        expect(lines.some((l) => l.includes(`redlog-ok-${NONCE}`)), lines.join('\n')).toBe(true)
        expect(lines).toContain(`echo redlog-ok-${NONCE}`)
        // Sourcing the hook a second time does not record a line twice.
        expect(lines.filter((l) => l === `echo redlog-ok-${NONCE}`)).toHaveLength(1)
      } finally { await c.close() }
    }, 120_000)
  }

  it('bash, old tab: after the offered source line, the next line is recorded', async () => {
    const hook = hookPath(target!, 'shell-bash-hook.sh')
    const c = await startCollector('t')
    try {
      await runZsh(target!, {
        shellKind: 'bash', rc: '',
        commands: [BASH_HOOK_SOURCE.replace('~/.redlog/shell-bash-hook.sh', hook), activationCommand(NONCE, 'bash')],
        redlog: { port: c.port, token: 't' }, timeoutSeconds: 20
      })
      expect(ended(c.events)).toContain(`echo redlog-ok-${NONCE}`)
    } finally { await c.close() }
  }, 120_000)
})
