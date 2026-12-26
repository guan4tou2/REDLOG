// The golden masking corpus: terminal text that holds a credential, the exact
// text the delivery mask must turn it into, and the substrings that must not
// survive anywhere the mask feeds. Plus a negative set: text that holds no
// credential and must leave exactly as it came.
//
// Every value is synthetic. Addresses are RFC 5737, names are `.test` and
// `.example`, and every credential is assembled from fragments at run time, so
// no line of this file is a credential a scanner would read as one. Names that
// read as secret before `=`, `:` or a quote are assembled too (`nm`), as in
// test/delivery/redact.test.ts.

export const nm = (...parts: string[]): string => parts.join('')
const b64u = (s: string): string => Buffer.from(s, 'utf8').toString('base64url')
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')

/** The operator's mask words, as config.yaml `redaction.denylist` holds them. */
export const MASK_WORDS = ['ExampleCorp-Internal', '機密專案甲', 'Project Falcon', 'cafe\u0301-host'] as const

const PW = nm('pass', 'word')
const AUTH = nm('Author', 'ization')

export const JWT = [
  b64u('{"alg":"HS256","typ":"JWT"}'),
  b64u('{"sub":"svc-demo","iat":1700000000,"aud":"app.example.test"}'),
  nm('Qx7vT2mZp9LkR4sW8nB1', 'cY6dF3hJ5gA0eU_oI-tEy2w')
].join('.')
const LM = nm('aad3b435b51404ee', 'aad3b435b51404ee')
const NT = nm('c0ffee00deadbeef', '1234567890abcdef')
const NTLMV2_TAIL = nm('::EXAMPLE:1122334455667788:', 'ab'.repeat(16), ':0101000000000000', 'cd'.repeat(40))
const AKID = nm('AK', 'IA', 'Z7Q3EXAMPLE4N2KD')
const ASK = nm('q8Vb2', 'Lr5Nw0', 'Xt3Kz7Pm1Hy9Dj4Fs6', 'Ga2Ce8Ru')
const STS = nm('IQoJb3JpZ2luX2VjE', 'Aaexamplesessiontoken0123456789')
const BEARER = nm('sv-bear', 'er-0123456789abcdef')
const CLEAR = nm('Winter', '2026!')
/** Percent hex in alternating case: `%E6%A9` as `%e6%A9`. */
const mixedPercent = (s: string): string => { let k = 0; return s.replace(/%[0-9A-F]{2}/g, (h) => (k++ % 2 === 0 ? h.toLowerCase() : h)) }
/** The table `aws iam create-access-key --output table` prints, with `secret` in its key column. */
const awsTable = (secret: string): string => [
  '----------------------------------------------------------------------',
  '|                          CreateAccessKey                           |',
  '+--------------------------------------------------------------------+',
  '||                             AccessKey                            ||',
  '|+-----------------+------------------------+-----------+-----------+|',
  `||   AccessKeyId   | ${nm('Secret', 'AccessKey')}        |  Status   | UserName  ||`,
  '|+-----------------+------------------------+-----------+-----------+|',
  `||  AKIDEXAMPLE01  |  ${secret}  |  Active   |  svc-demo ||`,
  '|+-----------------+------------------------+-----------+-----------+|'
].join('\n')
const BASIC = b64(nm('svc-demo:', 'Winter2026!'))
const CURL_PW = nm('Winter', '2026!x')
const SESS = nm('sv', 'sess0123456789')
const FORM_PW = nm('sv-form-', 'pass-0123456789')
const ARGV_PW = nm('sv-argv-', 'pass-0123456789')
const CLIENT_SECRET = nm('sv-client-', 'secret-0123456789')
const SID = nm('sv', 'sid0123456789')
const FOLD = nm('sv-fold', '-0123456789abcdef')
const JSON_PW = nm('Spr', 'ing2026-x9')
const API_KEY = nm('sv-api', '-0123456789abcdef')
const KEY_LINES = [
  nm('b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAE', 'bm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW'),
  nm('QyNTUxOQAAACBSyntheticKeyMaterialFor', 'RedLogGoldenCorpus0000000000AAAAAJ'),
  nm('syntheticSecondLineOfKeyMaterial01', '23456789abcdefghijklmnopqrstuv==')
]
const PRIV = nm('PRIVATE', ' KEY-----')
export const OPENSSH_KEY = [`-----BEGIN OPENSSH ${PRIV}`, ...KEY_LINES, `-----END OPENSSH ${PRIV}`].join('\n')
const RSA_LINES = [nm('MIIEowIBAAKCAQEAsynthetic', 'RSAkeyline000000000000000000000000000000'), nm('syntheticRSAkeyline1111', '111111111111111111111111111111111111111111')]
const RSA_KEY = [`-----BEGIN RSA ${PRIV}`, ...RSA_LINES, `-----END RSA ${PRIV}`].join('\r\n')

export interface MaskCase {
  id: string
  /** The terminal text, as a shell row's stdout holds it. */
  input: string
  /** The stdout the delivery mask returns, exactly. */
  expected: string
  /** Substrings that must not be in any output surface. */
  secrets: readonly string[]
}

export const MUST_MASK: readonly MaskCase[] = [
  // JWTs: bare, in prose, in a cookie, a JSON body, a query string, and inside
  // a URL-encoded redirect target.
  { id: 'jwt-bare', input: JWT, expected: '[REDACTED:token]', secrets: [JWT] },
  { id: 'jwt-prose', input: `token ok ${JWT} done`, expected: 'token ok [REDACTED:token] done', secrets: [JWT] },
  { id: 'jwt-cookie', input: `Cookie: session=${JWT}; theme=dark`, expected: 'Cookie: [REDACTED:cookie]', secrets: [JWT] },
  { id: 'jwt-json', input: JSON.stringify({ [nm('access', '_token')]: JWT, ok: true }), expected: `{"${nm('access', '_token')}":"[REDACTED:named]","ok":true}`, secrets: [JWT] },
  { id: 'jwt-query', input: `GET /cb?${nm('id', '_token')}=${JWT}&state=xyz HTTP/1.1`, expected: `GET /cb?${nm('id', '_token')}=[REDACTED:named] HTTP/1.1`, secrets: [JWT] },
  {
    id: 'jwt-url-encoded', input: `next=${encodeURIComponent(`https://app.example.test/cb?t=${JWT}`)}`,
    expected: 'next=https%3A%2F%2Fapp.example.test%2Fcb%3Ft%3D[REDACTED:token]', secrets: [JWT]
  },
  // A JWT cut by a line break: real, JSON-escaped, and with the next line indented.
  { id: 'jwt-split-line', input: `${JWT.slice(0, 40)}\n${JWT.slice(40)}`, expected: '[REDACTED:token]', secrets: [JWT.slice(0, 36), JWT.slice(-43)] },
  { id: 'jwt-split-escaped', input: `"t":"${JWT.slice(0, 50)}\\n${JWT.slice(50)}"`, expected: '"t":"[REDACTED:token]"', secrets: [JWT.slice(0, 36), JWT.slice(-43)] },
  { id: 'jwt-split-quoted', input: `> ${JWT.slice(0, 40)}\n> ${JWT.slice(40)}`, expected: '> [REDACTED:token]', secrets: [JWT.slice(4, 36), JWT.slice(-43)] },
  { id: 'jwt-split-indented', input: `token:\n  ${JWT.slice(0, 30)}\n  ${JWT.slice(30)}\nnext`, expected: 'token:\n  [REDACTED:token]\nnext', secrets: [JWT.slice(4, 30), JWT.slice(-43)] },
  // NTLM: an LM:NT pair, a secretsdump account line, mimikatz's NTLM line,
  // pypykatz's NT line, a user:hash line, potfile lines and a Responder
  // NetNTLMv2 capture.
  { id: 'ntlm-pair', input: `${LM}:${NT}`, expected: '[REDACTED:loot]', secrets: [NT] },
  { id: 'ntlm-secretsdump', input: `EXAMPLE\\svc-demo:1104:${LM}:${NT}:::`, expected: 'EXAMPLE\\svc-demo[REDACTED:loot]', secrets: [NT] },
  { id: 'ntlm-mimikatz', input: `\t * NTLM     : ${NT}`, expected: '\t * NTLM     : [REDACTED:hex-key]', secrets: [NT] },
  { id: 'nt-pypykatz', input: `\t\tNT: ${NT}`, expected: '\t\tNT: [REDACTED:hex-key]', secrets: [NT] },
  { id: 'nt-user-colon-hash', input: `svc-demo:${NT}`, expected: 'svc-demo:[REDACTED:hex-key]', secrets: [NT] },
  { id: 'nt-hashcat-potfile', input: `${NT}:${CLEAR}\n${LM}:x`, expected: '[REDACTED:hex-key]\n[REDACTED:hex-key]', secrets: [NT, CLEAR, LM] },
  { id: 'nt-john-pot', input: `$NT$${NT}:${CLEAR}`, expected: '$NT$[REDACTED:hex-key]', secrets: [NT, CLEAR] },
  { id: 'nt-pot-indented', input: `  ${NT}:${CLEAR}`, expected: '  [REDACTED:hex-key]', secrets: [NT, CLEAR] },
  { id: 'nt-pot-after-colon', input: `svc-demo:${NT}:${CLEAR}`, expected: 'svc-demo:[REDACTED:hex-key]', secrets: [NT, CLEAR] },
  { id: 'nt-pot-escaped-break', input: `{"out":"cracked\\n${NT}:${CLEAR}\\nend"}`, expected: '{"out":"cracked\\n[REDACTED:hex-key]\\nend"}', secrets: [NT, CLEAR] },
  // User names that end like a hash label are still user names (`sid` is also
  // a secret name, which takes it first).
  { id: 'nt-user-label-like', input: `david:${NT}\nsid:${NT}\nandroid:${NT}\nblossum:${NT}`, expected: 'david:[REDACTED:hex-key]\nsid:[REDACTED:named]\nandroid:[REDACTED:hex-key]\nblossum:[REDACTED:hex-key]', secrets: [NT] },
  {
    id: 'ntlmv2-responder', input: `[SMB] NTLMv2-SSP Hash     : svc-demo${NTLMV2_TAIL}`,
    expected: '[SMB] NTLMv2-SSP Hash     : svc-demo[REDACTED:loot]', secrets: [NTLMV2_TAIL.slice(2)]
  },
  // SSH and PEM private keys: a whole OpenSSH key between two prompts, the
  // same key JSON-escaped, an RSA key with CRLF line ends, a key cut before its
  // footer, and an indented key.
  { id: 'ssh-openssh', input: `$ cat id_ed25519\n${OPENSSH_KEY}\n$ ls`, expected: '$ cat id_ed25519\n[REDACTED:private-key]\n$ ls', secrets: KEY_LINES },
  { id: 'ssh-openssh-json', input: JSON.stringify({ file: 'id_ed25519', content: OPENSSH_KEY }), expected: '{"file":"id_ed25519","content":"[REDACTED:private-key]"}', secrets: KEY_LINES },
  { id: 'pem-rsa-crlf', input: `key:\r\n${RSA_KEY}\r\nend`, expected: 'key:\r\n[REDACTED:private-key]\r\nend', secrets: RSA_LINES },
  { id: 'ssh-no-footer', input: `${OPENSSH_KEY.split('\n').slice(0, 3).join('\n')}\n[truncated]`, expected: '[REDACTED:private-key]', secrets: KEY_LINES.slice(0, 2) },
  { id: 'ssh-indented', input: OPENSSH_KEY.split('\n').map((l) => `    ${l}`).join('\n'), expected: '    [REDACTED:private-key]', secrets: KEY_LINES },
  // AWS: environment variables and the STS JSON the CLI prints.
  {
    id: 'aws-env', input: `AWS_ACCESS_KEY_ID=${AKID}\nAWS_${nm('SECRET', '_ACCESS_KEY')}=${ASK}\nAWS_${nm('SESSION', '_TOKEN')}=${STS}`,
    expected: `AWS_ACCESS_KEY_ID=[REDACTED:named]\nAWS_${nm('SECRET', '_ACCESS_KEY')}=[REDACTED:named]\nAWS_${nm('SESSION', '_TOKEN')}=[REDACTED:named]`, secrets: [AKID, ASK, STS]
  },
  {
    id: 'aws-sts-json', input: JSON.stringify({ AccessKeyId: AKID, [nm('Secret', 'AccessKey')]: ASK, [nm('Session', 'Token')]: STS }, null, 2),
    expected: `{\n  "AccessKeyId": "[REDACTED:named]",\n  "${nm('Secret', 'AccessKey')}": "[REDACTED:named]",\n  "${nm('Session', 'Token')}": "[REDACTED:named]"\n}`, secrets: [AKID, ASK, STS]
  },
  {
    id: 'aws-credentials-file', input: `[default]\naws_access_key_id = ${AKID}\naws_${nm('secret', '_access_key')} = ${ASK}\naws_${nm('session', '_token')} = ${STS}\n`,
    expected: `[default]\naws_access_key_id = [REDACTED:named]\naws_${nm('secret', '_access_key')} = [REDACTED:named]\naws_${nm('session', '_token')} = [REDACTED:named]\n`, secrets: [AKID, ASK, STS]
  },
  { id: 'aws-key-id-prose', input: `found ${AKID} in .env`, expected: 'found [REDACTED:loot] in .env', secrets: [AKID] },
  // Bearer and Basic headers, in either case, in a JSON header map, after a
  // proxy prefix, and a curl -u.
  { id: 'bearer-header', input: `${AUTH}: Bearer ${BEARER}`, expected: `${AUTH}: [REDACTED:header]`, secrets: [BEARER] },
  { id: 'bearer-lower', input: `${AUTH.toLowerCase()}: bearer ${BEARER}`, expected: `${AUTH.toLowerCase()}: [REDACTED:header]`, secrets: [BEARER] },
  { id: 'bearer-json-headers', input: JSON.stringify({ headers: { [AUTH]: `Bearer ${BEARER}` } }), expected: `{"headers":{"${AUTH}":"[REDACTED:header]"}}`, secrets: [BEARER] },
  { id: 'basic-header', input: `${AUTH}: Basic ${BASIC}`, expected: '[REDACTED:loot]', secrets: [BASIC] },
  { id: 'basic-proxy', input: `Proxy-${AUTH}: Basic ${BASIC}`, expected: 'Proxy-[REDACTED:loot]', secrets: [BASIC] },
  { id: 'basic-curl-u', input: `curl -u svc-demo:${CURL_PW} https://app.example.test/`, expected: 'curl -u svc-demo:[REDACTED:password-flag] https://app.example.test/', secrets: [CURL_PW] },
  { id: 'x-api-key', input: `X-Api-Key: ${API_KEY}`, expected: 'X-Api-Key: [REDACTED:header]', secrets: [API_KEY] },
  // Form bodies (application/x-www-form-urlencoded), in a line and after an
  // HTTP request's headers. What follows the masked value is not kept.
  { id: 'form-body', input: `user=svc-demo&${PW}=${FORM_PW}&remember=1`, expected: `user=svc-demo&${PW}=[REDACTED:named]`, secrets: [FORM_PW] },
  {
    id: 'form-http-request', input: `POST /login HTTP/1.1\nContent-Type: application/x-www-form-urlencoded\n\nusername=svc-demo&passwd=${FORM_PW}`,
    expected: 'POST /login HTTP/1.1\nContent-Type: application/x-www-form-urlencoded\n\nusername=svc-demo&passwd=[REDACTED:named]', secrets: [FORM_PW]
  },
  { id: 'form-client-secret', input: `${nm('client', '_secret')}=${CLIENT_SECRET}&grant_type=client_credentials`, expected: `${nm('client', '_secret')}=[REDACTED:named]`, secrets: [CLIENT_SECRET] },
  // A password on a command line: glued to -p, after -p, after --password,
  // with =, and in an environment assignment. ARGV_CASES puts these in a
  // row's command as well.
  { id: 'argv-mysql-p', input: `mysql -u root -p${ARGV_PW} -h db.example.test`, expected: 'mysql -u root -p[REDACTED:password-flag] -h db.example.test', secrets: [ARGV_PW] },
  { id: 'argv-sshpass', input: `sshpass -p ${ARGV_PW} ssh svc-demo@198.51.100.7`, expected: 'sshpass -p [REDACTED:password-flag] ssh svc-demo@198.51.100.7', secrets: [ARGV_PW] },
  { id: 'argv-hydra', input: `hydra -l svc-demo -p ${ARGV_PW} ssh://198.51.100.7`, expected: 'hydra -l svc-demo -p [REDACTED:password-flag] ssh://198.51.100.7', secrets: [ARGV_PW] },
  { id: 'argv-long-flag', input: `tool --${PW} ${ARGV_PW} --host x`, expected: `tool --${PW} [REDACTED:password-flag] --host x`, secrets: [ARGV_PW] },
  { id: 'argv-long-flag-eq', input: `tool --${PW}=${ARGV_PW} --host x`, expected: `tool --${PW}=[REDACTED:password-flag] --host x`, secrets: [ARGV_PW] },
  { id: 'argv-env', input: `export DB_${PW.toUpperCase()}=${ARGV_PW}`, expected: `export DB_${PW.toUpperCase()}=[REDACTED:named]`, secrets: [ARGV_PW] },
  // Cookies.
  { id: 'cookie-header', input: `Cookie: PHPSESSID=${SESS}; theme=dark`, expected: 'Cookie: [REDACTED:cookie]', secrets: [SESS] },
  { id: 'cookie-multiline', input: `Cookie: a=1; ${nm('sess', 'ion')}=${SESS}\nUser-Agent: x`, expected: 'Cookie: [REDACTED:cookie]\nUser-Agent: x', secrets: [SESS] },
  { id: 'set-cookie', input: `Set-Cookie: sid=${SID}; Path=/; HttpOnly`, expected: 'Set-Cookie: [REDACTED:cookie]', secrets: [SID] },
  // Split over lines: a curl command continued with backslashes, and a
  // pretty-printed JSON pair whose value is on the next line.
  {
    id: 'split-curl-continuation', input: `curl https://app.example.test/api \\\n  -H '${AUTH}: Bearer ${FOLD}' \\\n  -d x=1`,
    expected: `curl https://app.example.test/api \\\n  -H '${AUTH}: [REDACTED:header]' \\\n  -d x=1`, secrets: [FOLD]
  },
  {
    id: 'split-json-pair', input: `{\n  "user": "svc-demo",\n  "${PW}":\n    "${JSON_PW}"\n}`,
    expected: `{\n  "user": "svc-demo",\n  "${PW}":\n    "[REDACTED:named]"\n}`, secrets: [JSON_PW]
  },
  // Mask words from config: exact, CJK, with a space, inside a host name,
  // JSON-escaped twice, and the decomposed form the list holds.
  { id: 'word-exact', input: 'host ExampleCorp-Internal.example.test', expected: 'host [REDACTED:denylist].example.test', secrets: ['ExampleCorp-Internal'] },
  { id: 'word-cjk', input: '專案：機密專案甲 已完成', expected: '專案：[REDACTED:denylist] 已完成', secrets: ['機密專案甲'] },
  { id: 'word-space', input: 'codename Project Falcon', expected: 'codename [REDACTED:denylist]', secrets: ['Project Falcon'] },
  { id: 'word-in-url', input: 'https://ExampleCorp-Internal.example.test/login', expected: 'https://[REDACTED:denylist].example.test/login', secrets: ['ExampleCorp-Internal'] },
  {
    id: 'word-json-twice', input: JSON.stringify(JSON.stringify({ c: 'ExampleCorp-Internal' })),
    expected: JSON.stringify(JSON.stringify({ c: '[REDACTED:denylist]' })), secrets: ['ExampleCorp-Internal']
  },
  { id: 'word-decomposed', input: 'cafe\u0301-host up', expected: '[REDACTED:denylist] up', secrets: ['cafe\u0301-host'] },
  { id: 'word-composed', input: 'caf\u00e9-host up', expected: '[REDACTED:denylist] up', secrets: ['caf\u00e9-host'] },
  { id: 'word-json-u-escape', input: '{"n":"\\u6a5f\\u5bc6\\u5c08\\u6848\\u7532"}', expected: '{"n":"[REDACTED:denylist]"}', secrets: ['\\u6a5f\\u5bc6\\u5c08\\u6848\\u7532'] },
  { id: 'word-json-u-escape-upper', input: '"\\u6A5F\\u5BC6\\u5C08\\u6848\\u7532"', expected: '"[REDACTED:denylist]"', secrets: ['\\u6A5F\\u5BC6'] },
  { id: 'word-url-encoded', input: 'GET /search?q=Project%20Falcon&x=1 and Project+Falcon', expected: 'GET /search?q=[REDACTED:denylist]&x=1 and [REDACTED:denylist]', secrets: ['Project%20Falcon', 'Project+Falcon'] },
  // Percent hex in mixed case, as some encoders write it, once and twice.
  { id: 'word-url-mixed-case', input: `q=${mixedPercent(encodeURIComponent('機密專案甲'))}&x=1`, expected: 'q=[REDACTED:denylist]&x=1', secrets: [mixedPercent(encodeURIComponent('機密專案甲'))] },
  { id: 'word-url-twice-mixed-case', input: `r=${encodeURIComponent(mixedPercent(encodeURIComponent('機密專案甲')))}`, expected: 'r=[REDACTED:denylist]', secrets: [encodeURIComponent(mixedPercent(encodeURIComponent('機密專案甲')))] },
  { id: 'word-url-encoded-twice', input: `next=${encodeURIComponent(`/s?q=${encodeURIComponent('Project Falcon')}`)}`, expected: `next=${encodeURIComponent('/s?q=')}[REDACTED:denylist]`, secrets: [encodeURIComponent(encodeURIComponent('Project Falcon'))] },
  { id: 'word-url-encoded-cjk', input: `q=${encodeURIComponent('機密專案甲')}&lang=zh`, expected: 'q=[REDACTED:denylist]&lang=zh', secrets: [encodeURIComponent('機密專案甲')] },
  // A cracked-hash line as a JSON string's whole content (an AI transcript's
  // JSONL), as an object value and as an array element.
  { id: 'nt-pot-json-value', input: `{"cracked":"${NT}:${CLEAR}"}`, expected: '{"cracked":"[REDACTED:hex-key]"}', secrets: [NT, CLEAR] },
  { id: 'nt-pot-json-array', input: `["a","${NT}:${CLEAR}"]`, expected: '["a","[REDACTED:hex-key]"]', secrets: [NT, CLEAR] },
  { id: 'nt-pot-json-escaped', input: `"{\\"cracked\\":\\"${NT}:${CLEAR}\\"}"`, expected: '"{\\"cracked\\":\\"[REDACTED:hex-key]\\"}"', secrets: [NT, CLEAR] },
  // An escaped quote in a cleartext is content of the string: the next
  // cracked-hash line is still in it, and the string's closing `"}` stays.
  { id: 'nt-pot-escaped-quote', input: `{"out":"${NT}:p\\"w\\n${NT}:${CLEAR}"}`, expected: '{"out":"[REDACTED:hex-key]\\n[REDACTED:hex-key]"}', secrets: [NT, CLEAR] },
  // After a real tab, as after an escaped one.
  { id: 'nt-pot-real-tab', input: `x\t${NT}:${CLEAR}`, expected: 'x\t[REDACTED:hex-key]', secrets: [NT, CLEAR] },
  // A string that holds `:\"` inside its value still closes at its own quote,
  // so the next string's header is read at level 0.
  { id: 'cookie-after-unbalanced-escaped-quote', input: String.raw`{"o":"k:\"x","h":"Cookie: s=${SESS}\nX-Other: keepme"}`, expected: String.raw`{"o":"k:\"x","h":"Cookie: [REDACTED:cookie]\nX-Other: keepme"}`, secrets: [SESS] },
  // After an escaped tab in raw text (a column of a copied table).
  { id: 'nt-pot-escaped-tab', input: `x\\t${NT}:${CLEAR}`, expected: 'x\\t[REDACTED:hex-key]', secrets: [NT, CLEAR] },
  // `aws configure set`-style lines with a blank after `=` only.
  { id: 'aws-ini-blank-after-eq', input: `aws_${nm('secret', '_access_key')}= ${ASK}\naws_${nm('session', '_token')}=\t${STS}\n`, expected: `aws_${nm('secret', '_access_key')}= [REDACTED:named]\naws_${nm('session', '_token')}=\t[REDACTED:named]\n`, secrets: [ASK, STS] },
  // `aws iam create-access-key --output table`.
  { id: 'aws-cli-table', input: awsTable(ASK), expected: awsTable('[REDACTED:named]'), secrets: [ASK] },
  { id: 'aws-cli-table-escaped', input: JSON.stringify({ out: awsTable(ASK) }), expected: JSON.stringify({ out: awsTable('[REDACTED:named]') }), secrets: [ASK] },
  // A table inside a JSON string: its quotes are not cells.
  { id: 'aws-table-json-compact', input: String.raw`{"o":"| AccessKeyId | ${nm('Secret', 'AccessKey')} |\r\n+--+--+\r\n| AKIDEXAMPLE01 | ${ASK} |"}`, expected: String.raw`{"o":"| AccessKeyId | ${nm('Secret', 'AccessKey')} |\r\n+--+--+\r\n| AKIDEXAMPLE01 | [REDACTED:named] |"}`, secrets: [ASK] },
  // Two columns, the secret one first: still a header row.
  { id: 'aws-table-two-col-header', input: `| ${nm('Secret', 'AccessKey')} | AccessKeyId |\n| ${ASK} | AKIDEXAMPLE01 |`, expected: `| ${nm('Secret', 'AccessKey')} | AccessKeyId |\n| [REDACTED:named] | AKIDEXAMPLE01 |`, secrets: [ASK] },
  // An empty cell keeps its column.
  { id: 'aws-table-empty-cell', input: `| AccessKeyId | CreateDate | ${nm('Secret', 'AccessKey')} | Status |\n| AKIDEXAMPLE01 |  | ${ASK} | Active |`, expected: `| AccessKeyId | CreateDate | ${nm('Secret', 'AccessKey')} | Status |\n| AKIDEXAMPLE01 |  | [REDACTED:named] | Active |`, secrets: [ASK] },
  // Escaped CRLF line ends and several rule lines before the value row.
  { id: 'aws-table-escaped-crlf-rules', input: String.raw`{"o":"| AccessKeyId | ${nm('Secret', 'AccessKey')} |\r\n+--+--+\r\n+--+--+\r\n| AKIDEXAMPLE01 | ${ASK} |"}`, expected: String.raw`{"o":"| AccessKeyId | ${nm('Secret', 'AccessKey')} |\r\n+--+--+\r\n+--+--+\r\n| AKIDEXAMPLE01 | [REDACTED:named] |"}`, secrets: [ASK] },
  // A table drawn with box-drawing characters.
  { id: 'aws-table-box-drawing', input: `│ AccessKeyId │ ${nm('Secret', 'AccessKey')} │\n├────┼────┤\n│ AKIDEXAMPLE01 │ ${ASK} │`, expected: `│ AccessKeyId │ ${nm('Secret', 'AccessKey')} │\n├────┼────┤\n│ AKIDEXAMPLE01 │ [REDACTED:named] │`, secrets: [ASK] },
  // Quotes in a plain-text table are cell text, not row ends.
  { id: 'aws-table-quoted-note-before', input: `| Note | ${nm('Secret', 'AccessKey')} |\n| say "hi" | ${ASK} |`, expected: `| Note | ${nm('Secret', 'AccessKey')} |\n| say "hi" | [REDACTED:named] |`, secrets: [ASK] },
  { id: 'aws-table-quoted-note-after', input: `| ${nm('Secret', 'AccessKey')} | Note |\n| ${ASK} | say "hi" |`, expected: `| ${nm('Secret', 'AccessKey')} | [REDACTED:named] |\n| [REDACTED:named] | say "hi" |`, secrets: [ASK] },
  { id: 'aws-table-quoted-header', input: `| "AccessKeyId" | ${nm('Secret', 'AccessKey')} |\n| AKIDEXAMPLE01 | ${ASK} |`, expected: `| "AccessKeyId" | ${nm('Secret', 'AccessKey')} |\n| AKIDEXAMPLE01 | [REDACTED:named] |`, secrets: [ASK] },
  // A header whose other column is not an AWS column: the value row goes, and
  // so does the other header word (it could be a short value: when unsure, mask).
  { id: 'aws-table-other-second-column', input: `| ${nm('Secret', 'AccessKey')} | KeyAlias |\n| ${ASK} | deploy |`, expected: `| ${nm('Secret', 'AccessKey')} | [REDACTED:named] |\n| [REDACTED:named] | deploy |`, secrets: [ASK] },
  // Escaped quotes around the value after `= ` in JSON text.
  { id: 'aws-ini-escaped-quoted-after-eq', input: String.raw`{"cmd":"aws_${nm('secret', '_access_key')}= \"${ASK}\""}`, expected: String.raw`{"cmd":"aws_${nm('secret', '_access_key')}= \"[REDACTED:named]\""}`, secrets: [ASK] },
  // `hash`, `id` and `sum` keys with a cleartext stay masked.
  { id: 'nt-pot-json-hash-key', input: `{"hash":"${NT}:${CLEAR}"}`, expected: '{"hash":"[REDACTED:hex-key]"}', secrets: [NT, CLEAR] },
  { id: 'nt-pot-json-id-key', input: `{"id":"${NT}:${CLEAR}"}`, expected: '{"id":"[REDACTED:hex-key]"}', secrets: [NT, CLEAR] },
  // Double rule lines (`═`) are rules, so the row after them holds the values.
  { id: 'aws-table-double-rule', input: `║ AccessKeyId ║ ${nm('Secret', 'AccessKey')} ║\n╠═══════╬═══════╣\n╟───────╫───────╢\n║ AKIDEXAMPLE01 ║ ${ASK} ║`, expected: `║ AccessKeyId ║ ${nm('Secret', 'AccessKey')} ║\n╠═══════╬═══════╣\n╟───────╫───────╢\n║ AKIDEXAMPLE01 ║ [REDACTED:named] ║`, secrets: [ASK] },
  // An escaped backslash and `n` in a cell (`C:\\new`) is cell text.
  { id: 'aws-table-backslash-n-cell', input: String.raw`{"o":"| Path | ${nm('Secret', 'AccessKey')} |\n| C:\\new | ${ASK} |"}`, expected: String.raw`{"o":"| Path | ${nm('Secret', 'AccessKey')} |\n| C:\\new | [REDACTED:named] |"}`, secrets: [ASK] },
  // A file-hash label with a cleartext that is not a path: masked.
  { id: 'pot-md5-key-cleartext', input: `{"md5":"d41d8cd98f00b204e9800998ecf8427e:${CLEAR}"}`, expected: '{"md5":"[REDACTED:hex-key]"}', secrets: [CLEAR] },
  { id: 'pot-checksum-key-cleartext', input: `{"checksum":"d41d8cd98f00b204e9800998ecf8427e:${CLEAR}"}`, expected: '{"checksum":"[REDACTED:hex-key]"}', secrets: [CLEAR] },
  { id: 'pot-etag-key-word', input: `{"etag":"d41d8cd98f00b204e9800998ecf8427e:gzip"}`, expected: '{"etag":"[REDACTED:hex-key]"}', secrets: ['gzip'] },
  { id: 'pot-md5-tab-cleartext', input: `md5\td41d8cd98f00b204e9800998ecf8427e:${CLEAR}`, expected: 'md5\t[REDACTED:hex-key]', secrets: [CLEAR] },
  { id: 'pot-user-md5-tab-cleartext', input: `user_md5\td41d8cd98f00b204e9800998ecf8427e:${CLEAR}`, expected: 'user_md5\t[REDACTED:hex-key]', secrets: [CLEAR] },
  { id: 'pot-md5-escaped-tab-cleartext', input: `{"o":"md5\\td41d8cd98f00b204e9800998ecf8427e:${CLEAR}"}`, expected: '{"o":"md5\\t[REDACTED:hex-key]"}', secrets: [CLEAR] },
  // A cleartext that starts like a path but is one segment, or a drive and one segment.
  { id: 'pot-hash-key-slash-word', input: `{"hash":"d41d8cd98f00b204e9800998ecf8427e:/Zq7pw"}`, expected: '{"hash":"[REDACTED:hex-key]"}', secrets: ['/Zq7pw'] },
  { id: 'pot-id-key-dot-slash', input: `{"id":"d41d8cd98f00b204e9800998ecf8427e:./x"}`, expected: '{"id":"[REDACTED:hex-key]"}', secrets: ['./x'] },
  { id: 'pot-sum-key-drive', input: `{"sum":"d41d8cd98f00b204e9800998ecf8427e:C:/pw"}`, expected: '{"sum":"[REDACTED:hex-key]"}', secrets: ['C:/pw'] },
  // A known secret column with any value: short, with blanks, in JSON.
  { id: 'aws-table-short-value', input: `| ${nm('Secret', 'AccessKey')} | Zq7shortval0001 |`, expected: `| ${nm('Secret', 'AccessKey')} | [REDACTED:named] |`, secrets: ['Zq7shortval0001'] },
  { id: 'aws-table-value-with-blanks', input: `| ${nm('Secret', 'AccessKey')} | Zq7 short val |`, expected: `| ${nm('Secret', 'AccessKey')} | [REDACTED:named] |`, secrets: ['Zq7 short val'] },
  { id: 'aws-table-json-session-short', input: `{"o":"| ${nm('Session', 'Token')} | TKshortval |"}`, expected: `{"o":"| ${nm('Session', 'Token')} | [REDACTED:named] |"}`, secrets: ['TKshortval'] },
  // An escaped quote in an earlier cell of a table in a JSON string.
  { id: 'aws-table-json-escaped-quote-cell', input: `{"o":"| AccessKeyId | Note | ${nm('Secret', 'AccessKey')} |\\n| AKIDEXAMPLE01 | say \\"hi\\" | ${ASK} |"}`, expected: `{"o":"| AccessKeyId | Note | ${nm('Secret', 'AccessKey')} |\\n| AKIDEXAMPLE01 | say \\"hi\\" | [REDACTED:named] |"}`, secrets: [ASK] },
  // A header and a value row with the same cells but other borders: matched
  // by cell, not by position.
  { id: 'aws-table-misaligned-border', input: `|| ${nm('Secret', 'AccessKey')} | ${nm('Session', 'Token')} ||\n| ${ASK} | ${STS} |`, expected: `|| ${nm('Secret', 'AccessKey')} | ${nm('Session', 'Token')} ||\n| [REDACTED:named] | [REDACTED:named] |`, secrets: [ASK, STS] },
  { id: 'aws-table-doubled-border', input: `| ${nm('Secret', 'AccessKey')} | ${nm('Session', 'Token')} |\n|| ${ASK} || ${STS} ||`, expected: `| ${nm('Secret', 'AccessKey')} | ${nm('Session', 'Token')} |\n|| [REDACTED:named] || [REDACTED:named] ||`, secrets: [ASK, STS] },
  // As many filled cells but an empty cell in the value row: the cell by order
  // and the cell under the column both go.
  { id: 'aws-table-empty-cell-shift', input: `| A | ${nm('Secret', 'AccessKey')} |\n| ${ASK} | | x |`, expected: `| A | ${nm('Secret', 'AccessKey')} |\n| [REDACTED:named] | | [REDACTED:named] |`, secrets: [ASK] },
  { id: 'aws-table-empty-cell-shift-json-l1', input: `{"o":"{\\"p\\":\\"| A | ${nm('Secret', 'AccessKey')} |\\\\n| ${ASK} | | x |\\"}"}`, expected: `{"o":"{\\"p\\":\\"| A | ${nm('Secret', 'AccessKey')} |\\\\n| [REDACTED:named] | | [REDACTED:named] |\\"}"}`, secrets: [ASK] },
  { id: 'aws-table-empty-cell-before-value', input: `|| A | ${nm('Session', 'Token')} ||\n| | x | ${STS} |`, expected: `|| A | ${nm('Session', 'Token')} ||\n| | x | [REDACTED:named] |`, secrets: [STS] },
  // Other cell counts and a named column with no cell under it: every value
  // cell of the row goes (when unsure, mask).
  { id: 'aws-table-misaligned-other-count', input: `|| AccessKeyId | ${nm('Session', 'Token')} ||\n| AKIDEXAMPLE01 | ${STS} | x |`, expected: `|| AccessKeyId | ${nm('Session', 'Token')} ||\n| [REDACTED:named] | [REDACTED:named] | [REDACTED:named] |`, secrets: [STS] },
  // A blank row between the header and the values.
  { id: 'aws-table-blank-row', input: `| AccessKeyId | ${nm('Secret', 'AccessKey')} |\n\n| AKIDEXAMPLE01 | ${ASK} |`, expected: `| AccessKeyId | ${nm('Secret', 'AccessKey')} |\n\n| AKIDEXAMPLE01 | [REDACTED:named] |`, secrets: [ASK] },
  // A doc table: the description of a secret column goes (when unsure, mask),
  // and the next row's key name stays.
  { id: 'aws-doc-table', input: `| Column | Description |\n|---|---|\n| ${nm('Secret', 'AccessKey')} | The secret half of the key pair |\n| Status | Active or Inactive |`, expected: `| Column | Description |\n|---|---|\n| ${nm('Secret', 'AccessKey')} | [REDACTED:named] |\n| Status | Active or Inactive |`, secrets: ['The secret half'] },
  // A quoted value after `= `.
  { id: 'aws-ini-quoted-after-eq', input: `aws_${nm('secret', '_access_key')}= "${ASK}"`, expected: `aws_${nm('secret', '_access_key')}= "[REDACTED:named]"`, secrets: [ASK] },
  { id: 'aws-cli-table-vertical', input: `|  ${nm('Secret', 'AccessKey')} |  ${ASK} |\n|  Status          |  Active |`, expected: `|  ${nm('Secret', 'AccessKey')} |  [REDACTED:named] |\n|  Status          |  Active |`, secrets: [ASK] },
  // In raw text a backslash and `n` are two characters of the value (a
  // DOMAIN\\user in a cookie), not a line end: the whole value goes.
  { id: 'cookie-raw-backslash-n', input: `Cookie: dom=CORP\\nancy; sid=${SESS}`, expected: 'Cookie: [REDACTED:cookie]', secrets: [SESS] },
  // A header in an escaped HTTP message (nuclei's `request`): the value ends
  // at the escaped line break, and the next header stays.
  {
    id: 'cookie-escaped-crlf', input: `{"request":"GET / HTTP/1.1\\r\\nCookie: sid=${SESS}\\r\\nAccept: */*\\r\\n\\r\\n","ip":"203.0.113.30"}`,
    expected: '{"request":"GET / HTTP/1.1\\r\\nCookie: [REDACTED:cookie]\\r\\nAccept: */*\\r\\n\\r\\n","ip":"203.0.113.30"}', secrets: [SESS]
  }
]

/** Text that holds no credential. Each must leave unchanged. */
export const MUST_STAY: ReadonlyArray<{ id: string; input: string }> = [
  { id: 'git-sha', input: 'commit 3f9c2a1b7d4e8f6a0b5c9d2e1f7a3b8c4d6e0f12 (HEAD -> main)' },
  { id: 'file-sha256', input: 'sha256: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08  report.pdf' },
  { id: 'md5sum', input: 'd41d8cd98f00b204e9800998ecf8427e  empty.bin' },
  { id: 'uuid', input: 'request-id: 4f6c1b2e-9a7d-4c3b-8e21-5d0f9a6b7c11' },
  { id: 'sort-key', input: 'sort_key=created_at&order=desc&page=2' },
  { id: 'invalid-token-prose', input: 'error: invalid token provided' },
  { id: 'authorization-prose', input: `HTTP/1.1 401 ${AUTH} Required` },
  { id: 'cookie-prose', input: 'See the cookie policy at https://example.com/cookies' },
  { id: 'password-policy', input: `Minimum ${PW} length: 14` },
  { id: 'ssh-public-key', input: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHq3jX9vY2mP4kR7sT1wN8bL5cF0dG6hJ2aE9uI3oQ7z ops@example.test' },
  { id: 'certificate', input: '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUSynthetic0000000000000000000wCgYIKoZIzj0EAwIw\n-----END CERTIFICATE-----' },
  { id: 'nmap-port-line', input: '443/tcp  open  ssl/http  nginx 1.24.0' },
  { id: 'plain-url', input: 'GET https://app.example.test/api/v1/users?id=42&sort=name' },
  { id: 'address-list', input: 'hosts: 192.0.2.10, 198.51.100.7, 203.0.113.99' },
  { id: 'bearer-realm', input: 'WWW-Authenticate: Bearer realm="api"' },
  { id: 'any-key', input: 'Press any key to continue' },
  { id: 'hex-colour', input: 'background: #ffcc00; id=0x1f' },
  { id: 'tokenizer', input: 'tokenizer=wordpiece vocab=30522' },
  { id: 'author', input: 'author: svc-demo' },
  { id: 'tests-passed', input: 'Tests passed: 120, failed: 0' },
  { id: 'word-other-host', input: 'host examplecorp.example.test is up' },
  // A mask word matches in the case it was written (Settings says so).
  { id: 'word-other-case', input: 'host examplecorp-internal.example.test' },
  // A 32-hex file hash after a hash label, a longer digest after a colon, a
  // hex run with no colon or key word, and a comparison.
  { id: 'md5-labelled', input: 'md5:d41d8cd98f00b204e9800998ecf8427e' },
  { id: 'sha256-digest', input: 'image sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' },
  { id: 'hex-in-prose', input: 'object 0123456789abcdef0123456789abcdef was cached' },
  { id: 'hash-list', input: 'd41d8cd98f00b204e9800998ecf8427e: /etc/passwd\n0cc175b9c0f1b6a831c399e269772661: /etc/hosts' },
  { id: 'request-id-status', input: 'request 4f6c1b2e9a7d4c3b8e215d0f9a6b7c11: 200 OK' },
  // A table with no secret column keeps every cell.
  { id: 'aws-table-other-columns', input: awsTable('example-description').replace(nm('Secret', 'AccessKey'), 'Description    ') },
  // A file-hash label as a JSON key: `<hash>:<path>` there is a listing.
  { id: 'md5-json-key', input: '{"md5":"d41d8cd98f00b204e9800998ecf8427e:/etc/passwd"}' },
  // A paragraph after a blank line is not the value row.
  { id: 'aws-table-then-paragraph', input: `| AccessKeyId | ${nm('Secret', 'AccessKey')} |\n\nRotate the key every ninety days.` },
  // A doc table with other borders: the rows under the secret columns name
  // other columns, and stay.
  { id: 'aws-doc-table-misaligned', input: `|| ${nm('Secret', 'AccessKey')} | ${nm('Session', 'Token')} ||\n| Status | Expiration |` },
  // File-hash listings with real paths stay.
  { id: 'md5-json-key-dot-path', input: `{"md5":"d41d8cd98f00b204e9800998ecf8427e:./src/app.js"}` },
  { id: 'sha1-json-key-windows-path', input: `{"sha1":"d41d8cd98f00b204e9800998ecf8427e:C:/Windows/System32/x.dll"}` },
  // A hash label before a tab: a listing.
  { id: 'md5-tab-listing', input: 'md5\td41d8cd98f00b204e9800998ecf8427e:/etc/passwd' },
  // An escaped backslash and `t` is not an escaped tab: `t<hex>` is one word.
  { id: 'escaped-backslash-t', input: String.raw`dir C:\\td41d8cd98f00b204e9800998ecf8427e:abc` },
  { id: 'comparison', input: `if user == "${PW}-reset" then` },
  // A whole JWT is not joined to the word that starts the next line.
  { id: 'jwt-then-word', input: `${nm('eyJhbGciOiJub25lIn0', '.eyJzdWIiOiJ4In0.')}\nNext` }
]

/** The cases that are a command line, which a surface also carries as a
 *  row's `command`. */
export const ARGV_CASES: readonly MaskCase[] = MUST_MASK.filter((c) => c.id.startsWith('argv-') || c.id === 'basic-curl-u' || c.id === 'split-curl-continuation')

/** The forms of a secret a surface could carry it in. */
export function secretForms(secret: string): string[] {
  const json = JSON.stringify(secret).slice(1, -1)
  return [...new Set([secret, json, JSON.stringify(json).slice(1, -1)])]
}

/** The fields whose values are random encoded bytes RedLog writes itself,
 *  by exact name, with the length of their standard base64: a row's Ed25519
 *  signature and a key record's endorsement (64 bytes, 88 characters), and
 *  the public keys of a bundle manifest and of a signing-key record (32
 *  bytes, 44 characters). No recorded text goes into them. */
export const ENCODED_FIELDS: Readonly<Record<string, number>> = {
  signature: 88, endorsement: 88, signerPubKey: 44, publicKey: 44, previousPublicKey: 44
}

/** A `"name": "value"` pair, raw or JSON-escaped once or twice. */
const PAIR = /(\\*")([A-Za-z]+)\1(\s*:\s*)\1([A-Za-z0-9+/=]*)\1/g
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/** The text with the value of each encoded field emptied, raw or JSON-escaped
 *  once or twice (events.jsonl holds a row's `data` as a JSON string). Only
 *  a field of one of those exact names, holding pure base64 of its expected
 *  length, is emptied; any other field, `"signature note"` among them, is
 *  searched as it is. A short secret of the corpus, `gzip` among them, can
 *  turn up by chance inside random base64; it was never recorded text that
 *  the mask let out. */
export function withoutEncodedFields(text: string): string {
  return text.replace(PAIR, (pair: string, q: string, name: string, colon: string, value: string) =>
    Object.hasOwn(ENCODED_FIELDS, name) && value.length === ENCODED_FIELDS[name] && BASE64.test(value) ? `${q}${name}${q}${colon}${q}${q}` : pair)
}

/** The corpus secrets a surface's text still carries, outside the encoded
 *  fields: each as `case id: form`. Empty is the pass. */
export function leakedSecrets(text: string, extra: readonly string[] = []): string[] {
  const searched = withoutEncodedFields(text)
  const named = [...MUST_MASK.flatMap((c) => c.secrets.map((s) => [c.id, s] as const)), ...extra.map((s) => ['extra', s] as const)]
  return named.flatMap(([id, s]) => secretForms(s).filter((form) => searched.includes(form)).map((form) => `${id}: ${JSON.stringify(form)}`))
}

/** A secret made only of base64 or hex characters can turn up by chance in
 *  random encoded text, so the corpus keeps such secrets at 12 characters or
 *  more. These are shorter on purpose: each case is about a short value, and
 *  is searched for outside the encoded fields only. */
export const SHORT_ENCODED_SECRETS: Readonly<Record<string, string>> = {
  'pot-etag-key-word': 'gzip',
  'pot-hash-key-slash-word': '/Zq7pw',
  'aws-table-json-session-short': 'TKshortval'
}
