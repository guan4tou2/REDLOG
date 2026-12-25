#!/bin/sh
# RedLog cause bridge for Claude Code (#15). Observer only.
#
# Claude Code runs this file from its own hooks (installed from Settings, off
# until the operator turns it on). It never prints, never exits non-zero and
# never answers a hook with a decision, so the agent sees nothing of it: no
# block, no changed input, no text in its context (0 tokens).
#
# What it does is tell the agent's Bash shell which tool call started it:
#
#   session-start  appends one line to $CLAUDE_ENV_FILE. Claude Code runs that
#                  file's contents in the shell of every Bash tool command,
#                  before the command, so the line sources
#                  redlog-agent-cause-env.sh there.
#   pre            (PreToolUse, Bash) marks the call as in flight: an empty
#                  file named after its tool_use_id, in a folder named after
#                  the session. Synchronous, so the mark exists before the
#                  call's shell starts.
#   done           (PostToolUse / PostToolUseFailure / PermissionDenied)
#                  removes the call's mark.
#   stop           (Stop) removes the session's marks still waiting: calls that
#                  never ran, for example a permission the operator refused.
#   end            (SessionEnd) removes the session's folder.
#
# The env script exports REDLOG_CAUSE_ID only when exactly one call of the
# session is in flight and unclaimed. Two Bash calls made in parallel are
# both in flight when their shells start, so neither is linked: an unlinked
# command is reported as reported-only, a wrong link would be a false record.
# Nothing here reads, stores or compares the command text.
#
# Only identifiers are written: the folder and file names. Pure POSIX sh, one
# process per call at most (mkdir or rm), no python3.

umask 077
_rc_root="${REDLOG_CAUSE_DIR:-${HOME:-}/.redlog/agent-causes}"

# The hook's JSON arrives on stdin as one line; read it all without a process.
_rc_in=
while IFS= read -r _rc_l || [ -n "$_rc_l" ]; do _rc_in="$_rc_in$_rc_l"; done

# A top-level string field. A JSON string cannot hold an unescaped quote, so
# `"name":"` can only be a key. The value must be an identifier, and the key
# must appear once: anything else is left alone.
_rc_field() {
  _rc_v=
  case $_rc_in in
    *"\"$1\":\""*) _rc_r=${_rc_in#*"\"$1\":\""} ;;
    *"\"$1\": \""*) _rc_r=${_rc_in#*"\"$1\": \""} ;;
    *) return 1 ;;
  esac
  case $_rc_r in *"\"$1\":"*) return 1 ;; esac
  _rc_v=${_rc_r%%\"*}
  case $_rc_v in ''|*[!A-Za-z0-9_-]*) _rc_v=; return 1 ;; esac
  [ ${#_rc_v} -le 128 ] || { _rc_v=; return 1; }
}

_rc_field session_id || exit 0
_rc_dir="$_rc_root/$_rc_v"

case ${1:-} in
  session-start)
    [ -n "${CLAUDE_ENV_FILE:-}" ] || exit 0
    # Installed and run by an absolute path; the env script sits beside it.
    case $0 in /*/*) ;; *) exit 0 ;; esac
    _rc_env="${0%/*}/redlog-agent-cause-env.sh"
    case $_rc_env in *"'"*) exit 0 ;; esac
    _rc_line="if [ -r '$_rc_env' ]; then . '$_rc_env'; fi"
    # resume, clear and compact start the hook again; one line is enough.
    if [ -f "$CLAUDE_ENV_FILE" ]; then
      while IFS= read -r _rc_l || [ -n "$_rc_l" ]; do
        [ "$_rc_l" = "$_rc_line" ] && exit 0
      done < "$CLAUDE_ENV_FILE"
    fi
    printf '%s\n' "$_rc_line" >> "$CLAUDE_ENV_FILE" 2>/dev/null
    ;;
  pre)
    _rc_field tool_use_id || exit 0
    [ -d "$_rc_dir" ] || mkdir -p "$_rc_dir" 2>/dev/null || exit 0
    : > "$_rc_dir/pending.$_rc_v" 2>/dev/null
    ;;
  done)
    _rc_field tool_use_id || exit 0
    [ -d "$_rc_dir" ] || exit 0
    rm -f "$_rc_dir/pending.$_rc_v" "$_rc_dir/claimed.$_rc_v" 2>/dev/null
    ;;
  stop)
    [ -d "$_rc_dir" ] || exit 0
    set -- "$_rc_dir"/pending.*
    [ -e "$1" ] && rm -f "$@" 2>/dev/null
    ;;
  end)
    [ -d "$_rc_dir" ] && rm -rf "$_rc_dir" 2>/dev/null
    ;;
esac
exit 0
