- **⌘F / Ctrl+F in a terminal opens its buffer search every time.** In a
  terminal pane, including the one the project picker shows, ⌘F sometimes
  went to the page's filter instead, and the buffer search did not open.
  Which one won depended on the order the two shortcut handlers were set
  up. With focus inside a terminal, ⌘F now always opens that terminal's
  search. With focus elsewhere, it opens the page's filter. One press opens
  one search.
