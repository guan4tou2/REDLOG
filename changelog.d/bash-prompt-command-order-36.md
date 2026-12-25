- **bash keeps recording when an rc line adds to `PROMPT_COMMAND` after the
  hook.** `PROMPT_COMMAND="$PROMPT_COMMAND; history -a"` placed after the
  hook's `source` line used to record `history -a` at every prompt and drop
  every typed line. A piece put in front (`PROMPT_COMMAND="x;$PROMPT_COMMAND"`)
  used to record every line with that piece's exit status. The hook now puts
  its own pieces back at both ends at the next prompt; the operator's pieces
  still run and still see the line's `$?`. (#36)
