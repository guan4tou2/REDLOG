# Contract: what the operator can type

The whole operator-facing surface. Seven commands, because the point of the
feature is that there is nothing to type for the ordinary case.

| Command | Does | Notes |
|---|---|---|
| `redlog status` | whether this terminal's commands are being recorded, with mode and bound project | answers FR-023 from inside the terminal; exit 0 only while they are (see below) |
| `redlog stop` | stops recording **in this terminal**, durably | survives the next prompt even in auto mode (FR-022) |
| `redlog start` | starts recording in this terminal | in manual mode this is how a terminal opts in |
| `redlog mode auto\|manual` | switches the machine's mode | no reinstall (FR-021) |
| `redlog class list\|add\|remove <cmd>` | moves a command between handling classes | `add` to the PTY class warns that local suspension is lost (FR-028) |
| `redlog note "<text>"` | an operator note, attributed to this terminal | optional; drop if it duplicates the existing marker path |
| `redlog attach <file>...` | copies each named file into the open project as evidence, with no confirmation (D36; typing the command is the pick, ruling 91) | works whatever this terminal's recording state; the row says `source: terminal` and carries this terminal's id; exit 0 only when every file was attached (see below) |

**Namespacing**: one `redlog` function with subcommands, not seven globals. The
installed block in `.zshrc` therefore defines one name, which is also what
makes uninstall verifiable (FR-016).

Loading the hook announces only that it loaded, not that output was saved.
It loads only in an interactive shell that reads its commands from the
terminal: `zsh -c`, `zsh -i -c`, `zsh -i <script>`, `bash -c`, `bash -i -c`, a
non-interactive bash reading `.bashrc` (BASH_ENV, an ssh remote command), and
PowerShell started with `-Command`, `-File`, `-EncodedCommand`,
`-CommandWithArgs` (without `-NoExit`) or `-NonInteractive` return at once and
print nothing. `bash -i <script>` still loads: bash names no such argument. `REDLOG_HOOK_NONINTERACTIVE=1` loads it anyway.

The prompt says a command was not recorded only in a terminal that is
recording: the hook loaded while RedLog was running with a project open
(`api-port`, `api-token` and a project identity all present), or RedLog took
at least one of its events since the hook loaded.
After that, a loss (`RedLog is not reachable; this terminal is not being
recorded`, `no project is open in RedLog; …`, and the files-missing lines) is
said once per reason, as before, and not in a terminal stopped with `redlog
stop`. A terminal opened while RedLog was not started, or had no project open,
says nothing until its first delivered command; `redlog status` still answers with the true state.
`redlog status` asks the running RedLog (`/api/health`, then `/api/recording`)
and prints one line; the mode and project stay in every state this terminal has
them. It is the only thing that asks: nothing on the per-command path does.

| Line begins | State | Exit |
|---|---|---|
| `recording enabled` | this terminal's switch is on, RedLog has a project open and is recording | 0 |
| `recording paused` | RedLog has a project open and is paused | non-zero |
| `RedLog running, no project open` | RedLog answers `/api/health` with no project | non-zero |
| `RedLog running, recording state could not be read` | RedLog answers but the token is refused, or the answer does not say `"recording":true` or `false` | non-zero |
| `RedLog not reachable` | nothing answers on the port the files name, or there are no port/token files | non-zero |
| `this terminal is not recorded — RedLog is set to record only in …` | the machine records one terminal app and this is not it (nothing is asked of RedLog) | non-zero |

A terminal stopped with `redlog stop` keeps saying `stopped (…)`, and
missing project/operator identity is explicitly `not recording` with a
new-terminal recovery path because project binding is pinned; both exit
non-zero. `recording enabled` is never printed without RedLog having said it
is recording, and it is still not a delivery acknowledgement. The status is the
same under the caller's `set -e` / `ERR_RETURN`. Start reports the resulting state, including a refusal after a project
switch, and must not emit `capture_resumed` when the terminal stayed stopped.

`redlog attach` makes each argument absolute without resolving symlinks, refuses
what is not a readable, non-empty regular file before asking RedLog, and sends
`POST /api/artifact` (`path`, `terminal_id`). Under WSL and Git Bash the path is
sent in Windows spelling, since RedLog reads the file where it runs. It prints
`[redlog] attached <name> · sha256 <12 hex> · <n> bytes`, with ` (already in the
project)` for bytes the project already holds, and one `[redlog] attach: …` line
on stderr per file it could not attach. With no project open, or RedLog not
reachable, it stops at that file: the rest would fail the same way. No argument
prints `usage: redlog attach <file>...` and exits 2.

The PowerShell adapter defines `redlog` with `status` and `attach`. `status`
prints the same line heads. It has no per-terminal switch and no mode, so its
line carries the project an event sent now would go to and the terminal id. The
answer is in `$LASTEXITCODE`: for `status`, 0 only while the terminal is
recorded; for `attach`, 0 only when every file was attached. `attach` works in a
terminal RedLog is set not to record, as it does in bash and zsh, and expands a
wildcard itself, since PowerShell hands a function `scan.*` as typed. Any other
subcommand exits 2 and prints `usage: redlog status|attach <file>...`.

**Install / uninstall** are not shell commands. They are RedLog actions:

- from the capture card's `terminal` row, which already says "your own terminal
  is not in the record" (FR-014);
- from Settings ▸ Hooks, where the existing shell hook install lives;
- uninstall from either, leaving the `.zshrc` as it was.

## Rules that bind every one of them

1. **A command here never changes what the operator's next command does.**
   `redlog stop` stops recording; it does not alter the shell's environment,
   aliases, or descriptors beyond restoring them.
2. **Status is read from the state file, not from a shell variable**, so the
   answer is the same one RedLog gives in the card.
3. **An unknown subcommand prints the list and exits non-zero**, so a typo is
   not silently a no-op.
4. **The installed block defines exactly one function name**, and uninstall
   removes exactly the block it wrote.
