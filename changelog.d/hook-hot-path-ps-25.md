- **The PowerShell prompt no longer waits for RedLog.** The PowerShell hook
  now writes each command's two events to `~/.redlog/outbox/` and a sender
  inside the same shell delivers them. Before, the prompt sent both itself,
  each with a 2 s timeout. When RedLog is not running, events are kept for
  replay as before. When a shell closes before its events are sent, they are
  kept for replay too. The "not being recorded" notice can appear one prompt
  later than before. `REDLOG_SENDER=off` restores the old way. Verified with
  pwsh 7.7 on macOS; Windows PowerShell 5.1 and Windows itself are not yet
  verified. (#25)
