- **A PowerShell window closed right after a command keeps that command.** When
  RedLog was not answering and the shell exited while its first event was still
  being sent, that event could stay behind in `~/.redlog/outbox/` until another
  PowerShell window was opened, so the command's start was missing from the
  spool. The exit now waits for the event being sent (up to 10 s in all) before
  it moves the rest to `~/.redlog/pending/`.
