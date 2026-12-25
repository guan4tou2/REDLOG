- **A closed project can be backed up and restored (Spec 073 FR-038, FR-039).**
  The project menu in the picker has "Back up…": RedLog writes a folder with a
  consistent copy of `timeline.db` (rows still in the WAL included), every other
  project file, and `redlog-backup.json` with each file's size and SHA-256.
  Signing keys and the API token are not in it; the old rows verify with the
  public keys the database holds. "Restore from backup" checks the manifest,
  every hash, the engagement, the signing key and the free space before it
  writes, then restores to a new project folder. It never overwrites a project
  and refuses an engagement that is already on this computer. A restore on a
  computer without the operator's signing key is refused for now.
