- **Mask words are a setting (C3.2).** Settings, Scope and evidence, Loot
  detection now holds *Mask words*, the `redaction.denylist` list that before
  this was only in config.yaml. One entry per line; `/pattern/` is a regular
  expression. The page refuses a word shorter than 4 characters, an entry
  longer than 200 and a pattern that does not compile (one that does not
  compile made every export refuse to start). A test box runs the list on a
  pasted line and shows both results: the capture view masks the whole token
  of 16 or more characters that holds a word, and an export replaces the word
  itself. Nothing in the box is stored.
