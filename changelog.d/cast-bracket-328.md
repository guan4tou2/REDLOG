- **A built-in terminal command's replay no longer reaches into the command
  before it.** A `session_start` or `session_end` row sent through the API or
  the spool with a built-in pane's id no longer resets that pane's open command:
  only the built-in terminal's own rows do. A replay of a command with no byte
  range, read by time, now starts at the previous command's end in the same
  recording, and returns no output when nothing is left between the two.
  (#328)
