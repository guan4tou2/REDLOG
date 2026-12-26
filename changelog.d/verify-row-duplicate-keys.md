- **Both verifiers refuse a row that writes a key twice (#315).** A line of
  `events.jsonl` or `events_logged.jsonl`, or the `data` it carries, that
  writes a key twice in one object now fails verification in the app and in
  `tools/redlog-verify.py` (exit 1), naming the file, the line and the key.
  JSON parsers keep the last of two equal keys and SQLite's `json_extract` the
  first, so such a row could be hashed as one thing and read as another.
  RedLog never writes one, so no bundle it wrote changes verdict. The key is
  printed with control and bidi characters removed, a lone surrogate as
  U+FFFD, and at most 200 characters, the same in both verifiers.
