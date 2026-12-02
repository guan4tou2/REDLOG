import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { requires } from './helpers/requires'
import { findShellTarget, runZsh, startCollector, hookPath, type ShellTarget, type CapturedEvent } from './helpers/zsh-pty'

// A background job outlives the prompt. `nmap -p- host &` returns at once and
// prints for minutes; the relay used to hold the prompt for ten seconds, give
// up, and leave a record holding whatever had arrived by then. The record has
// to be whole: the body that existed when the prompt came back is `command_end`
// (partial), and what the job prints afterwards is `command_output` rows with
// the same command_id, ending in a row marked `final`.
//
// Both adapters, because both relay through the same process and the failure
// is in what they hand it.

const bashTarget: ShellTarget = { prefix: [], toShellPath: (p) => p, label: 'local bash' }
const zshTarget: ShellTarget | null = findShellTarget()

// A simple command, not `( … ) &`: bash's DEBUG trap does not fire for a
// subshell compound, so that line is not seen by the bash adapter at all.
const JOB = `sh -c 'echo job-early; sleep 3; echo job-late; echo job-err >&2' &`

const listen = requires('listen')
const forShell = (kind: 'bash' | 'zsh', target: ShellTarget | null): void => {
  const describeShell = process.platform === 'win32' || !target ? describe.skip : listen.describe
  describeShell(`output from a background job after the prompt (${kind})`, () => {
    let collector: Awaited<ReturnType<typeof startCollector>>
    let report: Awaited<ReturnType<typeof runZsh>>
    const token = `late-${kind}`

    beforeAll(async () => {
      collector = await startCollector(token)
      report = await runZsh(target!, {
        shellKind: kind,
        rc: `source ${hookPath(target!, kind === 'bash' ? 'shell-bash-hook.sh' : 'shell-zsh-hook.zsh')}`,
        commands: [JOB, 'echo after-job', `python3 -c 'import sys,time; sys.stdout.write("foreground-start-"+"x"*20000); sys.stdout.flush(); time.sleep(1.2); sys.stdout.write("foreground-end")'`],
        redlog: { port: collector.port, token, identity: { engagementId: 'eng-late', operatorId: 'op-late' } },
        timeoutSeconds: 40
      })
      // The job runs three seconds past the prompt; give the last chunk time.
      await new Promise((r) => setTimeout(r, 5000))
    }, 300_000)
    afterAll(async () => { await collector?.close() })

    const end = (): CapturedEvent | undefined => collector.events.find((e) =>
      e.data.subtype === 'command_end' && String(e.data.command ?? '').includes('job-early'))
    const chunks = (): CapturedEvent[] => collector.events.filter((e) =>
      e.data.subtype === 'command_output' && e.data.command_id === end()?.data.command_id)

    it('gives the prompt back long before the job finishes', () => {
      expect(report.ok, report.error).toBe(true)
      // The job sleeps 3 s. The old wait was the relay's 5 s drain timeout per
      // stream; the prompt is now back within a second or so.
      expect(report.steps[0].prompt_ms, 'the prompt waited for the job').toBeLessThan(2500)
      expect(report.steps[1].output).toContain('after-job')
    })

    it('records what had printed by then, and says more is coming', () => {
      const e = end()
      expect(e, 'no command_end').toBeTruthy()
      expect(e!.data).toMatchObject({ completeness: 'partial', output_disposition: 'captured', late_output: true })
      expect(String(e!.data.stdout)).toContain('job-early')
      expect(String(e!.data.stdout)).not.toContain('job-late')
      expect(e!.data.stdout_stderr).toBe('merged')
    })

    it('sends the rest as chunks of the same command, in order, as one marked stream', () => {
      const rows = chunks()
      expect(rows.length, 'no command_output rows').toBeGreaterThan(0)
      // #849: the job's stdout and stderr share one terminal, so they arrive
      // as one stream, in the order written, marked merged, with no stderr key.
      const text = rows.filter((r) => r.data.final !== true).map((r) => String(r.data.stdout)).join('')
      expect(text).toContain('job-late\njob-err\n')
      for (const r of rows) {
        expect(r.data.stdout_stderr, JSON.stringify(r.data).slice(0, 200)).toBe('merged')
        expect(r.data.stream).toBe('merged')
        expect(Object.keys(r.data).filter((k) => k.startsWith('stderr'))).toEqual([])
      }
      const seqs = rows.map((r) => Number(r.data.seq))
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
      expect(new Set(seqs).size, 'a seq was reused').toBe(seqs.length)
      expect(rows.every((r) => r.data.late === true)).toBe(true)
    })

    it('saves long foreground output through the same adapter without duplicating its prefix', () => {
      const foreground = collector.events.find(e => e.data.subtype === 'command_end' && String(e.data.command).includes('foreground-start-'))
      expect(foreground?.data).toMatchObject({ output_streamed: true, stdout_truncated: false })
      const rows = collector.events.filter(e => e.data.subtype === 'command_output' && e.data.command_id === foreground!.data.command_id)
      expect(rows.filter(e => e.data.final)).toHaveLength(1)
      // The whole of what the command wrote, once and in order. Not the whole
      // stream: stdout and stderr are one terminal now (#849), and when the
      // background job above ends while this command is running, the shell's
      // own notice of it (bash writes "[1]+ Done …" to stderr) follows in the
      // same stream. With two ptys that notice sat in `stderr`, out of sight
      // of this assertion; on a slow machine it now arrives after the text.
      const text = rows.filter(e => !e.data.final).map(e => e.data.stdout ?? '').join('')
      expect(text.startsWith('foreground-start-' + 'x'.repeat(20000) + 'foreground-end'), text.slice(-200)).toBe(true)
      expect(text.split('foreground-start-'), 'the prefix was sent twice').toHaveLength(2)
      expect(text.split('foreground-end'), 'the end was sent twice').toHaveLength(2)
      expect(rows.every(e => e.data.streamed === true && e.data.late === false)).toBe(true)
      expect(rows.every(e => e.data.stdout_stderr === 'merged' && e.data.stream === 'merged')).toBe(true)
    })

    it('ends with one final row that accounts for the bytes', () => {
      const finals = chunks().filter((r) => r.data.final === true)
      expect(finals).toHaveLength(1)
      expect(finals[0].data).toMatchObject({ truncated: false, dropped_bytes: 0 })
      expect(Number(finals[0].data.late_bytes)).toBeGreaterThan(0)
    })
  })
}

forShell('bash', bashTarget)
forShell('zsh', zshTarget)
