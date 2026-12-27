- **The shell prompt waits less for RedLog.** In zsh and bash on macOS and
  Linux, the hook now writes each event to a file in `~/.redlog/outbox/`
  (owner-only, removed once delivered), and a background helper, one per
  terminal, sends it to RedLog. The prompt no longer starts `curl` for each
  event or `python3` to finish a captured command. Events reach RedLog in
  order. When RedLog is not running, events are kept for replay as before,
  and the scope and unsaved notices still appear. A scope notice for a
  command that finishes before RedLog answers appears at the next prompt.
  `REDLOG_SENDER=off` restores the old way. Git Bash and PowerShell are
  unchanged. (#25)
