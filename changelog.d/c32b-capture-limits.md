- **Capture limits are settings (C3.2).** Settings, HTTP capture, Capture
  limits holds two values the managed proxy starts with. *Largest HTTP body
  kept* is 5 MiB by default (it was a fixed 10 MiB), from 64 KiB to 10 MiB; a
  longer body is cut and marked as cut, with its original size, as before.
  *Skip binary bodies from* is 1 MiB by default: an image, audio, video, font
  or archive body at least that large is not kept, and the event records its
  type, size and SHA-256 in its place, shown in the HTTP detail. 0 keeps every
  body. A running proxy restarts when either changes.
