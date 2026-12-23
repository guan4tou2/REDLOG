import { describe, it, expect } from 'vitest'
import {
  findShellTarget, runInShell, runZsh, startCollector, hookPath,
  type ShellTarget
} from './helpers/zsh-pty'

// TEMPORARY (#157): prints what each shell sees on its exit path, so the macOS
// unit leg can say why `test/exit-closes-open-command.pty.test.ts` fails there.
// It asserts nothing about the hook and is removed before the PR is merged.

const zshTarget: ShellTarget | null = findShellTarget()
const bashTarget: ShellTarget | null = process.platform === 'win32'
  ? zshTarget
  : { prefix: [], toShellPath: (p) => p, label: 'local bash' }

const stamp = `${process.pid}-${Date.now()}`

const BASH_RC = (probe: string): string[] => [
  `_diag_exit() {`,
  `  local st=$? t0=n`,
  `  [[ -t 0 ]] && t0=y`,
  `  echo "fn bash=$BASH_VERSION st=$st note=[\${_REDLOG_EXIT_STATUS-unset}] bc=[$BASH_COMMAND] last=[\${_REDLOG_LAST_CMD-unset}] sub=$BASH_SUBSHELL armed=[\${_REDLOG_TRAP_ARMED-unset}] t0=$t0 lineno=$LINENO" >> '${probe}'`,
  `}`,
  `trap 'echo "top st=$? bc=[$BASH_COMMAND] lineno=$LINENO" >> "${probe}"; _diag_exit' EXIT`
]

const ZSH_RC = (probe: string): string[] => [
  // Every probe is appended on its own, and none of them can block: the first
  // round opened the terminal by name and the shell never ended.
  `_diag_zshexit() {`,
  `  local st=$? u=$_ ps="$pipestatus"`,
  `  local f='${probe}' t0=n t1=n t2=n fd o=fail`,
  `  print -r -- "A zsh=$ZSH_VERSION st=$st under=[$u] pipestatus=[$ps] sub=$ZSH_SUBSHELL last=[\${_REDLOG_LAST_CMD-unset}] ctx=[$ZSH_EVAL_CONTEXT] TTY=$TTY" >> $f`,
  `  [[ -t 0 ]] && t0=y`,
  `  [[ -t 1 ]] && t1=y`,
  `  [[ -t 2 ]] && t2=y`,
  `  print -r -- "B t0=$t0 t1=$t1 t2=$t2" >> $f`,
  `  zmodload zsh/parameter 2>/dev/null`,
  `  print -r -- "C jobstates=[\${(kv)jobstates}] jobtexts=[\${(kv)jobtexts}]" >> $f`,
  `  print -r -- "D ps: $(ps -o pid=,ppid=,pgid=,tpgid=,tty=,stat= -p $$ 2>&1)" >> $f`,
  `  if zmodload zsh/system 2>/dev/null; then`,
  `    sysopen -r -o nonblock -u fd /dev/tty 2>>$f && { o=open; exec {fd}<&- }`,
  `  else`,
  `    o=nomodule`,
  `  fi`,
  `  print -r -- "E devtty_nonblock=$o" >> $f`,
  `  print -r -- "F stty: $(stty -a <&0 2>&1 | head -1)" >> $f`,
  `}`,
  `typeset -ga zshexit_functions`,
  `zshexit_functions+=(_diag_zshexit)`
]

const kinds = [
  { name: 'zsh', target: zshTarget, hook: 'shell-zsh-hook.zsh', rc: ZSH_RC },
  { name: 'bash', target: bashTarget, hook: process.env.DIAG_BASH_HOOK ?? 'shell-bash-hook.sh', rc: BASH_RC }
] as const

const cases = [
  { name: 'typed-exit-3', step: { exit: 'exit 3' } },
  { name: 'bare-exit', step: { exit: 'exit' } },
  { name: 'closed-terminal', step: { hangup: 'sleep 30; exit' } },
  { name: 'kill-hup', step: { exit: 'kill -HUP $$' } },
  { name: 'exit-after-command', step: { exit: 'true; exit 4' } }
] as const

for (const kind of kinds) {
  describe(`exit-path diagnostics, ${kind.name}`, () => {
    if (!kind.target) {
      it('has no shell to ask on this machine', () => { expect(kind.target).toBeNull() })
      return
    }
    const target = kind.target
    for (const c of cases) {
      it(c.name, async () => {
        const probe = `/tmp/redlog-diag157-${kind.name}-${c.name}-${stamp}`
        const token = `diag-${kind.name}`
        const collector = await startCollector(token)
        let line = ''
        try {
          const run = await runZsh(target, {
            shellKind: kind.name,
            rc: [...kind.rc(probe), `source ${hookPath(target, kind.hook)}`].join('\n'),
            commands: [c.step],
            redlog: { port: collector.port, token },
            timeoutSeconds: 40
          })
          const seen = (await runInShell(target, `cat '${probe}' 2>&1; rm -f '${probe}'`)).stdout.trim()
          const events = collector.events
            .filter((e) => e.agentType === 'shell')
            .map((e) => `${String(e.data.subtype)}:${JSON.stringify(e.data.command)}:exit=${String(e.data.exit_code)}`)
            .join(' | ')
          line = `ok=${String(run.ok)} left=${String(run.steps[0]?.output)} err=${String(run.error ?? '')}\n${seen}\nevents: ${events}`
        } finally {
          await collector.close()
        }
        console.log(`[DIAG157 ${process.platform} ${kind.name} ${c.name}]\n${line}\n[/DIAG157]`)
        expect(line).not.toBe('')
      }, 300_000)
    }
  })
}
