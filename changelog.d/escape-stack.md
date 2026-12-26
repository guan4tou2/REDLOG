- **Each Escape now closes one thing, the top one, in a fixed order.** The
  order is: a menu (the terminal's shell menu included), then a dialog, the
  command palette or the export sheet, then the recording popover. Next comes
  a text field, then a multi-select selection, and last the Inspector. Before,
  each of these handled Escape on its own, so the order depended on which one
  listened first. A search or filter field clears its text on the first
  Escape and loses focus on the next. Other fields only lose focus, so a form
  you are typing in is never wiped. With focus in the terminal, Escape goes to
  the terminal and closes nothing. (UI v2 spec §12.3)
