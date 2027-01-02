- **The shell hook adds far less time to a command.** In zsh and bash, a
  command whose output is recorded used to wait for a Python process to start,
  over 100 ms on the Linux machine it was measured on. Each terminal now keeps
  one ready, and the same command costs under 10 ms there in zsh and bash 5,
  and about 12 ms in bash 3.2. The first command of a new terminal can still
  take the old time. Each recording terminal keeps
  two small idle Python processes for this. (#25)
- **zsh keeps the output of a line with `exit` in a subshell.** A line such as
  `( make; exit 1 )` was recorded without its output.
