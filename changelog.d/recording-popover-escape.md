- **Escape always closes the recording status.** When ⌘1 opened it on a busy
  renderer, an Escape pressed before focus reached the popover was lost and
  the popover stayed open. Focus now moves in the same render that opens it,
  and Escape closes the popover wherever focus is.
