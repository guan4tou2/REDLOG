- **The terminal and the session replay now share one bottom panel, as two
  tabs.** Opening a replay shows its tab. Switching tabs keeps the replay's
  position and the terminal's tabs. A view switch does not interrupt either.
  The Replay tab appears only while a replay is loaded, and only its close
  button unloads it: Escape no longer throws a replay away. ⌘7 and ⌃` still
  open and close the terminal; on the Replay tab they switch to the terminal.
  A panel opened only for a replay starts no shell. In an archived project the
  Terminal tab is shown disabled with the reason, and replays still play. The
  replay player now fills the panel's height. (UI v2 P1-6)
