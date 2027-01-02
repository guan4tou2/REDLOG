- **The shell hook adds far less time to a command.** In zsh and bash, a
  command whose output is recorded used to wait for a Python process to start,
  over 100 ms on the Linux machine it was measured on. Each terminal now keeps
  one ready, and the same command costs under 10 ms there in zsh and bash 5,
  and about 12 ms in bash 3.2. The first command of a new terminal can still
  take the old time. Each recording terminal keeps
  two small idle Python processes for this. (#25)
- **zsh keeps the output of a line with `exit` in a subshell.** A line such as
  `( make; exit 1 )` was recorded without its output.
- **Long output is recorded whole on macOS while RedLog is busy.** What waited
  to be sent was limited by the number of reads, and macOS makes small ones, so
  a command that printed more than about 64 KB at once could lose part of its
  record.
- **A Python upgrade under an open terminal no longer records a command twice.**
