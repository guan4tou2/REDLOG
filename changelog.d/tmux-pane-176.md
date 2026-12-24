- **A terminal in tmux is named by its pane.** The bash, zsh and PowerShell
  hooks record the tmux pane a shell runs in (`tmux_pane`, such as `%3`, and
  `tmux_target`, such as `op:2.1`) with every event. The Timeline names that
  terminal `zsh tmux op:2.1` instead of `zsh 4821`, and the event detail lists
  the pane. The hooks ask tmux once when the shell starts and not for each
  command. A shell outside tmux, and every row recorded before, reads as it
  did. (#176)
