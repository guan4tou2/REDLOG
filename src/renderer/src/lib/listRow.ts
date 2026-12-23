/** The one list row of the activity page. Both readings of the records, the
 *  grouped activities (`ActivityResults`) and the raw events (`SearchPanel`),
 *  draw their rows from this, so switching tabs changes the columns and
 *  nothing else. `test/search-read-states.test.tsx` holds them together.
 *
 *  Three nested elements, outermost first:
 *  - `background`: the hover and open-row colour. It bleeds 8px into the page
 *    padding on each side so the text inside does not have to be pushed in:
 *    every line on the page starts at the title's x (01-activity prototype).
 *    8px, not more: the tight density sets `--pad` to 10px.
 *  - `rule`: the line under the row, exactly as wide as the text column, so it
 *    meets the tab row's line at both ends.
 *  - `box`: the row itself. 36px over the 1px rule, a 37px pitch; a minimum
 *    rather than a fixed height so nothing it shows is cut. The global
 *    `--row-h` is other lists'. No horizontal padding.
 *
 *  Two text levels: `primary` is what the row is (15px mono), `meta` is
 *  everything else in it (13px). */
export const listRow = {
  background: '-mx-2 px-2 transition-colors',
  hover: 'hover:bg-redlog-elevated',
  rule: 'border-b border-redlog-border-subtle',
  box: 'grid min-h-9 w-full items-center gap-x-3 py-1 text-left',
  // Offset: the box has no padding, so an outline on its edge would touch the text.
  focus: 'focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-redlog-accent',
  primary: 'min-w-0 truncate font-mono text-sm text-redlog-text',
  meta: 'text-xs',
  target: 'hidden @min-[720px]:block min-w-0 truncate font-mono text-xs tabular-nums text-redlog-text-dim',
  content: 'flex min-w-0 items-center gap-2'
}
