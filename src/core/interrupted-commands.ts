// #857: a command typed in the operator's own terminal (recorded through the
// shell hook) whose shell is gone, and whose result never arrived.
//
// The hook cannot write that row: the `command_end` is sent by the shell's next
// prompt, and a shell taken by SIGHUP has none. The app can decide it from one
// signal only, the pid on the `command_start` (`$$` of the shell): the process
// is gone, and no spooled file names the command, so no result is waiting to be
// replayed. A timeout alone never decides it, and a shell that is still alive
// (a machine that slept, a project that was switched away from) is not
// interrupted: its result may still come.
//
// What is written is the row the built-in terminal already writes, a `shell`
// `command_boundary`, with `reason: 'shell-exited'` (the shell process is
// gone) and `source: 'app-inferred'` so a reader of the record can tell it from
// the hook's own (`auto-relay`) and from the built-in terminal's own recording.
// It carries no exit code. A `command_end` that arrives
// later is stored like any other and wins in every reader.
//
// One more moment the app decides, from its own action and not from a pid: the
// operator switches to another project (or closes this one). The shell is alive,
// but its `command_end` will be sent to whatever project is open then, so in the
// project being left the command would stay "started, never ended" for ever. The
// same row is written, with `reason: 'project-switched'` (the reason the
// built-in terminal gives for its own commands at that moment), while that
// project's database is still open. Quitting the app writes nothing: the next
// open of the project decides by the pid, as above.

import fs from 'fs'
import path from 'path'
import { getDB } from './db/index'
import { ingestEvent } from './ingest'
import { eventBus } from './event-bus'
import { LEGACY_HANDOFF } from './ingest/stamp'
import type { RedLogEvent } from './db/events'
import { NotRegularSpoolFile, readRegularSpoolFile } from './spool-file'

/** Who wrote a boundary row by inference. Alongside `auto-relay` (the hook) and
 *  the built-in terminal's own recording. */
export const APP_INFERRED_SOURCE = 'app-inferred'

interface OpenCommand { startId: string; commandId: string; terminalId: string | null; pid: number }

/** A start counts as having arrived as it was sent when the hook's own clock
 *  and the app's agree to within this. It only ever makes the app decide LESS
 *  (see `foreign` below); nothing is written because of it. */
const ARRIVED_AS_SENT_MS = 10_000

export interface ExternalCommandWatch {
  /** Close every watched command whose shell is gone and whose result is not
   *  waiting in the spool. Returns how many boundaries it wrote. */
  sweep(): number
  /** The operator is leaving this project (switching to another, or closing
   *  it): close every command still held open, shell alive or not, with
   *  `reason: 'project-switched'`. Call it while the project's database is
   *  open, and not when the app quits. Returns how many boundaries it wrote. */
  closeForProjectSwitch(): number
  stop(): void
}

export interface ExternalCommandWatchOptions {
  identity: { engagementId: string; operatorId: string }
  /** `~/.redlog/pending`: a file there that names the command is a result (or
   *  its start) the app has not replayed yet. */
  spoolDirectory: string
  /** Default: `process.kill(pid, 0)`. */
  isAlive?: (pid: number) => boolean
}

/** The hook's own `source` on a command row, and the absence of one on rows from
 *  an older adapter. The built-in terminal closes its own commands; any other
 *  producer's `pid` is not known to be a shell of this machine. */
const HOOK_SOURCE = 'auto-relay'

/** A start this app may judge: from a hooked terminal on this machine. A pid
 *  from WSL is in another pid namespace; a row imported from a handoff names
 *  another machine's pid. */
function openCommandOf(event: Pick<RedLogEvent, 'id' | 'data'>): OpenCommand | null {
  const d = event.data
  if (d.subtype !== 'command_start' || (d.source !== undefined && d.source !== HOOK_SOURCE)) return null
  const commandId = d.command_id
  const pid = d.pid
  if (typeof commandId !== 'string' || !commandId) return null
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return null
  if (d.wsl_distro !== undefined && d.wsl_distro !== null && d.wsl_distro !== '') return null
  const stamp = d._ingest
  const door = stamp !== null && typeof stamp === 'object' ? (stamp as Record<string, unknown>).door : undefined
  if (door === 'handoff' || door === LEGACY_HANDOFF.door) return null
  const terminalId = typeof d.terminalId === 'string' && d.terminalId ? d.terminalId : null
  return { startId: event.id, commandId, terminalId, pid }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Only "no such process" says it is gone. EPERM is a process of someone
    // else, and anything unexpected is not a reason to write into the record.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** True when a spooled file mentions the command. Unreadable counts as yes. */
function spoolNames(directory: string, commandId: string): boolean {
  let names: string[]
  try { names = fs.readdirSync(directory) } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT' }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    // Only a regular file is read (spool-file.ts); anything else is no
    // hook's spool and names nothing. The replay sets it aside.
    try { if (readRegularSpoolFile(path.join(directory, name)).includes(commandId)) return true } catch (e) { if (!(e instanceof NotRegularSpoolFile)) return true }
  }
  return false
}

function alreadyClosed(commandId: string): boolean {
  return !!getDB().prepare(`
    SELECT 1 FROM events
    WHERE agent_type = 'shell' AND subtype IN ('command_end', 'command_boundary')
      AND json_extract(data, '$.command_id') = ? LIMIT 1
  `).get(commandId)
}

/** Close one external command's interval. The only writer of this row. */
function closeExternalCommand(
  command: OpenCommand, identity: ExternalCommandWatchOptions['identity'], reason: 'shell-exited' | 'project-switched'
): RedLogEvent | null {
  if (alreadyClosed(command.commandId)) return null
  return ingestEvent('shell', {
    subtype: 'command_boundary', source: APP_INFERRED_SOURCE,
    ...(command.terminalId ? { terminalId: command.terminalId } : {}),
    command_id: command.commandId, reason, _causes: [command.startId]
  }, { engagementId: identity.engagementId, operatorId: identity.operatorId, bypassPause: true })
}

/** Watch the open project's external commands. Seeds from the record (the
 *  commands an earlier run left open) and follows new ones as they land, so a
 *  sweep reads only what is open and never the whole table. */
export function watchExternalCommands(options: ExternalCommandWatchOptions): ExternalCommandWatch {
  const isAlive = options.isAlive ?? processAlive
  const open = new Map<string, OpenCommand>()
  // Terminals whose pids are not processes of this machine. The API listens on
  // loopback, but a hook in a container, or behind a forwarded port, reaches
  // it from another pid namespace, and events carry no host. Such a hook's
  // start arrives as it is sent while its pid is "not running" here; a shell
  // of this machine is alive at that moment, since it is the one sending. Once
  // seen, none of that terminal's commands is judged: every one of them would
  // read as "shell gone" thirty seconds into running. (A start replayed from
  // the spool long after it was sent proves nothing either way and is judged
  // by its pid, which is the case this file is for.)
  const foreign = new Set<string>()
  const terminalOf = (command: OpenCommand): string => command.terminalId ?? `pid:${command.pid}`

  // One pass over the shell's command rows, then the few starts left open.
  // Asking per start whether an end exists would read every end once per
  // start: nothing indexes `command_id`, and this runs as a project opens.
  const ended = new Set<string>()
  const started: Array<{ id: string; commandId: string }> = []
  const scan = getDB().prepare(`
    SELECT id, subtype, json_extract(data, '$.command_id') AS command_id FROM events
    WHERE agent_type = 'shell' AND subtype IN ('command_start', 'command_end', 'command_boundary')
    ORDER BY rowid
  `)
  for (const row of scan.iterate() as IterableIterator<{ id: string; subtype: string; command_id: unknown }>) {
    if (typeof row.command_id !== 'string' || !row.command_id) continue
    if (row.subtype === 'command_start') started.push({ id: row.id, commandId: row.command_id })
    else ended.add(row.command_id)
  }
  const dataOf = getDB().prepare('SELECT data FROM events WHERE id = ?')
  for (const start of started) {
    if (ended.has(start.commandId)) continue
    const row = dataOf.get(start.id) as { data: string } | undefined
    if (!row) continue
    let data: Record<string, unknown>
    try { data = JSON.parse(row.data) } catch { continue }
    const command = openCommandOf({ id: start.id, data })
    if (command) open.set(command.commandId, command)
  }

  const onEvent = (event: RedLogEvent): void => {
    if (event.agentType !== 'shell') return
    const subtype = event.data.subtype
    if (subtype === 'command_start') {
      const command = openCommandOf(event)
      if (!command) return
      const terminal = terminalOf(command)
      const sentAt = event.data.source_timestamp
      // Against the clock now, not the row's own time: a hook's row is stored
      // at the time the hook says it was sent.
      const asSent = typeof sentAt === 'number' && Math.abs(Date.now() - sentAt) < ARRIVED_AS_SENT_MS
      if (asSent && !isAlive(command.pid)) {
        foreign.add(terminal)
        for (const [id, known] of open) if (terminalOf(known) === terminal) open.delete(id)
        return
      }
      if (!foreign.has(terminal)) open.set(command.commandId, command)
    } else if ((subtype === 'command_end' || subtype === 'command_boundary') && typeof event.data.command_id === 'string') {
      open.delete(event.data.command_id)
    }
  }
  eventBus.on('event', onEvent)

  return {
    sweep() {
      let written = 0
      for (const command of [...open.values()]) {
        if (isAlive(command.pid)) continue
        if (spoolNames(options.spoolDirectory, command.commandId)) continue
        try {
          if (closeExternalCommand(command, options.identity, 'shell-exited')) written++
          open.delete(command.commandId)
        } catch { /* kept: the next sweep tries again */ }
      }
      return written
    },
    closeForProjectSwitch() {
      let written = 0
      for (const command of [...open.values()]) {
        try {
          if (closeExternalCommand(command, options.identity, 'project-switched')) written++
          open.delete(command.commandId)
        } catch { /* the project is closing; the next open decides by the pid */ }
      }
      return written
    },
    stop() { eventBus.off('event', onEvent) }
  }
}
