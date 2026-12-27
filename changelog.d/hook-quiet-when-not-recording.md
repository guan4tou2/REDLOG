- **A terminal that never recorded says nothing about RedLog.** A terminal
  opened while RedLog was not started, or had no project open, no longer
  prints "RedLog is not reachable" or "no project is open". The notice comes
  only after RedLog has taken one of that terminal's commands and then lost
  them, once per reason as before. `redlog status` still says the true state.
- **The shell hook loads only in an interactive shell.** `bash -c`, `zsh -c`,
  `zsh -i -c`, a script that reads `.bashrc`, and PowerShell started with
  `-Command`, `-File` or `-NonInteractive` no longer load the recorder.
  `REDLOG_HOOK_NONINTERACTIVE=1` loads it in such a shell.
