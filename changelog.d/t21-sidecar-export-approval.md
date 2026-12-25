- **A bundle can carry the AI transcripts the operator previewed and approved
  (#14, Spec 080).** By default no export includes the raw AI transcripts. A
  bundle of the whole project can now carry chosen sessions, masked by the
  bundle's policy and cut at the export's snapshot, after the operator approves
  exactly those bytes for that one export. The approval is a signed
  `system.raw_transcripts_approved` row on the chain and is repeated in
  `manifest.rawAgentTranscripts`; the app's verifier and `tools/redlog-verify.py`
  fail a bundle whose transcripts no matching approval covers, or whose bytes
  differ from it. A session with a withheld event cannot be approved. Older
  bundles verify as before. The export dialog's preview arrives in a follow-up.
