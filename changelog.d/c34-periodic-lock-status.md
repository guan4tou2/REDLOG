- **Periodic screenshots stop while the screen is locked or the machine
  sleeps.** They start again when it is unlocked or wakes. A frame being taken
  at the moment of the lock is not kept. Lock is detected on macOS and
  Windows; on Linux only sleep stops them. A read-only project (archived)
  never starts the timer. Capture health now reports periodic capture's own
  state on the screenshot row: off, running, paused, suspended (locked or
  asleep), unavailable (no project, read-only, or no Screen Recording
  permission) or error, with the time of the last frame and how many unchanged
  frames were left out.
