- **Operator ID and name are checked, and the signing key is shown (C3.2).**
  Settings, Scope and project, Operator now refuses an operator ID that
  cannot name this computer's signing key file (empty, over 128 characters,
  `.` or `..`, `/` or `\`, control characters, `< > : " | ? *`, or a final
  dot or space) with the reason. Before, a blank ID was put back to the old
  one and an unsafe one was dropped on save without a word. A name keeps any
  letters, Chinese included, up to 128 characters, and is refused if it holds
  control characters or text-direction marks. Main refuses the same values
  in a config save. Settings, About shows the SHA-256 fingerprint of this
  computer's public key for the open project's operator ID, or says that it
  holds none; showing it never creates a key. Rows already recorded keep the
  ID they were stamped with.
- **A new operator ID is checked more strictly, and a name read at project
  open is cleaned.** A new ID is refused if it is a Windows device name (CON,
  PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, in any case, with or without an
  extension), or if it holds control, text-direction or zero-width characters.
  An ID already in use is not refused, so its key file and signatures still
  resolve. A name is also refused for U+061C and the zero-width characters.
  A name from a config.yaml the page did not write has those characters
  removed for the operators table and the bundle's `signedBy` when the
  project opens, and the removal is logged; refusing would stop the project
  from opening.
