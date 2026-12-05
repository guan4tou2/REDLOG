#!/usr/bin/env bash
# Install apt packages on a CI runner without letting a bad mirror decide the
# result. Used by every workflow step that needs a system package.
#
#   bash scripts/ci-apt-install.sh <package>...
#
# A runner's mirror stalls or refuses a connection a few times a month, before
# anything of this repository has run:
#   2026-11-18  the e2e job sat in apt for 13 and 16 minutes with no output;
#   2026-11-30  "Linux package smoke" failed on one archive
#               (netcat-traditional: Connection failed) after `apt-get update`
#               had succeeded.
# So each apt call is bounded, and update + install are tried three times as a
# pair: the index is refreshed again before a retry, because a retry against
# the same stale or half-fetched index fails the same way. The calling step
# sets `timeout-minutes` so the three attempts cannot outlive it.
set -u

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <package>..." >&2
  exit 2
fi

for attempt in 1 2 3; do
  if sudo timeout 120 apt-get update \
    && sudo timeout 240 apt-get install -y "$@"; then
    exit 0
  fi
  echo "::warning::apt attempt ${attempt} failed or timed out; retrying"
  sleep 5
done

echo "::error::apt did not finish in three bounded attempts"
exit 1
