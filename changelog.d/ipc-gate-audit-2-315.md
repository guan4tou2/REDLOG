- **The IPC gate's self-check covers more of Electron.** RedLog now records
  each window's listeners as Electron creates it, before any other code runs.
  The check then reports any listener on the events that carry page traffic,
  and any listener on another event beyond the ones RedLog itself adds. It
  also reports a gate listener or handler removed behind the gate's back. It
  reports RedLog's own URL scheme names and http, https and file if they are
  served or intercepted where they should not be, on every session in use.
  In a bundle view, RedLog drops any message that carries a message port,
  and runs the check again every 5 seconds and whenever a window takes focus.
  (#315)
