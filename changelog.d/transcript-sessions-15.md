- **Switch between AI sessions and filter their tool calls (#15).** In
  Activity > AI conversations, each session opened from the session menu
  gets a tab beside "All sessions" (up to four), reached with the arrow keys.
  Switching back finds the session scrolled and folded as it was left. Two
  filters narrow the loaded tool calls: by target, read from the call's own
  input with the same code as the scope warning and from the captured rows
  that name it, and "Verified only". A verified call now lists one line per
  command run instead of one per captured row. Live updates are gathered for
  300 ms, and a long session draws 200 entries at a time.
