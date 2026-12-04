// Spec 077 T014: the body-store pointer of each body field. Moved here from redact-export.ts, which Spec 077 T016 (slice D5) deleted.

// A masked HTTP body field also has a sha256 body-store pointer (`*_ref`); a
// consumer that follows the ref (HAR's readBody) would fetch the full original
// bytes and defeat the mask. So when a body field is masked, drop its ref too.
export const BODY_REF_FOR: Record<string, string> = {
  request_body: 'request_body_ref',
  request_body_preview: 'request_body_ref',
  response_body: 'response_body_ref',
  response_body_preview: 'response_body_ref',
  response_preview: 'response_body_ref',
  ws_body: 'ws_body_ref',
  ws_preview: 'ws_body_ref',
  tcp_body: 'tcp_body_ref',
  tcp_preview: 'tcp_body_ref',
  output_body: 'output_body_ref',
  output: 'output_ref',
  stdout: 'stdout_ref',
  stderr: 'stderr_ref'
}
