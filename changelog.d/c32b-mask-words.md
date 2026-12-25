- **Mask words are a setting (C3.2).** Settings, Scope and evidence, Loot
  detection now holds *Mask words*, the `redaction.denylist` list that before
  this was only in config.yaml. One entry per line; `/pattern/` is a regular
  expression. The page refuses a word shorter than 4 characters, an entry
  longer than 200 and a pattern that does not compile (one that does not
  compile made every export refuse to start). A test box runs the list on a
  pasted line and shows both results: the capture view masks the whole token
  of 16 or more characters that holds a word, and an export replaces the word
  itself. Nothing in the box is stored.
- **Every denylist pattern runs under a time bound.** A `/pattern/` in
  `redaction.denylist` is the operator's, and Settings now takes it from a
  text box, so one that backtracks without end (`(a+)+$` on a long run of `a`)
  could hang ingest in the main process or an export. Mask words refuses the
  known shapes before they are saved (a repeated group that holds a repeat or
  alternatives, a back-reference). For anything else, and for patterns
  written in config.yaml, the capture view runs every pattern in the bounded
  worker plugin patterns already used (250 ms per event, then the pattern is
  stopped), and an export runs them there too (2 s per field). An export whose
  pattern runs out of time stops with an error that names the pattern by
  number, not by value, instead of writing the field unmasked.
- **Allowlist patterns are bounded too, and fail toward masking.** A
  `/pattern/` in `redaction.allowlist` runs in the same bounded worker at
  capture. One that runs out of time is stopped and lets nothing through, so
  its tokens stay masked. One that backtracks without end by its shape is left
  out when the rules are loaded, with a log line that does not name it.
