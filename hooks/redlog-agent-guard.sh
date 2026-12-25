#!/usr/bin/env bash
# RedLog scope guard for Claude Code (#15). Off until the operator turns it on.
#
# Claude Code runs this before a Bash or WebFetch tool call (PreToolUse),
# synchronously, with the hook's JSON on stdin:
#
#   bash redlog-agent-guard.sh pre          fail open
#   bash redlog-agent-guard.sh pre strict   fail closed
#
# The payload goes to the running RedLog unchanged (POST /api/agent/guard).
# RedLog reads the target as it reads one from a recorded tool call, judges
# it by the project's scope and, for a target the scope does not hold, records
# the block and answers with the deny decision, which this script prints.
# Any other answer lets the call run.
#
# When RedLog does not answer (not running, no project open, any error), the
# call runs and nothing is printed: the guard fails open. With `strict` it
# fails closed instead, and the call is blocked with a reason saying why.
#
# Claude Code waits for this hook, so it starts no process: bash's own
# /dev/tcp carries the request, and the token stays out of every argv (#489).
# Written for bash 3.2, the one macOS ships: no `{m,n}` in a regex past 255.

export LC_ALL=C
_rg_dir="${_REDLOG_DIR:-${HOME:-}/.redlog}"
_rg_strict=
[[ ${2:-} == strict ]] && _rg_strict=1

_rg_open() {
  [[ -n $_rg_strict ]] || exit 0
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"RedLog scope guard: RedLog did not answer, and the operator set the guard to block when it cannot check. The call was not run. Ask the operator to open RedLog and the project."}}'
  exit 0
}

[[ ${1:-} == pre ]] || exit 0
_rg_port= _rg_token= _rg_in=
{ IFS= read -r _rg_port < "$_rg_dir/api-port"; } 2>/dev/null
{ IFS= read -r _rg_token < "$_rg_dir/api-token"; } 2>/dev/null
[[ $_rg_port =~ ^[0-9]+$ && ${#_rg_port} -le 5 ]] || _rg_open
[[ $_rg_token =~ ^[A-Za-z0-9._-]+$ && ${#_rg_token} -le 512 ]] || _rg_open
IFS= read -r -d '' _rg_in || true

# HTTP/1.0, so the answer is never chunked and the server closes after it.
exec 3<>"/dev/tcp/127.0.0.1/$_rg_port" 2>/dev/null || _rg_open
printf 'POST /api/agent/guard HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s' \
  "$_rg_token" "${#_rg_in}" "$_rg_in" >&3 2>/dev/null || _rg_open

IFS= read -r -t 3 _rg_line <&3 || _rg_open
case $_rg_line in
  'HTTP/1.'?' 204'*) exit 0 ;;
  'HTTP/1.'?' 200'*) ;;
  *) _rg_open ;;
esac
while IFS= read -r -t 3 _rg_line <&3; do [[ $_rg_line == $'\r' || -z $_rg_line ]] && break; done
_rg_body=
IFS= read -r -d '' -t 3 _rg_body <&3 || true
exec 3<&-

# Only a deny decision is passed on.
case $_rg_body in
  '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny",'*) printf '%s\n' "$_rg_body" ;;
  *) _rg_open ;;
esac
exit 0
