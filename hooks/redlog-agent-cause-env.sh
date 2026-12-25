# RedLog cause bridge, shell side (#15). Sourced, never run.
#
# Claude Code runs this in the shell of every Bash tool command, before the
# command (the line redlog-agent-cause.sh adds to $CLAUDE_ENV_FILE). It sets
#
#   REDLOG_CAUSE_ID       the tool_use_id of the call this shell runs
#   REDLOG_CAUSE_SESSION  that call's Claude Code session
#   REDLOG_CAUSE_AGENT    claude-code
#
# and RedLog's own producers (shell-common.sh, redlog-session.py,
# redlog-send.sh) copy them into what they record, as `agent_cause`.
#
# The rule is one in-flight call: the PreToolUse hook marks a call before its
# shell starts, so a shell that finds exactly one unclaimed mark of its session
# found its own. It claims it, so the next call's shell, started while this one
# still runs, finds only its own. Two marks or none: nothing is set, and a value
# inherited from a parent process is cleared, because it names some other call.
#
# Silent and status 0 whatever happens: it runs before the agent's command and
# must not change what that command prints or whether it runs. sh, bash and
# zsh; at most one process (the claim's mv).

_redlog_cause_pick() {
  [ -n "${ZSH_VERSION:-}" ] && emulate -L sh
  unset REDLOG_CAUSE_ID REDLOG_CAUSE_SESSION REDLOG_CAUSE_AGENT
  _rc_s=${CLAUDE_CODE_SESSION_ID:-}
  case $_rc_s in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
  _rc_d="${REDLOG_CAUSE_DIR:-${HOME:-}/.redlog/agent-causes}/$_rc_s"
  [ -d "$_rc_d" ] || return 0
  _rc_one=
  for _rc_f in "$_rc_d"/pending.*; do
    [ -e "$_rc_f" ] || continue
    [ -n "$_rc_one" ] && return 0
    _rc_one=${_rc_f##*/pending.}
  done
  case $_rc_one in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
  # A shell that cannot write here (a sandboxed Bash tool) still knows which
  # call it runs; it only cannot tell the next shell. That shell then finds
  # two marks and links nothing.
  # A mark gone before the move was claimed by another shell: not this one's.
  if ! mv "$_rc_d/pending.$_rc_one" "$_rc_d/claimed.$_rc_one" 2>/dev/null; then
    [ -e "$_rc_d/pending.$_rc_one" ] || return 0
  fi
  REDLOG_CAUSE_ID=$_rc_one
  REDLOG_CAUSE_SESSION=$_rc_s
  REDLOG_CAUSE_AGENT=claude-code
  export REDLOG_CAUSE_ID REDLOG_CAUSE_SESSION REDLOG_CAUSE_AGENT
}
_redlog_cause_pick >/dev/null 2>&1 </dev/null
unset -f _redlog_cause_pick 2>/dev/null
unset _rc_s _rc_d _rc_one _rc_f 2>/dev/null
:
