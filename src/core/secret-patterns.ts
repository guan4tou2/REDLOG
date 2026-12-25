// Every secret shape RedLog recognises, defined once (Spec 025).
//
// Two consumers act on these shapes and used to carry their own copies:
// transcript redaction (`secret-redaction.ts`), which masks secrets in AI
// agent transcripts before they are stored, and loot detection
// (`loot-detector.ts`), which records secrets found in captured output as loot.
// The copies had drifted — a GitHub token was masked but never loot, an NTLM
// hash was loot but never masked — and nothing showed it, because each list
// only looked complete from inside its own file.
//
// The operator chose to consolidate WITHOUT changing either consumer's
// behaviour. So this file holds the shapes, and the two coverage lists below
// reproduce exactly what each consumer did. Where they differ, that difference
// is now the thing you see here, side by side, instead of an accident spread
// across two files. Changing coverage is a policy decision; make it in these
// lists.
//
// Two shapes are near-duplicates on purpose, because the consumers matched
// them differently and the operator chose not to change that:
//   jwt_three_segment vs jwt_with_json_payload
//   private_key_block vs private_key_header
// and `named_secret_assignment` (redaction, masks name and value) differs from
// `named_secret_value` (loot, captures the value) for the same reason.
//
// Every shape runs on the main thread over captured output (up to 8 MiB), so
// each one must take time linear in its input. Two rewrites keep that true
// without changing a single match (test/secret-patterns-linear.test.ts holds
// the old sources and proves both the equivalence and the bound):
//
// - `X{n}X*`, never `X{n,}`. They match the same strings in the same order,
//   but V8 keeps backtracking state on its stack for every character a
//   counted `{n,}` loop takes: a multi-MiB run of `sk-sk-…` or `password=…`
//   threw "Maximum call stack size exceeded" out of the scan.
// - A start guard, where a match could begin at many places inside one run.
//   A JWT's first segment, a URI scheme and a PEM block are each a run of one
//   character class whose match is decided only at the run's end; started
//   from every `eyJ` / letter / header in the run, each start re-read the rest
//   of it — quadratic (128 KiB of `eyJeyJ…` took 5.2 s). The guard admits
//   only the first possible start in a run. If that one fails, every later
//   start fails for the same reason, so nothing that used to match is lost.

/** A recognised secret shape. The literal is copied verbatim from the
 *  consumer it came from; `compileShape` hands each caller its own instance,
 *  because a global RegExp carries `lastIndex` state between calls. */
export interface SecretShape {
  pattern: RegExp
  description: string
}

export const SECRET_SHAPES = {
  named_secret_assignment: {
    pattern: /(?<name>api[_-]?key|api[_-]?secret|token|password|passwd|secret|authorization)[=: ]+\S+/gi,
    description: '`api_key=` / `token:` / `password ` style assignment, value to end of token'
  },
  bearer_token: {
    pattern: /bearer\s+[A-Za-z0-9_\-.]+/gi,
    description: '`Bearer <token>`'
  },
  aws_access_key: {
    pattern: /AKIA[0-9A-Z]{16}/g,
    description: 'AWS access key id'
  },
  prefixed_api_key: {
    pattern: /(?:sk-|sk_live_|sk_test_)[A-Za-z0-9_-]{20}[A-Za-z0-9_-]*/gi,
    description: '`sk-` / `sk_live_` / `sk_test_` prefixed API key'
  },
  private_key_block: {
    // Header to the first footer after it. The lookbehind skips a header when
    // an earlier header has no footer between the two: the earlier one's
    // block, if it has one, already reaches past this header, and if it has
    // none, neither has this one. An earlier header that begins inside a
    // footer's closing dashes does not count — the scan never starts there.
    pattern: /-----BEGIN[A-Z ]*PRIVATE KEY-----(?<!(?<!-----END[A-Z ]*PRIVATE KEY-{0,4})-----BEGIN[A-Z ]*PRIVATE KEY(?=-----)(?:(?!-----END[A-Z ]*PRIVATE KEY-----)[\s\S])*?-----BEGIN[A-Z ]*PRIVATE KEY-----)[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----/g,
    description: 'a whole PEM private key block, header to footer'
  },
  jwt_three_segment: {
    // The lookbehind: no earlier `eyJ` in the same base64url run.
    pattern: /eyJ(?<!eyJ[A-Za-z0-9_-]*?eyJ)[A-Za-z0-9_-]{10}[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{10}[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{10}[A-Za-z0-9_-]*/g,
    description: 'any three dot-separated base64url segments starting `eyJ`'
  },
  github_pat: {
    pattern: /ghp_[A-Za-z0-9]{36}/g,
    description: 'GitHub personal access token'
  },
  gitlab_pat: {
    pattern: /glpat-[A-Za-z0-9_-]{20}/g,
    description: 'GitLab personal access token'
  },
  slack_token: {
    pattern: /xox[bpsa]-[A-Za-z0-9-]{10}[A-Za-z0-9-]*/g,
    description: 'Slack token'
  },
  npm_token: {
    pattern: /npm_[A-Za-z0-9]{36}[A-Za-z0-9]*/g,
    description: 'npm token'
  },
  huggingface_token: {
    pattern: /hf_[A-Za-z0-9]{20}[A-Za-z0-9]*/g,
    description: 'Hugging Face token'
  },
  google_oauth_client_secret: {
    pattern: /GOCSPX-[A-Za-z0-9_-]+/g,
    description: 'Google OAuth client secret'
  },
  uri_userinfo_credentials: {
    // The lookbehind: the scheme starts where its run of letters does.
    pattern: /(?<![a-z+])[a-z+]+:\/\/[^/:@\s]+:[^/@\s]+@[^\s]+/gi,
    description: '`scheme://user:pass@host` credentials in a URI'
  },
  der_base64_key: {
    pattern: /MII[A-Za-z0-9+/]{100}[A-Za-z0-9+/]*={0,2}/g,
    description: 'DER key material in base64 (`MII…`)'
  },
  crypt_password_hash: {
    pattern: /\$[126][\$a-z]*\$[./A-Za-z0-9]+/g,
    description: 'crypt(3) password hash (`$1$`, `$2*$`, `$6$`)'
  },
  ntlm_hash_pair: {
    pattern: /[a-fA-F0-9]{32}:[a-fA-F0-9]{32}/g,
    description: 'LM:NT hash pair'
  },
  private_key_header: {
    // The first line of key material is part of the match so two keys with
    // the same header are two values (Spec 031); the header alone is not the
    // secret. The algorithm is a non-capturing group — it is not the value.
    pattern: /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+)?PRIVATE KEY-----(?:\s*[A-Za-z0-9+/=]{16}[A-Za-z0-9+/=]*)?/g,
    description: 'a PEM private key header, with its first line of key material when present'
  },
  jwt_with_json_payload: {
    // The lookbehind: no earlier `eyJ` in the same base64url run.
    pattern: /eyJ(?<!eyJ[A-Za-z0-9_-]*?eyJ)[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    description: 'a JWT whose payload segment also starts `eyJ`'
  },
  named_secret_value: {
    pattern: /(?:api[_-]?key|apikey|token|secret|password)\s*[=:]\s*['"]?([^\s'"]{8}[^\s'"]*)/gi,
    description: '`api_key=` / `token:` style assignment, capturing the value (8+ chars)'
  },
  database_url: {
    pattern: /(?:mysql|postgres|mongodb|redis):\/\/[^\s]+/gi,
    description: 'mysql/postgres/mongodb/redis connection URL'
  },
  shadow_entry: {
    pattern: /^[a-z_][a-z0-9_-]*:\$[^:]+:[^:]*:[^:]*:[^:]*:[^:]*:/gm,
    description: 'an /etc/shadow line with a hash'
  },
  basic_auth_header: {
    pattern: /(?:Authorization|auth):\s*Basic\s+[A-Za-z0-9+/=]{10}[A-Za-z0-9+/=]*/gi,
    description: '`Authorization: Basic <base64>`'
  },
  // ─── AD and SSH credential material (#176) ───────────────────────────────
  // Each is the line or block a tool prints, as the tool prints it. Each
  // starts only where its first field can start (after whitespace, or at a
  // literal prefix) and every variable-length field is bounded, so a run of
  // near-misses costs a bounded amount per start and the scan stays linear
  // (test/secret-patterns-linear.test.ts).
  ntlmv2_response: {
    // Responder, ntlmrelayx and hashcat -m 5600: user::domain:server
    // challenge (8 bytes):NTProofStr (16 bytes):blob. NTLMv1 has 24-byte
    // fields where the challenge is, and does not match.
    // It starts at the `::`, a literal the scan finds fast, and the user before
    // it is checked behind: started at the user, the scan tried every word of
    // an 8 MiB output and cost 50 ms more there; this costs 3. So the value is
    // `::domain:challenge:proof:blob`, unique by its challenge, and the user
    // stays in the line the loot row shows.
    pattern: /::(?<=(?<![^\s:])[^\s:]{1,256}::)[^\s:]{0,256}:[0-9a-fA-F]{16}:[0-9a-fA-F]{32}:[0-9a-fA-F]{32}[0-9a-fA-F]*/g,
    description: 'a NetNTLMv2 challenge response (`user::DOMAIN:challenge:proof:blob`), recorded from the `::`'
  },
  kerberos_tgs_hash: {
    // GetUserSPNs.py, Rubeus kerberoast, hashcat -m 13100 / 19600 / 19700:
    // `$krb5tgs$<etype>$` and the principal fields, then the checksum (16 or
    // 12 bytes) and the encrypted part.
    pattern: /\$krb5tgs\$(?:23|17|18)\$[^\s$]{1,512}(?:\$[^\s$]{1,512}){1,4}\$[0-9a-fA-F]{24}[0-9a-fA-F]{0,8}\$[0-9a-fA-F]{64}[0-9a-fA-F]*/g,
    description: 'a Kerberoast service ticket hash (`$krb5tgs$`)'
  },
  kerberos_asrep_hash: {
    // GetNPUsers.py, Rubeus asreproast, hashcat -m 18200 / 32100 / 32200:
    // `$krb5asrep$<etype>$user@REALM:` (or `$user$REALM$`), the checksum and
    // the encrypted part.
    pattern: /\$krb5asrep\$(?:23|17|18)\$[^\s:$]{1,512}(?:[:$][^\s:$]{1,512}){0,3}[:$][0-9a-fA-F]{24}[0-9a-fA-F]{0,8}\$[0-9a-fA-F]{64}[0-9a-fA-F]*/g,
    description: 'an AS-REP roast hash (`$krb5asrep$`)'
  },
  sam_ntds_line: {
    // secretsdump.py, nxc --sam / --ntds, pwdump: `user:rid:LM:NT:::`, the
    // user as printed (`DOMAIN\user`, `HOST$`). The LM:NT pair inside it is
    // also `ntlm_hash_pair`, as a shadow line is also a crypt hash.
    // From the `:` before the rid, with the user checked behind, for the
    // reason `ntlmv2_response` gives (54 ms against 7 on 8 MiB): the value is
    // `:rid:LM:NT:::`, and the user is in the line the loot row shows.
    pattern: /:(?<=(?<!\S)[^\s:]{1,256}:)\d{1,10}:[0-9a-fA-F]{32}:[0-9a-fA-F]{32}:::/g,
    description: 'a SAM or NTDS account line (`user:rid:LM:NT:::`), recorded from the rid'
  },
  openssh_private_key_block: {
    // The whole key. `private_key_header` keeps the header and its first line,
    // and every OpenSSH key of one type begins with the same first line, so
    // there two keys were one value and only that line was masked.
    pattern: /-----BEGIN OPENSSH PRIVATE KEY-----\r?\n(?:[A-Za-z0-9+/=]{1,128}\r?\n){1,512}-----END OPENSSH PRIVATE KEY-----/g,
    description: 'a whole OpenSSH private key, header to footer'
  },
  putty_private_key: {
    // A PuTTY .ppk, version 2 or 3: the header to the last line of
    // `Private-Lines`. The public lines in between make two keys two values.
    pattern: /PuTTY-User-Key-File-[23]: [A-Za-z0-9@.-]{1,64}\r?\n(?:[^\r\n]{0,256}\r?\n){0,64}?Private-Lines: \d{1,3}\r?\n(?:[A-Za-z0-9+/=]{1,128}\r?\n){0,63}[A-Za-z0-9+/=]{1,128}(?![A-Za-z0-9+/=-])/g,
    description: 'a PuTTY private key file (`.ppk`), header to its private lines'
  }
} satisfies Record<string, SecretShape>

export type SecretShapeId = keyof typeof SECRET_SHAPES

/** A fresh RegExp for one shape — never share the table's instance. */
export function compileShape(id: SecretShapeId): RegExp {
  const { pattern } = SECRET_SHAPES[id]
  return new RegExp(pattern.source, pattern.flags)
}

// ─── Coverage: who acts on which shape ──────────────────────────────────────

/** Masked in AI agent transcripts before storage, in this order — each
 *  replacement runs over the previous one's output. */
export const REDACT_IN_TRANSCRIPTS: ReadonlyArray<{ shape: SecretShapeId; replacement: string }> = [
  { shape: 'named_secret_assignment', replacement: '$<name>=[REDACTED]' },
  { shape: 'bearer_token', replacement: 'Bearer [REDACTED]' },
  { shape: 'aws_access_key', replacement: '[AWS_KEY_REDACTED]' },
  { shape: 'prefixed_api_key', replacement: '[API_KEY_REDACTED]' },
  { shape: 'private_key_block', replacement: '[PRIVATE_KEY_REDACTED]' },
  { shape: 'jwt_three_segment', replacement: '[JWT_REDACTED]' },
  { shape: 'github_pat', replacement: '[GITHUB_TOKEN_REDACTED]' },
  { shape: 'gitlab_pat', replacement: '[GITLAB_TOKEN_REDACTED]' },
  { shape: 'slack_token', replacement: '[SLACK_TOKEN_REDACTED]' },
  { shape: 'npm_token', replacement: '[NPM_TOKEN_REDACTED]' },
  { shape: 'huggingface_token', replacement: '[HF_TOKEN_REDACTED]' },
  { shape: 'google_oauth_client_secret', replacement: '[GOOGLE_OAUTH_REDACTED]' },
  { shape: 'uri_userinfo_credentials', replacement: '[URI_CREDENTIALS_REDACTED]' },
  { shape: 'der_base64_key', replacement: '[BASE64_KEY_REDACTED]' }
]

/** Cheap pre-check for `REDACT_IN_TRANSCRIPTS`: text matching none of these
 *  markers cannot match any shape above, so redaction skips it. It lives here
 *  because it must cover every redacted shape — a shape added to the list but
 *  not to this marker set would be silently skipped for every input. A test
 *  asserts that coverage for each shape's sample. */
export const TRANSCRIPT_PREFILTER = /api[_-]?key|api[_-]?secret|token|password|passwd|secret|authorization|bearer|AKIA|sk[-_]|BEGIN|eyJ|ghp_|glpat|xox[bpsa]-|npm_|hf_|GOCSPX|:\/\/[^/:@\s]+:[^/@\s]+@|MII[A-Za-z0-9+/]{20}/i

/** Recorded as loot, in this order — the match order is the order of the loot
 *  event's `matches`, which is chained, so it must not change. `type` is the
 *  value stored on the event. `group` is which part of the match is the value:
 *  0 for the whole match, n for capture group n — never inferred (Spec 031).
 *  The CTF flag pattern that used to follow
 *  `shadow_entry` was removed (product identity: no proof/flag/exam). */
export const DETECT_AS_LOOT: ReadonlyArray<{ shape: SecretShapeId; type: string; confidence: 'high' | 'medium' | 'low'; group: number }> = [
  { shape: 'crypt_password_hash', type: 'password_hash', confidence: 'high', group: 0 },
  { shape: 'ntlm_hash_pair', type: 'ntlm_hash', confidence: 'high', group: 0 },
  { shape: 'private_key_header', type: 'private_key', confidence: 'high', group: 0 },
  { shape: 'aws_access_key', type: 'aws_key', confidence: 'high', group: 0 },
  { shape: 'jwt_with_json_payload', type: 'jwt', confidence: 'medium', group: 0 },
  { shape: 'named_secret_value', type: 'generic_api_key', confidence: 'medium', group: 1 },
  { shape: 'database_url', type: 'database_url', confidence: 'high', group: 0 },
  { shape: 'shadow_entry', type: 'shadow_entry', confidence: 'high', group: 0 },
  { shape: 'basic_auth_header', type: 'base64_creds', confidence: 'medium', group: 0 },
  // #176. After every older entry, so a text that matched before still yields
  // its old matches first and in the old order.
  { shape: 'ntlmv2_response', type: 'ntlmv2_response', confidence: 'high', group: 0 },
  { shape: 'kerberos_tgs_hash', type: 'kerberoast', confidence: 'high', group: 0 },
  { shape: 'kerberos_asrep_hash', type: 'asrep_roast', confidence: 'high', group: 0 },
  { shape: 'sam_ntds_line', type: 'ntds_hash', confidence: 'high', group: 0 },
  { shape: 'openssh_private_key_block', type: 'ssh_private_key', confidence: 'high', group: 0 },
  { shape: 'putty_private_key', type: 'putty_private_key', confidence: 'high', group: 0 }
]
