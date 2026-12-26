- **The export dialog previews and approves AI transcripts (#14, Spec 080).**
  A bundle of the whole project shows an "AI transcripts" section, closed by
  default. It lists each session with its status, line and byte counts and
  what masking replaced, shows the masked text, and asks for approval of the
  sessions you tick; nothing is ticked by default. The app then asks in its
  own dialog, which names each session and defaults to Cancel. A refusal says
  why: the export leaves events out, a transcript is not text, or it changed
  after the preview. Both verifiers now also fail an approval row or a v5
  manifest that writes a key twice.
