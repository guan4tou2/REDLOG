#!/usr/bin/env bash
# RedLog Event Sender — fire-and-forget from any shell / hook script.
# Works natively on macOS/Linux and inside WSL2 (auto-resolves Windows token path).
#
# Usage:
#   hooks/redlog-send.sh "nmap -sV $TARGET" command_start
#   nmap -sV "$TARGET"
#   hooks/redlog-send.sh "nmap -sV $TARGET" command_end "{\"exit_code\":$?}"

set -u

COMMAND="${1:-}"
SUBTYPE="${2:-command_start}"
EXTRA="${3:-}"

[[ -z "$COMMAND" ]] && exit 0

# curl with the bearer token supplied as a config, never as an argument (#489).
# Mirrors _redlog_curl_authed in shell-common.sh, which explains the two
# branches; this script is run on its own and cannot source that file.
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
      curl -K "$_REDLOG_CURL_CONF" "$@"
      rc=$?
      : > "$_REDLOG_CURL_CONF"
      return $rc ;;
    *)
      curl -K /dev/fd/4 "$@" 4<<<"$conf" ;;
  esac
}

# --- Locate token / port files ---
_resolve_redlog_dir() {
  # Native (macOS / Linux / WSL with symlink)
  if [[ -f "$HOME/.redlog/api-token" ]]; then
    # Under WSL a native directory may be stale. Adopt it only while its own
    # token is accepted (/api/health is public and proves nothing about the
    # token); otherwise resolve the Windows profile below (#326). The reasoning
    # is in _redlog_resolve_dir, shell-common.sh, which this mirrors.
    if [[ -z "${WSL_DISTRO_NAME:-}" ]]; then
      echo "$HOME/.redlog"
      return
    fi
    local native_port="" native_code=""
    [[ -f "$HOME/.redlog/api-port" ]] && native_port=$(<"$HOME/.redlog/api-port")
    case "$native_port" in
      ''|*[!0-9]*) ;;
      *)
        native_code=$(printf 'header = "Authorization: Bearer %s"\n' "$(<"$HOME/.redlog/api-token")" \
          | curl --noproxy '*' -s -o /dev/null -w '%{http_code}' --connect-timeout 1 --max-time 2 \
            -K - "http://127.0.0.1:${native_port}/api/whoami" 2>/dev/null)
        case "$native_code" in
          200|503) echo "$HOME/.redlog"; return ;;
        esac ;;
    esac
  fi
  # WSL: resolve from Windows %USERPROFILE%
  if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
    # appendWindowsPath=false leaves cmd.exe off PATH (see shell-common.sh).
    local win_profile win_cmd
    win_cmd=$(command -v cmd.exe) || win_cmd=$(wslpath -u 'C:\Windows\System32\cmd.exe' 2>/dev/null)
    # </dev/null: interop would hand the caller's stdin to cmd.exe (see shell-common.sh).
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

# Cache the resolved dir for the session
if [[ -z "${_REDLOG_DIR:-}" ]]; then
  _REDLOG_DIR=$(_resolve_redlog_dir) || exit 0
  export _REDLOG_DIR
fi

PORT_FILE="$_REDLOG_DIR/api-port"
TOKEN_FILE="$_REDLOG_DIR/api-token"

[[ -f "$PORT_FILE" ]] || exit 0
[[ -f "$TOKEN_FILE" ]] || exit 0

PORT=$(<"$PORT_FILE")
TOKEN=$(<"$TOKEN_FILE")

# --- Resolve reachable host ---
if [[ -z "${_REDLOG_HOST:-}" ]]; then
  _REDLOG_HOST="127.0.0.1"
  if ! curl --noproxy '*' -sf --connect-timeout 1 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    # WSL2 NAT mode: try the Windows host gateway
    if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
      gw=$(ip route show default 2>/dev/null | awk '{print $3; exit}')
      if [[ -n "$gw" ]] && curl --noproxy '*' -sf --connect-timeout 1 "http://${gw}:${PORT}/api/health" >/dev/null 2>&1; then
        _REDLOG_HOST="$gw"
      fi
    fi
  fi
  export _REDLOG_HOST
fi

# A standalone bash script cannot infer its caller from its own runtime or
# the login $SHELL; use the adapter's declared identity, or unknown (#325).
REPORTED_SHELL="${REDLOG_SHELL:-unknown}"
REPORTED_SHELL="${REPORTED_SHELL##*/}"

# --- Build and send event ---
PAYLOAD=$(python3 -c "
import json, sys, os
d = {
    'agent_type': 'shell',
    'data': {
        'subtype': sys.argv[1],
        'command': sys.argv[2],
        'shell': sys.argv[4],
        'pid': os.getppid()
    }
}
if sys.argv[3]:
    d['data'].update(json.loads(sys.argv[3]))
# #15: the AI agent tool call whose shell ran this, as redlog-agent-cause-env.sh
# set it; the same check shell-common.sh makes.
ok = set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-')
cid, sess = os.environ.get('REDLOG_CAUSE_ID', ''), os.environ.get('REDLOG_CAUSE_SESSION', '')
if os.environ.get('REDLOG_CAUSE_AGENT') == 'claude-code' and 0 < len(cid) <= 128 and 0 < len(sess) <= 128 and set(cid + sess) <= ok:
    d['data']['agent_cause'] = {'agent': 'claude-code', 'session_id': sess, 'tool_use_id': cid}
print(json.dumps(d))
" "$SUBTYPE" "$COMMAND" "$EXTRA" "$REPORTED_SHELL" 2>/dev/null) || exit 0

# Neither the token nor the payload (which carries the command text) goes in
# argv: a process listing shows it to every user on the host (#489). The token
# is a curl config, the payload is stdin.
_redlog_curl_authed "$TOKEN" --noproxy '*' -sf -X POST "http://${_REDLOG_HOST}:${PORT}/api/events" \
  -H "Content-Type: application/json" \
  --data-binary @- \
  --connect-timeout 1 --max-time 2 <<<"$PAYLOAD" >/dev/null 2>&1 &
