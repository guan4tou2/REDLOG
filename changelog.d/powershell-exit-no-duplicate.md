- **A PowerShell window that closes while RedLog is not answering keeps each
  command once, in order.** On a busy machine, closing the shell could keep a
  command's row twice, or keep the next command's start ahead of this one's end.
  The shell's exit now leaves its waiting events to the one sender that already
  holds them, and events kept in the same millisecond keep their order.
