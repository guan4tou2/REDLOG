- **Kali's Bash prompt with `history -a` added no longer hides a command.** When
  Kali's own `.bashrc` was followed by RedLog's hook and then
  `PROMPT_COMMAND="$PROMPT_COMMAND; history -a"`, the first line typed in a
  terminal was recorded as `history -a`, with that line's exit status. It is now
  recorded as the line that was typed. (#36)
