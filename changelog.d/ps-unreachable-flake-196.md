- **A PowerShell terminal no longer stops sending after one dropped request.**
  A RedLog that took the connection and reset it is now seen as running, even
  when the first request of a busy shell took over a second. Before, that
  request was taken for a stale port and the next 30 s of rows went straight
  to the spool. (#196)
