- **The reader says when a row's scope at the time differs from now.** RedLog
  replays the scope versions on the chain to work out whether each row was in
  scope when it happened. When that differs from the scope now, the reader's
  first line adds "Out of scope at the time" or "Scope at the time unknown".
  Rows recorded before a project's first scope version get no word; they still
  count as unknown at the time. (Spec 077 T102)
