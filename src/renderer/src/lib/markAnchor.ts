/** The event the page has selected, as the mark row needs to name it: what to
 *  cite (`id`), when it happened (`ts`) and the one line that says which it is.
 *  A page reports it while a row is selected and null when none is. */
export interface MarkEventAnchor {
  id: string
  ts: number
  title: string
}
