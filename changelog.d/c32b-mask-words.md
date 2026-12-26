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
- **`GET /api/config` leaves the redaction lists out.** A mask word is a
  value the operator does not want read, so a read-token holder no longer
  gets `redaction.denylist` or `allowlist`, as the exclusion rules were
  already left out.
- **Mask words says what it did not do.** A pattern live capture stopped this
  session for taking too long is listed under the words. The test box runs
  with a stopped set of its own, so a slow pattern tried there does not stop
  it in live capture, and it says how many saved entries it left out (ones
  the page would refuse now), which exports still apply. A list that is full
  (200 entries) refuses another entry in the box instead of dropping it on
  save.
