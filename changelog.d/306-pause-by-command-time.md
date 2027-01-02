- **A command typed while paused is not recorded when it arrives late.** A
  shell's events can reach RedLog a few seconds after the command. One typed
  just before Resume and delivered just after it was recorded; RedLog now checks
  when it was typed against the recorded pauses and refuses it, and its end with
  it. A command typed just before Pause that arrives during the pause is still
  not recorded. (#306)
