#!/usr/bin/env bash
# RedLog Bash adapter — lifecycle only. Transport and redlog-run live in
# shell-common.sh so every POSIX adapter emits the same event contract.

if [[ -z "${BASH_VERSION:-}" ]]; then
  printf 'redlog: shell-bash-hook.sh must be sourced by bash\n' >&2
  return 1 2>/dev/null || exit 1
fi

# Sourced twice in one shell (a relative and an absolute path to the same file,
# or a login file and the .bashrc it loads) the prompt hooks registered twice.
# Plain, un-exported: a child shell is a new interpreter and must load.
[[ "${_REDLOG_HOOK_LOADED_IN:-}" == "$$" ]] && return 0

# A shell that runs a script is not a terminal: `bash -c`, an ssh remote
# command, a script through BASH_ENV, or a non-interactive bash reading a
# .bashrc with no early return of its own (macOS ships none). `bash -i -c` is
# interactive and still runs its argument, not the terminal, so it is left out
# too (BASH_EXECUTION_STRING is set for `-c`, from bash 3.0). Nothing here
# loads there, and nothing is said. `REDLOG_HOOK_NONINTERACTIVE=1` loads it
# anyway (tests that drive the hook from `bash -c`, a script that wants
# `redlog-run`). The built-in pane is interactive: RedLog starts the shell on a
# PTY and types the `source` line into it.
if [[ "${REDLOG_HOOK_NONINTERACTIVE:-}" != 1 ]]; then
  case $- in
    *i*) [[ -z "${BASH_EXECUTION_STRING+set}" ]] || return 0 ;;
    *) return 0 ;;
  esac
fi

# The directory part by expansion, as `dirname` would give it: one process
# fewer on every new terminal.
_redlog_adapter_dir=${BASH_SOURCE[0]}
case "$_redlog_adapter_dir" in
  */*) _redlog_adapter_dir=${_redlog_adapter_dir%/*}; : "${_redlog_adapter_dir:=/}" ;;
  # Git Bash and MSYS hand over `D:\repo\hooks\shell-bash-hook.sh`.
  *\\*) _redlog_adapter_dir=${_redlog_adapter_dir%\\*} ;;
  *) _redlog_adapter_dir=. ;;
esac
_redlog_adapter_dir="$(cd "$_redlog_adapter_dir" && pwd)"

# Local identity describes this interpreter; the exported value lets a
# standalone sender identify its caller without guessing from $SHELL (#325).
_REDLOG_ADAPTER_SHELL=bash
export REDLOG_SHELL=bash
# shellcheck source=shell-common.sh
source "$_redlog_adapter_dir/shell-common.sh"
unset _redlog_adapter_dir
# Refused: say so at the first prompt, once, and never during init. Put ahead
# of the operator's prompt command and handing its status on, so a prompt that
# shows `$?` still shows theirs. A newline, not `;`, joins the two: their value
# may start with one.
_redlog_refused_at_prompt() {
  local rc=$?
  if [[ -n "${_REDLOG_REFUSED_PENDING:-}" ]]; then
    _REDLOG_REFUSED_PENDING=""
    _redlog_announce_terminal_refused
  fi
  return $rc
}
if ! _redlog_terminal_allowed; then
  _REDLOG_REFUSED_PENDING=1
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )) \
     && [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
    [[ " ${PROMPT_COMMAND[*]} " == *" _redlog_refused_at_prompt "* ]] \
      || PROMPT_COMMAND=(_redlog_refused_at_prompt "${PROMPT_COMMAND[@]}")
  elif [[ -z "${PROMPT_COMMAND:-}" ]]; then
    PROMPT_COMMAND=_redlog_refused_at_prompt
  elif [[ "$PROMPT_COMMAND" != *_redlog_refused_at_prompt* ]]; then
    PROMPT_COMMAND=_redlog_refused_at_prompt$'\n'$PROMPT_COMMAND
  fi
  return 0
fi
# Left defined when the terminal is allowed: a refused load earlier in this
# shell may already have put it in PROMPT_COMMAND.
_REDLOG_REFUSED_PENDING=""
_REDLOG_HOOK_LOADED_IN=$$

# Explicit PTY capture owns this child shell; avoid unpinned duplicate events.
[[ "${REDLOG_EXTERNAL_SESSION:-}" == "1" ]] && return 0

# Same provenance rule as the zsh adapter: the embedded pane owns the identity
# even when this adapter relays the output.
_REDLOG_EVENT_SOURCE=auto-relay
[[ "${REDLOG_TERMINAL:-}" == "1" ]] && _REDLOG_EVENT_SOURCE=builtin-terminal

# --- Automatic output capture ---
#
# What the zsh adapter does in `preexec`, done here in the DEBUG trap, which is
# bash's closest thing: it runs before the command, in the shell itself, so a
# redirection made with `exec` there is the shell's own. The command's stdout
# and stderr are pointed at two ptys that `redlog-relay.py` reads and passes
# through to the real terminal; `_redlog_prompt_command` points them back,
# which is what gives the relay its EOF, and then asks the relay for the body.
# stdin is never touched, so job control and `nc` keep the real terminal.
#
# Differences from zsh that matter:
#   - bash 3.2 (what macOS ships) has no `exec {fd}>&1`, so the saved
#     descriptors are fixed numbers, 8 and 9. If either is already open the
#     command runs unrecorded rather than have the operator's own fd closed.
#   - the relay is started from a command substitution, so it is never a job
#     of this shell: no `[1] 1234` notice, nothing in `jobs`, and the
#     operator's `$!` is left alone (#851).
#   - a failure anywhere leaves the descriptors as they were. Unrecorded is
#     bad; a wedged prompt is worse (FR-009).
_REDLOG_BASH32=""
if (( BASH_VERSINFO[0] == 3 && BASH_VERSINFO[1] == 2 )); then
  _REDLOG_BASH32=1
fi
_REDLOG_RELAY_DIR=""
# Not exported: a child shell reports for itself.
_REDLOG_TOOLS_REPORTED=""
_REDLOG_CMD_ID=""
_REDLOG_CMD_CLASS=""
_REDLOG_CMD_CAPTURE=""

# --- This terminal's own state (spec 052 US2), same contract as zsh ---
#
# One id per shell, naming a file this terminal and RedLog both read. `redlog
# stop` writes it and the next command's trap reads it: a stop held in a shell
# variable survives neither a subshell nor a prompt, and an operator who types
# `redlog stop` before a client's credential and sees it recorded anyway
# uninstalls the tool (FR-022). The transitions live in redlog-relay.py.
_redlog_accept_exec_boundary
_redlog_mint_command_id
_REDLOG_SESSION_ID=${REDLOG_TERMINAL_ID:-$_redlog_id}
export _REDLOG_SESSION_ID
# Which tmux pane, if any: one `tmux` at load, none per command (#176).
_redlog_tmux_pin
_REDLOG_SKIP=""

_redlog_state_file() {
  _redlog_state_path
  printf '%s' "$_redlog_path"
}

# The same, in `_redlog_path`: the check at every command reads it.
_redlog_state_path() {
  _redlog_path="${_REDLOG_DIR:-$HOME/.redlog}/terminals/$_REDLOG_SESSION_ID.json"
}

_redlog_state() {
  local home=$HOME
  [[ -n "${_REDLOG_DIR:-}" ]] && home=${_REDLOG_DIR%/*}
  _redlog_transport_exec python3 "$_REDLOG_RELAY" state --home "$home" \
    --session "$_REDLOG_SESSION_ID" "$@" 2>/dev/null
}

# No file yet means a terminal that has not been told otherwise: recording.
# Read by `read`, not `grep` (`_redlog_state_records`): no process.
_redlog_is_recording() {
  _redlog_terminal_allowed || return 1
  _redlog_state_path
  [[ -f "$_redlog_path" ]] || return 0
  _redlog_state_records "$_redlog_path"
}

# A command line's class: what `redlog-relay.py classify` says, remembered.
# The answer depends on the line and on three files — the shipped policy
# beside the relay, the operator's overlay and the plugins' profiles — so it
# is kept per line until any of those files reads differently, which is what
# the zsh adapter does with `zstat`. bash has no builtin that stats a file, so
# the signature is the files' contents, read by `read`: a few KB, no process.
# Asking python3 for every command was ~50 ms each time.
#
# bash 3.2 has no associative arrays: two arrays, searched in order, emptied
# when they reach 128 lines. Only an answer is kept — an empty one is python3
# failing, and remembering it would make one bad moment permanent.
#
# Reading the files is not free either (#25). bash 3.2 reads `read -d ''` one
# byte per system call, so the shipped policy alone (~6 KB) was ~6000 calls
# and 2–7 ms at every command. The contents are read again only when one of
# the files may have changed since the last read: a file newer than this
# shell's stamp (`_redlog_class_unchanged`), a file that appeared or went, a
# different home or SHELL, or 30 seconds gone by. The last is for a file
# replaced by one with an older modification time (`cp -p`, `mv` of an old
# copy), which no builtin can tell apart; the files RedLog and its installer
# write all get a new one. Without a stamp (no RedLog directory, Git Bash),
# the files are read at every command, as before.
_REDLOG_CLASS_SIG=""
_REDLOG_CLASS_LINES=()
_REDLOG_CLASS_VALUES=()
_REDLOG_CLASS_STAMP=${_REDLOG_CLASS_STAMP:-}
_REDLOG_CLASS_KEY="" _REDLOG_CLASS_AT=0

# Whether the signature already held is still the files' contents: 0 when no
# file can have changed since the stamp was touched, just before they were
# last read. `-nt` compares whole seconds on bash 3.2, so a file written in
# the same second as the stamp counts as changed.
_redlog_class_unchanged() {
  local key=$1 stamp=$_REDLOG_CLASS_STAMP f
  shift
  [[ -n "$stamp" && -n "$_REDLOG_CLASS_SIG" && "$key" == "$_REDLOG_CLASS_KEY" ]] || return 1
  (( SECONDS - _REDLOG_CLASS_AT < 30 && SECONDS >= _REDLOG_CLASS_AT )) || return 1
  [[ -f "$stamp" && ! -L "$stamp" ]] || return 1
  for f in "$@"; do
    [[ ! -e "$f" ]] || [[ "$stamp" -nt "$f" ]] || return 1
  done
  return 0
}

_redlog_class_of() {
  local line=$1 home=$2 sig="" f i key=""
  local -a files
  files=("${_REDLOG_RELAY%/*}/command-class.json" "$home/.redlog/command-class.json" "$home/.redlog/terminal-profiles.json")
  # Which files exist is part of the key: one that appears is not newer than
  # anything it can be compared with.
  for f in "${files[@]}"; do
    if [[ -e "$f" ]]; then key+="1"; else key+="0"; fi
  done
  key+="|$home|${SHELL:-}"
  # Unchanged: the signature is not copied or compared either. It is 6 KB, and
  # that was 0.5 ms of every command on bash 3.2.
  if ! _redlog_class_unchanged "$key" "${files[@]}"; then
    # Touched before the read: a write after this moment is newer than it.
    # Only by the shell itself: a subshell that touched it would make the
    # shell trust a read it never made.
    if (( BASH_SUBSHELL == 0 )) && [[ -n "$_REDLOG_CLASS_STAMP" && -f "$_REDLOG_CLASS_STAMP" && ! -L "$_REDLOG_CLASS_STAMP" ]] \
       && { : >|"$_REDLOG_CLASS_STAMP"; } 2>/dev/null; then
      _REDLOG_CLASS_KEY=$key _REDLOG_CLASS_AT=$SECONDS
    else
      _REDLOG_CLASS_KEY=""
    fi
    for f in "${files[@]}"; do
      if [[ ! -e "$f" ]]; then sig+="absent|"
      elif _redlog_read_text "$f"; then sig+="${#_redlog_text}:$_redlog_text|"
      else sig+="unreadable|"
      fi
    done
    _redlog_text=""
    sig+="$home|${SHELL:-}"
    if [[ "$sig" != "$_REDLOG_CLASS_SIG" ]]; then
      _REDLOG_CLASS_SIG=$sig
      _REDLOG_CLASS_LINES=()
      _REDLOG_CLASS_VALUES=()
    fi
  fi
  for (( i = 0; i < ${#_REDLOG_CLASS_LINES[@]}; i++ )); do
    if [[ "${_REDLOG_CLASS_LINES[i]}" == "$line" ]]; then
      _redlog_class=${_REDLOG_CLASS_VALUES[i]}
      return 0
    fi
  done
  local -a words
  read -r -a words <<<"$line"
  # Externals are run inside `$( )` throughout the DEBUG trap. Measured on
  # bash 3.2: a bare external command run from a DEBUG trap takes the next job
  # number and leaves a "Done" line in the operator's `jobs`; the same command
  # in a command substitution does neither.
  _redlog_class=$(python3 "$_REDLOG_RELAY" classify --home "$home" \
    --command-line "$line" --shell "${SHELL:-}" -- "${words[@]}" 2>/dev/null)
  [[ -n "$_redlog_class" ]] || return 0
  if (( ${#_REDLOG_CLASS_LINES[@]} >= 128 )); then
    _REDLOG_CLASS_LINES=()
    _REDLOG_CLASS_VALUES=()
  fi
  _REDLOG_CLASS_LINES[${#_REDLOG_CLASS_LINES[@]}]=$line
  _REDLOG_CLASS_VALUES[${#_REDLOG_CLASS_VALUES[@]}]=$_redlog_class
}

redlog() {
  local sub="${1:-status}"
  shift 2>/dev/null
  local home=$HOME
  [[ -n "${_REDLOG_DIR:-}" ]] && home=${_REDLOG_DIR%/*}
  case "$sub" in
    status)
      # In an `if`: the caller's errexit must not end the line before it is
      # printed, and the status is still the answer.
      local status_rc
      if _redlog_status; then status_rc=0; else status_rc=$?; fi
      echo
      return $status_rc
      ;;
    attach)
      # In an `if`, as `status` is: the caller's errexit must not end the
      # command before it has said what became of each file.
      local attach_rc
      if _redlog_attach "$@"; then attach_rc=0; else attach_rc=$?; fi
      return $attach_rc
      ;;
    stop)
      _redlog_state --action stop --reason operator >/dev/null
      # FR-012: "no events for twenty minutes" must read as a decision, not as
      # silence. This pair brackets the gap; it is not the global pause's pair.
      _redlog_json_escape "$_REDLOG_SESSION_ID"
      _redlog_send_event "capture_stopped" "redlog stop" \
        "{\"session_id\":\"$_redlog_json\",\"reason\":\"operator\",\"source\":\"$_REDLOG_EVENT_SOURCE\"}"
      echo "[redlog] recording stopped in this terminal — redlog start to resume"
      ;;
    start)
      _redlog_state --action start >/dev/null
      if _redlog_is_recording; then
        _redlog_json_escape "$_REDLOG_SESSION_ID"
        _redlog_send_event "capture_resumed" "redlog start" \
          "{\"session_id\":\"$_redlog_json\",\"source\":\"$_REDLOG_EVENT_SOURCE\"}"
      fi
      _redlog_state --action show --format human
      echo
      ;;
    mode)
      case "${1:-}" in
        auto|manual)
          _redlog_state --action mode --mode "$1" >/dev/null
          echo "[redlog] mode $1"
          ;;
        *)
          echo 'usage: redlog mode auto|manual' >&2
          return 2
          ;;
      esac
      ;;
    class)
      case "${1:-list}" in
        list)
          python3 "$_REDLOG_RELAY" policy --home "$home" --action list
          echo
          ;;
        add)
          if [[ -z "${2:-}" || -z "${3:-}" ]]; then
            echo 'usage: redlog class add relayed|pty|native <command>' >&2
            return 2
          fi
          python3 "$_REDLOG_RELAY" policy --home "$home" \
            --action add --field "$2" --command "$3" >/dev/null
          # 3 is a name the wrapper cannot be built from, 4 an overlay that was
          # not rewritten because it could not be read (the relay said why);
          # anything else is the class.
          case $? in
            0) ;;
            3) echo "[redlog] not a command name: $3 (letters, digits, . _ + - only)" >&2; return 2 ;;
            4) return 2 ;;
            *) echo "[redlog] no such class: $2" >&2; return 2 ;;
          esac
          echo "[redlog] $3 is now $2"
          # zsh wraps the pty class in a recorder; bash does not (yet), and
          # saying otherwise would promise output that is not captured.
          # An `if`, not `&&`: as the last command, a false test would be
          # the function's status and a successful add would return 1.
          if [[ "$2" == "pty" ]]; then
            echo "[redlog] note: bash does not wrap pty-class commands — $3 will be recorded as interactive, without its output"
          fi
          ;;
        remove)
          if [[ -z "${2:-}" ]]; then
            echo 'usage: redlog class remove <command>' >&2
            return 2
          fi
          python3 "$_REDLOG_RELAY" policy --home "$home" \
            --action remove --command "$2" >/dev/null
          # The relay has said why when it did not rewrite the overlay.
          case $? in
            0) ;;
            3) echo "[redlog] not a command name: $2 (letters, digits, . _ + - only)" >&2; return 2 ;;
            *) return 2 ;;
          esac
          echo "[redlog] $2 is back to the default"
          ;;
        *)
          echo 'usage: redlog class list|add relayed|pty|native <command>|remove <command>' >&2
          return 2
          ;;
      esac
      ;;
    *)
      echo 'usage: redlog status|start|stop|mode auto|manual|class list|add|remove <command>|attach <file>...' >&2
      return 2
      ;;
  esac
}

# While a command is relayed its stdout and stderr are a pty nobody types into,
# so a pager started on them (`git log`, `man`) would draw one page and never
# read a key. Each of the four variables points at a script the relay wrote
# into the work directory ($1): it runs the operator's own pager on the real
# terminal, so the operator pages as usual and the pager's content is not
# recorded (the end row says the output was interactive). It is one word with no
# whitespace, because `cmd | ${PAGER:-less}` typed at the prompt must still
# work. Where the relay wrote no script (a path with whitespace, a noexec
# TMPDIR) the variable is `cat`, which is what a pipe used to give: a
# complete listing, recorded.
_redlog_pagers_off() {
  local name pager
  for name in PAGER GIT_PAGER MANPAGER SYSTEMD_PAGER; do
    if [[ -n "${!name+set}" ]]; then
      printf -v "_REDLOG_PAGER_WAS_$name" '%s' set
      printf -v "_REDLOG_PAGER_VAL_$name" '%s' "${!name}"
    else
      printf -v "_REDLOG_PAGER_WAS_$name" '%s' ''
    fi
    pager=cat
    if [[ -n "${1:-}" && "$1" != *[[:space:]]* && -x "$1/pager-$name" ]]; then
      pager="$1/pager-$name"
    fi
    export "$name=$pager"
  done
}

_redlog_pagers_restore() {
  local name was val
  for name in PAGER GIT_PAGER MANPAGER SYSTEMD_PAGER; do
    was="_REDLOG_PAGER_WAS_$name"; val="_REDLOG_PAGER_VAL_$name"
    if [[ -n "${!was:-}" ]]; then export "$name=${!val}"; else unset "$name"; fi
  done
}

_redlog_divert() {
  local dir=$1 pts_out="" pts_err="" ready
  [[ -e /dev/fd/7 || -e /dev/fd/8 || -e /dev/fd/9 ]] && return 1
  # Woken by the relay rather than polling: a `sleep 0.01` loop here is a
  # foreground process, and a Ctrl-C typed in its first fifty milliseconds
  # killed the sleep instead of the command and left `$?` at 1, not 130.
  [[ "$(mkfifo "$dir/ready" 2>&1 && echo ok)" == ok ]] || return 1
  exec 7<>"$dir/ready" || return 1
  exec 8>&1 9>&2 || { exec 7>&-; return 1; }
  # Not a job of this shell at all. It used to be backgrounded here and
  # disowned, which kept it off `jobs` but not out of `$!`: bash sets `$!` for
  # every job it backgrounds and cannot be told to put it back, so on the line
  # after `sleep 20 &` the operator's `$!` was this relay, and `kill $!` /
  # `wait $!` acted on the recorder (#851). A command substitution's subshell
  # does the backgrounding instead: this shell's `$!` and its job list are not
  # touched, there is no start notice and no "Done" line to hide. The relay's
  # stdout is descriptor 8, so the substitution does not wait for it; it puts
  # itself in a process group of its own (redlog-relay.py, `pty_pipe`), which
  # is where job control used to put it. `--owner`: the relay watches this
  # shell to know when the command is over, and its parent is a subshell that
  # is gone at once, so it is told which process the shell is (`$$` is this
  # shell's pid in a subshell too).
  local home=$HOME
  [[ -n "${_REDLOG_DIR:-}" ]] && home=${_REDLOG_DIR%/*}
  # The command id, source and home let the relay send what a background job
  # prints after the prompt is back, attributed to this command.
  _REDLOG_RELAY_PID=$(
    python3 "$_REDLOG_RELAY" pty --dir "$dir" --err-fd 3 --notify "$dir/ready" \
      --max-bytes "$_REDLOG_MAX_BYTES" --command-id "$_REDLOG_CMD_ID" \
      --source "$_REDLOG_EVENT_SOURCE" --captured-by auto-relay --home "$home" \
      --owner $$ \
      >&8 3>&9 8>&- 9>&- </dev/null 2>/dev/null &
    echo $!
  )
  echo "$_REDLOG_RELAY_PID" >"$dir/pid"
  [[ -s "$dir/pts" ]] || read -r -t 5 -u 7 ready
  exec 7>&-
  [[ -s "$dir/pts" ]] && { IFS= read -r pts_out; IFS= read -r pts_err; } <"$dir/pts"
  if [[ -n "$pts_out" && -n "$pts_err" ]] && exec 1>|"$pts_out" 2>|"$pts_err"; then
    : >"$dir/opened"
    _redlog_relay_wake "$dir"
    _redlog_pagers_off "$dir"
    return 0
  fi
  exec 1>&8 2>&9
  exec 8>&- 9>&-
  [[ -s "$dir/pid" ]] && kill "$(<"$dir/pid")" 2>/dev/null
  return 1
}

# The same from the warm relay (`_redlog_warm_take`): nothing is started, and
# on failure nothing has changed and the caller starts one on the spot.
_redlog_divert_warm() {
  local dir
  [[ -e /dev/fd/8 || -e /dev/fd/9 ]] && return 1
  _redlog_warm_take "$_REDLOG_CMD_ID" || return 1
  dir=$_redlog_relay_dir
  exec 8>&1 9>&2 || return 1
  if exec 1>|"$_redlog_pts" 2>|"$_redlog_pts"; then
    : >"$dir/opened"
    _redlog_relay_wake "$dir"
    _redlog_pagers_off "$dir"
    _REDLOG_RELAY_DIR=$dir
    return 0
  fi
  exec 1>&8 2>&9
  exec 8>&- 9>&-
  kill "$_REDLOG_RELAY_PID" 2>/dev/null
  return 1
}

# The line the operator typed, not the first simple command of it.
#
# The DEBUG trap fires once per SIMPLE command, so `nmap -sV host && loot.sh`
# arrives as two separate `$BASH_COMMAND` values and the guard below keeps
# only the first. The record then said the operator ran `nmap -sV host` -- the
# `&& loot.sh` half, which may be the step that actually had an effect, was
# absent from the evidence, and the `command_end` row carried the FIRST
# command's text with the WHOLE line's exit code. zsh never had this: its
# `preexec` is handed the full line.
#
# Bash appends the line to history before running it, so `history 1` is that
# line. Two ways it can lie, both handled by falling back to $BASH_COMMAND:
# history may be off, and a line starting with a space is omitted under
# `HISTCONTROL=ignorespace` (which is how RedLog sources this adapter), in
# which case `history 1` returns the PREVIOUS line. The sanity check is that
# the line must contain the simple command we were actually handed.
# The last `$1` entries of history, as `history` prints them. Every read the
# hook makes of a line's text goes through here.
#
# Into `_redlog_hist`, not printed (#25). `$(history 1)` is a fork, and this
# runs at every line and every prompt: on bash 3.2 the two of them were most of
# what a stopped terminal still paid per command. The builtin writes this
# shell's own file, `.hist.<pid>.<random>` in the RedLog directory, made
# owner-only as the hook loads; `read` takes it back with what `$( )` strips
# stripped; and the line is written over with blanks at once, so it does not
# stay on disk. Without the file (no RedLog directory, a restricted shell, a
# subshell that would share it), the fork, as before.
#
# Opened `1<>` and written over, never truncated: ext4 writes a file out when
# one that was cut to nothing is closed, and that was 0.3-0.5 ms each time,
# four times a command. What was read ends at a NUL, which no line holds, so
# what an earlier and longer one left behind it (blanks) is not read.
_REDLOG_HIST_FILE=${_REDLOG_HIST_FILE:-}
_redlog_hist="" _redlog_line=""
_redlog_history_tail() {
  local f=$_REDLOG_HIST_FILE rc _redlog_text
  if [[ -n "$f" ]] && (( BASH_SUBSHELL == 0 )) && [[ -f "$f" && ! -L "$f" ]]; then
    { HISTTIMEFORMAT='' builtin history "$1" && printf '\0'; } 2>/dev/null 1<>"$f" && rc=0 || rc=$?
    _redlog_read_to_nul "$f"
    _redlog_hist=$_redlog_text
    _redlog_blank_file "$f"
    return $rc
  fi
  _redlog_hist=$(HISTTIMEFORMAT='' builtin history "$1" 2>/dev/null)
}

# Writes blanks over what `_redlog_text` was read from, `$1`. A long one (a
# pasted script) is cut off instead: the file does not keep its size.
_redlog_blank_file() {
  # Characters, and no locale has one of more than six bytes: counting bytes
  # takes `LC_ALL=C`, and setting that twice costs more than the write.
  if (( ${#_redlog_text} < 1024 )); then
    { printf '%*s\0' "$(( ${#_redlog_text} * 6 ))" '' 1<>"$1"; } 2>/dev/null && return 0
  fi
  { : >|"$1"; } 2>/dev/null
}

# What a shell killed before its exit trap ran left: an empty file, but one
# per shell. Removed from the background sweep as the next bash loads.
_redlog_sweep_history_files() {
  local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}" f pid
  for f in "$dir"/.hist.*; do
    [[ -f "$f" && ! -L "$f" ]] || continue
    [[ "$f" != "${_REDLOG_HIST_FILE:-}" ]] || continue
    pid=${f##*/.hist.}
    pid=${pid%%.*}
    [[ "$pid" == [0-9]* && "$pid" != *[!0-9]* && "$pid" != "$$" ]] || continue
    kill -0 "$pid" 2>/dev/null && continue
    rm -f "$f" 2>/dev/null
  done
}

# This shell's history file, as the hook loads. Owner-only from the start: it
# holds a command line, however briefly. The random part is the outbox's: two
# shells that share a home across hosts or pid namespaces can have the same
# pid, and must never read each other's line.
_redlog_history_file_init() {
  local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}" f
  case "${OSTYPE:-}" in cygwin*|msys*|win32*) return 0 ;; esac
  [[ -d "$dir" && ! -L "$dir" ]] || return 0
  # Sourced again: the file this shell made is still its own.
  f=${_REDLOG_HIST_FILE:-}
  if [[ "$f" == "$dir/.hist.$$."* && -f "$f" && ! -L "$f" ]]; then return 0; fi
  _REDLOG_HIST_FILE=""
  local try
  for try in 1 2 3; do
    f="$dir/.hist.$$.${RANDOM}${RANDOM}"
    # Made new or not at all (noclobber): never a file someone else has.
    if ( set -C; umask 077; : >"$f" ) 2>/dev/null; then _REDLOG_HIST_FILE=$f; return 0; fi
  done
  return 0
}

# One printed history entry, `$1`, into `_redlog_entry_num` and
# `_redlog_entry_text`. No fork.
_redlog_history_entry() {
  local line=$1
  # Drop the leading whitespace and the history number.
  line="${line#"${line%%[![:space:]]*}"}"
  [[ "$line" == [0-9]* ]] || return 1
  _redlog_entry_num=${line%%[!0-9]*}
  line="${line#*[0-9] }"
  # `history` pads the number, so trim again: a leading space in a recorded
  # command is noise in the evidence, and would also make the line look like
  # one deliberately hidden from history.
  _redlog_entry_text="${line#"${line%%[![:space:]]*}"}"
}

_redlog_current_line() {
  local line num _redlog_entry_num _redlog_entry_text
  _redlog_history_tail 1 || return 1
  line=$_redlog_hist
  _redlog_history_entry "$line" || return 1
  # The number goes out first, also when the line below turns out not to be
  # the one running: `_redlog_next_line_began` tells a new line from the
  # one in flight by it, and reading it here costs no second `history`.
  num=$_redlog_entry_num
  line=$_redlog_entry_text
  # `$BASH_COMMAND` is one simple command of this line; if history is showing
  # us something else, it is not the line we are running.
  if [[ -z "$line" || "$line" != *"${BASH_COMMAND%% *}"* ]]; then
    _redlog_line=$num
    return 1
  fi
  _redlog_line="$num $line"
}

# PROMPT_COMMAND replaced outside a prompt: typed (`PROMPT_COMMAND='history
# -a'`), or assigned by a script the operator sourced (#878). `_redlog_arm`
# cannot see it, because nothing of REDLOG's runs at a prompt any more. The
# DEBUG trap still does. The line that was running never got its
# `command_end`, so every later line was dropped as "one is already in
# flight", in a shell that said it was recording.
#
# The trace puts the hook back the moment it sees the value without it, at
# whatever simple command that is, and notes that a prompt may have gone by
# unseen (`_REDLOG_PROMPT_LOST`). From then on every prompt is REDLOG's again,
# and that is what makes the rest decidable:
#
#   - The value was replaced part-way through a line (`PROMPT_COMMAND=x; make`).
#     The trap saw it before the line was over, no prompt was missed, and the
#     prompt after the line ends it as usual, with its status. Nothing else
#     happens.
#   - It was the last thing the line did, or a script the line sourced did it:
#     the trap does not follow into a sourced file (no `functrace`), so that
#     looks the same from here. The first prompt after it ran the operator's
#     new value alone; the trap noticed at its first command, or at the next
#     line when the value runs nothing. That line is over and nobody saw its
#     status. It is closed with a boundary --
#     no exit status and no duration, as the owner ruled
#     (docs/records/2026-12-10, ruling 55) -- at whichever comes first: the
#     next line typed (`_redlog_next_line_began`) or the next prompt
#     (`_redlog_prompt_command`).
#
# Nothing here asks what a command "looks like". A first version compared
# `$BASH_COMMAND` with the prompt command's text and was wrong: bash prints a
# command back from its parse tree, so `2>/dev/null` reads `2> /dev/null`, and
# a piece of the operator's own prompt command was recorded as a line they
# typed (review of #878, 2026-12-10).

# The line in flight is over and its result was not seen.
_redlog_close_unseen() {
  if [[ -n "$_REDLOG_RELAY_DIR" ]]; then
    # What the prompt would have done first. No `finish`: there is no status
    # to give it, and the relay reads a missing directory as the end.
    exec 1>&8 2>&9
    exec 8>&- 9>&-
    _redlog_pagers_restore
    : "$(rm -rf "$_REDLOG_RELAY_DIR" 2>/dev/null)"
    _REDLOG_RELAY_DIR=""
  fi
  _redlog_command_boundary "$_REDLOG_CMD_ID" prompt-command-replaced
  _REDLOG_LAST_CMD=""
  _REDLOG_CMD_START=""
  _REDLOG_CMD_ID=""
  _REDLOG_CMD_CLASS=""
  _REDLOG_CMD_CAPTURE=""
  _REDLOG_PROMPT_LOST=""
  # Once per shell: a script that replaces it at every line would say this at
  # every line.
  if [[ -z "${_REDLOG_TOLD_PROMPT_REPLACED:-}" ]]; then
    _REDLOG_TOLD_PROMPT_REPLACED=1
    printf '%s\n' "[redlog] PROMPT_COMMAND was replaced, so the last command's result was not seen; recording continues" >&2
  fi
}

# Whether the simple command at line `$1` is the first of a line typed after
# the one in flight. Asked only while a prompt may have gone by unseen.
#
# History is the witness, and only one answer counts. Its last two entries
# are: the line in flight, under the number it had when it began and with the
# text it had; then one holding this command. Anything else -- the line in
# flight is still the last entry (a later line of a loop typed over several
# lines, a line history did not keep), or the numbers moved (the operator's
# prompt command ran `history -c; history -r`, or the line itself read a
# history file) -- is "not known", and the line stays in flight until the next
# prompt closes it. The typed line is then not recorded. That is the price of
# never ending a line that is still running and never starting one nobody
# typed.
#
# The number alone was not enough: a reloaded history file can put another
# terminal's line exactly one past the old number, and the loop that reloaded
# it was ended from inside, with that line recorded as typed here (second
# review of #878, 2026-12-10). The text of the entry before it is what a
# reload does not keep in place.
#
# One read of history per line number, not per simple command: a loop that is
# not recognised asks once (measured before this: 500 iterations, five
# seconds). The line-number test in front saves that read at the prompt that
# went by unseen, which runs at the number the line began at.
_redlog_next_line_began() {
  local at=$1 two before last _redlog_entry_num _redlog_entry_text
  [[ "$at" != "${_REDLOG_LOST_CHECKED:-}" ]] || return 1
  _REDLOG_LOST_CHECKED=$at
  [[ -n "${_REDLOG_TRACED_AT:-}" ]] && (( at > _REDLOG_TRACED_AT )) || return 1
  [[ "${_REDLOG_LINE_HISTNUM:-}" == [0-9]* ]] || return 1
  _redlog_history_tail 2 || return 1
  two=$_redlog_hist
  # Two entries of one line each, or it is not read at all.
  before=${two%%$'\n'*}
  last=${two#*$'\n'}
  [[ "$two" == *$'\n'* && "$last" != *$'\n'* ]] || return 1
  _redlog_history_entry "$before" || return 1
  [[ "$_redlog_entry_num" == "$_REDLOG_LINE_HISTNUM" && "$_redlog_entry_text" == "$_REDLOG_LAST_CMD" ]] || return 1
  _redlog_history_entry "$last" || return 1
  [[ "$_redlog_entry_num" == "$(( _REDLOG_LINE_HISTNUM + 1 ))" && "$_redlog_entry_text" == *"${BASH_COMMAND%% *}"* ]] || return 1
  _redlog_close_unseen
  # As a prompt would have left it: the line being started is the next number.
  _REDLOG_HISTNUM=$_REDLOG_LINE_HISTNUM
  return 0
}

_redlog_trace_command() {
  [[ -z "${_REDLOG_TRAP_ARMED:-}" ]] && return
  # An empty Enter or a bare function definition runs no simple command, so
  # the first thing traced after it is our own prompt hook.
  # The rest of the hook's own prompt command, for when something runs it while
  # armed (a hook loaded twice gives a prompt command two tails).
  # `_REDLOG_TRAP_ARMED=1` is `_redlog_arm`'s body: when stdin ends at an idle
  # prompt, bash runs the EXIT trap and fires DEBUG before it with
  # `$BASH_COMMAND` still naming the last simple command it ran, which is that.
  local at=${BASH_LINENO[${#BASH_LINENO[@]}-1]}
  case "$BASH_COMMAND" in
    # The line number this prompt runs at, for the prompt command to compare
    # with the line in flight (`_REDLOG_PROMPT_LOST`): the same number means
    # no line was read since that one began. The first firing only: under the
    # operator's `set -T` the trap fires again as the function is entered,
    # with a number that is not the prompt's, and the wrong number recorded
    # the next line's status as this one's (second review of #878).
    _redlog_prompt_command) [[ -n "${_REDLOG_PROMPT_AT:-}" ]] || _REDLOG_PROMPT_AT=$at; return 0 ;;
    _redlog_arm*|_redlog_trap_plan*|*_REDLOG_TRAP_NEXT*|_REDLOG_TRAP_ARMED=*) return ;;
  esac
  if [[ "${PROMPT_COMMAND[*]-}" != *_redlog_prompt_command* ]]; then
    # Replaced since the last prompt. Back at once, around the new value.
    _redlog_wrap_prompt_command
    if [[ -n "$_REDLOG_LAST_CMD" ]]; then
      _REDLOG_PROMPT_LOST=1
      _REDLOG_LOST_CHECKED=""
    elif [[ -z "$_REDLOG_SKIP" ]]; then
      # Nothing in flight, so nothing says whether this is a line being typed
      # or the new prompt command running. Not recorded; the next prompt is
      # REDLOG's and arms again.
      _REDLOG_TRAP_ARMED=
      return
    fi
  fi
  [[ "$BASH_COMMAND" == "${PROMPT_COMMAND-}" ]] && return
  if [[ -n "$_REDLOG_LAST_CMD" || -n "$_REDLOG_SKIP" ]]; then
    # A line is in flight, and this is one more simple command of it. Unless
    # a prompt went by unseen: then it may be the first of the next line.
    # `return 0`, not `return`: a bare one hands back the failed test, and
    # under the operator's `set -e` a failing call in the trap ends the shell.
    [[ -n "${_REDLOG_PROMPT_LOST:-}" && -n "$_REDLOG_LAST_CMD" ]] || return 0
    _redlog_next_line_began "$at" || return 0
  fi
  # bash 5, stdin ending at an idle prompt: DEBUG fires before the EXIT trap
  # with `$BASH_COMMAND` put back to the last command the operator ran, and
  # `history 1` still showing its line — a second start for a line that already
  # ended. What gives it away is the line number: every line read at the prompt
  # has a higher one than the line before, and this one does not (measured on
  # 5.1: it reads 1). The history number is asked only then, so a real line is
  # never dropped on the line number alone.
  if [[ -n "${_REDLOG_TRACED_AT:-}" ]] && (( at <= _REDLOG_TRACED_AT )) \
     && _redlog_history_number && [[ "$_redlog_histnum" == "${_REDLOG_HISTNUM:-}" ]]; then
    return
  fi
  _REDLOG_TRACED_AT=$at
  # Where zsh's preexec does it: once per line, before anything is sent. A
  # switch leaves this terminal stopped, so the check below skips the line.
  _redlog_check_project
  local cmd whole=1
  _redlog_line=""
  _redlog_current_line || whole=0
  cmd=$_redlog_line
  # What history showed when this line started: its own number and text, or,
  # for a line history did not keep, the number of the one before it.
  _REDLOG_LINE_HISTNUM=${cmd%% *}
  if (( whole )); then cmd=${cmd#* }; else cmd="$BASH_COMMAND"; fi

  # The operator said stop. Nothing below runs: no command_start, no relay, no
  # command_end, and not a row marked "not captured" — they did not ask for a
  # record of what they were doing with the recording off. The stop is in the
  # record and accounts for the gap. `redlog` is exempt so an operator who has
  # stopped can still see that they have, and start again. The skip flag keeps
  # the later simple commands of this same line from starting a record.
  if [[ "$BASH_COMMAND" != redlog && "$BASH_COMMAND" != "redlog "* ]] && ! _redlog_is_recording; then
    _REDLOG_SKIP=1
    return
  fi
  _REDLOG_LAST_CMD="$cmd"
  _REDLOG_CMD_START=$SECONDS
  _redlog_mint_command_id
  _REDLOG_CMD_ID=$_redlog_id
  _REDLOG_CMD_CLASS=native
  _REDLOG_DIVERT_FAILED=""

  # Only a whole line is classified. When history could not give it, all that
  # is known is one simple command of it, and deciding "this is relayed" from
  # the first stage of `a | less` is exactly the mistake FR-029 exists for.
  if (( whole )) && _redlog_is_running; then
    local home=$HOME
    [[ -n "${_REDLOG_DIR:-}" ]] && home=${_REDLOG_DIR%/*}
    _redlog_class=""
    _redlog_class_of "$cmd" "$home"
    _REDLOG_CMD_CLASS=$_redlog_class
    : "${_REDLOG_CMD_CLASS:=native}"
  fi

  if [[ "$_REDLOG_CMD_CLASS" == "relayed" ]] && ! _redlog_has_project; then
    _REDLOG_DIVERT_FAILED=1
    _REDLOG_CMD_CLASS=native
  elif [[ "$_REDLOG_CMD_CLASS" == "relayed" ]]; then
    if _redlog_divert_warm; then
      :
    elif _REDLOG_RELAY_DIR="${TMPDIR:-/tmp}/redlog-relay.$$.$RANDOM$RANDOM" \
       && [[ "$(mkdir -m 700 "$_REDLOG_RELAY_DIR" 2>&1 && echo ok)" == ok ]] \
       && _redlog_divert "$_REDLOG_RELAY_DIR"; then
      :
    else
      : "$(rm -rf "$_REDLOG_RELAY_DIR" 2>/dev/null)"
      _REDLOG_RELAY_DIR=""
      # Said at the end as `not-captured`: the relay was meant to run and did
      # not, which is a failure, where `native` is a decision.
      _REDLOG_DIVERT_FAILED=1
      _REDLOG_CMD_CLASS=native
    fi
  fi

  # `class` is the policy; it is not a claim about how this run was captured.
  # Bash installs no PTY wrapper (zsh does), so a `pty` program runs on the
  # shell's own terminal and is recorded as metadata only. The record says so
  # beside the class, as the zsh adapter does for its `existing-shell-function`
  # case, rather than letting `pty` read as "PTY-captured". `redlog class add
  # pty` already warns the operator of this; the evidence has to carry it too.
  _REDLOG_CMD_CAPTURE=""
  if [[ "$_REDLOG_CMD_CLASS" == "pty" ]]; then
    _REDLOG_CMD_CAPTURE=',"capture_mode":"native","capture_reason":"no-pty-wrapper"'
  fi

  _redlog_json_escape "$PWD"
  _redlog_send_event "command_start" "$cmd" \
    "{\"cwd\":\"$_redlog_json\",\"command_id\":\"$_REDLOG_CMD_ID\",\"class\":\"$_REDLOG_CMD_CLASS\",\"source\":\"$_REDLOG_EVENT_SOURCE\"$_REDLOG_CMD_CAPTURE}"
  _redlog_offer_exec_boundary "$cmd"
}

# What the DEBUG trap runs. Alone when nothing else holds the trap; behind
# another tool's trap, see `_redlog_arm`. `$1` is the status that other trap
# ended with, handed back so that under `extdebug` (where a trap's status says
# whether the command runs) REDLOG neither skips a command the other tool let
# through nor lets one through that it stopped. Without a trap before it the
# status is 0: the previous command's `$?` is not an answer to "may this run".
_redlog_debug_trap() {
  local rc=${1:-0}
  local _redlog_bash32_debug=$_REDLOG_BASH32
  # Bash 3.2, for the exit path: is the command about to run `exit`? Behind
  # another tool's trap this function runs before every command; alone, the
  # trap string notes it (see `_redlog_trap_plan`).
  if [[ -n "$_REDLOG_BASH32" ]]; then
    case "$BASH_COMMAND" in
      _redlog_exit_*) ;;
      *) if _redlog_names_exit "$BASH_COMMAND"; then _REDLOG_SEEN_EXIT=1; else _REDLOG_SEEN_EXIT=0; fi ;;
    esac
  fi
  _redlog_trace_command
  return "$rc"
}

# The DEBUG trap fires for every simple command, including the ones inside
# PROMPT_COMMAND. Without this pair the operator's own prompt command (history
# -a, a prompt function) was recorded as "the command", and because a command
# was then "in flight" the next real one was dropped: nothing they typed was
# recorded. Disarm first, re-arm last; the trap only counts while armed.
#
# Arming is also where the prompt command is checked, because it is the last
# thing a prompt runs and the operator's own prompt command has run by then.
# That command may assign PROMPT_COMMAND: Kali's stock ~/.bashrc starts with
# `PROMPT_COMMAND="PROMPT_COMMAND=echo"`, so that the first prompt prints no
# blank line and every later one does. Bash had already read the string it was
# running, so the first prompt finished, armed, and the first command got its
# `command_start`; from the second prompt on the prompt command was `echo` and
# nothing of REDLOG's ran again. That command never ended, and every later one
# was dropped as "one is already in flight" (#878). So when the prompt command
# no longer runs `_redlog_prompt_command`, whatever it is now is wrapped again.
# A test on a variable, no process; the wrap itself is paid only then.
#
# Being in it is not enough: REDLOG's piece has to come first and
# `_redlog_arm` last (#36). A tool or an rc line loaded after the hook that
# adds to the value rather than replacing it left both in place, so nothing
# was repaired:
#
#   - In front (`PROMPT_COMMAND="x;$PROMPT_COMMAND"`, bash-preexec's
#     newline-joined install): `x` ran first at every prompt, and its `$?` was
#     taken as the line's (`false` recorded as 0).
#   - Behind (`PROMPT_COMMAND="$PROMPT_COMMAND; history -a"`, an everyday rc
#     line): it ran after arming, so the trap recorded it as a typed line at
#     every prompt, and every line really typed was dropped behind it.
#
# Wrapped again, their pieces run between REDLOG's two ends. The first one
# returns the line's status, so a piece that reads `$?` sees what it saw
# before. A string is checked whole; an array (5.1 and later) by its first and
# last element, as `_redlog_wrap_prompt_command` builds it.
#
# The prompt running now has already read its value, so a piece behind
# `_redlog_arm` still runs once after this. This prompt is then left disarmed:
# the next line is recorded from history at the prompt after it
# (`_redlog_record_untraced_line`), with its status and without its output,
# rather than the piece being recorded in its place. A value with none of
# REDLOG's pieces left was replaced while this prompt ran (Kali's), and the
# prompt that ran was REDLOG's, ending here: that one is armed as before, unless
# a piece stood behind `_redlog_arm` when the prompt began (`_REDLOG_PC_TAIL`).
# Kali's rc with `PROMPT_COMMAND="$PROMPT_COMMAND; history -a"` after the hook is
# both at once: the value is `echo` by the time it is looked at here, and
# `history -a` still runs (#36).
# 0: in shape. 2: `_redlog_arm` is in it but something comes after it. 1: any
# other shape (a piece in front, or none of REDLOG's left).
_redlog_prompt_command_shape() {
  local v first last
  # By its second element, not by `declare -p`, which is a fork at every prompt
  # (#25). An array of one element runs as the string it holds, and is checked
  # as one. Not by `${#...[@]}`: under `set -u` a string has none (5.2).
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )) \
     && [[ -n "${PROMPT_COMMAND[1]+set}" ]]; then
    first=${PROMPT_COMMAND[0]}
    last=${PROMPT_COMMAND[${#PROMPT_COMMAND[@]}-1]}
    if [[ "$last" != _redlog_arm ]]; then
      [[ " ${PROMPT_COMMAND[*]} " == *" _redlog_arm "* ]] && return 2
      return 1
    fi
    [[ "$first" == _redlog_prompt_command ]] && return 0
    return 1
  fi
  v=${PROMPT_COMMAND-}
  v="${v%"${v##*[![:space:];]}"}"
  if [[ "$v" != *";_redlog_arm" ]]; then
    [[ "$v" == *_redlog_arm* ]] && return 2
    return 1
  fi
  [[ "$v" == "_redlog_prompt_command;"* ]] && return 0
  return 1
}

# `_REDLOG_TRAP_ARMED=1` stays the last command of the body: it is what
# `$BASH_COMMAND` names when stdin ends at an idle prompt (see the trace).
_redlog_arm() {
  local shape=0
  _redlog_prompt_command_shape || shape=$?
  if (( shape != 0 )); then
    _redlog_wrap_prompt_command
    # Something runs after this, at this prompt: see above.
    (( shape != 2 )) || return 0
  fi
  [[ -z "${_REDLOG_PC_TAIL:-}" ]] || return 0
  _REDLOG_TRAP_ARMED=1
}

# Where REDLOG's trap is put in place, and kept there. Bash keeps one DEBUG
# trap per shell, and bash-preexec, starship's bash init and atuin all keep
# their hook in it: a bare `trap '...' DEBUG` took theirs away without a word.
# This decides, and sets `_REDLOG_TRAP_NEXT` to the trap to install, or to
# nothing. `$1` is what `trap -p DEBUG` printed, or the file it is in.
#
#   - Nobody holds the trap: install REDLOG's.
#   - Someone else does, and REDLOG is not in it: install theirs followed by
#     REDLOG's, in one trap. Theirs goes first, so it sees `$?`, `$_` and
#     `$BASH_COMMAND` exactly as it would have without us, and what it prints
#     goes to the terminal rather than into the command's recorded output.
#   - REDLOG is already in it (an earlier prompt's, or one a tool chained and
#     kept): leave it. Matching on our own function name is also what stops a
#     hook sourced twice from chaining to itself.
#
# Looking at every prompt is what covers a tool that sets its trap AFTER we load.
# That is routine -- bash-preexec installs from its first PROMPT_COMMAND, after
# the rc that sourced us -- and REDLOG cannot stop it. The prompt command runs
# after the operator's own, so by the time a command is typed the trap is ours
# again, with theirs in front. Two limits, both left as they are: a tool that
# swaps the trap in a typed line costs only the rest of that line, because the
# record falls back to history at the next prompt (`not-captured`: the line and
# its status, none of its output); and a tool that replaces it at every prompt
# is chained to afresh each time rather than stacked, so it cannot grow.
#
# Two things about bash itself decide where this runs and how it reads the trap:
#
#   - The trap has to be both READ and SET at the prompt command's top level,
#     which is why the prompt command carries `trap -p DEBUG` and the `trap`
#     itself rather than a function doing either. A DEBUG trap is invisible
#     inside a function, a sourced file and a `$( )` alike unless `functrace` is
#     on (turning that on would change which commands the trap sees). And on
#     bash before 5.1, as CI's macOS runner showed, a DEBUG trap set INSIDE a
#     function is thrown away when the function returns whenever a DEBUG trap
#     already existed: the other tool's trap stayed and REDLOG's never arrived.
#   - A bash whose `$( )` cannot see the trap even at the top level shows
#     nothing at every prompt, REDLOG's own trap included. Seeing it once is
#     proof that it can (`_REDLOG_TRAP_SEEN`). Until then, an empty answer after
#     REDLOG has installed is not "the operator removed it", and installing
#     again would take the trap back from a tool at every prompt, so it is left:
#     such a bash gets REDLOG's trap installed once, as it always did, and no
#     chaining.
#
# `trap -p` prints `trap -- 'body' DEBUG`, quoted for the shell to read back,
# so `eval set --` is what splits it. `body` can be anything the other tool put
# there; a `return` or a `$1` in it would meet the trap's own frame, and none of
# the tools above do either.
_redlog_trap_plan() {
  local current=$1 body="" _redlog_text
  _REDLOG_TRAP_NEXT=""
  if [[ -n "${_REDLOG_TRAP_FILE:-}" && "$current" == "$_REDLOG_TRAP_FILE" ]]; then
    # REDLOG's own trap alone names it on its first line, and that is every
    # prompt but a few. One line is one read; the whole text is a system call
    # a character, and on bash 3.2 that is some 1,500 of them.
    { IFS= read -r _redlog_text <"$current"; } 2>/dev/null
    if [[ "$_redlog_text" == *_redlog_debug_trap* ]]; then
      _REDLOG_TRAP_SEEN=1
      return 0
    fi
    _redlog_read_to_nul "$current"
    _redlog_blank_file "$current"
    # Without the `#` the prompt command wrote last, what is there is not the
    # answer (a full disk): nothing is known about the trap, so it is left.
    [[ "$_redlog_text" == *'#' ]] || return 0
    current=${_redlog_text%'#'}
    current=${current%$'\n'}
  fi
  if [[ "$current" == *_redlog_debug_trap* ]]; then
    _REDLOG_TRAP_SEEN=1
    return 0
  fi
  if [[ -n "$current" ]]; then
    eval "set -- $current"
    body=$3
  elif [[ -n "${_REDLOG_TRAP_INSTALLED:-}" && -z "${_REDLOG_TRAP_SEEN:-}" ]]; then
    return 0
  fi
  _REDLOG_TRAP_INSTALLED=1
  if [[ -n "$_REDLOG_BASH32" ]]; then
    # Bash 3.2 runs DEBUG before expanding the command's arguments and
    # exposes the trap's last argument as $_. Pass the previous value as our
    # own last argument. A simple command also replaces PIPESTATUS with
    # its own status, even if the command is an array assignment. Save the
    # actual statuses, then write them back using arithmetic expansion in a
    # case word: that performs the assignment without a simple command.
    if [[ -n "$body" ]]; then
      _REDLOG_TRAP_NEXT="$body"$'\n''_redlog_debug_trap "$?" "$_"'
    else
      # A line in flight with REDLOG's name still in the prompt command is the
      # common case and costs no call. Without the name, or while a prompt may
      # have gone by unseen, the function is called (see `_redlog_close_unseen`).
      # The prompt command is the last field because it can hold anything;
      # `-`, not `:-`, and no other expansion of it: under the operator's
      # `set -u` an unset PROMPT_COMMAND is an error at every command.
      #
      # The first `case` is for the exit path (`_redlog_exit_close_command`):
      # whether the command about to run is `exit`. Bash 3.2 cannot ask that
      # inside its EXIT trap, so it is noted here, before every command and
      # also while disarmed, because `sleep 30; exit` reaches `exit` disarmed.
      # The words are the ones `_redlog_names_exit` knows; they are spelled out
      # again because a function call here is a simple command, and that
      # replaces PIPESTATUS (above).
      # Its name is on the first line for `_redlog_trap_plan`, above.
      _REDLOG_TRAP_NEXT='case "$BASH_COMMAND" in _redlog_debug_trap) ;;
        _redlog_exit_*) ;;
        exit|exit\ *|logout|logout\ *|"builtin exit"|"builtin exit "*|"builtin logout"|"builtin logout "*|"command exit"|"command exit "*|"command logout"|"command logout "*)
          case "$((_REDLOG_SEEN_EXIT = 1))" in esac ;;
        *) case "$((_REDLOG_SEEN_EXIT = 0))" in esac ;;
      esac
      case "${_REDLOG_TRAP_ARMED:-}:${_REDLOG_LAST_CMD:+set}:${_REDLOG_SKIP:+set}:${_REDLOG_PROMPT_LOST:+lost}:${PROMPT_COMMAND-}" in
        1:set:::*_redlog_prompt_command*|1:set:set::*_redlog_prompt_command*|1::set:*_redlog_prompt_command*) ;;
        1:*)
          _redlog_debug_pipeline=("${PIPESTATUS[@]}") _redlog_debug_last=$_
          _redlog_debug_trap 0 "$_redlog_debug_last"
          for _redlog_debug_index in "${!_redlog_debug_pipeline[@]}"; do
            case "$((PIPESTATUS[_redlog_debug_index] = _redlog_debug_pipeline[_redlog_debug_index]))" in esac
          done ;;
      esac'
    fi
  elif [[ -n "$body" ]]; then
    # A newline, not `;`: the other tool's last line may end in a comment.
    # `"$_"` last, on every bash: the shell sets $_ to the last argument of
    # the trap's command, so without it the operator's next `$_` is our
    # function's name. Found on bash 5 by the test written for 3.2 (#852).
    _REDLOG_TRAP_NEXT="$body"$'\n''_redlog_debug_trap "$?" "$_"'
  else
    _REDLOG_TRAP_NEXT='_redlog_debug_trap 0 "$_"'
  fi
}


# A line the DEBUG trap never saw: `( cd x; make )`, `{ a; b; }`, a function
# definition. A subshell or group compound runs its simple commands where the
# trap does not follow, so the whole line passes without one `command_start`
# and the record has a hole exactly where the operator did something.
#
# What does show is the history number: typing a line advances it by one
# whether or not the trap fired. (Not `$HISTCMD`: inside PROMPT_COMMAND it reads
# a stale 1 on bash 3.2, measured, while `history 1` carries the real number.)
# So at the prompt, a number that moved by exactly one while nothing was
# started is a line that ran untraced. Exactly
# one, on purpose: `history -c`, `history -r` or a hidden line (ignorespace,
# ignoredups) move it some other way or not at all, and a guess here would
# write a command the operator did not run. Those stay unrecorded. Only the
# line and its exit code are known -- the output went to the terminal -- so the
# row says `not-captured`, which is what happened.
#
# Into `_redlog_histnum` (empty when there is none), not printed: see
# `_redlog_history_tail`.
_redlog_histnum=""
_redlog_history_number() {
  local h
  _redlog_histnum=""
  _redlog_history_tail 1 || return 1
  h=$_redlog_hist
  h="${h#"${h%%[![:space:]]*}"}"
  [[ "$h" == [0-9]* ]] || return 1
  _redlog_histnum=${h%%[!0-9]*}
}

_redlog_record_untraced_line() {
  local exit_code=$1 line id num=$2
  [[ -n "$num" && -n "${_REDLOG_HISTNUM:-}" ]] || return 0
  (( num == _REDLOG_HISTNUM + 1 )) || return 0
  # Sent after the line ran, so the project may have changed since the last
  # one: the same check as a traced line, before the same recording test.
  _redlog_check_project
  _redlog_is_recording || return 0
  _redlog_history_tail 1 || return 0
  line=$_redlog_hist
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line#*[0-9] }"
  line="${line#"${line%%[![:space:]]*}"}"
  # A comment typed at the prompt is in history and ran nothing.
  [[ -n "$line" && "$line" != "#"* ]] || return 0
  # A definition runs nothing either, and is the one untraced line that is
  # not an action: `f() { ...; }` and `function f ...` stay out of the record,
  # as they always have.
  [[ "$line" =~ ^[[:space:]]*(function[[:space:]]+)?[A-Za-z_][A-Za-z0-9_:.-]*[[:space:]]*\(\) ]] && return 0
  [[ "$line" =~ ^[[:space:]]*function[[:space:]] ]] && return 0
  _redlog_mint_command_id
  id=$_redlog_id
  local cwd
  _redlog_json_escape "$PWD"; cwd=$_redlog_json
  _redlog_send_event "command_start" "$line" \
    "{\"cwd\":\"$cwd\",\"command_id\":\"$id\",\"class\":\"native\",\"source\":\"$_REDLOG_EVENT_SOURCE\"}"
  _redlog_send_event "command_end" "$line" \
    "{\"exit_code\":$exit_code,\"duration_sec\":0,\"cwd\":\"$cwd\",\"command_id\":\"$id\",\"source\":\"$_REDLOG_EVENT_SOURCE\",\"completeness\":\"metadata-only\",\"output_disposition\":\"not-captured\"}"
}

# bash 3.2 can leave its DEBUG trap switched off for the rest of the shell
# (#942). It acts on an interrupt at the next place it checks for one, and one
# of those places is the very end of running a trap's string, after that
# string's own level has been counted back down (builtins/evalstring.c:
# `interrupt_state && parse_and_execute_level == 0`). `throw_to_top_level`
# cleans up after a trap only while that level is above zero (sig.c), so from
# there the trap stays marked as running, and bash does not start a trap that
# is already running. A Ctrl-C at a loop the shell itself runs lands there
# often enough (3 of 20, measured in a bare bash 3.2.57 with a trap of this
# shape). The interrupted line is recorded; every line after it reaches the
# record only through `_redlog_record_untraced_line`, as `not-captured`, with
# no output, until the terminal is closed.
#
# `trap - DEBUG`, setting the trap again and an error inside `eval` do not
# clear the mark (measured). A sourced file that ends in `return` does:
# `source` cleans up the string parser itself for that case
# (builtins/evalfile.c), and that cleanup is the one that also clears a trap
# left running. No process is started, and with no trap stuck the line typed
# next finds nothing changed. An operator's `set -x` or `set -T` shows this
# line as it shows the rest of the function. The here-string is a temporary
# file per prompt.
#
# `builtin`, as for `history` above: an operator's own function named `source`
# would be called in its place at every prompt, and one that does not reach
# the builtin leaves the trap dead (measured).
#
# `|| :` for an operator's `set -e`, under which a line that fails ends the
# shell: this line fails when the here-string's temporary file cannot be
# made. Measured with another redirection that fails: the shell ends without
# `|| :` and stays with it. It does not cover a `/dev/stdin` that cannot be
# opened; for that bash 3.2 ends a `set -e` shell from inside `source`,
# whatever follows on the line (measured with a file that does not exist).
#
# Called only on bash 3.2. bash 4.2 and 4.3 lose the trap the same way and
# this line clears it there too; 4.4 does not lose it (measured 2026-12-03).
# The owner ruled to leave the condition at 3.2: docs/records/2026-12-03 §6.
#
# The sourced file is `~/.redlog/.bash-return`, one line, made as the hook
# loads (`_redlog_bash_files_init`) and read back before each use: a
# here-string on bash 3.2 is a temporary file made, written and removed at
# every prompt (#25). Checked first because a file that is missing ends a
# `set -e` shell from inside `source` (above); without it, the here-string.
_REDLOG_BASH_RETURN=${_REDLOG_BASH_RETURN:-}
_redlog_revive_debug_trap() {
  local f=$_REDLOG_BASH_RETURN l=""
  if [[ -n "$f" && -f "$f" && ! -L "$f" ]] && { IFS= read -r l <"$f"; } 2>/dev/null \
     && [[ "$l" == 'return 0' ]]; then
    builtin source "$f" 2>/dev/null || :
    return 0
  fi
  builtin source /dev/stdin 2>/dev/null <<<'return 0' || :
  return 0
}

# The two files above, as the hook loads: the class stamp, this shell's own
# (`.class.<pid>.<random>`, made new with noclobber, removed at exit and by the
# sweep), and the one-line file every bash shares. Owner-only. Not under Git
# Bash, where neither is used (`_redlog_class_of` reads as before there).
_redlog_bash_files_init() {
  local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}" f try
  case "${OSTYPE:-}" in cygwin*|msys*|win32*) return 0 ;; esac
  [[ -d "$dir" && ! -L "$dir" ]] || return 0
  f="$dir/.bash-return"
  if [[ ! -e "$f" && ! -L "$f" ]]; then
    ( set -C; umask 077; printf 'return 0\n' >"$f" ) 2>/dev/null
  fi
  [[ -f "$f" && ! -L "$f" ]] && _REDLOG_BASH_RETURN=$f
  # Sourced again: the stamp this shell made is still its own.
  f=${_REDLOG_CLASS_STAMP:-}
  if [[ "$f" == "$dir/.class.$$."* && -f "$f" && ! -L "$f" ]]; then return 0; fi
  _REDLOG_CLASS_STAMP=""
  for try in 1 2 3; do
    f="$dir/.class.$$.${RANDOM}${RANDOM}"
    if ( set -C; umask 077; : >"$f" ) 2>/dev/null; then _REDLOG_CLASS_STAMP=$f; return 0; fi
  done
  return 0
}

# Stamps that shells killed before their exit trap ran left behind: empty
# files, one per shell. Removed from the background sweep as a bash loads.
_redlog_sweep_class_stamps() {
  local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}" f pid
  for f in "$dir"/.class.*; do
    [[ -f "$f" && ! -L "$f" && "$f" != "${_REDLOG_CLASS_STAMP:-}" ]] || continue
    pid=${f##*/.class.}
    pid=${pid%%.*}
    [[ "$pid" == [0-9]* && "$pid" != *[!0-9]* && "$pid" != "$$" ]] || continue
    kill -0 "$pid" 2>/dev/null && continue
    rm -f "$f" 2>/dev/null
  done
}

# The `command_end` of the line in flight: `$1` is its status, `$2` the body
# the relay's `finish` built, when there is one. Sent by the prompt, and by the
# exit path (`_redlog_exit_close_command`), so both name the line, the id and
# the disposition the same way and go through the same spool.
_redlog_send_command_end() {
  local exit_code=$1 extra=${2:-} relay_dir=${3:-} duration=""
  if [[ -n "$_REDLOG_CMD_START" ]]; then
    duration=$(( SECONDS - _REDLOG_CMD_START ))
  fi
  if [[ -z "$extra" ]]; then
    # No body, and why is the part a reader needs: a command that owns the
    # terminal was never going to be relayed (a decision); a relay that could
    # not run is a failure. Same two words as the zsh adapter.
    local disposition="not-captured"
    case "$_REDLOG_CMD_CLASS" in
      native|pty) [[ -n "$_REDLOG_DIVERT_FAILED" ]] || disposition="interactive" ;;
      redirected) disposition="redirected" ;;
    esac
    _redlog_json_escape "$PWD"
    extra="{\"exit_code\":$exit_code,\"duration_sec\":${duration:-0},\"cwd\":\"$_redlog_json\",\"command_id\":\"$_REDLOG_CMD_ID\",\"source\":\"$_REDLOG_EVENT_SOURCE\",\"completeness\":\"metadata-only\",\"output_disposition\":\"$disposition\"$_REDLOG_CMD_CAPTURE}"
  fi
  if [[ -n "$relay_dir" ]]; then
    # A relayed end: the body comes from the relay's part, read by the sender
    # with these arguments; `extra` above is what is sent if it cannot be.
    _redlog_relay_finish_args "$exit_code" "${duration:-0}" "$_REDLOG_CMD_ID" "$_REDLOG_LAST_CMD" "$_REDLOG_EVENT_SOURCE" "$_REDLOG_RELAY_PID"
    _REDLOG_SEND_RELAY_DIR=$relay_dir _REDLOG_SEND_FINISH=$_redlog_json
  fi
  _redlog_send_event "command_end" "$_REDLOG_LAST_CMD" "$extra"
  _REDLOG_SEND_RELAY_DIR="" _REDLOG_SEND_FINISH=""
}

_redlog_prompt_command() {
  local exit_code=$?
  _REDLOG_TRAP_ARMED=
  # Whether a piece runs behind `_redlog_arm` at this prompt. Read now: one of
  # the operator's own may replace the value before `_redlog_arm` looks at it.
  _REDLOG_PC_TAIL="${PROMPT_COMMAND[*]-}"
  _REDLOG_PC_TAIL="${_REDLOG_PC_TAIL%"${_REDLOG_PC_TAIL##*[![:space:];]}"}"
  case "$_REDLOG_PC_TAIL" in
    *_redlog_arm|'') _REDLOG_PC_TAIL="" ;;
    *_redlog_arm*) _REDLOG_PC_TAIL=1 ;;
    *) _REDLOG_PC_TAIL="" ;;
  esac
  # First, before anything below can run a trap of the operator's: the cleanup
  # finds the stuck trap through bash's note of the last trap it started, and
  # an ERR trap that runs to its end erases that note (measured: after one,
  # this no longer revives the DEBUG trap).
  [[ -z "$_REDLOG_BASH32" ]] || _redlog_revive_debug_trap
  [[ -z "${_REDLOG_EXEC_PENDING:-}" ]] || unset _REDLOG_EXEC_PENDING
  # Once per shell, at the first prompt it can: see `_redlog_report_tools`, which
  # sets the flag when a report starts. Until then (RedLog down, or this shell
  # stopped) each prompt runs the recording check the DEBUG trap already pays
  # per command, so a stopped shell costs nothing new.
  if [[ -z "${_REDLOG_TOOLS_REPORTED:-}" ]]; then _redlog_report_tools; fi
  # Nothing started and nothing was deliberately skipped (recording stopped):
  # the line, if there was one, is the untraced kind.
  local histnum
  # The file the prompt command reads the DEBUG trap through, once the
  # operator's own prompt command has run (`_REDLOG_PC_PLAN`).
  _REDLOG_TRAP_FILE=$_REDLOG_HIST_FILE
  [[ -f "$_REDLOG_TRAP_FILE" && ! -L "$_REDLOG_TRAP_FILE" ]] || _REDLOG_TRAP_FILE=""
  _redlog_history_number
  histnum=$_redlog_histnum
  if [[ -z "$_REDLOG_LAST_CMD" && -z "$_REDLOG_SKIP" ]]; then
    _redlog_record_untraced_line "$exit_code" "$histnum"
  fi
  _REDLOG_HISTNUM="${histnum:-0}"
  _REDLOG_SKIP=""
  # A prompt went by unseen while this line was in flight, and no later line
  # was recognised (`_redlog_next_line_began`). If this prompt runs at the line
  # number that line began at, nothing was read since: the value was replaced
  # part-way through the line, this is the first prompt after it, and it ends
  # below as usual. Any other number -- a line was read, even an empty one, or
  # the line in flight was typed over several -- and its status is not `$?`.
  if [[ -n "${_REDLOG_PROMPT_LOST:-}" && -n "$_REDLOG_LAST_CMD" \
        && "${_REDLOG_PROMPT_AT:-}" != "${_REDLOG_TRACED_AT:-unset}" ]]; then
    _redlog_close_unseen
  fi
  _REDLOG_PROMPT_LOST=""
  _REDLOG_PROMPT_AT=""
  local extra="" relay_dir=""
  if [[ -n "$_REDLOG_RELAY_DIR" ]]; then
    # First thing, before anything can print: putting the descriptors back is
    # what gives the two relays their EOF.
    exec 1>&8 2>&9
    exec 8>&- 9>&-
    : >"$_REDLOG_RELAY_DIR/closed"
    _redlog_relay_wake "$_REDLOG_RELAY_DIR"
    _redlog_pagers_restore
    if [[ -n "$_REDLOG_LAST_CMD" ]] && _redlog_outbox_ready; then
      # The sender builds the body from the part and removes the directory:
      # none of it on the prompt (#25). The wait for the part stays: see the
      # zsh adapter's precmd.
      _redlog_relay_await_part "$_REDLOG_RELAY_DIR" "$_REDLOG_RELAY_PID"
      relay_dir=$_REDLOG_RELAY_DIR
    else
      local dur=$(( SECONDS - ${_REDLOG_CMD_START:-$SECONDS} ))
      extra=$(python3 "$_REDLOG_RELAY" finish \
        --stdout-part "$_REDLOG_RELAY_DIR/stdout.json" \
        --stderr-part "$_REDLOG_RELAY_DIR/stderr.json" \
        --exit-code "$exit_code" --duration-sec "$dur" \
        --cwd "$PWD" --command-id "$_REDLOG_CMD_ID" \
        --command-line "$_REDLOG_LAST_CMD" \
        --captured-by auto-relay --source "$_REDLOG_EVENT_SOURCE" 2>/dev/null)
      : "$(rm -rf "$_REDLOG_RELAY_DIR" 2>/dev/null)"
    fi
    _REDLOG_RELAY_DIR=""
  fi
  if [[ -n "$_REDLOG_LAST_CMD" ]]; then
    _redlog_send_command_end "$exit_code" "$extra" "$relay_dir"
    # Not taken by the outbox after all (the send declined it): removed here.
    [[ -n "$relay_dir" && -z "$_REDLOG_RELAY_HANDED" ]] && : "$(rm -rf "$relay_dir" 2>/dev/null)"
    _REDLOG_RELAY_HANDED=""
    _REDLOG_LAST_CMD=""
    _REDLOG_CMD_START=""
    _REDLOG_CMD_ID=""
    _REDLOG_CMD_CLASS=""
    _REDLOG_CMD_CAPTURE=""
    # After the descriptors are back and after command_end: the same notice,
    # at the same point, as the zsh adapter's.
    _redlog_warn_unsaved 1
  else
    # An untraced line or `redlog stop` may still have dropped an event.
    _redlog_warn_unsaved
  fi
  _redlog_warm_start
  return $exit_code
}

# Empty history at source time is number 0, so a first line that is untraced
# is still number 1 and is seen.
_redlog_history_file_init
_redlog_history_number
_REDLOG_HISTNUM=$_redlog_histnum
: "${_REDLOG_HISTNUM:=0}"
# The trap itself is installed from the prompt command at the first prompt,
# behind any trap already there (see `_redlog_trap_plan`). Nothing is recorded
# before that prompt either way: the trap only counts while armed, and arming
# is the last thing the prompt command does.
#
# The operator's PROMPT_COMMAND runs between the two, whole. Bash 5.1 lets it be
# an array, each element a command of its own; `${PROMPT_COMMAND:-}` is element
# 0 alone, so the rest ran after `_redlog_arm`, armed, and were recorded as
# things the operator typed. An array is wrapped as an array. Before 5.1 an
# array PROMPT_COMMAND is not run as a prompt command at all (bash reads
# element 0 as the string it is), so those versions take the string path as
# they always did. `declare -p`, not `${PROMPT_COMMAND@a}`: the latter is a
# syntax error on 3.2, and a sourced file that does not parse loads nothing.
#
# `trap -p DEBUG` and the `trap` are commands of the prompt command, not a
# function's, for the reason given at `_redlog_trap_plan`. `trap -p` writes the
# file `history` is read through, as `_redlog_history_tail` does: in a `$( )`
# it was a fork at every prompt (#25), and still is where there is no file
# (`_REDLOG_TRAP_FILE`, set by `_redlog_prompt_command`). All of it runs disarmed.
#
# A function, because it runs again whenever the prompt command has stopped
# carrying REDLOG's (see `_redlog_arm`). What it wraps is the value as it is
# now, less any piece of REDLOG's own still in it, so that a second wrap (or a
# value a parent shell exported) does not leave two tails.
#
# An array needs one thing more. A plain `PROMPT_COMMAND=x` on an array assigns
# element 0, which here is `_redlog_prompt_command`, and leaves the rest. To
# the operator's code element 0 was its own first element — the one now at
# index 1 — so that is the one `x` stands in for; kept beside `x` it would run
# again, replace element 0 again, and add an `x` at every prompt.
_REDLOG_TRAP_FILE=""
_REDLOG_PC_PLAN='{ trap -p DEBUG; printf "#\0"; } 2>/dev/null 1<>"${_REDLOG_TRAP_FILE:-/dev/null}" || :;_redlog_trap_plan "${_REDLOG_TRAP_FILE:-$(trap -p DEBUG)}"'
_REDLOG_PC_SET='[[ -z "$_REDLOG_TRAP_NEXT" ]] || trap -- "$_REDLOG_TRAP_NEXT" DEBUG'
_redlog_wrap_prompt_command() {
  local piece
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )) \
     && [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
    local -a now=("${PROMPT_COMMAND[@]}") kept=()
    if (( ${#now[@]} > 1 )) && [[ "${now[0]}" != _redlog_prompt_command \
          && "${now[${#now[@]}-1]}" == _redlog_arm ]]; then
      case "${now[1]}" in
        "$_REDLOG_PC_PLAN"|"$_REDLOG_PC_SET"|_redlog_arm) ;;
        *) unset 'now[1]' ;;
      esac
    fi
    for piece in "${now[@]}"; do
      case "$piece" in
        _redlog_prompt_command|"$_REDLOG_PC_PLAN"|"$_REDLOG_PC_SET"|_redlog_arm) ;;
        *) kept[${#kept[@]}]=$piece ;;
      esac
    done
    PROMPT_COMMAND=(_redlog_prompt_command "${kept[@]}" "$_REDLOG_PC_PLAN" "$_REDLOG_PC_SET" _redlog_arm)
  else
    local theirs="${PROMPT_COMMAND:-}"
    # With the `;` that joined it first, so that no `;;` is left behind.
    for piece in _redlog_prompt_command "$_REDLOG_PC_PLAN" "$_REDLOG_PC_SET" _redlog_arm; do
      theirs=${theirs//";$piece"/}
      theirs=${theirs//"$piece;"/}
      theirs=${theirs//"$piece"/}
    done
    # A trailing `;` or blank in the operator's value would make `;;` a syntax error.
    theirs="${theirs%"${theirs##*[![:space:];]}"}"
    if [[ -n "$theirs" ]]; then
      PROMPT_COMMAND="_redlog_prompt_command;${theirs};${_REDLOG_PC_PLAN};${_REDLOG_PC_SET};_redlog_arm"
    else
      PROMPT_COMMAND="_redlog_prompt_command;${_REDLOG_PC_PLAN};${_REDLOG_PC_SET};_redlog_arm"
    fi
  fi
}
_redlog_wrap_prompt_command
# A relayed command's directory is removed by the NEXT prompt command. `exit` is
# a relayed command like any other, and no prompt follows it, so every shell
# closed on purpose left one behind (#296). Nothing here restores the
# descriptors: the shell is ending, and the relay treats a missing directory as
# the end of the command (`redlog-relay.py`, the `not os.path.isdir` test).
#
# `exit` is also a line in flight, and nothing after it ends it: the row stayed
# "unfinished" (#102). The exit path ends it, when it can say how. Bash puts the
# status the shell exits with in `$?` at the start of its EXIT trap, so the
# trap's first command notes it (`_redlog_exit_note`, which hands the same
# status on to the operator's own trap body). It is `exit`'s own status only
# when the line ended through `exit`/`logout`: a closed terminal or a SIGHUP
# runs the same trap with 0, which is not the status of the command that was
# running, and then `$BASH_COMMAND` is still that command, so nothing is sent.
# Inside a trap `$BASH_COMMAND` is the last command run outside it.
#
# Not on bash 3.2, the bash macOS ships: there `$BASH_COMMAND` inside the EXIT
# trap is the trap's own command (measured, 3.2.57: it read `_redlog_exit_note
# "$?"`'s neighbours, never `exit 3`), so every typed `exit` stayed unfinished.
# `$?` is right there too. So on 3.2 the DEBUG trap notes, before each command,
# whether it is `exit` (`_REDLOG_SEEN_EXIT`), and `_redlog_exit_note` takes that
# before the rest of the trap, the operator's own body included, runs commands
# of its own. A terminal closed under `sleep 30; exit` leaves it 0: `sleep 30`
# was the last command the trap saw. Bash 4 has not been measured either way;
# if it reads like 3.2 there, its `exit` rows stay unfinished, as before.
#
# It also disarms the DEBUG trap, so nothing later in the trap starts a command
# of its own. That has to be the first command and not `_redlog_exit_close_command`:
# the trap fires before each command of the string, and the guard in
# `_redlog_trace_command` that recognises the idle-prompt case (end of input)
# reads the trap string's line number, which is 1 for the first command and 2
# for the second, so a second command was taken for a line the operator typed.
#
# Under the operator's `set -e` a first command that fails ends the trap there
# (measured, bash 5.3), and with it their trap and the cleanup below. The status
# is then not handed on; their body sees 0.
_redlog_exit_note() {
  _REDLOG_TRAP_ARMED=
  _REDLOG_EXIT_STATUS=$1
  _REDLOG_EXIT_TYPED=${_REDLOG_SEEN_EXIT:-0}
  case $- in *e*) return 0 ;; esac
  return "$1"
}

# `exit`, `logout`, and either behind `builtin` or `command`. The bash 3.2
# trap string in `_redlog_trap_plan` spells the same words out; change both.
_redlog_names_exit() {
  case "$1" in
    exit|exit\ *|logout|logout\ *|"builtin exit"|"builtin exit "*|"builtin logout"|"builtin logout "*|\
    "command exit"|"command exit "*|"command logout"|"command logout "*) return 0 ;;
  esac
  return 1
}

_redlog_exit_close_command() {
  [[ -n "${_REDLOG_LAST_CMD:-}" && "${_REDLOG_EXIT_STATUS:-}" == [0-9]* \
     && "$_REDLOG_EXIT_STATUS" != *[!0-9]* ]] || return 0
  # A `( exit 5 )` or `$( exit 5 )` is a subshell ending, not this shell.
  (( BASH_SUBSHELL == 0 )) || return 0
  if [[ -n "$_REDLOG_BASH32" ]]; then
    [[ "${_REDLOG_EXIT_TYPED:-}" == 1 ]] || return 0
  else
    _redlog_names_exit "$BASH_COMMAND" || return 0
  fi
  # Nothing printed, however the line left the descriptors; the shell is going.
  _redlog_send_command_end "$_REDLOG_EXIT_STATUS" >/dev/null 2>&1
  _REDLOG_LAST_CMD=""
  return 0
}

_redlog_exit_cleanup() {
  _redlog_exit_close_command
  [[ -n "${_REDLOG_RELAY_DIR:-}" ]] && rm -rf "$_REDLOG_RELAY_DIR" 2>/dev/null
  # The last command_start's reply file, if one was made. It is already empty.
  # Not under Git Bash, where starting `rm` costs more than the file: the
  # `.curl-auth.$$` beside it is left the same way.
  case "${OSTYPE:-}" in
    cygwin*|msys*|win32*) ;;
    *) [[ -e "${_REDLOG_DIR:-$HOME/.redlog}/.reply.$$" ]] && rm -f "${_REDLOG_DIR:-$HOME/.redlog}/.reply.$$" 2>/dev/null ;;
  esac
  # Not in a subshell: the files are the shell's, and the shell goes on.
  if [[ -n "${_REDLOG_CLASS_STAMP:-}" ]] && (( BASH_SUBSHELL == 0 )); then
    rm -f "$_REDLOG_CLASS_STAMP" 2>/dev/null
  fi
  if [[ -n "${_REDLOG_HIST_FILE:-}" ]] && (( BASH_SUBSHELL == 0 )); then
    rm -f "$_REDLOG_HIST_FILE" 2>/dev/null
  fi
  _redlog_warm_stop
  _redlog_outbox_finish
  return 0
}

# Bash keeps one EXIT trap, and the operator may already hold it. Theirs goes
# first and ours is added to it, as `_redlog_trap_plan` does for DEBUG. The trap
# is read through a file because `$(trap -p)` shows nothing before bash 4.4 (a
# command substitution starts with the traps reset); trusting an empty answer
# there would replace the operator's trap. With no file to read it, nothing is
# installed and the sweep at the next load stays the backstop. A trap the
# operator sets AFTER this loads replaces ours; the same backstop applies.
_redlog_install_exit_cleanup() {
  local file body=""
  file=$(mktemp "${TMPDIR:-/tmp}/redlog-exittrap.XXXXXX" 2>/dev/null) || return 0
  trap -p EXIT >"$file" 2>/dev/null
  body=$(<"$file")
  rm -f "$file"
  [[ "$body" == *_redlog_exit_cleanup* ]] && return 0
  # The status is noted before the operator's body runs, which changes `$?`.
  if [[ -n "$body" ]]; then
    eval "set -- $body"
    # A newline, not `;`: the operator's last line may end in a comment.
    trap -- '_redlog_exit_note "$?"'$'\n'"$3"$'\n''_redlog_exit_cleanup' EXIT
  else
    trap -- '_redlog_exit_note "$?"'$'\n''_redlog_exit_cleanup' EXIT
  fi
}
_redlog_install_exit_cleanup

# Pin this terminal's identity and starting state before the first prompt.
# `begin` is idempotent: re-sourcing does not undo a `redlog stop`.
# The outbox sender starts first, so its start-up overlaps `begin`'s (#25).
_redlog_outbox_spawn
_redlog_state --action begin >/dev/null 2>&1
# What `begin` pinned is what the identity file says now, so this is the first
# sight `_redlog_check_project` compares against: a switch before the first
# command is then a switch.
_redlog_identity_stamp && _REDLOG_IDENTITY_SEEN=$_redlog_stamp
_redlog_mark_recording_at_load
_redlog_outbox_await
# Behind the prompt: with thousands left over it is not something to wait for.
_redlog_bash_files_init
( { _redlog_sweep_relay_dirs; _redlog_sweep_history_files; _redlog_sweep_outboxes; _redlog_sweep_class_stamps; } </dev/null >/dev/null 2>&1 & )
