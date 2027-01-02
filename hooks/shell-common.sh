#!/usr/bin/env bash
# Shared RedLog POSIX shell transport and explicit output-capture wrapper.
# Lifecycle integration belongs in shell-bash-hook.sh / shell-zsh-hook.zsh.
# This file is sourced by an adapter; do not source it directly.

_REDLOG_LAST_CMD=""
_REDLOG_CMD_START=""
# What the last send did with an event it could neither deliver nor spool:
# empty while events are delivered or kept, `unreachable` or `no-project` once
# one was dropped, `told` once the prompt has said so. See `_redlog_warn_unsaved`.
_REDLOG_UNSAVED=""
# The reason the prompt last said a command was not saved. The notice is once
# per reason, so a changed reason is said and an unchanged one is not; a
# delivered event clears it, so a later loss is said again.
_REDLOG_TOLD_REASON=""
# Set once RedLog has taken one of this shell's events: delivered, not kept in
# the spool; or at load, when RedLog was running with a project open
# (`_redlog_mark_recording_at_load`). Until then the terminal was never
# recording, so it is never told it stopped (owner, 2026-12-27): RedLog not
# started, or no project open, says nothing. Kept when the file is sourced again in the same shell; not exported,
# so a child shell starts unrecorded. See `_redlog_warn_dropped`.
_REDLOG_RECORDED=${_REDLOG_RECORDED:-}
# `exec bash` / `exec zsh` is the same terminal in the same process: the
# process id it recorded under says so, exported because the new shell has
# nothing else from the old one (with a sender, `<outbox>.live` says it too).
# A child shell is another process and starts unrecorded.
[[ "${_REDLOG_RECORDED_PID:-}" == "$$" ]] && _REDLOG_RECORDED=1
# Set when a terminal that loaded with no project open first sees one; cleared
# once the prompt has said so. See `_redlog_announce_adoption`.
_REDLOG_ADOPTED=""
# A target the scope explicitly excludes, named by the answer to the last
# command_start; cleared once the prompt has said so. `_REDLOG_SCOPE_TOLD` is
# the targets already said in this shell, each between spaces.
# See `_redlog_warn_scope`.
_REDLOG_SCOPE_EXCLUDED=""
_REDLOG_SCOPE_TOLD=" "
_REDLOG_REPLY_DIR=""
# Results that helpers on the per-command path leave in a variable instead of
# printing, because capturing output is a fork. Made here, at load, so zsh's
# WARN_CREATE_GLOBAL has nothing to say when a function first assigns them.
_redlog_id="" _redlog_ns="" _redlog_text="" _redlog_path="" _redlog_count=0 _redlog_json=""
_REDLOG_SESSION_HELPER="${_redlog_adapter_dir:-}/redlog-session.py"
_REDLOG_RELAY="${_redlog_adapter_dir:-}/redlog-relay.py"
# Resolved here because the adapters unset `_redlog_adapter_dir` as soon as
# this file is sourced; reading it later asked for `/terminal_app.py`, which
# failed, so a restricted terminal-app setting refused every terminal.
_REDLOG_TERMINAL_APP="${_redlog_adapter_dir:-}/terminal_app.py"
# Which restricted selections this terminal satisfies, attested once per shell
# (`_redlog_terminal_allowed`). Unset first so a value inherited from the
# environment is neither trusted nor exported to children.
unset _REDLOG_TERMINAL_ALLOWS _REDLOG_TERMINAL_ATTESTED
_REDLOG_TERMINAL_ALLOWS="" _REDLOG_TERMINAL_ATTESTED=""
# Which tmux pane this shell is in (#176), for every event it sends:
# `tmux_pane` is tmux's own id for the pane (`%3`), fixed for as long as the
# pane exists, and `tmux_target` is `session:window.pane` as tmux names it when
# the shell starts. Set by `_redlog_tmux_pin`, once per shell; unset first so a
# value inherited from a parent shell is never sent as this one's.
unset _REDLOG_TMUX_PANE _REDLOG_TMUX_TARGET
_REDLOG_TMUX_PANE="" _REDLOG_TMUX_TARGET=""

# Asks tmux once, at load, and never on the per-command path: issue #25 took
# the processes out of each command, and this adds none back. Outside tmux
# (`$TMUX` unset, or no `%<n>` pane id) it is two tests and nothing is sent.
# `-t "$TMUX_PANE"` names THIS pane: without it tmux answers for the pane that
# is active in the client, which is another pane whenever this shell starts in
# a split that does not have focus.
#
# The target is what tmux said at the shell's start. Moving the pane or
# renaming the session later does not change what this shell sends; the pane
# id does not change, so it is the one a reader joins on.
_redlog_tmux_pin() {
  _REDLOG_TMUX_PANE="" _REDLOG_TMUX_TARGET=""
  [[ -n "${TMUX:-}" ]] || return 0
  case "${TMUX_PANE:-}" in
    %[0-9]*) ;;
    *) return 0 ;;
  esac
  [[ "${TMUX_PANE#%}" == *[!0-9]* ]] && return 0
  _REDLOG_TMUX_PANE=$TMUX_PANE
  local target
  target=$(tmux display-message -p -t "$TMUX_PANE" '#{session_name}:#{window_index}.#{pane_index}' 2>/dev/null) || target=""
  # One line, and the shape asked for: a tmux too old for the format, or a
  # server that is gone, leaves the pane id on its own.
  case "$target" in
    *[[:cntrl:]]*) target="" ;;
    ?*:[0-9]*.[0-9]*) ;;
    *) target="" ;;
  esac
  _REDLOG_TMUX_TARGET=$target
  return 0
}

redlog-session() {
  python3 "$_REDLOG_SESSION_HELPER" "$@"
}


# --- Resolve RedLog dir (token + port files) ---
# Native: $HOME/.redlog; WSL: auto-resolve from Windows %USERPROFILE%
_redlog_resolve_dir() {
  if [[ -f "$HOME/.redlog/api-token" ]]; then
    # Under WSL a native directory may be stale. Adopt it only while its own
    # token is accepted by what answers on its port; otherwise resolve the
    # Windows profile below (#326).
    #
    # /api/health is public, so it cannot say whether the token is current:
    # with mirrored networking 127.0.0.1:6660 here IS the Windows app, which
    # answers health for a leftover directory's port and then refuses its old
    # token, and every event was spooled where nothing drains it. /api/whoami
    # needs the token. 401 means the token is stale; 503 means the app is up
    # with no project open, so the token cannot be judged and the directory
    # is kept, as before; anything else (nothing listening) falls through.
    if [[ -z "${WSL_DISTRO_NAME:-}" ]]; then
      echo "$HOME/.redlog"
      return
    fi
    local native_port="" native_code=""
    [[ -f "$HOME/.redlog/api-port" ]] && native_port=$(<"$HOME/.redlog/api-port")
    case "$native_port" in
      ''|*[!0-9]*) ;;
      *)
        # The token is read by curl from stdin config, not placed in argv.
        native_code=$(printf 'header = "Authorization: Bearer %s"\n' "$(<"$HOME/.redlog/api-token")" \
          | curl --noproxy '*' -s -o /dev/null -w '%{http_code}' --connect-timeout 1 --max-time 2 \
            -K - "http://127.0.0.1:${native_port}/api/whoami" 2>/dev/null)
        case "$native_code" in
          200|503) echo "$HOME/.redlog"; return ;;
        esac ;;
    esac
  fi
  if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
    # appendWindowsPath=false in /etc/wsl.conf leaves cmd.exe off PATH, and
    # then nothing resolved here and every event was dropped. wslpath maps the
    # drive through whatever automount root is configured.
    local win_profile win_cmd
    win_cmd=$(command -v cmd.exe) || win_cmd=$(wslpath -u 'C:\Windows\System32\cmd.exe' 2>/dev/null)
    # </dev/null: interop hands this shell's stdin to cmd.exe, which ran while
    # the hook was being sourced and swallowed every line piped in after it.
    win_profile=$("${win_cmd:-cmd.exe}" /c 'echo %USERPROFILE%' </dev/null 2>/dev/null | tr -d '\r')
    if [[ -n "$win_profile" ]]; then
      local wsl_path
      wsl_path=$(wslpath "$win_profile" 2>/dev/null)
      if [[ -f "$wsl_path/.redlog/api-token" ]]; then
        echo "$wsl_path/.redlog"
        return
      fi
    fi
  fi
  return 1
}

# Application selection is independent of Bash/Zsh. Re-read before each command
# and send so narrowing the preference also stops already loaded adapters.
#
# The selection is a file read by `read`; the origin is not re-observed. Only
# the OS-origin resolver can attest a restricted source — no inherited
# TERM_PROGRAM / WT_SESSION / REDLOG_TERMINAL flag is a proof of ownership —
# and it costs a python3 and a `ps`. A shell does not change terminals, so it
# is asked once, the first time a restricted selection is in force (normally
# as the hook loads), and its answer kept for the life of the shell. A failed
# attestation is kept too: it fails closed, and asking again at every command
# would put the python3 back on the prompt.
_redlog_terminal_allowed() {
  if [[ -z "${_REDLOG_DIR:-}" && -n "${WSL_DISTRO_NAME:-}" ]]; then
    _REDLOG_DIR=$(_redlog_resolve_dir) || return 1
    export _REDLOG_DIR
  fi
  local dir="${_REDLOG_DIR:-$HOME/.redlog}" wanted=""
  [[ -e "$dir/terminal-app" ]] || return 0
  [[ -r "$dir/terminal-app" ]] || return 1
  # Ends at EOF, which is `read`'s status 1; what it read is the answer. Not
  # `$(<file)`, which bash runs in a fork.
  { IFS= read -r -d '' wanted <"$dir/terminal-app"; } 2>/dev/null
  # Surrounding whitespace dropped, as terminal_app.py's `strip()` does.
  wanted=${wanted#"${wanted%%[![:space:]]*}"}
  wanted=${wanted%"${wanted##*[![:space:]]}"}
  [[ "$wanted" == all ]] && return 0
  [[ -n "$wanted" && "$wanted" != *[[:space:]]* ]] || return 1
  if [[ -z "$_REDLOG_TERMINAL_ATTESTED" ]]; then
    _REDLOG_TERMINAL_ALLOWS=" $(python3 "$_REDLOG_TERMINAL_APP" --allows 2>/dev/null) "
    _REDLOG_TERMINAL_ATTESTED=1
  fi
  [[ "$_REDLOG_TERMINAL_ALLOWS" == *" $wanted "* ]]
}

# Said once, by an adapter that is not loading because of the selection above.
# Without it a terminal outside the chosen app looked like a broken install.
#
# Said at the first prompt, not while the shell starts: nothing of RedLog's is
# printed during shell init (2026-11-12, "Shell 啟動時的輸出"). Startup output
# lands in every nested shell and tmux pane, in scp/rsync's stream when an rc
# has no interactive guard, and under prompt frameworks that forbid it. "The
# hook loaded" is `redlog status`; what is said is a change the operator would
# otherwise not see. Each adapter arranges the one prompt-time call.
_redlog_announce_terminal_refused() {
  _redlog_terminal_wanted
  printf '%s\n' "[redlog] this terminal is not recorded — RedLog is set to record only in ${_redlog_wanted:-another terminal app}" >&2
}

# The terminal app the machine records, as `terminal-app` names it, in
# `_redlog_wanted`: what the notice above and `redlog status` both say.
_redlog_terminal_wanted() {
  local dir="${_REDLOG_DIR:-$HOME/.redlog}"
  _redlog_wanted=""
  { IFS= read -r -d '' _redlog_wanted <"$dir/terminal-app"; } 2>/dev/null
  _redlog_wanted=${_redlog_wanted#"${_redlog_wanted%%[![:space:]]*}"}
  _redlog_wanted=${_redlog_wanted%"${_redlog_wanted##*[![:space:]]}"}
}

# The correlation key for one command. `command_start`, every `command_output`
# chunk and `command_end` carry it, and it is the ONLY thing that says which
# command a chunk belongs to — never a marker in the bytes, which the command's
# own output can forge (FR-002, contracts/events.md).
#
# Nanoseconds, pid and $RANDOM: unique within a machine without reaching for
# uuidgen, which is not everywhere. `date +%s%N` prints a literal N where it is
# not GNU date, so that case falls back rather than minting a shared id.
_redlog_new_command_id() {
  _redlog_mint_command_id
  printf '%s' "$_redlog_id"
}

# The same id, left in `_redlog_id` instead of printed: `$(…)` around the
# function above is a fork, and with `date` inside it a second process, on
# every command. A shell with EPOCHREALTIME (zsh with zsh/datetime, bash 5)
# has the clock itself and starts nothing; its fraction is padded or cut to the
# nine digits `date +%s%N` prints, so the id keeps one shape whichever clock
# minted it. A locale that writes the fraction with a comma is not that shape
# and goes to `date`, as every shell did before.
_redlog_mint_command_id() {
  local stamp
  if [[ -z "${EPOCHREALTIME:-}" && -n "${_REDLOG_OUTBOX_EPOCH0:-}" ]] && _redlog_outbox_ready; then
    # bash 3.2 with the outbox (#25): no `date` on the hot path. The id is a
    # name, never read back as a time, so the clock the shell has (seconds)
    # and a counter for the nine digits keep its shape and its order.
    _REDLOG_ID_SEQ=$(( ${_REDLOG_ID_SEQ:-0} + 1 ))
    stamp="$(( _REDLOG_OUTBOX_EPOCH0 + SECONDS ))00000000$_REDLOG_ID_SEQ"
    _redlog_id="${stamp:0:10}${stamp:${#stamp}-9}-$$-${RANDOM:-0}"
    return 0
  fi
  _redlog_ns_stamp
  stamp=$_redlog_ns
  case "$stamp" in
    ''|*N*) stamp="$(date +%s)${RANDOM:-0}" ;;
  esac
  _redlog_id="$stamp-$$-${RANDOM:-0}"
}

# What `date +%s%N` prints, in `_redlog_ns`, without the process where the
# shell has the clock (see above). Where it does not, it is `date`'s answer as
# it was, a literal N included.
_redlog_ns_stamp() {
  local now="${EPOCHREALTIME:-}" frac
  if [[ "$now" == [0-9]*.[0-9]* && "$now" != *[!0-9.]* ]]; then
    frac="${now#*.}000000000"
    _redlog_ns="${now%%.*}${frac:0:9}"
  else
    _redlog_ns=$(date +%s%N 2>/dev/null)
  fi
}

# How many `*.json` files wait in the spool, in `_redlog_count`: the number
# `find DIR -maxdepth 1 -name '*.json' | wc -l` gave, which was three
# processes on every spooled event. Dot files count, as they did for find, and
# case matters, whatever the operator's glob options say. zsh counts in this
# shell with its options reset for the function alone; bash counts in a
# subshell, so nothing it sets can outlive the count.
_redlog_count_waiting() {
  if [[ -n "${ZSH_VERSION:-}" ]]; then
    # -R: every option, not only the emulation's own — `emulate -L zsh`
    # alone leaves an operator's NO_CASE_GLOB in force.
    emulate -LR zsh
    setopt nullglob globdots
    local -a waiting
    # `oN`: unsorted. Sorting thousands of names in a UTF-8 locale cost more
    # than the processes this replaced (measured: ~140 ms at 5000). In `eval`
    # because bash reads this file too, and a glob qualifier does not parse.
    eval 'waiting=( "$1"/*.json(oN) )'
    _redlog_count=${#waiting[@]}
  else
    # LC_ALL=C for the same reason: bash always sorts a glob, and collating
    # is what made it slow. Byte order matches `*.json` exactly as find did.
    _redlog_count=$(LC_ALL=C; unset GLOBIGNORE; shopt -s nullglob dotglob; shopt -u nocaseglob failglob 2>/dev/null
      set +f; waiting=( "$1"/*.json ); printf '%s' "${#waiting[@]}")
  fi
}

# A relayed command's working directory, `redlog-relay.<shell pid>.<random>` in
# $TMPDIR, is removed by the shell at the next prompt. A shell killed while the
# command runs never gets there, and the directories piled up (#296: 3,776, 55 MB,
# on one box). A shell cannot clean up after its own SIGKILL, so the next shell
# does, once, as the hook loads.
#
# A directory goes only when its owner is known to be gone:
#   - the pid in the name is not a process (`kill -0`), or
#   - the name carries no pid (the form zsh used to make), no running process
#     names the directory — the relay is started with `--dir <it>` — and it is
#     older than a minute, so one a shell has just made and not yet handed to
#     its relay is left alone.
# Only this user's directories, and only real directories, are considered.
# `kill -0` also fails for a pid that is alive but not ours, which for a
# directory of ours means the pid was reused after its owner died.
_redlog_sweep_relay_dirs() {
  local tmp="${TMPDIR:-/tmp}" dir name owner procs
  tmp=${tmp%/}
  procs=$(ps -eo args= 2>/dev/null)
  find "$tmp" -maxdepth 1 -type d -user "$(id -u)" \
    \( -name 'redlog-relay.*.*' -o \( -name 'redlog-relay.*' -mmin +1 \) \) 2>/dev/null |
  while IFS= read -r dir; do
    name=${dir##*/}
    case "$name" in *[!A-Za-z0-9.-]*) continue ;; esac
    owner=${name#redlog-relay.}
    case "$owner" in
      *.*) owner=${owner%%.*} ;;
      *) owner="" ;;
    esac
    case "$owner" in
      '') [[ -n "$procs" && "$procs" != *"$dir"* ]] || continue ;;
      *[!0-9]*) continue ;;
      *) kill -0 "$owner" 2>/dev/null && continue ;;
    esac
    rm -rf "$dir" 2>/dev/null
  done
}

# Where the active project's identity lives. Paths into the RedLog directory
# belong here rather than in an adapter: `shell-adapter-boundaries.test.ts`
# holds that line, and it is the reason every POSIX adapter emits the same
# contract instead of each one knowing its own layout.
_redlog_identity_file() {
  _redlog_identity_path
  printf '%s' "$_redlog_path"
}

# The same path in `_redlog_path`, for a caller on the per-command path, where
# `$(_redlog_identity_file)` would be a fork for a string.
_redlog_identity_path() {
  _redlog_path="${_REDLOG_DIR:-${HOME:-}/.redlog}/active-identity.json"
}

_redlog_is_running() {
  [[ -n "${_REDLOG_DIR:-}" ]] || { _REDLOG_DIR=$(_redlog_resolve_dir) || return 1; export _REDLOG_DIR; }
  [[ -f "$_REDLOG_DIR/api-port" ]] && [[ -f "$_REDLOG_DIR/api-token" ]]
}

# A whole file into `_redlog_text`, with its trailing newlines removed — what
# `$(<file)` gives — by the `read` builtin. bash forks for `$(<file)` (zsh does
# not), and this runs twice an event. Fails, leaving it empty, when the file
# cannot be read.
#
# bash 3.2 reads `-d ''` one byte per system call and a line 128 bytes at a
# time, so there it goes by lines (#25).
_redlog_read_text() {
  if [[ -z "${_REDLOG_BASH32:-}" ]]; then _redlog_read_to_nul "$1"; return; fi
  local _redlog_row=""
  _redlog_text=""
  {
    while IFS= read -r _redlog_row; do _redlog_text+=$_redlog_row$'\n'; done <"$1"
  } 2>/dev/null
  _redlog_text+=$_redlog_row
  [[ -r "$1" ]] || return 1
  while [[ "$_redlog_text" == *$'\n' ]]; do _redlog_text=${_redlog_text%$'\n'}; done
  return 0
}

# The same up to a NUL, for a file that this shell wrote one into.
_redlog_read_to_nul() {
  _redlog_text=""
  { IFS= read -r -d '' _redlog_text <"$1"; } 2>/dev/null
  [[ -r "$1" ]] || return 1
  while [[ "$_redlog_text" == *$'\n' ]]; do _redlog_text=${_redlog_text%$'\n'}; done
  return 0
}

# A terminal that loads while RedLog is running with a project open (its port
# and token files and a project identity are all there) is recording from the
# start, so a loss before its first delivered command is said (coordinator
# decision, 2026-12-27). Called once by each adapter as it loads. Files only:
# nothing is asked of RedLog.
_redlog_mark_recording_at_load() {
  [[ -z "${_REDLOG_RECORDED:-}" ]] || return 0
  _redlog_is_running && _redlog_has_project && { _REDLOG_RECORDED=1; export _REDLOG_RECORDED_PID=$$; }
  return 0
}

# The same identity check gates live relay and spooling.
_redlog_has_project() {
  local _redlog_path _redlog_text
  _redlog_identity_path
  _redlog_read_text "$_redlog_path" && [[ "$_redlog_text" == *'"engagementId"'* ]]
}

# Whether a terminal state file says this terminal records: what
# `grep -q '"recording"[[:space:]]*:[[:space:]]*true' FILE` answered, without
# starting grep, which both adapters did at every command. grep reads lines,
# so a newline is not space to it; here it becomes `|`, which the pattern
# cannot match either, so a match cannot cross a line.
# zsh's `=~` sets MATCH and match; they are made local so it creates nothing.
_redlog_state_records() {
  local re='"recording"[[:space:]]*:[[:space:]]*true' MATCH MBEGIN MEND
  local -a match mbegin mend
  _redlog_read_text "$1" || return 1
  _redlog_text=${_redlog_text//$'\n'/|}
  [[ "$_redlog_text" =~ $re ]]
}

# FR-010, for both adapters. The dangerous outcome is not a missing command —
# it is a command from engagement A filed under engagement B, which is a lie in
# a document a client reads, written by the tool whose whole job is to be
# believable. Every event carries whatever identity the file holds when it is
# sent, and RedLog accepts any event that names the project it has open, so a
# terminal left open across a switch would write into the new project unless
# it stops itself first.
#
# RedLog rewrites the identity file when the operator opens another project.
# The adapter calls this before each command line; it compares a stamp of the
# file with the one it saw last, and only a changed stamp pays for the relay
# call that compares the pinned engagement with the current one. The relay
# then marks this terminal stopped, `project-switched`, and nothing — not
# `redlog start` — undoes that (redlog-relay.py, `apply_terminal_action`).
#
# The stamp is `_redlog_identity_stamp`'s, left in `_redlog_stamp`: the file's
# contents, read by the `read` builtin, so the common case costs an open and
# no process. Contents rather than an mtime because bash 3.2 has no builtin
# that reads one, and `stat` is a process with two incompatible spellings
# (BSD, GNU). The zsh adapter replaces the stamp with `zstat`'s mtime, which
# is also a builtin there. An empty read is a file being rewritten (RedLog
# truncates, then writes) and is not a stamp.
_redlog_identity_stamp() {
  local file="${_REDLOG_DIR:-$HOME/.redlog}/active-identity.json"
  _redlog_stamp=""
  [[ -f "$file" ]] || return 1
  # Ends at EOF, which is `read`'s status 1; what it read is the answer.
  { IFS= read -r -d '' _redlog_stamp <"$file"; } 2>/dev/null
  [[ -n "$_redlog_stamp" ]]
}

_redlog_check_project() {
  # RedLog owns and rotates its built-in panes' enrollment. External shells
  # keep the stop-on-switch pin; they must never be silently rebound.
  [[ "${REDLOG_TERMINAL:-}" == "1" ]] && return 0
  _redlog_identity_stamp || return 0
  [[ "$_redlog_stamp" == "${_REDLOG_IDENTITY_SEEN:-}" ]] && return 0
  # The first sight of the file is the pin itself, not a switch. The adapter
  # seeds the stamp as it loads, so arriving here means this terminal loaded
  # with no project open and is adopted by the one RedLog opened since: said
  # at the next prompt (`_redlog_announce_adoption`). The state written at load
  # names no project, so the adoption is written into it here — the pin that
  # `redlog status` reports and a later switch is measured against. Once per
  # shell: the stamp is never empty again.
  if [[ -z "${_REDLOG_IDENTITY_SEEN:-}" ]]; then
    _REDLOG_IDENTITY_SEEN=$_redlog_stamp
    _REDLOG_ADOPTED=1
    _redlog_state --action adopt >/dev/null
    return 0
  fi
  _REDLOG_IDENTITY_SEEN=$_redlog_stamp

  local after pinned
  after=$(_redlog_state --action project)
  [[ "$after" == *project-switched* ]] || return 0
  [[ -n "${_REDLOG_ANNOUNCED_SWITCH:-}" ]] && return 0
  _REDLOG_ANNOUNCED_SWITCH=1

  # The pin is never updated, so the state still names the project whose work
  # just stopped. The row lands in whichever project RedLog has open now —
  # that is where someone wondering why this terminal went quiet will be
  # looking — and it names the old one explicitly rather than letting the
  # attribution speak for it. Cut out by expansion, not `=~`: the capture
  # lands in BASH_REMATCH in bash and in `match` in zsh, depending on options.
  pinned=${after#*\"engagementId\":}
  pinned=${pinned#"${pinned%%[![:space:]]*}"}
  case "$pinned" in
    \"*) pinned=${pinned#\"}; pinned=${pinned%%\"*} ;;
    *) pinned="" ;;
  esac
  # `pinned` is cut from the relay's JSON, so it is already escaped.
  local sid
  _redlog_json_escape "$_REDLOG_SESSION_ID"; sid=$_redlog_json
  _redlog_send_event "session_end" "" \
    "{\"session_id\":\"$sid\",\"reason\":\"project-switched\",\"engagement_id\":\"$pinned\",\"source\":\"$_REDLOG_EVENT_SOURCE\"}"
  printf '%s\n' "[redlog] the project changed — this terminal stopped recording; open a new terminal for the new project" >&2
}

# A JSON string's body, for input already known to be printable ASCII, where a
# backslash and a double quote are the only two characters that need escaping.
# The result is left in `_redlog_json` rather than printed: capturing stdout is
# a fork, and not forking is what this is for.
_redlog_json_quote() {
  local s="$1"
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  _redlog_json=$s
}

# The same, for any string the operator controls — a working directory, a
# terminal id — which the adapters splice into an event's `extra` by hand. A
# directory named with a tab put a raw tab inside a JSON string, the python
# builder's `json.loads` refused it, and both events of every command run
# there were dropped without a word. Control characters are written as JSON
# escapes; everything else, UTF-8 or not, is left as bytes for the builders,
# which decide what an invalid sequence becomes (`_redlog_build_payload_fast`).
#
# No process: a string without a control character, the usual case, is the two
# substitutions above; one with them is walked a control character at a time.
_redlog_json_escape() {
  # Nothing to escape, as in most paths and every id. Before `LC_ALL`, which
  # costs more than the rest of this (#25). A letter that is not ASCII may pass
  # where the locale sorts it among these; it would be left as it is below too.
  case "$1" in *[!A-Za-z0-9\ ./_:=,@%+-]*) ;; *) _redlog_json=$1; return 0 ;; esac
  local LC_ALL=C
  local s="$1" out="" head c n
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  while [[ "$s" == *[[:cntrl:]]* ]]; do
    head=${s%%[[:cntrl:]]*}
    s=${s#"$head"}
    c=${s%"${s#?}"}
    s=${s#?}
    case "$c" in
      $'\t') c='\t' ;;
      $'\n') c='\n' ;;
      $'\r') c='\r' ;;
      *) printf -v n '%d' "'$c"; printf -v c '\\u%04x' "$n" ;;
    esac
    out+="$head$c"
  done
  _redlog_json=$out$s
}

# Whether a string is well-formed UTF-8, without a process. Each well-formed
# sequence (the table in Unicode §3.9: no overlongs, no surrogates, nothing past
# U+10FFFF) is replaced by an ASCII byte, which cannot start or finish another
# match; any byte above 0x7F left over was not part of one.
_REDLOG_U8_SEQS=(
  $'\xf0[\x90-\xbf][\x80-\xbf][\x80-\xbf]'
  $'[\xf1-\xf3][\x80-\xbf][\x80-\xbf][\x80-\xbf]'
  $'\xf4[\x80-\x8f][\x80-\xbf][\x80-\xbf]'
  $'\xe0[\xa0-\xbf][\x80-\xbf]'
  $'[\xe1-\xec\xee\xef][\x80-\xbf][\x80-\xbf]'
  $'\xed[\x80-\x9f][\x80-\xbf]'
  $'[\xc2-\xdf][\x80-\xbf]'
)
_redlog_utf8_ok() {
  local LC_ALL=C
  # zsh treats an expanded variable as a pattern only under GLOB_SUBST.
  [[ -n "${ZSH_VERSION:-}" ]] && setopt localoptions globsubst
  local s="$1" seq
  for seq in "${_REDLOG_U8_SEQS[@]}"; do
    s=${s//$seq/x}
  done
  [[ "$s" != *[^\ -~]* ]]
}

# Adapter identity is process-local; $SHELL describes the login shell.
# Resolve direct uses of this shared file from the running interpreter, and
# leave the result in a variable to avoid a fork on every event (#325).
_redlog_adapter_shell() {
  local name="${_REDLOG_ADAPTER_SHELL:-}"
  if [[ -z "$name" ]]; then
    if [[ -n "${ZSH_VERSION:-}" ]]; then
      name=zsh
    elif [[ -n "${BASH_VERSION:-}" ]]; then
      name=bash
    fi
  fi
  _redlog_shell="${name:-unknown}"
}

# Which tools this shell's PATH reaches, written by `redlog-relay.py detect` for
# RedLog to display (#499). Called once per shell, at its first prompt, by the
# adapter: the rc line that sources the hook is appended at install, so any PATH
# line a later installer adds comes after it and is only in effect by then.
# Behind the prompt and silent; what it finds changes nothing the adapter does.
#
# Only while RedLog is reachable and this shell is recording: after `redlog stop`
# RedLog writes nothing new for it. The flag is set here, once a report has
# actually started, so a shell that begins stopped reports at its first prompt
# after `redlog start`.
_redlog_report_tools() {
  _redlog_is_running || return 0
  _redlog_is_recording || return 0
  _REDLOG_TOOLS_REPORTED=1
  _redlog_adapter_shell
  ( python3 "$_REDLOG_RELAY" detect --home "${_REDLOG_DIR%/*}" --session "${_REDLOG_SESSION_ID:-}" \
      --shell "$_redlog_shell" </dev/null >/dev/null 2>&1 & )
}

# The event payload, written without starting a process (#288). Returns 1 —
# writing nothing it would want kept — whenever it cannot be sure the JSON is
# what the python builder in `_redlog_send_event` would have produced, and the
# caller then runs that one. So this is only ever the fast case, never the
# other behaviour: it declines
#
#   - a command, subtype, shell name or terminal id that is not printable ASCII.
#     Anything else needs real escaping or decoding, and a Chinese command is
#     exactly the one that must not be mangled;
#   - an `extra` that is large or holds a control character. A command_end
#     carries bodies up to megabytes, and the pattern removals below are not
#     built for that; a control character is JSON that is invalid, or
#     pretty-printed, and python is the one that knows which;
#   - an `extra` that is not one `{...}` object;
#   - no EPOCHREALTIME (bash before 5, zsh without zsh/datetime), because the
#     time has to be when the command ran and `date` is not portable to
#     milliseconds;
#   - an identity file that is not one flat object, or holds non-ASCII.
_redlog_build_payload_fast() {
  local subtype="$1" command="$2" extra="$3" out="$4"
  # Bytewise. In a UTF-8 locale `[^ -~]` is a range of characters, and the
  # test means something else.
  local LC_ALL=C
  # `$5` is the adapter's identity, passed in so this builder and the python
  # one below are given the same answer by the same caller (#325). It resolves
  # its own when called without one, which is how shell-common.sh sourced on
  # its own — and the tests that do that — still record the running shell.
  local shell_name="${5:-}"
  if [[ -z "$shell_name" ]]; then
    _redlog_adapter_shell
    shell_name="$_redlog_shell"
  fi
  local tid="${REDLOG_TERMINAL_ID:-${_REDLOG_SESSION_ID:-}}"
  # Which WSL distro this shell is in. The renderer's connection check matches
  # on it, so two distros that both run bash cannot verify each other.
  local wsl="${WSL_DISTRO_NAME:-}"
  local pane="${_REDLOG_TMUX_PANE:-}" ttarget="${_REDLOG_TMUX_TARGET:-}"

  [[ "$subtype$command$shell_name$tid$wsl$ttarget" == *[^\ -~]* ]] && return 1
  (( ${#command} + ${#extra} > 32768 )) && return 1
  [[ "$extra" == *[[:cntrl:]]* ]] && return 1
  # Bytes that are not UTF-8 (a directory named in another encoding) go to
  # python, which writes U+FFFD for each bad sequence. Copied as they are, the
  # body would not be text, and what became of them would be the receiver's
  # choice.
  if [[ "$extra" == *[^\ -~]* ]]; then
    _redlog_utf8_ok "$extra" || return 1
  fi

  # WHEN the command ran, not when someone next looked (Domain Invariant #8):
  # the same millisecond epoch the python builder takes with time.time().
  local now="${EPOCHREALTIME:-}" ms
  if [[ "$now" == [0-9]*.[0-9]* ]]; then
    local frac="${now#*.}"
    (( ${#frac} >= 3 )) || return 1
    ms="${now%.*}${frac:0:3}"
  else
    # No clock in the shell: bash before 5, which is what macOS ships. One
    # `date` is a fraction of the python3 this would otherwise hand over to,
    # with a temporary directory made and removed around it — three
    # processes and ~45 ms, twice a command. Only a `date` that prints
    # nanoseconds will do; one that prints a literal N (older BSD date) is
    # still the python builder's.
    now=$(date +%s%N 2>/dev/null)
    [[ -n "$now" && "$now" != *[!0-9]* && ${#now} -ge 16 ]] || return 1
    ms=${now:0:${#now}-6}
  fi

  local inner=""
  if [[ -n "$extra" ]]; then
    local t="${extra#"${extra%%[![:space:]]*}"}"
    t="${t%"${t##*[![:space:]]}"}"
    if [[ -n "$t" ]]; then
      [[ "$t" == \{*\} ]] || return 1
      inner="${t#\{}"
      inner="${inner#"${inner%%[![:space:]]*}"}"
      # `{}` has nothing to merge, and `,}` is not JSON.
      [[ "$inner" == "}" ]] && inner=""
    fi
  fi

  # Same file the python builder reads, and embedded under the same condition:
  # it names an engagement. Anything but one flat object goes to python.
  local ident="" idfile="${_REDLOG_DIR:-${HOME:-}/.redlog}/active-identity.json"
  if [[ -s "$idfile" ]]; then
    # In braces: a redirect on the assignment alone does not cover the shell's
    # own "permission denied" from `$(<file)`, which is the shell's message and
    # would land in the operator's terminal.
    { ident=$(<"$idfile"); } 2>/dev/null
    ident=${ident//$'\n'/}
    ident=${ident//$'\r'/}
    if [[ "$ident" == *'"engagementId"'* ]]; then
      local braces=${ident//[^\{\}]/}
      [[ "$ident" == \{*\} && "$braces" == '{}' ]] || return 1
      [[ "$ident" == *[^\ -~]* ]] && return 1
    else
      ident=""
    fi
  fi

  local body='{"agent_type":"shell","data":{"subtype":"'
  _redlog_json_quote "$subtype";    body+="$_redlog_json"'","command":"'
  _redlog_json_quote "$command";    body+="$_redlog_json"'","shell":"'
  _redlog_json_quote "$shell_name"; body+="$_redlog_json"'","pid":'"$$"',"source_timestamp":'"$ms"
  [[ "${REDLOG_TERMINAL:-}" == "1" ]] && body+=',"source":"builtin-terminal"'
  if [[ -n "$tid" ]]; then
    _redlog_json_quote "$tid"; body+=',"terminalId":"'"$_redlog_json"'"'
  fi
  if [[ -n "$wsl" ]]; then
    _redlog_json_quote "$wsl"; body+=',"wsl_distro":"'"$_redlog_json"'"'
  fi
  # `_redlog_tmux_pin` has checked both: `%<digits>`, and one printable line.
  [[ -n "$pane" ]] && body+=',"tmux_pane":"'"$pane"'"'
  if [[ -n "$ttarget" ]]; then
    _redlog_json_quote "$ttarget"; body+=',"tmux_target":"'"$_redlog_json"'"'
  fi
  if [[ -n "$inner" ]]; then body+=",$inner"; else body+='}'; fi
  [[ -n "$ident" ]] && body+=',"_identity":'"$ident"
  body+='}'
  # Left in `_redlog_payload` as well: the sender passes no file and takes it
  # from there, so a delivered event needs no temporary file at all.
  _redlog_payload=$body
  [[ -z "$out" ]] || printf '%s' "$body" > "$out" 2>/dev/null
}

# Bash 3.2 can leave a completed job for a foreground process run inside
# DEBUG. A command substitution keeps it out of that job table. Exec replaces
# the substitution process, so running an external still takes one fork.
_redlog_transport_exec() {
  if [[ -n "${_redlog_bash32_debug:-}" ]]; then
    local unused
    { unused=$(exec "$@" >&3 3>&-); } 3>&1
  else
    "$@"
  fi
}

# curl with the bearer token supplied as a config, never as an argument (#489).
# $1 is the token; the rest are curl's arguments, and stdin goes to curl as it
# is, so the body can still be `--data-binary @-`.
#
# Where the shell has /dev/fd the config is a here-string on descriptor 4 and
# curl is given `-K /dev/fd/4`: no file is made and no process is started.
# Native Windows curl cannot open /dev/fd, so under Git Bash / Cygwin the
# config is a file beside the token file, named for this shell and given in
# Windows spelling (an MSYS path is what #345 was about), and emptied once
# curl has returned. Emptied, not removed: `rm` is a process, and under Git
# Bash a process is ~85 ms on the operator's prompt. The directory is the
# operator's own, as the token file's is.
_redlog_curl_authed() {
  local token="$1" conf
  shift
  token=${token//\\/\\\\}
  token=${token//\"/\\\"}
  conf="header = \"Authorization: Bearer $token\""
  case "${OSTYPE:-}" in
    cygwin*|msys*|win32*)
      local rc
      if [[ -z "${_REDLOG_CURL_CONF:-}" ]]; then
        # `pwd -W` is the Windows spelling of the directory: /tmp and /home are
        # mounts that native curl cannot resolve, and only the shell knows
        # where they point. One subshell, the first time.
        local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}" win
        win=$(cd "$dir" 2>/dev/null && pwd -W 2>/dev/null) || win=$dir
        _REDLOG_CURL_CONF="$win/.curl-auth.$$"
      fi
      printf '%s\n' "$conf" > "$_REDLOG_CURL_CONF" || return 1
      _redlog_transport_exec curl -K "$_REDLOG_CURL_CONF" "$@"
      rc=$?
      : > "$_REDLOG_CURL_CONF"
      return $rc ;;
    *)
      _redlog_transport_exec curl -K /dev/fd/4 "$@" 4<<<"$conf" ;;
  esac
}

# POST one payload, read from stdin, to the running RedLog. stdin rather than
# `@file`: bash opens the file itself, so the path never reaches a native
# Windows curl, which cannot resolve an MSYS path like /tmp/x when
# MSYS_NO_PATHCONV=1 (or an MSYS2_ARG_CONV_EXCL covering "@") turns argument
# conversion off (#345). It stays out of argv, so the 128 KiB limit does not
# apply either.
#
# The bearer token does not travel in argv either: a process listing shows the
# argument vector of every process to every user on the host (#489). stdin is
# the body, so the token reaches curl as a config file (`_redlog_curl_authed`).
#
# The send is synchronous, on purpose: the notice at the next prompt reports
# what happened to the command that just ended (`_REDLOG_UNSAVED`), and a send
# in the background could only report it a prompt late. So what bounds the
# prompt is the deadline. A refused connection — RedLog not running — fails at
# once; a RedLog that accepts and never answers costs the whole deadline, on
# each of a command's two events. `$3` is that deadline: an event the shell
# built itself is at most a few KB, and gets 1 s; a body the python builder
# wrote, up to megabytes, keeps 2 s.
_redlog_post() {
  # The reply file ($4) is a branch, not `${4:+-o "$4"}`: zsh does not split
  # that into two words.
  if [[ -n "${4:-}" ]]; then
    _redlog_curl_authed "$2" --noproxy '*' -sf -X POST "http://${_REDLOG_HOST}:$1/api/events" \
      -H "Content-Type: application/json" \
      --data-binary @- \
      --connect-timeout 1 --max-time "${3:-2}" -o "$4" >/dev/null 2>&1
  else
    _redlog_curl_authed "$2" --noproxy '*' -sf -X POST "http://${_REDLOG_HOST}:$1/api/events" \
      -H "Content-Type: application/json" \
      --data-binary @- \
      --connect-timeout 1 --max-time "${3:-2}" >/dev/null 2>&1
  fi
}

# Where a command_start's reply is written: a file in the RedLog directory, so
# the shell can read it with `read` and start nothing. Native curl on Windows
# needs the Windows spelling of that directory, as `.curl-auth.$$` does.
_redlog_reply_path() {
  local dir="$1"
  case "${OSTYPE:-}" in
    cygwin*|msys*|win32*)
      if [[ -z "${_REDLOG_REPLY_DIR:-}" ]]; then
        # `.curl-auth.$$` lives in the same directory; when a send has already
        # resolved it, that answer is reused and no subshell is started.
        if [[ -n "${_REDLOG_CURL_CONF:-}" ]]; then
          _REDLOG_REPLY_DIR=${_REDLOG_CURL_CONF%/*}
        else
          local win
          win=$(cd "$dir" 2>/dev/null && pwd -W 2>/dev/null) || win=$dir
          _REDLOG_REPLY_DIR=$win
        fi
      fi
      _redlog_reply="$_REDLOG_REPLY_DIR/.reply.$$" ;;
    *) _redlog_reply="$dir/.reply.$$" ;;
  esac
}

# A command_start the server answered with `{"scope_excluded":"<target>",...`
# names a target the project's scope explicitly excludes. Only a plain host-like
# value is taken: it is printed to the operator's terminal. The file is emptied
# so a later send cannot be read as this one's answer.
_redlog_take_scope_reply() {
  local line="" target
  # Only the head is read. The answer is the whole stored event, and a pasted
  # script makes it megabytes: reading the line cost zsh 400 ms per MB at the
  # prompt. The key, a 253-character value and its quote fit in 300.
  if [[ -n "${ZSH_VERSION:-}" ]]; then
    { IFS= read -r -k 300 -u 0 line <"$1"; } 2>/dev/null
  else
    { IFS= read -r -n 300 line <"$1"; } 2>/dev/null
  fi
  # `>|`, because under noclobber `>` refuses a file that exists and the event
  # (the command's text) would stay on disk. The braces carry the redirection
  # of stderr: after `>| "$1"` on the same command it would not cover that file
  # failing to open.
  { : >| "$1"; } 2>/dev/null
  case "$line" in
    '{"scope_excluded":"'*) ;;
    *) return 0 ;;
  esac
  target=${line#'{"scope_excluded":"'}
  target=${target%%\"*}
  [[ -n "$target" && ${#target} -le 253 && "$target" != *[!A-Za-z0-9._:-]* ]] || return 0
  _REDLOG_SCOPE_EXCLUDED=$target
}

# A boundary closes the timeline interval when no exit status was observed.
_redlog_command_boundary() {
  _redlog_json_escape "$1"
  _redlog_send_event "command_boundary" "" \
    "{\"command_id\":\"$_redlog_json\",\"reason\":\"$2\",\"source\":\"$_REDLOG_EVENT_SOURCE\"}"
}

# The replacement shell consumes this before assigning itself a terminal id.
# A normal child has a different PID. A failed exec returns to our prompt,
# where the ticket is cleared and the real status goes out as command_end.
_redlog_offer_exec_boundary() {
  [[ "$_REDLOG_EVENT_SOURCE" == auto-relay && "$_REDLOG_CMD_CLASS" == native ]] || return 0
  case "$1" in
    exec[[:blank:]]*) export _REDLOG_EXEC_PENDING="$$:$_REDLOG_CMD_ID" ;;
  esac
}

_redlog_accept_exec_boundary() {
  [[ -n "${_REDLOG_EXEC_PENDING:-}" ]] || return 0
  local pending=$_REDLOG_EXEC_PENDING
  unset _REDLOG_EXEC_PENDING
  [[ "$pending" == "$$:"* && -n "${_REDLOG_SESSION_ID:-}" ]] || return 0
  _redlog_command_boundary "${pending#*:}" shell-exited
}

# #15: the AI agent tool call whose shell this is, as redlog-agent-cause-env.sh
# set it, joins the event's extra fields as `agent_cause`. Identifiers only,
# checked here, so the JSON needs no escaping and both payload builders write
# the same thing. Anything else, or no cause, leaves the extra as it was.
_redlog_with_cause() {
  _redlog_extra=$1
  local id="${REDLOG_CAUSE_ID:-}" sess="${REDLOG_CAUSE_SESSION:-}" agent="${REDLOG_CAUSE_AGENT:-}"
  [[ -n "$id" && -n "$sess" && "$agent" == claude-code ]] || return 0
  [[ "$id$sess" == *[!A-Za-z0-9_-]* ]] && return 0
  (( ${#id} <= 128 && ${#sess} <= 128 )) || return 0
  local cause="\"agent_cause\":{\"agent\":\"$agent\",\"session_id\":\"$sess\",\"tool_use_id\":\"$id\"}"
  local lead="${_redlog_extra%%[! ]*}"
  local body="${_redlog_extra#"$lead"}"
  local rest="${body#\{}"
  if [[ -z "$body" ]]; then
    _redlog_extra="{$cause}"
  elif [[ "$rest" != "$body" ]]; then
    # `{}` and `{ }` have no field to put a comma before.
    if [[ "${rest// /}" == "}" ]]; then _redlog_extra="{$cause}"
    else _redlog_extra="{$cause,$rest"; fi
  fi
}

# --- The outbox: the hot path and the cold path (#25, ARCHITECTURE §4) ---
#
# On the operator's prompt the hook only writes. Each event goes to this
# shell's outbox, `<redlog dir>/outbox/<pid>.<random>.<gen>.log`, as one frame
# appended with the shell's own `printf`: no process, no network, no python.
# One sender per shell, `redlog-relay.py sender`, started once as the hook
# loads, reads the outbox and does what used to be done on the prompt: builds
# the JSON, POSTs it, keeps it in `pending/` when RedLog cannot take it, drops
# it with no project open, builds a relayed command's `command_end` from the
# relay's part file and removes the relay's directory. The frame format is
# documented beside the sender.
#
# What the prompt says about a send — a dropped event, a target the scope
# excludes — is what the sender wrote to `<base>.status`, read here with
# `read` at the next prompt. The scope notice waits up to 5 ms for the
# command's start to be answered; a command faster than RedLog's answer gets
# its notice at the prompt after.
#
# Without a sender (no python3, a relay too old to have one, Git Bash, or
# REDLOG_SENDER=off) every event is sent on the prompt as before, by the code
# below this block.
# Kept when the file is sourced again in the same shell, so a second load
# does not start a second sender; not exported, so a child shell starts its own.
_REDLOG_OUTBOX=${_REDLOG_OUTBOX:-} _REDLOG_OUTBOX_FILE=${_REDLOG_OUTBOX_FILE:-} _REDLOG_OUTBOX_BASE=${_REDLOG_OUTBOX_BASE:-}
_REDLOG_OUTBOX_GEN=${_REDLOG_OUTBOX_GEN:-0} _REDLOG_OUTBOX_BYTES=${_REDLOG_OUTBOX_BYTES:-0}
_REDLOG_OUTBOX_SEQ=${_REDLOG_OUTBOX_SEQ:-0} _REDLOG_OUTBOX_ACKED=${_REDLOG_OUTBOX_ACKED:-0}
_REDLOG_OUTBOX_OK_SEEN=${_REDLOG_OUTBOX_OK_SEEN:-0} _REDLOG_OUTBOX_DROP_SEEN=${_REDLOG_OUTBOX_DROP_SEEN:-0}
_REDLOG_OUTBOX_SCOPE_SEEN=${_REDLOG_OUTBOX_SCOPE_SEEN:-0} _REDLOG_SENDER_PID=${_REDLOG_SENDER_PID:-}
_REDLOG_OUTBOX_RESTARTS=${_REDLOG_OUTBOX_RESTARTS:-0} _REDLOG_OUTBOX_EPOCH0=${_REDLOG_OUTBOX_EPOCH0:-}
_REDLOG_OUTBOX_START_SEQ=${_REDLOG_OUTBOX_START_SEQ:-0} _REDLOG_OUTBOX_BEHIND=""
_REDLOG_RELAY_HANDED="" _redlog_us=0
# What a relayed command's end hands the sender in place of a body: set by the
# adapter for one `_redlog_send_command_end`, consumed by the send.
_REDLOG_SEND_RELAY_DIR="" _REDLOG_SEND_FINISH=""
# A frame's fields, in the sender's order (OUTBOX_FIELDS in redlog-relay.py).
_REDLOG_OUTBOX_NFIELDS=17
# Above this many frames the sender has not taken, an event is dropped and
# the prompt says RedLog is not reachable: loss over disk fill, as the spool.
_REDLOG_OUTBOX_CAP=5000
# A segment is closed for a new one past this many bytes, so a long-lived
# shell's outbox does not grow without end: the sender removes each segment it
# has finished.
_REDLOG_OUTBOX_SEGMENT=4194304

# Starts this shell's sender and, once it has said it is up, points the hot
# path at the outbox. Called once by each adapter as it loads; `$1` is the
# sender's process id when only the wait for it is left to do (the adapters
# start it before their own python3 so the two start-ups overlap).
_redlog_outbox_spawn() {
  case "${OSTYPE:-}" in cygwin*|msys*|win32*) return 1 ;; esac
  [[ "${REDLOG_SENDER:-}" == off ]] && return 1
  local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}" base
  [[ -d "$dir" ]] || return 1
  [[ -z "${_REDLOG_OUTBOX_BASE:-}" ]] && _redlog_outbox_adopt && return 0
  if [[ -z "${_REDLOG_OUTBOX_BASE:-}" ]]; then
    [[ -d "$dir/outbox" ]] || mkdir -m 700 -p "$dir/outbox" 2>/dev/null || return 1
    base="$dir/outbox/$$.${RANDOM}${RANDOM}"
    ( umask 077; : >>"$base.0.log" ) 2>/dev/null || return 1
    _REDLOG_OUTBOX_BASE=$base
  fi
  base=$_REDLOG_OUTBOX_BASE
  _REDLOG_SENDER_PID=$(
    python3 "$_REDLOG_RELAY" sender --spool "$base" --redlog-dir "$dir" --owner $$ \
      </dev/null >/dev/null 2>&1 &
    echo $!
  )
  [[ -n "$_REDLOG_SENDER_PID" ]]
}

# `exec zsh` and the like: the same process, a new shell, and the old shell's
# events still in its outbox. A second outbox with its own sender would race
# the first, and the new shell's `command_boundary` for the replaced line could
# reach RedLog before that line's `command_start`. So a shell whose process
# wrote an outbox before it carries on writing that one, behind what is there,
# and keeps its sender. Told apart by the pid in the name: a child shell
# inherits the same variables and is a different process.
_redlog_outbox_adopt() {
  local base=${_REDLOG_OUTBOX_XBASE:-} pid=${_REDLOG_OUTBOX_XPID:-} seq=${_REDLOG_OUTBOX_XSEQ:-0} gen=${_REDLOG_OUTBOX_XGEN:-0}
  [[ -n "$base" && -n "$pid" ]] || return 1
  local name=${base##*/}
  [[ "${name%%.*}" == "$$" && -s "$base.status" ]] || return 1
  [[ "$seq" == [0-9]* && "$seq" != *[!0-9]* && "$gen" == [0-9]* && "$gen" != *[!0-9]* ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  # A segment of its own: the sender reads the old one to its end first.
  local next="$base.$(( gen + 1 )).log"
  ( umask 077; : >>"$next" ) 2>/dev/null || return 1
  _REDLOG_OUTBOX_BASE=$base _REDLOG_SENDER_PID=$pid
  _REDLOG_OUTBOX_SEQ=$seq _REDLOG_OUTBOX_ACKED=0 _REDLOG_OUTBOX_GEN=$(( gen + 1 )) _REDLOG_OUTBOX_BYTES=0
  # What the old shell already said, it does not say again.
  local line="" s g o ok drop reason sseq target
  { IFS= read -r line <"$base.status"; } 2>/dev/null
  if [[ -n "$line" ]] && read -r s g o ok drop reason sseq target <<<"$line" \
     && [[ "$ok$drop$sseq" != *[!0-9]* ]]; then
    _REDLOG_OUTBOX_OK_SEEN=$ok _REDLOG_OUTBOX_DROP_SEEN=$drop _REDLOG_OUTBOX_SCOPE_SEEN=$sseq
  fi
  return 0
}

# Microseconds since the epoch, in `_redlog_us`, from EPOCHREALTIME (six
# digits of fraction in bash 5, nine in zsh): only for measuring a wait.
_redlog_us_now() {
  local now=$EPOCHREALTIME frac
  frac="${now#*.}000000"
  _redlog_us="${now%%.*}${frac:0:6}"
}

# The sender is up once it has written its status file. Waited for, not
# assumed: a relay older than the sender exits at once, and frames written
# for it would never be read. At most two seconds, as the hook loads.
_redlog_outbox_await() {
  local base=${_REDLOG_OUTBOX_BASE:-} i=0
  [[ -n "$base" && -n "$_REDLOG_SENDER_PID" ]] || return 1
  while [[ ! -s "$base.status" ]]; do
    kill -0 "$_REDLOG_SENDER_PID" 2>/dev/null || return 1
    (( i++ >= 200 )) && return 1
    if [[ -n "${ZSH_VERSION:-}" ]] && (( $+builtins[zselect] )); then zselect -t 1
    else sleep 0.01 2>/dev/null || return 1
    fi
  done
  _REDLOG_OUTBOX=$base
  _REDLOG_OUTBOX_FILE="$base.$_REDLOG_OUTBOX_GEN.log"
  # For a shell this process becomes with `exec` (`_redlog_outbox_adopt`).
  # Exported, so assigning them later updates what it inherits for free.
  export _REDLOG_OUTBOX_XBASE=$base _REDLOG_OUTBOX_XPID=$_REDLOG_SENDER_PID
  export _REDLOG_OUTBOX_XSEQ=$_REDLOG_OUTBOX_SEQ _REDLOG_OUTBOX_XGEN=$_REDLOG_OUTBOX_GEN
  if [[ -z "${EPOCHREALTIME:-}" && -z "$_REDLOG_OUTBOX_EPOCH0" ]]; then
    # bash 3.2: the second this shell started, so SECONDS gives the second of
    # each event without a `date` (see `outbox_payload`).
    _REDLOG_OUTBOX_EPOCH0=$(( $(date +%s 2>/dev/null || echo 0) - SECONDS ))
  fi
  return 0
}

_redlog_outbox_start() {
  if [[ -n "$_REDLOG_OUTBOX" ]] && kill -0 "$_REDLOG_SENDER_PID" 2>/dev/null; then return 0; fi
  _redlog_outbox_spawn && _redlog_outbox_await
}

# Only the shell itself writes its outbox: a subshell (`( … )`, a pipeline
# stage) has the same `$$` and the same variables, and a second writer would
# interleave frames and reuse sequence numbers. It sends the old way.
_redlog_outbox_ready() {
  [[ -n "$_REDLOG_OUTBOX" ]] || return 1
  if [[ -n "${ZSH_VERSION:-}" ]]; then (( ZSH_SUBSHELL == 0 )) || return 1
  else (( BASH_SUBSHELL == 0 )) || return 1
  fi
  return 0
}

# One event into the outbox. `$1` subtype, `$2` command, `$3` extra (the
# event's own fields, a JSON object), `$4` the shell's name. The relay
# directory and `finish` arguments of a relayed end come from
# `_REDLOG_SEND_RELAY_DIR` / `_REDLOG_SEND_FINISH`. Fails, writing nothing,
# when the file cannot be appended to.
_redlog_outbox_put() {
  local LC_ALL=C
  [[ -n "${ZSH_VERSION:-}" ]] && setopt localoptions nomultibyte
  if (( _REDLOG_OUTBOX_SEQ - _REDLOG_OUTBOX_ACKED >= _REDLOG_OUTBOX_CAP )); then
    _REDLOG_UNSAVED=unreachable
    return 0
  fi
  local now="${EPOCHREALTIME:-}" ms="" secs="" ident="" builtin="" cause=""
  if [[ "$now" == [0-9]*.[0-9][0-9][0-9]* && "$now" != *[!0-9.]* ]]; then
    local frac="${now#*.}"
    ms="${now%.*}${frac:0:3}"
  else
    secs=$(( ${_REDLOG_OUTBOX_EPOCH0:-0} + SECONDS ))
  fi
  # The identity as it is now: a switch after this event must not move it.
  local _redlog_text
  _redlog_read_text "${_REDLOG_DIR:-${HOME:-}/.redlog}/active-identity.json" && ident=$_redlog_text
  [[ "${REDLOG_TERMINAL:-}" == "1" ]] && builtin=1
  if [[ -n "$_REDLOG_SEND_RELAY_DIR" ]]; then
    local _redlog_extra
    _redlog_with_cause ""
    cause=$_redlog_extra
  fi
  local seq=$(( _REDLOG_OUTBOX_SEQ + 1 ))
  local tid="${REDLOG_TERMINAL_ID:-${_REDLOG_SESSION_ID:-}}"
  local f1=$1 f2=$2 f3=$3 f4=$4 f5=$tid f6="${WSL_DISTRO_NAME:-}" f7="${_REDLOG_TMUX_PANE:-}" \
    f8="${_REDLOG_TMUX_TARGET:-}" f9=$builtin f10=$ms f11=$secs f12=$ident f13=$$ \
    f14=$_REDLOG_SEND_RELAY_DIR f15=$_REDLOG_SEND_FINISH f16=$cause f17=$seq
  local frame="@RL1 $_REDLOG_OUTBOX_NFIELDS ${#f1} ${#f2} ${#f3} ${#f4} ${#f5} ${#f6} ${#f7} ${#f8} ${#f9} ${#f10} ${#f11} ${#f12} ${#f13} ${#f14} ${#f15} ${#f16} ${#f17}
$f1$f2$f3$f4$f5$f6$f7$f8$f9$f10$f11$f12$f13$f14$f15$f16$f17
"
  { printf '%s' "$frame" >>"$_REDLOG_OUTBOX_FILE"; } 2>/dev/null || return 1
  _REDLOG_OUTBOX_SEQ=$seq _REDLOG_OUTBOX_XSEQ=$seq
  [[ "$1" == command_start ]] && _REDLOG_OUTBOX_START_SEQ=$seq
  [[ -n "$_REDLOG_SEND_RELAY_DIR" ]] && _REDLOG_RELAY_HANDED=1
  # Tests that compare this path with the prompt-time one event for event
  # need the same order of effects: each event answered before the command
  # goes on. Never set by RedLog.
  if [[ "${REDLOG_OUTBOX_SYNC:-}" == 1 ]]; then
    _redlog_outbox_wait "$seq" 1000
    _redlog_outbox_poll
  fi
  _REDLOG_OUTBOX_BYTES=$(( _REDLOG_OUTBOX_BYTES + ${#frame} ))
  if (( _REDLOG_OUTBOX_BYTES >= _REDLOG_OUTBOX_SEGMENT )); then
    # The next segment exists before anything is written to it: the sender
    # moves on when it sees it, after reading this one to its end.
    local next="$_REDLOG_OUTBOX.$(( _REDLOG_OUTBOX_GEN + 1 )).log"
    if { : >>"$next"; } 2>/dev/null; then
      _REDLOG_OUTBOX_GEN=$(( _REDLOG_OUTBOX_GEN + 1 ))
      _REDLOG_OUTBOX_XGEN=$_REDLOG_OUTBOX_GEN
      _REDLOG_OUTBOX_FILE=$next
      _REDLOG_OUTBOX_BYTES=0
    fi
  fi
  return 0
}

# What the sender has done since the last prompt, into the variables the
# notices read: `_REDLOG_UNSAVED` for a dropped event and
# `_REDLOG_SCOPE_EXCLUDED` for a target the scope excludes. `$1`, when given,
# is a frame the prompt would rather have the answer to: waited for up to
# 5 ms where the shell has a clock, and not at all when the sender was already
# behind at the last prompt.
_redlog_outbox_poll() {
  [[ -n "$_REDLOG_OUTBOX" ]] || return 0
  local want=${1:-0} seq gen off ok drop reason sseq target start="" waited=""
  while :; do
    # Split as it is read: a here-string is a temporary file per prompt on
    # bash before 5.1 (#25). An empty or missing file leaves seq empty.
    seq=""
    { read -r seq gen off ok drop reason sseq target <"$_REDLOG_OUTBOX.status"; } 2>/dev/null
    [[ -n "$seq" ]] || { seq=0 ok=0 drop=0 reason=- sseq=0 target=-; }
    [[ "$seq" == [0-9]* && "$seq" != *[!0-9]* ]] || seq=0
    (( seq >= want )) && break
    [[ -n "${EPOCHREALTIME:-}" && -z "${_REDLOG_OUTBOX_BEHIND:-}" ]] || break
    _redlog_us_now
    [[ -n "$start" ]] || start=$_redlog_us
    (( _redlog_us - start >= 5000 )) && { waited=late; break; }
  done
  _REDLOG_OUTBOX_BEHIND=$waited
  # The sender marks its first delivery with a file of its own: `ok` counts a
  # frame kept in pending/ as well. One test per prompt, until it is there.
  [[ -n "$_REDLOG_RECORDED" || ! -e "$_REDLOG_OUTBOX.live" ]] || { _REDLOG_RECORDED=1; export _REDLOG_RECORDED_PID=$$; }
  [[ "$ok$drop$sseq" == *[!0-9]* ]] && return 0
  _REDLOG_OUTBOX_ACKED=$seq
  if (( drop > _REDLOG_OUTBOX_DROP_SEEN && drop > ok )); then
    # The latest the sender did was to drop one. A delivery between the last
    # prompt and that drop means the reason is new again.
    (( ok > _REDLOG_OUTBOX_OK_SEEN )) && _REDLOG_TOLD_REASON=""
    case "$reason" in no-project|unreachable) _REDLOG_UNSAVED=$reason ;; esac
  elif (( ok > _REDLOG_OUTBOX_OK_SEEN )); then
    _REDLOG_UNSAVED=""; _REDLOG_TOLD_REASON=""
  fi
  _REDLOG_OUTBOX_OK_SEEN=$ok _REDLOG_OUTBOX_DROP_SEEN=$drop
  if (( sseq > _REDLOG_OUTBOX_SCOPE_SEEN )); then
    _REDLOG_OUTBOX_SCOPE_SEEN=$sseq
    [[ -n "$target" && ${#target} -le 253 && "$target" != *[!A-Za-z0-9._:-]* ]] && _REDLOG_SCOPE_EXCLUDED=$target
  fi
  # A sender that has gone is started again on the same outbox; it resumes
  # where its status says. Three times at most, then this shell sends the old
  # way and the next shell's sweep drains what is left.
  if ! kill -0 "$_REDLOG_SENDER_PID" 2>/dev/null; then
    _redlog_outbox_note_restart
    if (( _REDLOG_OUTBOX_RESTARTS++ < 3 )) && _redlog_outbox_spawn && _redlog_outbox_await; then :
    else _REDLOG_OUTBOX=""
    fi
  fi
  return 0
}

# One line in `outbox/sender-restarts.txt` for each sender found gone: the
# restart waits for python3 to start, so it is a cause a slow prompt can be
# traced back to (#25). Numbers only, never a command. The file is emptied
# when it passes 64 KB.
_redlog_outbox_note_restart() {
  local f="${_REDLOG_OUTBOX%/*}/sender-restarts.txt"
  [[ -L "$f" ]] && return 0
  [[ -f "$f" && $(( $(wc -c <"$f" 2>/dev/null || echo 0) )) -gt 65536 ]] && { : >|"$f"; } 2>/dev/null
  { printf '%s shell=%s restart=%s sender=%s seq=%s acked=%s\n' "${EPOCHSECONDS:-$(( ${_REDLOG_OUTBOX_EPOCH0:-0} + SECONDS ))}" "$$" \
      "$(( _REDLOG_OUTBOX_RESTARTS + 1 ))" "${_REDLOG_SENDER_PID:-}" "${_REDLOG_OUTBOX_SEQ:-0}" "${_REDLOG_OUTBOX_ACKED:-0}" >>"$f"; } 2>/dev/null
  return 0
}

# Until the sender has handled frame `$1`, for at most `$2` rounds of 10 ms.
# Off the hot path only: the exit, and the tests' REDLOG_OUTBOX_SYNC.
_redlog_outbox_wait() {
  local i=0 line seq
  while (( i++ < $2 )); do
    line=""
    { IFS= read -r line <"$_REDLOG_OUTBOX.status"; } 2>/dev/null
    seq=${line%% *}
    [[ "$seq" == [0-9]* && "$seq" != *[!0-9]* ]] && (( seq >= $1 )) && return 0
    kill -0 "$_REDLOG_SENDER_PID" 2>/dev/null || return 1
    if [[ -n "${ZSH_VERSION:-}" ]] && (( $+builtins[zselect] )); then zselect -t 1
    else sleep 0.01 2>/dev/null || return 1
    fi
  done
  return 1
}

# As the shell exits: give the sender up to two seconds to take what is left,
# so a terminal closed right after a command does not leave it for the next
# shell's sweep. The sender itself goes on after this shell has gone.
_redlog_outbox_finish() {
  [[ -n "$_REDLOG_OUTBOX" ]] || return 0
  _redlog_outbox_ready || return 0
  _redlog_outbox_wait "$_REDLOG_OUTBOX_SEQ" 200
  return 0
}

# --- The warm relay (#25) ---
#
# A recorded command needs a relay before it runs, and starting one is python3
# starting: ~60 ms on the operator's prompt. So one process per shell, started
# behind the first prompt that has a project to record into, keeps one relay
# ahead of the operator (`warm` in redlog-relay.py, which documents the control
# directory). Each command still has a relay and a pty of its own.
#
# It is only ever a shortcut. Where it is not running, has died, is not on the
# terminal this shell writes to now (`exec >log`) or does not answer in time,
# the adapter starts a relay on the spot, as it always did.
#
# Kept when the file is sourced again in the same shell. Only the name for a
# shell this process becomes with `exec` is exported.
_REDLOG_WARM_CTL=${_REDLOG_WARM_CTL:-} _REDLOG_WARM_PID=${_REDLOG_WARM_PID:-}
_REDLOG_WARM_TTY=${_REDLOG_WARM_TTY:-} _REDLOG_WARM_STARTS=${_REDLOG_WARM_STARTS:-0}
_REDLOG_RELAY_PID=${_REDLOG_RELAY_PID:-} _redlog_pts="" _redlog_relay_dir=""

# `exec zsh`: the process that started the old shell's server is this shell,
# so nothing would end it. The pid in the name says it was this process's.
_redlog_warm_retire() {
  local ctl=${_REDLOG_WARM_XCTL:-}
  unset _REDLOG_WARM_XCTL
  [[ -z "$_REDLOG_WARM_CTL" && "${ctl##*/}" == "redlog-relay.$$."*.ctl ]] || return 0
  [[ -O "$ctl" && -p "$ctl/req" ]] && { printf '{"quit":true}\n' 1<>"$ctl/req"; } 2>/dev/null
  return 0
}
_redlog_warm_retire

# Called at every prompt, and returns at the first test once it runs. Three
# starts at most: a relay from before `warm`, or a shell whose stdout is not a
# terminal, ends at once every time.
_redlog_warm_start() {
  # Once it has been seen up, its directory has to be there as well: a dead
  # process nobody has reaped still answers `kill -0`.
  [[ -n "$_REDLOG_WARM_PID" ]] && kill -0 "$_REDLOG_WARM_PID" 2>/dev/null \
    && [[ -z "$_REDLOG_WARM_TTY" || -p "$_REDLOG_WARM_CTL/req" ]] && return 0
  (( _REDLOG_WARM_STARTS < 3 )) || return 0
  case "${OSTYPE:-}" in cygwin*|msys*|win32*) return 0 ;; esac
  [[ "${REDLOG_EXTERNAL_SESSION:-}" != 1 && -t 1 && -t 2 ]] || return 0
  if [[ -n "${ZSH_VERSION:-}" ]]; then
    (( ZSH_SUBSHELL == 0 )) || return 0
    setopt localoptions nobgnice
  else
    (( BASH_SUBSHELL == 0 )) || return 0
  fi
  _redlog_has_project && _redlog_is_running && _redlog_is_recording || return 0
  _REDLOG_WARM_STARTS=$(( _REDLOG_WARM_STARTS + 1 ))
  local tmp=${TMPDIR:-/tmp} home=$HOME
  [[ -n "${_REDLOG_DIR:-}" ]] && home=${_REDLOG_DIR%/*}
  _REDLOG_WARM_CTL="${tmp%/}/redlog-relay.$$.${RANDOM}${RANDOM}.ctl" _REDLOG_WARM_TTY=""
  # From a command substitution, so that it is no job of this shell and `$!`
  # stays the operator's (#851).
  { _REDLOG_WARM_PID=$(
    python3 "$_REDLOG_RELAY" warm --ctl "$_REDLOG_WARM_CTL" --err-fd 3 --owner $$ \
      --source "$_REDLOG_EVENT_SOURCE" --captured-by auto-relay --home "$home" \
      >&8 3>&9 8>&- 9>&- </dev/null 2>/dev/null &
    printf '%s' "$!"
  ); } 8>&1 9>&2
  export _REDLOG_WARM_XCTL=$_REDLOG_WARM_CTL
}

# The relay that is waiting, for the command `$1`. Leaves its slave's path in
# `_redlog_pts`, its pid in `_REDLOG_RELAY_PID` and its work directory in
# `_redlog_relay_dir`. No process is started here. Fails where the shortcut
# cannot be used.
_redlog_warm_take() {
  local ctl=$_REDLOG_WARM_CTL tty="" line="" id="" name val set _redlog_json
  _redlog_pts=""
  [[ -n "$ctl" && -n "$_REDLOG_WARM_PID" ]] || return 1
  if [[ -z "$_REDLOG_WARM_TTY" ]]; then
    # Its last act of starting. Ours, or another user's directory of that name.
    [[ -s "$ctl/tty" && -O "$ctl" && ! -L "$ctl" ]] || return 1
    { IFS= read -r tty <"$ctl/tty"; } 2>/dev/null
    _REDLOG_WARM_TTY=$tty
  fi
  [[ -n "$_REDLOG_WARM_TTY" && /dev/fd/1 -ef "$_REDLOG_WARM_TTY" && /dev/fd/2 -ef "$_REDLOG_WARM_TTY" ]] || return 1
  # Dead: started again at the next prompt.
  kill -0 "$_REDLOG_WARM_PID" 2>/dev/null && [[ -p "$ctl/req" && -p "$ctl/rep" ]] || { _REDLOG_WARM_PID=""; return 1; }
  line="{\"command_id\":\"$1\",\"max_bytes\":\"$_REDLOG_MAX_BYTES\",\"pagers\":{"
  local sep=""
  for name in PAGER GIT_PAGER MANPAGER SYSTEMD_PAGER; do
    eval "set=\${$name+1} val=\${$name-}"
    [[ -n "$set" ]] || continue
    _redlog_json_escape "$val"
    line+="$sep\"$name\":\"$_redlog_json\"" sep=,
  done
  line+="}}"
  # Well under what a FIFO holds on any system, so the write never waits.
  (( ${#line} < 2048 )) || return 1
  { printf '%s\n' "$line" 1<>"$ctl/req"; } 2>/dev/null || return 1
  { IFS=' ' read -r -t 1 id _REDLOG_RELAY_PID _redlog_pts _redlog_relay_dir 0<>"$ctl/rep"; } 2>/dev/null
  [[ "$id" == "$1" && -n "$_redlog_pts" && -d "$_redlog_relay_dir" ]] && return 0
  # A refusal, no answer in time, or an old one: its next answer could be this
  # one's. Continued as well: a stopped process acts on no signal but that.
  kill "$_REDLOG_WARM_PID" 2>/dev/null
  kill -CONT "$_REDLOG_WARM_PID" 2>/dev/null
  _REDLOG_WARM_PID="" _redlog_pts=""
  return 1
}

# As the shell exits. The server would see it go; this frees the terminal now.
_redlog_warm_stop() {
  [[ -n "$_REDLOG_WARM_PID" && -p "$_REDLOG_WARM_CTL/req" ]] || return 0
  if [[ -n "${ZSH_VERSION:-}" ]]; then (( ZSH_SUBSHELL == 0 )) || return 0
  else (( BASH_SUBSHELL == 0 )) || return 0
  fi
  { printf '{"quit":true}\n' 1<>"$_REDLOG_WARM_CTL/req"; } 2>/dev/null
  # One that somebody stopped would outlive the shell and keep its directory.
  kill -CONT "$_REDLOG_WARM_PID" 2>/dev/null
  # Until it has tidied up, a few ms, so that a closed terminal leaves nothing
  # in $TMPDIR; 0.3 s at most, and the next shell's sweep after that.
  local i=0
  while [[ -d "$_REDLOG_WARM_CTL" ]] && (( i++ < 30 )) && kill -0 "$_REDLOG_WARM_PID" 2>/dev/null; do
    if [[ -n "${ZSH_VERSION:-}" ]] && (( $+builtins[zselect] )); then zselect -t 1
    else sleep 0.01 2>/dev/null || break
    fi
  done
  _REDLOG_WARM_PID=""
  return 0
}

# Tells a relay to look at its directory now instead of at its next poll.
_redlog_relay_wake() {
  [[ -p "$1/wake" ]] && { printf . 1<>"$1/wake"; } 2>/dev/null
  return 0
}

# Until the relay has written its part, `$1/stdout.json`: what `finish` waited
# for on the prompt, without starting it. The relay writes the part once it has
# copied the command's last bytes to the terminal, so the prompt is not drawn
# ahead of them. A few hundred checks first, which is where it nearly always
# is; then waiting on it, up to the drain timeout of 5 s, and not at all for
# a relay (`$2`, its pid) that has died or a directory that has gone.
_redlog_relay_await_part() {
  local part="$1/stdout.json" i=0 _redlog_text
  while (( i++ < 300 )); do
    [[ -e "$part" || ! -d "$1" ]] && return 0
  done
  # Then until the relay says so through `done`, a second at a time. Opened
  # before the part is looked for again: a relay that writes the part after
  # that look finds the FIFO open.
  i=0
  while [[ -p "$1/done" ]] && (( i++ < 5 )); do
    {
      [[ -e "$part" ]] && return 0
      [[ -n "${2:-}" ]] && ! kill -0 "$2" 2>/dev/null && return 0
      IFS= read -r -t 1 _redlog_text <&3
    } 2>/dev/null 3<>"$1/done"
  done
  # A relay from before `done`.
  (( i == 0 )) || return 0
  while (( i++ < 500 )); do
    [[ -e "$part" || ! -d "$1" ]] && return 0
    [[ -n "${2:-}" ]] && ! kill -0 "$2" 2>/dev/null && return 0
    if [[ -n "${ZSH_VERSION:-}" ]] && (( $+builtins[zselect] )); then zselect -t 1
    else sleep 0.01 2>/dev/null || return 0
    fi
  done
  return 0
}

# A relayed command's `finish` arguments as one JSON object, in `_redlog_json`:
# exit status, duration, command id, line, source and, where the adapter
# knows it, the relay's pid (`$6`). The sender hands them to
# `finish` with the relay's part file. `$PWD` and the line are the operator's,
# so escaped; `captured_by` is the adapters' one value.
_redlog_relay_finish_args() {
  local cwd line id src
  _redlog_json_escape "$PWD"; cwd=$_redlog_json
  _redlog_json_escape "$4"; line=$_redlog_json
  _redlog_json_escape "$3"; id=$_redlog_json
  _redlog_json_escape "$5"; src=$_redlog_json
  local pid=""
  [[ "${6:-}" == [0-9]* && "${6:-}" != *[!0-9]* ]] && pid=",\"relay_pid\":$6"
  _redlog_json="{\"exit_code\":$1,\"duration_sec\":${2:-0},\"cwd\":\"$cwd\",\"command_id\":\"$id\",\"command_line\":\"$line\",\"captured_by\":\"auto-relay\",\"source\":\"$src\"$pid}"
}

# Outboxes whose shell has gone and whose sender went with it (killed with the
# terminal, a crash) are drained by a sender started for them here, from the
# background sweep as a shell loads. The sender's lock keeps it to one.
_redlog_sweep_outboxes() {
  local dir="${_REDLOG_DIR:-${HOME:-}/.redlog}/outbox" f base name owner seen=" "
  [[ -d "$dir" ]] || return 0
  for f in "$dir"/*.log; do
    [[ -f "$f" ]] || continue
    base=${f%.log}; base=${base%.*}
    name=${base##*/}
    case "$name" in *[!0-9.]*|.*) continue ;; esac
    [[ "$seen" == *" $base "* ]] && continue
    seen+="$base "
    owner=${name%%.*}
    [[ "$owner" == "$$" ]] && continue
    kill -0 "$owner" 2>/dev/null && continue
    python3 "$_REDLOG_RELAY" sender --spool "$base" --redlog-dir "${dir%/outbox}" --owner "$owner" \
      </dev/null >/dev/null 2>&1 &
  done
}

_redlog_send_event() {
  _redlog_terminal_allowed || return 0
  [[ "${REDLOG_EXTERNAL_SESSION:-}" == "1" ]] && return 0
  local subtype="$1" command="$2" extra="${3:-}"
  local _redlog_extra
  _redlog_with_cause "$extra"
  extra=$_redlog_extra

  # Reachable means RedLog left its port and token where this hook looks. It
  # does not mean RedLog is up: it leaves both behind when it quits, so a closed
  # RedLog is normally a POST that fails below and is spooled. The other way to
  # arrive here is that those files are simply not there — never written,
  # deleted by a cleaner, a profile restored without them — and that must not
  # drop the command either (#315). Delivering needs the token; keeping a
  # command for replay does not, and PowerShell has always kept it.
  local reachable=0 port="" token=""
  if _redlog_is_running; then
    reachable=1
    # RedLog's API binds 127.0.0.1 and refuses any other Host (#284), so that
    # is where the token goes, whatever an inherited _REDLOG_HOST says. Under
    # WSL that means mirrored networking or a forward to 127.0.0.1; the
    # WSL2 gateway is never RedLog (#302).
    _REDLOG_HOST=127.0.0.1
    export _REDLOG_HOST
  fi

  # Where the spool lives when nothing resolved it. Under WSL the directory
  # that RedLog drains is the Windows profile's, and that is only knowable from
  # the files this branch is missing — a guess at the Linux home would write
  # commands nobody ever replays, so there the command is left alone rather
  # than kept in the wrong place.
  local redlog_dir="${_REDLOG_DIR:-}"
  if [[ -z "$redlog_dir" ]]; then
    [[ -n "${WSL_DISTRO_NAME:-}" ]] && return 0
    redlog_dir="$HOME/.redlog"
  fi

  # A built-in pane can remain alive at the project picker. Its activity is
  # deliberately unrecorded there, including the transport spool.
  [[ "${REDLOG_TERMINAL:-}" == "1" && ! -s "$redlog_dir/active-identity.json" ]] && return 0

  # Which shell this event is, resolved once and given to BOTH builders, so
  # the fast path and the reference cannot record different shells for the
  # same event (#325).
  _redlog_adapter_shell
  local shell_name="$_redlog_shell"

  # The hot path: into the outbox, and back to the prompt. Everything below
  # is the sender's now, and this shell's only when there is no sender.
  if _redlog_outbox_ready && _redlog_outbox_put "$subtype" "$command" "$extra" "$shell_name"; then
    return 0
  fi

  if [[ "$reachable" == 1 ]]; then
    _redlog_read_text "$_REDLOG_DIR/api-port"; port=$_redlog_text
    _redlog_read_text "$_REDLOG_DIR/api-token"; token=$_redlog_text
    _redlog_text=""
  fi

  # The body never travels as an argument. One argument is capped at 128 KiB
  # by the kernel (MAX_ARG_STRLEN) and a command_end carries up to 8 MiB per
  # stream, so `python3 -c ... "$extra"` and `curl -d "$payload"` both failed
  # to exec for any command with a lot of output — and the failure was
  # swallowed, leaving no event and nothing in the spool. The fast builder
  # leaves it in a variable that reaches curl on stdin; the python builder
  # writes FILES in a work directory made only for it. `printf` and a
  # here-string are the shell's own and have no such limit, and neither starts
  # a process: under Git Bash `mktemp` and `rm` were most of a delivered
  # event's cost.
  local work="" payload="" payload_file=""

  # Most events are plain enough to be written without starting anything, and
  # starting python3 here was ~40 ms, twice per command (#288). When the shell
  # cannot be certain the result is the same JSON — a non-ASCII command, a
  # large body, an identity file it cannot read as one flat object — it says so
  # and this falls through to the builder below, which has always been the
  # reference. REDLOG_PAYLOAD_BUILDER=python forces it, for the test that holds
  # the two to the same output.

  if [[ "${REDLOG_PAYLOAD_BUILDER:-}" != python ]] \
     && _redlog_build_payload_fast "$subtype" "$command" "$extra" "" "$shell_name"; then
    payload=$_redlog_payload
  else
  # A full template in $TMPDIR, not `-t`: BSD mktemp's `-t` ignores $TMPDIR,
  # and where the per-user default is not writable every event this builder
  # handles was dropped.
  local tmp="${TMPDIR:-/tmp}"
  work=$(mktemp -d "${tmp%/}/redlog-send.XXXXXX" 2>/dev/null) || return 0
  payload_file="$work/payload.json"
  printf '%s' "$extra" > "$work/extra.json" 2>/dev/null || { _redlog_transport_exec rm -rf "$work"; return 0; }

  _redlog_transport_exec python3 -c "
import json, sys, os, pathlib, time
# Arguments and the environment arrive as bytes. A sequence that is not UTF-8
# becomes U+FFFD, as it does in extra.json below, rather than a lone surrogate
# escape that is not text.
def text(value):
    return os.fsencode(value).decode('utf-8', 'replace')
d = {
    'agent_type': 'shell',
    'data': {
        'subtype': text(sys.argv[1]),
        'command': text(sys.argv[2]),
        # Runtime identity is an argument, not interpolated login metadata.
        'shell': text(sys.argv[4]),
        'pid': $$,
        # WHEN, not when someone next looked.
        #
        # A POST that fails spools the payload and RedLog replays it on the
        # next project open — so without this, a command run at 02:00 with
        # RedLog closed arrived claiming 09:00, the moment the operator opened
        # the project. A record whose times are the times someone read it is
        # not a record of the engagement (Domain Invariant #8).
        #
        # insertEvent validates the field and rejects anything before 2015 or
        # more than a minute ahead, with the rejection hashed into the row, so
        # a wrong unit is refused rather than silently believed.
        #
        # Nothing shell-special in these comments. The whole block is a
        # double-quoted shell string, so a backtick pair is command
        # substitution and a double quote ends the string: quoting a function
        # name the prose way ran it, and quoting the resulting error message
        # truncated the payload builder so that NO event was sent at all.
        'source_timestamp': int(time.time() * 1000)
    }
}
if os.environ.get('REDLOG_TERMINAL') == '1':
    d['data']['source'] = 'builtin-terminal'
tid = os.environ.get('REDLOG_TERMINAL_ID') or os.environ.get('_REDLOG_SESSION_ID')
if tid:
    d['data']['terminalId'] = text(tid)
wsl = os.environ.get('WSL_DISTRO_NAME')
if wsl:
    d['data']['wsl_distro'] = text(wsl)
# This shell's tmux pane, as _redlog_tmux_pin found it at load: arguments,
# because the shell keeps them unexported.
if sys.argv[5]:
    d['data']['tmux_pane'] = text(sys.argv[5])
if sys.argv[6]:
    d['data']['tmux_target'] = text(sys.argv[6])
extra = pathlib.Path(sys.argv[3]).read_text(encoding='utf-8', errors='replace')
if extra.strip():
    d['data'].update(json.loads(extra))
# Embed active project identity so spooled events can be attributed correctly.
try:
    identity_dir = pathlib.Path(os.environ.get('_REDLOG_DIR') or pathlib.Path.home().joinpath('.redlog'))
    ident = json.loads(identity_dir.joinpath('active-identity.json').read_text())
    if 'engagementId' in ident:
        d['_identity'] = ident
except Exception:
    pass
sys.stdout.write(json.dumps(d))
" "$subtype" "$command" "$work/extra.json" "$shell_name" "${_REDLOG_TMUX_PANE:-}" "${_REDLOG_TMUX_TARGET:-}" > "$work/payload.json" 2>/dev/null \
    || { _redlog_transport_exec rm -rf "$work"; return 0; }
  fi

  # v0.6.87 A2: local spool for back-pressure. Previously curl was fire-and-
  # forget (`&`) with a 2s deadline — if RedLog was closed or the port was
  # unreachable the event silently vanished. Now: try curl inline; if it
  # fails, write the payload to a spool file that RedLog replays on next
  # project open. Spool cap: 5000 files (protects against a runaway loop
  # while RedLog is offline for weeks).
  local spool_dir="$redlog_dir/pending" delivered=0 post_rc=0
  # Foreground POST with short deadline; if it fails — or there was nowhere to
  # send it — spool. The directory and the file's name are made only then: two
  # processes on every event that is delivered, for a spool it never touches.
  if [[ "$reachable" == 1 ]]; then
    local _redlog_reply=""
    [[ "$subtype" == command_start ]] && _redlog_reply_path "$redlog_dir"
    if [[ -n "$payload_file" ]]; then
      _redlog_post "$port" "$token" "" "$_redlog_reply" < "$payload_file" && delivered=1 || post_rc=$?
    else
      _redlog_post "$port" "$token" 1 "$_redlog_reply" <<<"$payload" && delivered=1 || post_rc=$?
    fi
    # curl exits 23 when it cannot write the reply file. It opens that file
    # only once the body arrives, and RedLog writes the body only after the
    # row is committed (`-f` has already ruled out an HTTP error): the event
    # is stored. Spooling it would store it a second time at the next replay.
    if [[ -n "$_redlog_reply" && "$post_rc" == 23 ]]; then
      delivered=1
      post_rc=0
    elif [[ "$delivered" == 1 && -n "$_redlog_reply" ]]; then
      _redlog_take_scope_reply "$_redlog_reply"
    fi
  fi
  [[ "$delivered" == 1 ]] && { _REDLOG_UNSAVED=""; _REDLOG_TOLD_REASON=""; _REDLOG_RECORDED=1; export _REDLOG_RECORDED_PID=$$; }
  if [[ "$delivered" != 1 ]]; then
    # Cap spool at 5000 entries — beyond that we accept loss over disk fill.
    #
    # Only the files still waiting for replay. Replay renames what it cannot
    # attribute to `*.json.unattributed` and keeps it (#255), so counting the
    # whole directory let a pile of those fill the cap and silently stop every
    # new event from being spooled. Counted by `_redlog_count_waiting`.
    #
    # And only while a project identity exists. Replay never claims a file that
    # carries no engagementId — it sets it aside as `*.unattributed` and keeps
    # it forever (#255) — so spooling without one only builds a pile nothing
    # reads. RedLog removes active-identity.json when the project closes, which
    # makes "no identity" the same thing as "no project to record into".
    # The test is grep's, `grep -qs '"engagementId"'`, made by `read` rather
    # than a process.
    if ! _redlog_has_project; then
      # Dropped, and the operator has not been told. The next prompt says so
      # (`_redlog_warn_unsaved`), from this outcome: no extra request per
      # prompt. `curl -f` exits 22 for an HTTP error, so RedLog answered; with
      # no identity that is the 503 it gives while no project is open.
      # The reason is recorded every time, `told` or not: the prompt compares
      # it with the last one it said, so a changed reason is not swallowed.
      if [[ "$post_rc" == 22 ]]; then _REDLOG_UNSAVED=no-project; else _REDLOG_UNSAVED=unreachable; fi
      [[ -z "$work" ]] || _redlog_transport_exec rm -rf "$work"
      return 0
    fi
    _redlog_text=""
    # `mkdir -p` leaves an existing directory and its mode alone, so only a
    # missing one needs the process.
    [[ -d "$spool_dir" ]] || _redlog_transport_exec mkdir -m 700 -p "$spool_dir" 2>/dev/null
    local spool_file
    _redlog_count_waiting "$spool_dir"
    if [[ "$_redlog_count" -lt 5000 ]]; then
      _REDLOG_UNSAVED=""; _REDLOG_TOLD_REASON=""
      if [[ -n "$work" ]]; then
        # The work directory is already unique, including on BSD date where
        # %N is literal and several events share one second and shell PID.
        _redlog_ns_stamp
        spool_file="$spool_dir/$_redlog_ns.$$.${work##*/}.json"
        _redlog_transport_exec chmod 600 "$payload_file" 2>/dev/null
        _redlog_transport_exec mv "$payload_file" "$spool_file" 2>/dev/null
      else
        # No work directory to borrow a unique name from. noclobber makes the
        # write fail rather than overwrite a name another event took, and it
        # is written beside the spool under a name replay does not read, then
        # renamed in whole: replay never sees half a file.
        local try
        for try in 1 2 3 4 5; do
          _redlog_ns_stamp
          spool_file="$spool_dir/$_redlog_ns.$$.redlog-send.${RANDOM}${RANDOM}.json"
          # Like the isolated external calls above, this must not become a
          # completed job when Bash 3.2 spools a command_start from DEBUG.
          local written
          if written=$(umask 077; set -C; printf '%s' "$payload" > "$spool_file.tmp") 2>/dev/null; then
            _redlog_transport_exec mv "$spool_file.tmp" "$spool_file" 2>/dev/null
            break
          fi
        done
      fi
    fi
  fi
  [[ -z "$work" ]] || _redlog_transport_exec rm -rf "$work"
}

# True only for something the relay can actually launch as a process. A path
# is taken at its word; a bare name must resolve to an absolute path, which
# `command -v` gives for an external command and not for a builtin, function,
# keyword or alias — in both bash and zsh.
_redlog_is_external() {
  case "$1" in
    */*) [[ -x "$1" ]] ;;
    *)
      local resolved
      resolved=$(command -v -- "$1" 2>/dev/null) || return 1
      [[ "$resolved" == /* ]]
      ;;
  esac
}

# --- Opt-in structured capture wrapper ---
# Usage: redlog-run <command> [args...]
# Runs the given command with stdout and stderr streamed through separate
# tee processes into temp files. The terminal receives bytes while the command
# is still running; command_end carries the existing capped structured fields.
#
# The normal preexec/precmd hooks will ALSO fire for the `redlog-run`
# invocation itself. That's fine — the wrapper's command_end lands after
# with the structured fields; the plain one just has metadata.
# 8 MiB per stream, and the number means something different than it used to.
#
# 100 KB was chosen for a wrapper used on purpose a few times per engagement.
# Once every command is relayed, `nmap -A`, `ffuf` and `gobuster` hit that
# routinely, and a truncated scan is the evidence the operator most wanted.
# The answer is not a bigger truncation limit: RedLog externalises anything
# over its inline threshold to the project's body store on receipt, the way it
# already does for HTTP bodies, so a large body is kept in full and the event
# carries a reference (research.md T006).
#
# What remains here is a MEMORY bound on the relay — two of these are resident
# while a command runs — so a runaway `yes` is stopped rather than growing
# until something else fails. When it fires the event says `truncated` and
# names the bound (FR-004); it is not a silent cut.
#
# Overridable so a test can hit the bound without producing 8 MiB, and so an
# operator who knows what they are running can move it.
_REDLOG_MAX_BYTES=${REDLOG_MAX_BYTES:-8388608}
redlog-run() {
  if [[ $# -eq 0 ]]; then
    printf 'redlog-run: expected a command\n' >&2
    return 2
  fi
  # If RedLog isn't reachable, just run the command transparently — the
  # hook is dormant, so a wrapper that fails would just annoy the user.
  if ! _redlog_terminal_allowed || ! _redlog_is_running; then
    command "$@"
    return $?
  fi

  local cmd_string="$*"
  local start_ts=${EPOCHSECONDS:-$(date +%s)}
  local command_id
  command_id=$(_redlog_new_command_id)

  # Emit command_start so the timeline shows the row entering flight.
  _redlog_json_escape "$PWD"
  _redlog_send_event "command_start" "$cmd_string" \
    "{\"cwd\":\"$_redlog_json\",\"captured_by\":\"redlog-run\",\"command_id\":\"$command_id\"}"

  # A builtin, function or keyword has to run in THIS shell or it does
  # nothing: `redlog-run cd /tmp` through a relay would change a directory
  # that exits a millisecond later. It runs where it always did, and the
  # record says plainly that there is no body and why — `not-captured`,
  # `metadata-only`, the vocabulary contracts/events.md already defines for a
  # command whose output the relay never held.
  if ! _redlog_is_external "$1"; then
    command "$@"
    local builtin_code=$?
    local builtin_duration=$(( ${EPOCHSECONDS:-$(date +%s)} - start_ts ))
    _redlog_json_escape "$PWD"
    _redlog_send_event "command_end" "$cmd_string" \
      "{\"exit_code\":$builtin_code,\"duration_sec\":$builtin_duration,\"cwd\":\"$_redlog_json\",\"captured_by\":\"redlog-run\",\"command_id\":\"$command_id\",\"completeness\":\"metadata-only\",\"output_disposition\":\"not-captured\"}"
    return $builtin_code
  fi

  local event_file
  event_file=$(mktemp -t redlog-event.XXXXXX) || { command "$@"; return $?; }

  # The descriptors, the cap and the event JSON belong to the relay — see
  # hooks/redlog-relay.py. This was two named pipes, two `tee`s and an inline
  # python heredoc right here; spec 052 needs the same capture from preexec
  # for every command, and two of them would drift (research.md D2).
  python3 "$_REDLOG_RELAY" run \
    --event-out "$event_file" \
    --max-bytes "$_REDLOG_MAX_BYTES" \
    --cwd "$PWD" \
    --captured-by redlog-run \
    --command-id "$command_id" \
    -- "$@"
  local exit_code=$?

  if [[ ! -e "$event_file.started" ]]; then
    # The relay never reached the command: no python3, no relay file, an
    # unwritable temp dir. The command has NOT run — the same fall-through
    # this wrapper has always had when `mkfifo` failed. Unrecorded is bad;
    # not run at all is worse.
    rm -f "$event_file"
    command "$@"
    return $?
  fi

  local extra
  extra=$(cat "$event_file" 2>/dev/null)
  if [[ -z "$extra" ]]; then
    # The relay ran the command but could not write the event — fall back to
    # bare metadata so the row still lands with the right exit code.
    local duration=$(( ${EPOCHSECONDS:-$(date +%s)} - start_ts ))
    _redlog_json_escape "$PWD"
    extra="{\"exit_code\":$exit_code,\"duration_sec\":$duration,\"cwd\":\"$_redlog_json\",\"captured_by\":\"redlog-run\",\"command_id\":\"$command_id\",\"completeness\":\"metadata-only\",\"output_disposition\":\"not-captured\"}"
  fi

  _redlog_send_event "command_end" "$cmd_string" "$extra"

  rm -f "$event_file" "$event_file.started"
  return $exit_code
}

# FR-009, said at the prompt by both adapters. The commands run either way —
# that part has always worked, silently, and silence is the bug. An operator
# whose RedLog crashed two hours ago has been working unrecorded with no way to
# know.
#
# Once, though, and only on the way in. A warning on every prompt is one an
# operator learns to read past, and then the one that matters is read past too.
# The flags are shell variables on purpose: "have I said this in this shell" is
# not state that should survive a subshell, unlike the stop (FR-022).
#
# Two ways in. Without the port and token files there is nothing to send to,
# which is checked only after a command (`$1` is 1). With them — and RedLog
# leaves them behind when it quits — the send itself is the evidence: an event
# that was neither delivered nor spooled left `_REDLOG_UNSAVED` set. A
# delivered or spooled event clears it, so the next loss is said again. A
# terminal stopped with `redlog stop`, or not selected for recording, is not
# losing anything it was asked to keep, and is not told it is. Neither is a
# terminal that has never recorded (`_REDLOG_RECORDED`): RedLog not started, or
# started with no project open, is not a loss, and the terminal stays quiet
# until RedLog has taken one of its events. `redlog status` still says it.
#
# Called once per prompt by both adapters, and the adoption notice goes with
# it, last: a drop said here happened before the project opened.
_redlog_warn_unsaved() {
  # After a command, the answer to its start is worth a moment's wait: it is
  # what says the target was out of scope.
  if [[ "${1:-}" == 1 ]]; then _redlog_outbox_poll "$_REDLOG_OUTBOX_START_SEQ"; else _redlog_outbox_poll; fi
  _redlog_warn_dropped "$@"
  _redlog_warn_scope
  _redlog_announce_adoption
  return 0
}

# A command that hit a target the scope explicitly excludes was still recorded;
# the prompt says so once per target.
_redlog_warn_scope() {
  [[ -n "${_REDLOG_SCOPE_EXCLUDED:-}" ]] || return 0
  local target=$_REDLOG_SCOPE_EXCLUDED
  _REDLOG_SCOPE_EXCLUDED=""
  _redlog_is_recording || return 0
  # Every target already said, between spaces; a target holds none. Started
  # again rather than grown without end.
  [[ "${_REDLOG_SCOPE_TOLD:- }" == *" $target "* ]] && return 0
  [[ ${#_REDLOG_SCOPE_TOLD} -lt 8192 ]] || _REDLOG_SCOPE_TOLD=" "
  _REDLOG_SCOPE_TOLD="${_REDLOG_SCOPE_TOLD:- }$target "
  printf '%s\n' "[redlog] $target is excluded from this project's scope; the command was still recorded" >&2
}

# The other half of "no project is open … not being recorded": a terminal that
# loaded with no project open records into the first one RedLog opens after
# it, and says so once, with the project's name. The identity file carries
# only ids; the name is in RedLog's local project index, read once here rather
# than asked of RedLog. A shell that loaded with a project open, a built-in
# pane (RedLog enrolls those itself) and a stopped terminal say nothing.
_redlog_announce_adoption() {
  [[ "${REDLOG_TERMINAL:-}" == "1" ]] && return 0
  # A project opened while a command ran is first seen here; one opened while
  # the prompt waited, by the check before the next command.
  [[ -n "${_REDLOG_IDENTITY_SEEN:-}" ]] || _redlog_check_project
  [[ -n "${_REDLOG_ADOPTED:-}" ]] || return 0
  _REDLOG_ADOPTED=""
  _redlog_is_recording || return 0
  local ident label
  ident=$(_redlog_identity_file)
  label=$(python3 -c '
import json, sys
try:
    eid = str(json.load(open(sys.argv[1])).get("engagementId") or "")
except Exception:
    sys.exit(0)
name = ""
try:
    for p in json.load(open(sys.argv[2])).get("recent") or []:
        if isinstance(p, dict) and p.get("id") == eid:
            name = str(p.get("name") or "")
            break
except Exception:
    pass
name = " ".join("".join(c if c.isprintable() else " " for c in name).split())
sys.stdout.write(name or eid)
' "$ident" "${ident%/*}/projects.json" 2>/dev/null)
  if [[ -z "$label" ]]; then
    { label=$(<"$ident"); } 2>/dev/null
    label=${label#*\"engagementId\":}
    label=${label#"${label%%[![:space:]]*}"}
    case "$label" in
      \"*) label=${label#\"}; label=${label%%\"*} ;;
      *) return 0 ;;
    esac
  fi
  printf '%s\n' "[redlog] project \"$label\" is open in RedLog; this terminal is now being recorded into it" >&2
}

# What becomes of a spooled command's output, for the two lines that say a
# command was spooled. The sender spools the text alone. A RedLog tab records
# the whole pane, and ingest places a late command in that recording by the
# command's own times (src/main/cast-time-index.ts, #94), so there the output
# is kept after all. Such a tab closes with the app: "not reachable" inside one
# is WSL's NAT networking, which RedLog's own NAT notice already describes this
# way ("From a terminal outside RedLog they arrive without their output",
# #101). `REDLOG_TERMINAL` reaches a WSL tab through WSLENV.
_redlog_spooled_output() {
  if [[ "${REDLOG_TERMINAL:-}" == "1" ]]; then
    printf '%s' 'their output from this RedLog tab'
  else
    printf '%s' 'their output is not'
  fi
}

_redlog_warn_dropped() {
  # Never recorded: nothing was lost, nothing is said, and nothing is marked
  # as said, so the first loss after recording starts is still told.
  if [[ -z "${_REDLOG_RECORDED:-}" ]]; then
    _REDLOG_UNSAVED=""
    return 0
  fi
  if [[ "${1:-}" == 1 ]]; then
    if _redlog_is_running; then
      _REDLOG_WARNED_UNREACHABLE=""
    else
      if [[ -z "${_REDLOG_WARNED_UNREACHABLE:-}" ]]; then
        _REDLOG_WARNED_UNREACHABLE=1
        # The text of each command is still kept for replay (#315) — the sender
        # spools it with nowhere to send it — but not what it printed, which
        # only a live relay can hold. Saying "unrecorded" would mislead too.
        if [[ ! -s "$(_redlog_identity_file)" ]]; then
          printf '%s\n' "[redlog] RedLog is not reachable — no project is open; commands and output are not being saved" >&2
        else
          printf '%s\n' "[redlog] RedLog is not reachable — commands are running without live recording; their text is kept for replay, $(_redlog_spooled_output)" >&2
        fi
      fi
      # Whatever was dropped meanwhile is the loss that line describes.
      if [[ -n "${_REDLOG_UNSAVED:-}" ]]; then _REDLOG_UNSAVED=told; _REDLOG_TOLD_REASON=unreachable; fi
      return 0
    fi
  fi
  case "${_REDLOG_UNSAVED:-}" in
    unreachable|no-project) ;;
    *) return 0 ;;
  esac
  if ! _redlog_is_recording; then
    _REDLOG_UNSAVED=""
    return 0
  fi
  # Once per reason: the same reason again is not said, a different one is.
  if [[ "$_REDLOG_UNSAVED" == "${_REDLOG_TOLD_REASON:-}" ]]; then
    _REDLOG_UNSAVED=told
    return 0
  fi
  if [[ "$_REDLOG_UNSAVED" == no-project ]]; then
    printf '%s\n' "[redlog] no project is open in RedLog; this terminal is not being recorded" >&2
  else
    printf '%s\n' "[redlog] RedLog is not reachable; this terminal is not being recorded" >&2
  fi
  _REDLOG_TOLD_REASON=$_REDLOG_UNSAVED
  _REDLOG_UNSAVED=told
  return 0
}

# `redlog status`: what this terminal's relay state says, and what RedLog says
# about taking it. The state file alone said "recording enabled" with RedLog
# closed, paused, or open on the project list. Asked here and nowhere else —
# no request on the per-command path. Prints the line, no newline; the status
# is 0 only when commands in this terminal are being recorded. The mode and
# project stay in every state, since the terminal has them in every state.
#
# `_redlog_read_text`'s `read` ends at EOF with status 1, which ended this under
# the caller's errexit before anything was printed. bash: the adapter calls this
# from an `if`, where `set -e` does not apply. zsh: `ERR_RETURN` does apply to a
# function called from an `if`, so it is switched off here, for this call only.
_redlog_status() {
  [[ -n "${ZSH_VERSION:-}" ]] && setopt localoptions noerrreturn noerrexit
  local line app=unread port="" token="" host="" body=""
  line=$(_redlog_state --action show --format human)
  # Only a terminal whose own switch is on has anything left to ask: the
  # machine's terminal selection first, as `_redlog_send_event` checks it, then
  # RedLog.
  if [[ "$line" != "recording enabled"* ]]; then
    printf '%s' "$line"
    return 1
  fi
  if ! _redlog_terminal_allowed; then
    _redlog_terminal_wanted
    printf '%s' "this terminal is not recorded — RedLog is set to record only in ${_redlog_wanted:-another terminal app}${line#recording enabled}"
    return 1
  fi
  if ! _redlog_is_running; then
    app=unreachable
  else
    _redlog_read_text "$_REDLOG_DIR/api-port"; port=$_redlog_text
    _redlog_read_text "$_REDLOG_DIR/api-token"; token=$_redlog_text
    _redlog_text=""
    host=127.0.0.1
    if body=$(_redlog_status_get "http://${host}:${port}/api/health"); then
      case "$body" in
        *'"projectOpen":false'*) app=no-project ;;
        *'"projectOpen":true'*)
          # Only a RedLog that said "recording":true is recording; a refused
          # token or an answer of another shape is not read as either.
          if body=$(_redlog_curl_authed "$token" --noproxy '*' -sf --connect-timeout 1 --max-time 2 "http://${host}:${port}/api/recording" 2>/dev/null </dev/null); then
            case "$body" in
              *'"recording":true'*) app=recording ;;
              *'"recording":false'*) app=paused ;;
            esac
          fi ;;
      esac
    else
      app=unreachable
    fi
  fi
  case "$app" in
    recording) printf '%s' "$line"; return 0 ;;
    paused) printf '%s' "recording paused${line#recording enabled}" ;;
    no-project) printf '%s' "RedLog running, no project open${line#recording enabled}" ;;
    unreachable)
      # With a project known, each command is spooled, and RedLog takes the
      # spool in every 30 s while that project is open: "not reachable" alone
      # read as nothing being kept (#101). The output is not spooled; in a
      # RedLog tab the tab's own recording has it (`_redlog_spooled_output`).
      if [[ -s "$(_redlog_identity_file)" ]]; then
        printf '%s' "RedLog not reachable; commands are kept and taken in within a minute while the project is open, $(_redlog_spooled_output)${line#recording enabled}"
      else
        printf '%s' "RedLog not reachable${line#recording enabled}"
      fi ;;
    *) printf '%s' "RedLog running, recording state could not be read${line#recording enabled}" ;;
  esac
  return 1
}

# Where RedLog listens and the token for it, from the two files it leaves in
# `_REDLOG_DIR`: `_redlog_api_base` (http://host:port) and `_redlog_api_token`.
# Fails, setting neither, when a file is missing or empty. The host is resolved
# as `_redlog_status` and `_redlog_send_event` resolve it.
_redlog_api_endpoint() {
  local port="" token="" host=""
  _redlog_api_base=""
  _redlog_api_token=""
  _redlog_is_running || return 1
  _redlog_read_text "$_REDLOG_DIR/api-port"; port=$_redlog_text
  _redlog_read_text "$_REDLOG_DIR/api-token"; token=$_redlog_text
  _redlog_text=""
  [[ -n "$port" && -n "$token" ]] || return 1
  host=127.0.0.1
  _redlog_api_base="http://${host}:${port}"
  _redlog_api_token=$token
}

# `redlog attach <file>...`: copy each named file into the open project as
# evidence (POST /api/artifact). Typing the command is the pick (ruling 91), so
# nothing asks first, and it runs whatever this terminal's recording state is:
# attaching is an explicit act, and no other event is sent. An explicit command,
# not the per-command path, so a process (curl, and the path converter under
# WSL / Git Bash) is fine here. 0 only when every file was attached.
#
# The app's answer is read with parameter expansion, no JSON tool. zsh: the
# same `noerrreturn` as `_redlog_status`, and nothing here relies on word
# splitting.
_redlog_attach() {
  [[ -n "${ZSH_VERSION:-}" ]] && setopt localoptions noerrreturn noerrexit
  if (( $# == 0 )); then
    printf '%s\n' 'usage: redlog attach <file>...' >&2
    return 2
  fi
  local arg f sent payload reply code body rest value token="" base="" term curl_rc connected failed=0
  local q='"' rb='}' nl=$'\n'
  if _redlog_api_endpoint; then
    base=$_redlog_api_base; token=$_redlog_api_token
  fi
  _redlog_api_base=""; _redlog_api_token=""
  _redlog_json_escape "${_REDLOG_SESSION_ID:-}"; term=$_redlog_json
  for arg in "$@"; do
    f=$arg
    case "${OSTYPE:-}" in
      cygwin*|msys*|win32*) [[ $f == /* || $f == [A-Za-z]:* ]] || f="$PWD/$f" ;;
      *) [[ $f == /* ]] || f="$PWD/$f" ;;
    esac
    if [[ ! -f "$f" ]]; then
      printf '%s\n' "[redlog] attach: not a file: $arg" >&2; failed=1; continue
    fi
    if [[ ! -r "$f" ]]; then
      printf '%s\n' "[redlog] attach: cannot be read: $arg" >&2; failed=1; continue
    fi
    if [[ ! -s "$f" ]]; then
      printf '%s\n' "[redlog] attach: empty file: $arg" >&2; failed=1; continue
    fi
    if [[ -z "$base" ]]; then
      printf '%s\n' "[redlog] attach: RedLog is not reachable; nothing was attached" >&2
      return 1
    fi
    # RedLog reads the file where it runs: the Windows spelling under WSL and
    # Git Bash, the path as it is anywhere else.
    sent=$f
    if [[ -n "${WSL_DISTRO_NAME:-}" ]] && command -v wslpath >/dev/null 2>&1; then
      sent=$(wslpath -w "$f" 2>/dev/null) || sent=$f
    elif command -v cygpath >/dev/null 2>&1; then
      sent=$(cygpath -w "$f" 2>/dev/null) || sent=$f
    fi
    _redlog_json_escape "$sent"
    payload="{\"path\":\"$_redlog_json\",\"terminal_id\":\"$term\"}"
    # Status and body in one call, no temporary file. `curl` is written here,
    # not inside the `$(...)`, for the reason `_redlog_status_get` gives.
    reply=$(_redlog_curl_authed "$token" --noproxy '*' -s --connect-timeout 2 --max-time 60 \
      -X POST -H 'Content-Type: application/json' --data-binary @- \
      -w '\n%{time_connect} %{http_code}' "$base/api/artifact" 2>/dev/null <<<"$payload")
    curl_rc=$?
    code=${reply##*"$nl"}
    connected=${code%% *}
    code=${code##* }
    body=${reply%"$nl"*}
    [[ "$reply" == *"$nl"* ]] || body=""
    case "$code" in
      201)
        rest=${body#*"${q}sha256${q}:${q}"}
        value=${rest%%"$q"*}
        printf '[redlog] attached %s · sha256 %s' "${f##*/}" "${value:0:12}"
        rest=${body#*"${q}size${q}:"}
        value=${rest%%,*}
        value=${value%%"$rb"*}
        printf ' · %s bytes' "$value"
        case "$body" in *"${q}duplicate${q}:true"*) printf ' (already in the project)' ;; esac
        printf '\n'
        ;;
      503)
        printf '%s\n' "[redlog] attach: no project is open in RedLog; nothing was attached" >&2
        return 1
        ;;
      000|"")
        # 28 is either limit. Git for Windows' curl needs about 2 s to be refused
        # by a local port nobody listens on, which is the connect limit: with no
        # connection made (a time of zero), nothing was sent.
        if [[ $curl_rc -eq 28 && "$connected" == *[1-9]* ]]; then
          printf '%s\n' "[redlog] attach: RedLog did not answer within 60 s; check the project before attaching again: $arg" >&2
          failed=1; continue
        fi
        printf '%s\n' "[redlog] attach: RedLog is not reachable; nothing was attached" >&2
        return 1
        ;;
      *)
        value=""
        rest=${body#*"${q}error${q}:${q}"}
        [[ "$rest" != "$body" ]] && value=${rest%%"$q"*}
        [[ -n "$value" ]] || value="RedLog answered $code"
        printf '%s\n' "[redlog] attach: $value: $arg" >&2
        failed=1
        ;;
    esac
  done
  return $failed
}

# One GET to RedLog, body on stdout. `curl` is written here, not inside the
# `$(…)` that calls it: a shell reads a command substitution again when it runs,
# and an alias made after the hook loaded would stand in for curl there.
_redlog_status_get() {
  curl --noproxy '*' -sf --connect-timeout 1 --max-time 2 "$1" 2>/dev/null </dev/null
}
