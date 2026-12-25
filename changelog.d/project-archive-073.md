- **Archive a closed project.** The project list can archive and unarchive a
  project that is not open. An archived project opens read-only: nothing is
  captured, no row or setting is written, no cleanup runs, waiting handoff
  files stay for later, and its database and WAL keep their bytes. The status
  bar says "Read-only". Unarchive makes the next open an ordinary one.
  (Spec 073 FR-031, FR-032)
