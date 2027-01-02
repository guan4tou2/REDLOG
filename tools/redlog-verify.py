#!/usr/bin/env python3
"""
redlog-verify — standalone RedLog evidence-bundle verifier.

Reads `manifest.json`, `events.jsonl`, `events_logged.jsonl` and
`operators.json` from a bundle directory (or a .zip file) and validates:

  1. Manifest checksum and the delivered files against declared SHA-256 digests,
     the shipped verifier and its wrappers included. A changed verifier can
     print anything: take this script from a source you trust to find that out.
  2. Complete chains: event links, hashes, head and available signatures.
     Projections: counts/identities and unchanged row hashes/signatures;
     omitted source rows and transformed source payloads cannot be verified.
  3. Attachments (screenshots, casts, HTTP bodies, artifacts, AI transcripts)
     against the sha256 the event that captured each one recorded — not
     against the manifest, which anyone holding the bundle can recompute.
  4. Bundle version 4: the export seal, a signed `system.export_sealed` row
     that is the last line of events.jsonl and commits to the rows before it
     and to the manifest (all of it except its `seal` block and the
     events.jsonl entry). A version 4 bundle without its seal FAILS. Earlier
     versions predate seals; they are reported "not sealed" and otherwise
     verify as they always did. The seal may also carry `delivery`, the record
     of what the export delivered (Spec 077 FR-113): this verifier reads its
     version 1 only (another version is UNSUPPORTED and the seal is not
     checked), and a record that names another export or a format other than
     `bundle` is a seal mismatch. Nothing else in the record is checked here.
  5. Receiver provenance, counted and reported, never part of the verdict or
     the exit code: a row is proven when it and the system.session_start of
     its session carry the receiver's `_ingest` stamp under checked hashes,
     self-described otherwise, and cannot be determined when the bundle holds
     no session_start of its session. A row of events_logged.jsonl is never
     proven: that tier is not hashed row by row.

The rules are those of src/core/evidence-rules.ts and src/core/bundle-verify.ts
in the RedLog source; test/evidence-vectors.test.ts runs both over the same
tampered bundles and requires the same verdict.

Ed25519 uses cryptography when available and a built-in verifier otherwise.
Hashes alone establish self-consistency. When signing was in use (an event has
a signature or an operator has a signerPubKey), every eligible row must be
signed and every signature checkable.

Exit code 0 = declared verification scope passed. Inspect the report's limits.
Exit code 1 = checked and failed: broken chain, digest mismatch, invalid
              signature, missing signer key, missing or malformed evidence,
              or an unsigned event where signing was in use.
Exit code 2 = malformed bundle metadata, or cannot check: unusable
              environment, file read error, unsupported format, or usage error.
Exit code 3 = hash chain consistent but NOT AUTHENTICATED (nothing signed).
Exit code 4 = attachment differs from its capture digest or is absent despite
              being listed or (v4) required by the export's omissions policy.
Exit code 5 = differs from the export seal, or missing a required seal.
Exit code 6 = everything verified, but a signing key changed on the chain
              without the previous key's endorsement (Spec 073 FR-039).

When several reportable outcomes apply: 1, then 4, then 5, then 2, then 3,
then 6. --hash-only also accepts exit 6.
--hash-only accepts exit 3 and relaxes unsigned rows and missing signer keys.
It still checks signatures with an available key and does not relax other errors.
The SHA-256 fingerprint of each signer public key is printed so it can be
compared out of band; OpenTimestamps receipts are not verified here.

No third-party dependencies required for hash or signature verification.
Python 3.8+.
"""
import sys

# sys is built in. Startup may already have loaded trusted modules into
# sys.modules, including os through site. Remove the path CPython prepends
# for a direct script before resolving any further imports.
if __name__ == "__main__" and sys.path and not (sys.flags.isolated or getattr(sys.flags, "safe_path", False)):
    _script_import_dir = sys.path[0]
    sys.path[:] = [entry for entry in sys.path if entry != _script_import_dir]

try:
    import os
    if __name__ == "__main__":
        _script_import_dir = os.path.dirname(os.path.realpath(__file__))
        sys.path[:] = [entry for entry in sys.path if os.path.realpath(entry) != _script_import_dir]
    import argparse
    import base64
    import hashlib
    import re
    import json
    import stat
    import tempfile
    import time
    import zipfile
    from functools import lru_cache
    from pathlib import Path
    from typing import Any, Dict, List, Optional, Tuple
except Exception as exc:
    if __name__ != "__main__":
        raise
    print(f"CANNOT CHECK: required Python module unavailable: {exc}", file=sys.stderr)
    sys.exit(2)


_EXTENDED = "\\\\?\\"  # the four characters \\?\


def _extended_length(path: str, windows: bool = os.name == "nt") -> str:
    """Windows rejects paths past MAX_PATH (260) unless they carry the
    extended-length prefix, and without it `Path.exists()` answers False for a
    file that is there — so a bundle in a deep evidence folder reported every
    cast and screenshot as "missing" (#258). The path must already be
    absolute."""
    if not windows or path.startswith(_EXTENDED):
        return path
    if path.startswith("\\\\"):  # UNC: \\server\share -> \\?\UNC\server\share
        return _EXTENDED + "UNC\\" + path[2:]
    return _EXTENDED + path


# ---------------------------------------------------------------------------
# canonicalStringify — byte-for-byte port of src/core/db/events.ts
# ---------------------------------------------------------------------------
def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def _json_loads(text: str) -> Any:
    """json.loads as JSON.parse reads it: NaN, Infinity and -Infinity are not
    JSON, and JSON.parse refuses them. Python accepts them by default, so a
    `NaN` written over a value would parse here and nowhere else."""
    return json.loads(text, parse_constant=_reject_constant)


_MAX_SAFE_INTEGER = 2 ** 53


def _js_number(v: Any) -> str:
    """JSON.stringify of a number, as the JS writer and JSON.parse see it.

    JSON.parse reads every number as an IEEE double, and Number::toString
    (ECMA-262 §6.1.6.1.20) prints its shortest round-trip digits in plain
    notation from 1e-7 up to 1e21 and in exponent notation (`1e-7`, `1e+21`,
    no exponent padding) outside it. Python's repr has the same digits but
    switches to exponents below 1e-4 and pads them (`1e-05`), and keeps
    integers exact where a double cannot: `0.00001` and an integer literal past
    2^53 hashed differently here than in the writer."""
    if isinstance(v, int):
        if -_MAX_SAFE_INTEGER <= v <= _MAX_SAFE_INTEGER:
            return str(v)
        try:
            v = float(v)
        except OverflowError:
            return "null"
    if v != v or v in (float("inf"), float("-inf")):
        return "null"  # JSON.stringify(NaN / Infinity)
    if v == 0:
        return "0"  # -0 too
    sign = "-" if v < 0 else ""
    # repr gives the shortest digits that round-trip, as Number::toString does.
    mantissa, _, exp = repr(abs(v)).partition("e")
    whole, _, frac = mantissa.partition(".")
    raw = whole + frac
    digits = raw.lstrip("0")
    # ECMA-262's k and n: digits s of length k, value = s × 10^(n−k), so n is
    # how many digits stand before the decimal point.
    n = len(whole) + (int(exp) if exp else 0) - (len(raw) - len(digits))
    digits = digits.rstrip("0")
    k = len(digits)
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    exp_text = ("+" if e >= 0 else "-") + str(abs(e))
    return sign + digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + exp_text


def _js_encode_scalar(v: Any) -> str:
    """Match JSON.stringify(v) for scalars (null / bool / number / string).

    Booleans and null come out of json.dumps the same as in JS; numbers go
    through _js_number. Strings: json.dumps with ensure_ascii=False escapes
    the same set JSON.stringify does (`"`, `\\`, \\b \\f \\n \\r \\t, other
    controls below U+0020 as lowercase \\u00xx) and leaves `/`, U+007F and
    U+2028/U+2029 alone, as JSON.stringify does.
    """
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return _js_number(v)
    out = json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    if isinstance(v, str):
        # JSON.stringify escapes a lone surrogate as \udXXX (a pair arrives
        # here already joined into one character), and the result must stay
        # encodable as UTF-8.
        out = "".join("\\u%04x" % ord(c) if 0xD800 <= ord(c) <= 0xDFFF else c for c in out)
    return out


def _signer_order(item: Tuple[Any, Any]) -> bytes:
    """Report order of (operator_id, fingerprint): code units of the id. An
    operator_id is whatever the row says, so it need not be a string."""
    return _utf16_order(str(item[0]))


def _utf16_order(key: str) -> bytes:
    """A key's sort position in the writer: Array.prototype.sort compares
    UTF-16 code units. Python's sorted() compares code points, which puts a
    key outside the BMP (two code units starting 0xD8–0xDB) after one in
    U+E000–U+FFFF, where the writer puts it before. Big-endian code units
    compare bytewise in code-unit order; surrogatepass keeps a lone
    surrogate (\\udXXX in the JSON) as the one code unit it is in JS."""
    return key.encode("utf-16-be", "surrogatepass")


def canonical_stringify(v: Any) -> str:
    """Port of canonicalStringify from src/core/db/events.ts.

    Rules:
      - null / non-object / non-array → JSON.stringify(v)
      - array → '[' + items.map(canonicalStringify).join(',') + ']'
      - object → keys sorted by UTF-16 code units (Array.prototype.sort),
        values with `undefined` dropped, joined as `"key":value` with commas.
        A key is escaped as JSON.stringify escapes any string.

    Python note: parsed-JSON dicts never contain `undefined`; the drop-
    undefined rule is a no-op here. `null` is a real value and is kept.
    test/fixtures/canonical-vectors.json holds the cases where the two
    languages differ by default; both verifiers are run over it.
    """
    if v is None or isinstance(v, bool) or isinstance(v, (int, float, str)):
        return _js_encode_scalar(v)
    if isinstance(v, list):
        return "[" + ",".join(canonical_stringify(x) for x in v) + "]"
    if isinstance(v, dict):
        parts = []
        for k in sorted(v.keys(), key=_utf16_order):
            parts.append(_js_encode_scalar(k) + ":" + canonical_stringify(v[k]))
        return "{" + ",".join(parts) + "}"
    # Anything else (bytes, custom classes) — fall back to json.dumps.
    return _js_encode_scalar(v)


# ---------------------------------------------------------------------------
# Ed25519 signature verification (RFC 8032, PureEdDSA)
# ---------------------------------------------------------------------------
_ED_P = 2**255 - 19
_ED_L = 2**252 + 27742317777372353535851937790883648493
_ED_D = -121665 * pow(121666, -1, _ED_P) % _ED_P
_ED_SQRT_MINUS_ONE = pow(2, (_ED_P - 1) // 4, _ED_P)
EdPoint = Tuple[int, int, int, int]
_ED_IDENTITY: EdPoint = (0, 1, 1, 0)


class CannotCheck(Exception):
    """The verifier could not complete a check."""


def _ed_decode(encoded: bytes) -> Optional[EdPoint]:
    if len(encoded) != 32:
        return None
    bits = int.from_bytes(encoded, "little")
    sign = bits >> 255
    y = bits & (2**255 - 1)
    if y >= _ED_P:
        return None
    # RFC 8032 §5.1.3: recover x as a square root of u/v.
    u = (y * y - 1) % _ED_P
    v = (_ED_D * y * y + 1) % _ED_P
    x = u * pow(v, 3, _ED_P) * pow(u * pow(v, 7, _ED_P), (_ED_P - 5) // 8, _ED_P) % _ED_P
    if (v * x * x - u) % _ED_P:
        x = x * _ED_SQRT_MINUS_ONE % _ED_P
        if (v * x * x - u) % _ED_P:
            return None
    if x == 0 and sign:
        return None
    if x % 2 != sign:
        x = _ED_P - x
    return x, y, 1, x * y % _ED_P


def _ed_add(a: EdPoint, b: EdPoint) -> EdPoint:
    # Extended coordinates (X, Y, Z, T), with x = X/Z and y = Y/Z.
    # The complete addition formula (§5.1.4) also handles doubling.
    x1, y1, z1, t1 = a
    x2, y2, z2, t2 = b
    p = _ED_P
    aa = (y1 - x1) * (y2 - x2) % p
    bb = (y1 + x1) * (y2 + x2) % p
    cc = 2 * _ED_D * t1 * t2 % p
    dd = 2 * z1 * z2 % p
    e, f, g, h = bb - aa, dd - cc, dd + cc, bb + aa
    return e * f % p, g * h % p, f * g % p, e * h % p


def _ed_double(point: EdPoint) -> EdPoint:
    x, y, z, _ = point
    p = _ED_P
    a, b, c = x * x % p, y * y % p, 2 * z * z % p
    e = (x + y) ** 2 % p - a - b
    g = b - a
    f, h = g - c, -a - b
    return e * f % p, g * h % p, f * g % p, e * h % p


def _ed_equal(a: EdPoint, b: EdPoint) -> bool:
    return (a[0] * b[2] - b[0] * a[2]) % _ED_P == 0 and (a[1] * b[2] - b[1] * a[2]) % _ED_P == 0


def _ed_negate(point: EdPoint) -> EdPoint:
    x, y, z, t = point
    return -x, y, z, -t


def _ed_window(point: EdPoint) -> Tuple[EdPoint, ...]:
    # Odd multiples 1, 3, ..., 15 for the signed width-five digits.
    twice = _ed_double(point)
    window = [point]
    for _ in range(7):
        window.append(_ed_add(window[-1], twice))
    return tuple(window)


def _ed_digits(scalar: int) -> List[int]:
    digits = []
    while scalar:
        digit = 0
        if scalar & 1:
            digit = (scalar + 16) % 32 - 16
            scalar -= digit
        digits.append(digit)
        scalar >>= 1
    return digits


def _ed_verify(public_key: bytes, window: Tuple[EdPoint, ...], msg: bytes, sig: bytes, scalar: int) -> bool:
    r = _ed_decode(sig[:32])
    if r is None:
        return False
    challenge = int.from_bytes(hashlib.sha512(sig[:32] + public_key + msg).digest(), "little") % _ED_L
    # RFC 8032 §5.1.7 permits [S]B - [k]A = R. Use this cofactorless
    # equation to match OpenSSL's verification instead of multiplying by 8.
    # Straus: share the doublings across the two signed digit streams.
    base_digits, key_digits = _ed_digits(scalar), _ed_digits(challenge)
    width = max(len(base_digits), len(key_digits))
    base_digits.extend([0] * (width - len(base_digits)))
    key_digits.extend([0] * (width - len(key_digits)))
    result = _ED_IDENTITY
    for base_digit, key_digit in zip(reversed(base_digits), reversed(key_digits)):
        result = _ed_double(result)
        if base_digit:
            point = _ED_BASE_WINDOW[abs(base_digit) // 2]
            result = _ed_add(result, point if base_digit > 0 else _ed_negate(point))
        if key_digit:
            point = window[abs(key_digit) // 2]
            result = _ed_add(result, point if key_digit > 0 else _ed_negate(point))
    return _ed_equal(result, r)


_ED_BASE = _ed_decode(bytes.fromhex("58" + "66" * 31))
assert _ED_BASE is not None
_ED_BASE_WINDOW = _ed_window(_ED_BASE)


def _load_ed25519_verifier():
    """Return the signature checker and a callable giving its backend."""
    native = None
    native_used = False
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        from cryptography.exceptions import InvalidSignature

        # RFC 8032 §7.1 TEST 1. Import alone does not establish that the
        # installed provider can construct a key and verify a signature.
        probe = Ed25519PublicKey.from_public_bytes(bytes.fromhex(
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"))
        probe_signature = bytes.fromhex(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
            "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")
        probe.verify(probe_signature, b"")
        try:
            probe.verify(bytes([probe_signature[0] ^ 1]) + probe_signature[1:], b"")
        except InvalidSignature:
            native = Ed25519PublicKey.from_public_bytes
    except (KeyboardInterrupt, SystemExit):
        raise
    except BaseException:
        # A broken extension can raise a PyO3 panic (a BaseException).
        pass

    @lru_cache(maxsize=128)
    def decode_key(pub_b64: str):
        raw = base64.b64decode(pub_b64, validate=True)
        point = _ed_decode(raw)
        # Apply the same canonical encoding and small-order key checks to
        # both backends. A small-order key cannot authenticate an operator.
        if point is None or _ed_equal(_ed_double(_ed_double(_ed_double(point))), _ED_IDENTITY):
            return None
        return raw, point

    @lru_cache(maxsize=128)
    def key_window(point: EdPoint) -> Tuple[EdPoint, ...]:
        return _ed_window(_ed_negate(point))

    @lru_cache(maxsize=128)
    def native_key(raw: bytes):
        return native(raw)

    def verify(pub_b64: str, msg: bytes, sig: bytes) -> bool:
        nonlocal native, native_used
        if len(sig) != 64 or not isinstance(pub_b64, str):
            return False
        scalar = int.from_bytes(sig[32:], "little")
        if scalar >= _ED_L:
            return False
        try:
            decoded = decode_key(pub_b64)
        except ValueError:
            return False
        if decoded is None:
            return False
        raw, point = decoded
        if native is not None:
            try:
                native_key(raw).verify(sig, msg)
            except InvalidSignature:
                return False
            except (KeyboardInterrupt, SystemExit):
                raise
            except BaseException:
                native = None
            else:
                native_used = True
                return True
        return _ed_verify(raw, key_window(point), msg, sig, scalar)

    def backend() -> str:
        if native is not None:
            return "cryptography"
        builtin = "built-in verifier (cryptography unavailable)"
        return f"cryptography and {builtin}" if native_used else builtin

    return verify, backend


# ---------------------------------------------------------------------------
# Chain replay — matches the canonical payload in chain-anchor.ts
# ---------------------------------------------------------------------------
def _sha256_hex(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def _parsed_data(row: Dict[str, Any]) -> Any:
    data_field = row.get("data")
    if isinstance(data_field, str):
        try:
            return _json_loads(data_field)
        except Exception:
            return data_field
    return data_field


def _rebuild_shapes(row: Dict[str, Any]) -> Tuple[List[Tuple[str, str]], Dict[str, str]]:
    """Rebuild the single canonical payload used by the current writer."""
    payload = {
        "id": row.get("id"),
        "timestamp": row.get("timestamp"),
        "engagementId": row.get("engagement_id"),
        "sessionId": row.get("session_id"),
        "operatorId": row.get("operator_id"),
        "agentType": row.get("agent_type"),
        "hostname": row.get("hostname"),
        "sourceIP": row.get("source_ip"),
        "targetId": row.get("target_id"),
        "data": _parsed_data(row),
        "prevHash": row.get("prev_hash"),
        "createdAt": row.get("created_at"),
        "monotonicNs": row.get("monotonic_ns"),
        "ntpOffsetMs": row.get("ntp_offset_ms"),
        "tier": "chained",
    }
    canonical = canonical_stringify(payload)
    return [("canonical", _sha256_hex(canonical))], {"canonical": canonical}


# ---------------------------------------------------------------------------
# Shared rules — port of src/core/evidence-rules.ts
# ---------------------------------------------------------------------------
# The newest bundle version this verifier understands. v5 (Spec 077 FR-042):
# every chain position is its row or a four-field stub, the manifest counts
# what was withheld, and kinds.json / intervals.jsonl travel in it. Versions
# 1-4 are verified as before. v6 (B2d-4, the owner's choice A, 2026-12-30) is
# a re-export that carries its source's export as a source section
# (specs/077-personal-content-and-delivery/reexport-nested-source.md); every
# other export is still v5. Same as NEWEST_BUNDLE_VERSION in
# src/core/evidence-rules.ts.
BUNDLE_VERSION = 6
SOURCE_SECTION_BUNDLE_VERSION = 6
SOURCE_MANIFEST_PATH = "source/manifest.json"
SOURCE_OPERATORS_PATH = "source/operators.json"
SEAL_SUBTYPE = "export_sealed"
SEAL_VERSION = 1
ATTACHMENT_DIRS = ("screenshots/", "casts/", "http-bodies/", "artifacts/", "agent-transcripts/")
BODY_REF_KEYS = ("request_body_ref", "response_body_ref", "ws_body_ref", "tcp_body_ref",
                 "stdout_ref", "stderr_ref", "output_body_ref", "output_ref")
V4_MANIFEST_KEYS = {
    "evidence", "bundleVersion", "createdAt", "hostname", "engagementId", "signedBy", "chainHead", "lastAnchor",
    "sanitized", "sanitizedOutOfScope", "personalDropped", "doNotExportDropped", "exportPlan", "tiers", "attachments",
    "attachmentScopePolicy", "eventSourceBreakdown", "rawAgentTranscripts", "files", "seal", "omittedAttachments",
}
# The seal's own fields, plus the two receiver keys a seal row can carry. They
# are not seal fields and nothing in the seal check reads them; refusing them
# refused every seal written with them.
#   - `_ingest`: the receiver stamps every new row (Spec 071 FR-005).
#   - `_clock_anomaly`: added to any chained row written while the clock is off.
# No other: `_raw` comes only with an envelope's raw bytes and
# `_source_time_rejected` only with a producer-supplied time, and the seal has
# neither. Same set as src/core/bundle-verify.ts. `delivery` is the optional
# delivery record (Spec 077 FR-113); a planned bundle's seal carries it.
SEAL_DATA_KEYS = {"subtype", "sealVersion", "exportId", "bundleVersion", "manifestSha256", "events", "description",
                  "delivery", "_ingest", "_clock_anomaly"}
SEAL_EVENTS_KEYS = {"count", "bytes", "sha256", "headHash"}

# -- Bundle v5: stubs and what was withheld (Spec 077 FR-042, FR-043, FR-114) --
WITHHELD_REASONS = ("operator-excluded", "out-of-scope", "unanswered", "cleared")
WITHHELD_COUNT_KEYS = ("operatorExcluded", "outOfScope", "unanswered", "cleared")
STUB_KEYS = ("hash", "id", "prev_hash", "withheld")
V5_MANIFEST_KEYS = {
    "evidence", "bundleVersion", "createdAt", "hostname", "engagementId", "signedBy", "chainHead", "lastAnchor",
    "withheld", "includedOutOfScope", "redacted", "unredactable", "exportPlan", "tiers", "attachments",
    "attachmentScopePolicy", "eventSourceBreakdown", "rawAgentTranscripts", "files", "seal", "omittedAttachments",
}
V6_MANIFEST_KEYS = V5_MANIFEST_KEYS | {"source"}
V5_EVIDENCE_KEYS = {"kind", "selection", "sourceChain"}
V5_REQUIRED_FILES = ("events.jsonl", "events_logged.jsonl", "kinds.json", "intervals.jsonl")

# -- Bundle v5: rows delivered with replaced values (Spec 077 FR-053) --
# The chained row a v5 export writes just before its seal. Same sets as
# src/core/evidence-rules.ts.
REDACTION_SUBTYPE = "redacted"
REDACTION_DATA_KEYS = {"subtype", "exportId", "policyVersion", "replacements", "description", "_ingest", "_clock_anomaly"}
REDACTION_ENTRY_KEYS = ["event", "field", "sha256"]


# -- Bundle v5: AI transcripts included by the operator's approval (Spec 080) --
# Same sets as src/core/evidence-rules.ts.
RAW_TRANSCRIPT_APPROVAL_SUBTYPE = "raw_transcripts_approved"
RAW_TRANSCRIPT_APPROVAL_VERSION = 1
RAW_TRANSCRIPT_APPROVAL_KEYS = {"subtype", "approvalVersion", "exportId", "planId", "planFingerprint", "policyVersion",
                                "files", "description", "_ingest", "_clock_anomaly"}
RAW_TRANSCRIPT_FILE_KEYS = ["agentKind", "bytes", "path", "replacements", "sessionId", "sha256", "sourceBytes", "sourceSha256"]
RAW_TRANSCRIPT_MANIFEST_KEYS = ["approvalId", "files"]
_TRANSCRIPT_PATH_RE = re.compile(r"agent-transcripts/([^/\\\0]+\.jsonl)")


def _nullable_name(v: Any) -> bool:
    return v is None or (isinstance(v, str) and 0 < len(v.encode("utf-16-le", "surrogatepass")) // 2 <= 256)


def fractional_number_paths(value: Any, at: str = "") -> List[str]:
    """The JSON Pointer of every number written with a fraction or an exponent
    (json reads those as floats). Same rule as fractionalNumberPaths in
    src/core/evidence-rules.ts, which reads the text."""
    out: List[str] = []
    if isinstance(value, float):
        out.append(at)
    elif isinstance(value, dict):
        for k, v in value.items():
            out.extend(fractional_number_paths(v, at + "/" + str(k).replace("~", "~0").replace("/", "~1")))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            out.extend(fractional_number_paths(v, f"{at}/{i}"))
    return out


def duplicate_json_keys(text: Any) -> List[str]:
    """Every key written twice in one object of the JSON `text`, in the order
    the parser closes the objects. Same rule as duplicateJsonKeys in
    src/core/evidence-rules.ts. Not JSON, or not text: none."""
    out: List[str] = []

    def pairs(items):
        seen = set()
        for k, _ in items:
            if k in seen:
                out.append(k)
            seen.add(k)
        return dict(items)

    try:
        json.loads(text, object_pairs_hook=pairs, parse_constant=_reject_constant)
    except (TypeError, ValueError, RecursionError):
        return []
    return out


MESSAGE_KEY_MAX = 200


def key_for_message(key: str) -> str:
    """A key from a bundle, fit to print in a problem message: control and
    bidi characters removed, a lone surrogate replaced with U+FFFD, and at most
    200 code points, then "\u2026". Same rule as keyForMessage in
    src/core/evidence-rules.ts."""
    out = []
    for ch in key:
        c = ord(ch)
        if c <= 0x1F or 0x7F <= c <= 0x9F or c in (0x200E, 0x200F) or 0x202A <= c <= 0x202E or 0x2066 <= c <= 0x2069:
            continue
        out.append("\ufffd" if 0xD800 <= c <= 0xDFFF else ch)
    return "".join(out[:MESSAGE_KEY_MAX]) + "\u2026" if len(out) > MESSAGE_KEY_MAX else "".join(out)


def read_raw_transcript_approval(data: Any) -> Any:
    """The record a `system.raw_transcripts_approved` row's data holds, or why it is not one (a str)."""
    if not isinstance(data, dict):
        return "the approval row has no data"
    unknown = sorted((k for k in data if k not in RAW_TRANSCRIPT_APPROVAL_KEYS), key=_utf16_order)
    if unknown:
        return f"the approval row has field(s) this verifier does not understand: {', '.join(unknown)}"
    av = data.get("approvalVersion")
    if not _is_int(av) or av != RAW_TRANSCRIPT_APPROVAL_VERSION:
        return f"the approval row is of a version this verifier does not understand: {json.dumps(av)}"
    for k in ("exportId", "planId", "planFingerprint"):
        if not isinstance(data.get(k), str) or not data[k]:
            return f"the approval row has no {k}"
    pv = data.get("policyVersion")
    if not isinstance(pv, str) or len(pv) != 12 or any(c not in "0123456789abcdef" for c in pv):
        return "the approval row has no valid policyVersion"
    files = data.get("files")
    if not isinstance(files, list) or not files:
        return "the approval row names no file"
    seen = set()
    for f in files:
        if not isinstance(f, dict):
            return "an approved file is not an object"
        if sorted(f.keys()) != RAW_TRANSCRIPT_FILE_KEYS:
            return f"an approved file has fields other than {', '.join(RAW_TRANSCRIPT_FILE_KEYS)}"
        m = _TRANSCRIPT_PATH_RE.fullmatch(f["path"]) if isinstance(f.get("path"), str) else None
        if not m or not _plain_name(m.group(1)):
            return "an approved file has no valid path"
        if f["path"] in seen:
            return f"{f['path']} is approved twice"
        seen.add(f["path"])
        if not _nullable_name(f.get("sessionId")) or not _nullable_name(f.get("agentKind")):
            return f"{f['path']} has no valid session or agent"
        if (_size(f.get("bytes")) is None or not _hex64(f.get("sha256")) or _size(f.get("sourceBytes")) is None
                or not _hex64(f.get("sourceSha256"))):
            return f"{f['path']} has no valid digests"
        r = f.get("replacements")
        if not isinstance(r, dict) or any(_size(n) is None or n == 0 for n in r.values()):
            return f"{f['path']} has no valid replacement counts"
    return {"exportId": data["exportId"], "planId": data["planId"], "planFingerprint": data["planFingerprint"],
            "policyVersion": pv, "files": files}


def raw_transcript_manifest_problem(block: Any, approval_id: str, approval: Dict[str, Any]) -> Optional[str]:
    if not isinstance(block, dict):
        return "manifest.rawAgentTranscripts is not an object"
    if sorted(block.keys()) != RAW_TRANSCRIPT_MANIFEST_KEYS:
        return "manifest.rawAgentTranscripts has fields other than approvalId, files"
    if block.get("approvalId") != approval_id:
        return "manifest.rawAgentTranscripts names another approval"
    if canonical_stringify(block.get("files")) != canonical_stringify(approval["files"]):
        return "manifest.rawAgentTranscripts lists other files than the approval"
    return None


def raw_transcript_line(files: int, approval_id: str, operator_id: Any, policy_version: str) -> str:
    return (f"{files} AI transcript file(s) included by the operator's approval {approval_id} "
            f"(operator {operator_id}), masked by policy {policy_version}; digests match the approval")


def _utf8(s: str) -> bytes:
    """UTF-8 as JavaScript's Buffer.from writes it: a lone surrogate is U+FFFD."""
    try:
        return s.encode("utf-8")
    except UnicodeEncodeError:
        return s.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace").encode("utf-8")


def read_redaction_record(data: Any) -> Any:
    """The record a `system.redacted` row's data holds, or why it is not one (a str)."""
    if not isinstance(data, dict):
        return "the redaction row has no data"
    unknown = sorted((k for k in data if k not in REDACTION_DATA_KEYS), key=_utf16_order)
    if unknown:
        return f"the redaction row has field(s) this verifier does not understand: {', '.join(unknown)}"
    if not isinstance(data.get("exportId"), str) or not data["exportId"]:
        return "the redaction row names no export"
    pv = data.get("policyVersion")
    if not isinstance(pv, str) or len(pv) != 12 or any(c not in "0123456789abcdef" for c in pv):
        return "the redaction row has no valid policyVersion"
    entries = data.get("replacements")
    if not isinstance(entries, list) or not entries:
        return "the redaction row has no replacements"
    seen = set()
    for e in entries:
        if not isinstance(e, dict):
            return "a redaction entry is not an object"
        if sorted(e.keys()) != REDACTION_ENTRY_KEYS:
            return "a redaction entry has fields other than event, field, sha256"
        if not isinstance(e.get("event"), str) or not e["event"]:
            return "a redaction entry names no row"
        if not isinstance(e.get("field"), str) or not e["field"].startswith("/"):
            return f"a redaction entry of {e['event']} has no valid field pointer"
        if not (e.get("sha256") is None or _hex64(e.get("sha256"))):
            return f"a redaction entry of {e['event']} has no valid sha256"
        key = (e["event"], e["field"])
        if key in seen:
            return f"a redaction entry of {e['event']} is listed twice"
        seen.add(key)
    return {"exportId": data["exportId"], "policyVersion": pv, "replacements": entries}


_MISSING = object()


def resolve_pointer(data: Any, pointer: str) -> Any:
    """What an RFC 6901 pointer names in `data`, or _MISSING."""
    if pointer == "":
        return data
    node = data
    for raw in pointer[1:].split("/"):
        key = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(node, list):
            if not (key == "0" or (key[:1] in "123456789" and key.isdigit() and key.isascii())) or int(key) >= len(node):
                return _MISSING
            node = node[int(key)]
        elif isinstance(node, dict):
            if key not in node:
                return _MISSING
            node = node[key]
        else:
            return _MISSING
    return node


def redaction_entry_problem(data: Any, entry: Dict[str, Any]) -> Optional[str]:
    at = resolve_pointer(data, entry["field"])
    if entry["sha256"] is None:
        return f"{entry['event']} {entry['field']} is declared removed but is delivered" if at is not _MISSING else None
    if at is _MISSING or not isinstance(at, str):
        return f"{entry['event']} {entry['field']} is declared replaced but no string is delivered there"
    if hashlib.sha256(_utf8(at)).hexdigest() != entry["sha256"]:
        return f"{entry['event']} {entry['field']} differs from the value the export declared"
    return None


def redacted_line(rows: int, policy_version: str) -> str:
    return f"{rows} rows redacted by policy {policy_version}; their content cannot be checked against the chain"


def _stub_problem(row: Dict[str, Any]) -> Optional[str]:
    """Why a line naming a `withheld` reason is not a well-formed stub, or None."""
    if sorted(row.keys()) != list(STUB_KEYS):
        return f"stub {row.get('id')} has fields other than {', '.join(STUB_KEYS)}"
    if not isinstance(row.get("id"), str) or not row["id"]:
        return "stub has no identity"
    if row.get("withheld") not in WITHHELD_REASONS:
        return f"stub {row['id']} names an unknown withheld reason"
    if not _hex64(row.get("hash")):
        return f"stub {row['id']} has no valid hash"
    if not (row.get("prev_hash") is None or _hex64(row.get("prev_hash"))):
        return f"stub {row['id']} has no valid prev_hash"
    return None


def _read_tally(v: Any) -> Optional[Dict[str, int]]:
    if not isinstance(v, dict) or sorted(v.keys()) != sorted(WITHHELD_COUNT_KEYS):
        return None
    if any(_size(v[k]) is None for k in WITHHELD_COUNT_KEYS):
        return None
    return v


def _empty_tally() -> Dict[str, int]:
    return {k: 0 for k in WITHHELD_COUNT_KEYS}


def _same_tally(a: Dict[str, int], b: Dict[str, int]) -> bool:
    return all(a[k] == b[k] for k in WITHHELD_COUNT_KEYS)


def id_list_digest(ids: List[str]) -> str:
    """FR-113 stubIdsSha256: ids sorted by their UTF-8 bytes, each followed by LF."""
    h = hashlib.sha256()
    for raw in sorted(i.encode("utf-8") for i in ids):
        h.update(raw)
        h.update(b"\n")
    return h.hexdigest()


def withheld_line(chained: Dict[str, int], logged: Dict[str, int]) -> str:
    t = {k: chained[k] + logged[k] for k in WITHHELD_COUNT_KEYS}
    return (f"{sum(t.values())} rows withheld by the operator (operator-excluded {t['operatorExcluded']}, "
            f"out-of-scope {t['outOfScope']}, unanswered {t['unanswered']}, content cleared {t['cleared']})")


def filtered_line(stubs: int, positions: int, policy_version: Any, scope_version: Any) -> str:
    policy = policy_version if isinstance(policy_version, str) and policy_version else "not recorded"
    scope = scope_version["id"] if isinstance(scope_version, dict) and isinstance(scope_version.get("id"), str) else "not recorded"
    return (f"This is a filtered delivery, not the complete original chain: {stubs} of {positions} chain positions "
            f"are withheld placeholders (policy {policy}, scope version {scope})")


def source_lines(s: Dict[str, Any]) -> List[str]:
    """v6: what the source section says, one line each. Same as sourceLines in
    src/core/evidence-rules.ts."""
    signer = s["signer"]
    op = signer["operatorId"]
    if not signer["signed"]:
        sealed = f"sealed unsigned, export {s['exportId']}; the operator id {op} is the source's own claim"
    elif signer["fingerprint"] is None:
        sealed = f"sealed by {op}, export {s['exportId']}; operators.json lists no key for {op}"
    else:
        sealed = f"sealed by {op} sha256:{signer['fingerprint']}, export {s['exportId']}; checked with the source's key"
    redacted = ("no row redacted" if s["policyVersion"] is None
                else f"{s['redactedRows']} rows redacted by policy {s['policyVersion']}")
    out = [
        sealed,
        f"{s['positions']} chain positions, {s['stubs']} withheld placeholders; {redacted}",
        (f"{s['logged']} logged rows carried as the source sealed them" if s["loggedCarried"]
         else f"{s['logged']} logged rows withheld by the re-exporter"),
    ]
    if s["remasked"] > 0:
        out.append(f"the re-export changed {s['remasked']} of the source's rows: what those rows hold and which reason "
                   "each withheld placeholder gives are the re-exporter's claims, and the source's seal is not checked "
                   "against the bytes before it")
    return out


def _hex64(v: Any) -> bool:
    return isinstance(v, str) and len(v) == 64 and all(c in "0123456789abcdef" for c in v)


def _plain_name(v: Any) -> bool:
    return isinstance(v, str) and v not in ("", ".", "..") and not any(c in v for c in "\\/\0")


def _base_name(p: str) -> str:
    return p.replace("\\", "/").split("/")[-1]


def _size(v: Any) -> Optional[int]:
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 2 ** 53 - 1 else None


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _casts_are_the_terminals(data: Dict[str, Any]) -> bool:
    """Spec 071 FR-012: a session_end names the built-in terminal's cast
    digests only when RedLog wrote it (`_ingest.producer` is in-process). A
    row written before the stamp existed has none and is read as before. The
    app's evidence-rules.ts castsAreTheTerminals is the same rule."""
    if "_ingest" not in data:
        return True
    stamp = data["_ingest"]
    return isinstance(stamp, dict) and stamp.get("producer") == "in-process"


def _has_stamp(data: Any) -> bool:
    """The receiver's stamp: an object under `_ingest`."""
    return isinstance(data, dict) and isinstance(data.get("_ingest"), dict)


def receiver_provenance(rows: List[Dict[str, Any]]) -> Dict[str, Dict[str, int]]:
    """Spec 071 FR-022-024, the rule of evidence-rules.ts receiverProvenance.

    A row is proven when it carries `_ingest` and every system session_start
    of its session_id carries it too, each under a checked hash; otherwise
    self-described; with no session_start of its session in the bundle,
    cannot be determined. A logged row is never proven: its stamp has no
    per-row tamper protection. Each row: tier, hash_checked, session_id,
    agent_type, data (parsed)."""
    starts: Dict[str, bool] = {}
    for r in rows:
        d = r["data"]
        sid = r["session_id"]
        if (r["tier"] != "chained" or r["agent_type"] != "system" or not isinstance(sid, str)
                or not isinstance(d, dict) or d.get("subtype") != "session_start"):
            continue
        starts[sid] = starts.get(sid, True) and bool(r["hash_checked"]) and _has_stamp(d)
    chained = {"proven": 0, "selfDescribed": 0, "undetermined": 0}
    logged = {"selfDescribed": 0, "stamped": 0, "undetermined": 0}
    for r in rows:
        sid = r["session_id"]
        start = starts.get(sid) if isinstance(sid, str) else None
        tier = logged if r["tier"] == "logged" else chained
        if start is None:
            tier["undetermined"] += 1
        elif r["tier"] == "logged":
            logged["selfDescribed"] += 1
            if _has_stamp(r["data"]):
                logged["stamped"] += 1
        elif start and r["hash_checked"] and _has_stamp(r["data"]):
            chained["proven"] += 1
        else:
            chained["selfDescribed"] += 1
    return {"chained": chained, "logged": logged}


def attachment_refs(agent_type: str, data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The attachment digests an event recorded when it was captured."""
    out: List[Dict[str, Any]] = []
    subtype = data.get("subtype")
    if agent_type == "screenshot" and _plain_name(data.get("filename")) and _hex64(data.get("sha256")):
        out.append({"path": "screenshots/" + data["filename"], "sha256": data["sha256"], "bytes": _size(data.get("size")), "prefix": False})
    if agent_type == "shell" and subtype == "session_end" and _casts_are_the_terminals(data):
        segments = data.get("castSegments") if isinstance(data.get("castSegments"), list) else []
        if segments:
            for s in segments:
                name = _base_name(s["path"]) if isinstance(s, dict) and isinstance(s.get("path"), str) else ""
                if _plain_name(name) and _hex64(s.get("sha256")):
                    out.append({"path": "casts/" + name, "sha256": s["sha256"], "bytes": _size(s.get("bytes")), "prefix": False})
        elif isinstance(data.get("castPath"), str) and _hex64(data.get("castSha256")):
            name = _base_name(data["castPath"])
            if _plain_name(name):
                out.append({"path": "casts/" + name, "sha256": data["castSha256"], "bytes": _size(data.get("castBytes")), "prefix": False})
    if (agent_type == "file_transfer" and subtype == "artifact_added" and isinstance(data.get("stored"), str)
            and _hex64(data.get("sha256"))):
        parts = data["stored"].split("/")
        if len(parts) == 2 and parts[0] == "artifacts" and _plain_name(parts[1]):
            out.append({"path": data["stored"], "sha256": data["sha256"], "bytes": _size(data.get("size")), "prefix": False})
    if (agent_type == "agent" and subtype == "transcript_snapshot" and isinstance(data.get("snapshot_path"), str)
            and _hex64(data.get("cumulative_sha256"))):
        name = _base_name(data["snapshot_path"])
        nbytes = _size(data.get("cumulative_bytes"))
        if _plain_name(name) and nbytes is not None:
            out.append({"path": "agent-transcripts/" + name, "sha256": data["cumulative_sha256"], "bytes": nbytes, "prefix": True})
    for key in BODY_REF_KEYS:
        ref = data.get(key)
        if isinstance(ref, dict) and _hex64(ref.get("sha256")):
            out.append({"path": "http-bodies/" + ref["sha256"] + ".body", "sha256": ref["sha256"], "bytes": _size(ref.get("size")), "prefix": False})
    return out


def sealed_manifest_digest(manifest: Dict[str, Any]) -> str:
    """What a seal's manifestSha256 covers: the manifest without its `seal`
    block and without the events.jsonl file entry (both written after it)."""
    copy = {k: v for k, v in manifest.items() if k != "seal"}
    if isinstance(copy.get("files"), list):
        copy["files"] = [f for f in copy["files"] if not (isinstance(f, dict) and f.get("path") == "events.jsonl")]
    return _sha256_hex(canonical_stringify(copy))


# ---------------------------------------------------------------------------
# Bundle walker
# ---------------------------------------------------------------------------
SignerKey = Tuple[str, Optional[int], Optional[int]]


def _is_bound(value: Any) -> bool:
    return value is None or (isinstance(value, int) and not isinstance(value, bool)
                             and -(2 ** 53 - 1) <= value <= 2 ** 53 - 1)


def _parse_signer_keys(value: Any) -> List[SignerKey]:
    """`signerKeys` (Spec 073 FR-039): every key the operator signed with and
    the period it was valid, in ms of `created_at`; `validFrom` inclusive,
    `validUntil` exclusive, null unbounded. In chain order and contiguous, the
    first unbounded before and the last unbounded after. It is a cache of the
    chain's key-change rows and must equal them (KeyLedger). The same rule as
    src/core/signer-keys.ts parseSignerKeys."""
    if not isinstance(value, list) or not value:
        raise ValueError("signerKeys must be a non-empty list")
    keys: List[SignerKey] = []
    for k in value:
        if not isinstance(k, dict):
            raise ValueError("signerKeys entry is not an object")
        pub, start, end = k.get("publicKey"), k.get("validFrom"), k.get("validUntil")
        if not isinstance(pub, str) or not pub or not _is_bound(start) or not _is_bound(end):
            raise ValueError("signerKeys entry is malformed")
        if start is not None and end is not None and end <= start:
            raise ValueError("signerKeys period ends before it starts")
        keys.append((pub, start, end))
    for before, after in zip(keys, keys[1:]):
        if before[2] is None or after[1] != before[2]:
            raise ValueError("signerKeys periods overlap or leave a gap")
    if keys[0][1] is not None:
        raise ValueError("signerKeys first period has a start")
    if keys[-1][2] is not None:
        raise ValueError("signerKeys last period is not open")
    return keys


KEY_CHANGE_SUBTYPE = "signing_key_added"


def _handoff_message(operator_id: str, previous: str, public_key: str, prev_hash: Optional[str]) -> bytes:
    """What the previous key signs to endorse its successor. The same as
    src/core/signer-keys.ts handoffMessage."""
    return f"redlog-signing-key-handoff/1\n{operator_id}\n{previous}\n{public_key}\n{prev_hash or ''}".encode("utf-8")


KEY_CHANGE_FIELDS = ("publicKey", "previousPublicKey", "fingerprint", "reason", "endorsement")
KEY_CHANGE_REASONS = ("restore-other-computer",)
_KEY_CHANGE_RECEIVER_KEYS = ("_ingest", "_clock_anomaly")


def _key_change_shape_problem(data: Dict[str, Any]) -> Optional[str]:
    """Why `data` is not exactly a key change's, or None. The same rule as
    src/core/signer-keys.ts keyChangeShapeProblem."""
    extra = sorted(k for k in data if k != "subtype" and k not in KEY_CHANGE_FIELDS and k not in _KEY_CHANGE_RECEIVER_KEYS)
    if extra:
        return f"key change carries a field it does not define: {extra[0]}"
    for key in KEY_CHANGE_FIELDS:
        if key not in data:
            return f"key change has no {key}"
    if not _is_base64_of(data["publicKey"], 32):
        return "key change public key is not a 32-byte base64 key"
    if data["previousPublicKey"] is not None and not _is_base64_of(data["previousPublicKey"], 32):
        return "key change previous key is not a 32-byte base64 key"
    if data["fingerprint"] != _pubkey_fingerprint(data["publicKey"]):
        return "key change fingerprint does not match its key"
    if data["endorsement"] is not None and not _is_base64_of(data["endorsement"], 64):
        return "key change endorsement is not a 64-byte base64 signature"
    if not isinstance(data.get("reason"), str) or data.get("reason") not in KEY_CHANGE_REASONS:
        return "key change reason is not one this verifier knows"
    if "_ingest" in data and not _is_in_process_stamp(data["_ingest"]):
        return "key change receiver stamp is not the one the app writes"
    if "_clock_anomaly" in data and not _is_clock_anomaly(data["_clock_anomaly"]):
        return "key change clock note is not the one the app writes"
    return None


# -- #4: the capture-gap contract --------------------------------------------
# Owner decision 2026-12-25: capture gaps are always exported, never
# scope-classified and never withheld by do-not-export marks. Only a row of
# exactly this shape gets that pass, so a row that claims it (`gap_contract`)
# and has any other key or value form fails verification. The same rule as
# src/core/gap-contract.ts gapShapeProblem.
GAP_CONTRACT = 1
GAP_SUBTYPES = ("capture_gap", "capture_source_down", "capture_source_up")
GAP_SOURCES = ("api", "app", "file-watcher", "hook-spool", "managed-http-proxy")
GAP_REASONS = (
    "bundle-view", "credential-revoked", "delivery-interrupted", "delivery-unconfirmed", "encode-failed", "ended-unclean", "failed",
    "gap-unsaved", "handoff-full", "handoff-write-failed", "incomplete-write", "key-conflict", "kind-not-allowed",
    "legacy-bad", "malformed", "nested-too-deep", "no-project", "pause-end-unknown", "paused", "project-switched",
    "proxy-stopped", "queue-full", "sequence-gap", "source-disabled", "terminal-not-recording", "too-large",
    "unauthenticated", "unavailable", "unknown-project", "unreadable",
)
_GAP_COUNT_KEYS = ("bytes", "content_not_kept", "down_since", "gap_ended_at", "gap_started_at", "max_nesting",
                   "part", "parts", "quarantined", "skipped_units", "watch_paths")
_GAP_KEYS = {"subtype", "gap_contract", "source", "reason", "gap_reason", "intentional", "capture_delivery",
             "door", "by_owner", "files", "why", "error", "_ingest", "_clock_anomaly", *_GAP_COUNT_KEYS}
_GAP_ERROR_CODE_RE = re.compile(r"[A-Z][A-Z0-9_]{1,31}")
_GAP_SPOOL_NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,159}")
_GAP_MAX_FILES = 100


def _is_gap_count(value: Any) -> bool:
    return (isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 9007199254740991) or (
        isinstance(value, float) and value.is_integer() and 0 <= value <= 9007199254740991)


def _claims_gap_contract(row: Dict[str, Any], data: Any) -> bool:
    return (row.get("agent_type") == "system" and isinstance(data, dict) and "gap_contract" in data
            and data.get("subtype") in GAP_SUBTYPES)


def _gap_shape_problem(data: Dict[str, Any]) -> Optional[str]:
    """Why `data` is not exactly a content-free gap, or None."""
    extra = sorted(k for k in data if k not in _GAP_KEYS)
    if extra:
        return f"capture gap carries a field it does not define: {extra[0]}"
    if not (_is_gap_count(data.get("gap_contract")) and data.get("gap_contract") == GAP_CONTRACT):
        return "capture gap contract is not one this verifier knows"
    if data.get("subtype") not in GAP_SUBTYPES:
        return "capture gap kind is not one this verifier knows"
    if not isinstance(data.get("source"), str) or data.get("source") not in GAP_SOURCES:
        return "capture gap source is not one this verifier knows"
    if not isinstance(data.get("reason"), str) or data.get("reason") not in GAP_REASONS:
        return "capture gap reason is not one this verifier knows"
    if "gap_reason" in data and (not isinstance(data["gap_reason"], str) or data["gap_reason"] not in GAP_REASONS):
        return "capture gap inner reason is not one this verifier knows"
    for key in _GAP_COUNT_KEYS:
        if key in data and not _is_gap_count(data[key]):
            return f"capture gap {key} is not a count"
    if "intentional" in data and not isinstance(data["intentional"], bool):
        return "capture gap intentional is not a boolean"
    if "capture_delivery" in data and data["capture_delivery"] != "unknown":
        return "capture gap delivery is not unknown"
    if "door" in data and data["door"] != "legacy-api":
        return "capture gap door is not one this verifier knows"
    if "why" in data and data["why"] not in ("recovered", "stopped"):
        return "capture gap end is not one this verifier knows"
    if "error" in data and (not isinstance(data["error"], str) or _GAP_ERROR_CODE_RE.fullmatch(data["error"]) is None):
        return "capture gap error is not a code"
    if "by_owner" in data:
        owners = data["by_owner"]
        if (not isinstance(owners, dict) or sorted(owners.keys()) != ["this", "unknown"]
                or not _is_gap_count(owners["this"]) or not _is_gap_count(owners["unknown"])):
            return "capture gap owners are not two counts"
    if "files" in data:
        files = data["files"]
        if (not isinstance(files, list) or len(files) > _GAP_MAX_FILES
                or not all(isinstance(f, str) and _GAP_SPOOL_NAME_RE.fullmatch(f) for f in files)):
            return "capture gap files are not spool file names"
    if "_ingest" in data and not _is_in_process_stamp(data["_ingest"]):
        return "capture gap receiver stamp is not the one the app writes"
    if "_clock_anomaly" in data and not _is_clock_anomaly(data["_clock_anomaly"]):
        return "capture gap clock note is not the one the app writes"
    return None


def _is_base64_of(value: Any, size: int) -> bool:
    """Canonical padded base64 of exactly `size` bytes (signer-keys.ts isBase64Of)."""
    if not isinstance(value, str) or len(value) != 4 * -(-size // 3):
        return False
    if not re.fullmatch(r"[A-Za-z0-9+/]+={0,2}", value):
        return False
    try:
        raw = base64.b64decode(value, validate=True)
    except Exception:
        return False
    return len(raw) == size and base64.b64encode(raw).decode("ascii") == value


_STAMP_ID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _is_in_process_stamp(value: Any) -> bool:
    """signer-keys.ts isInProcessStamp: the in-process stamp, key for key."""
    if not isinstance(value, dict):
        return False
    if sorted(value.keys()) != ["auth", "credential", "door", "event_id", "producer", "target_via", "v"]:
        return False
    v = value["v"]
    return (isinstance(v, (int, float)) and not isinstance(v, bool) and v == 1 and value["door"] == "in-process"
            and value["producer"] == "in-process" and value["auth"] == "in-process" and value["credential"] is None
            and value["target_via"] == "none" and isinstance(value["event_id"], str)
            and _STAMP_ID_RE.fullmatch(value["event_id"]) is not None)


_CLOCK_ANOMALY_RE = re.compile(
    r"ntp_offset -?\d+ms exceeds \d+ms threshold"
    r"|monotonic_ns regressed within same session \(prev [0-9-]+ > cur [0-9-]+\)"
    r"|wall_clock regressed by \d+ms since previous event")


def _is_clock_anomaly(value: Any) -> bool:
    """signer-keys.ts isClockAnomaly."""
    return (isinstance(value, dict) and list(value.keys()) == ["reason"] and isinstance(value["reason"], str)
            and _CLOCK_ANOMALY_RE.fullmatch(value["reason"]) is not None)


def _is_key_change(row: Dict[str, Any], data: Any) -> bool:
    return row.get("agent_type") == "system" and isinstance(data, dict) and data.get("subtype") == KEY_CHANGE_SUBTYPE


def _iso_ms(at: int) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(at // 1000)) + ".%03dZ" % (at % 1000)


class KeyLedger:
    """Each operator's key along the chain (Spec 073 FR-039). It starts at the
    operator's first listed key and moves only at a key-change row. The same
    rule as src/core/signer-keys.ts KeyLedger."""

    def __init__(self, operators: Dict[str, List[SignerKey]]):
        self.current: Dict[str, Optional[str]] = {}
        self.derived: Dict[str, List[List[Any]]] = {}
        self.changes: List[Dict[str, Any]] = []
        for op, keys in operators.items():
            first = keys[0][0] if keys else None
            self.current[op] = first
            self.derived[op] = [[first, None, None]] if first else []

    def key_for(self, op: Any) -> Optional[str]:
        return self.current.get(op) if isinstance(op, str) else None

    def check(self, row: Dict[str, Any], data: Dict[str, Any]) -> Optional[str]:
        op = row.get("operator_id")
        if not isinstance(op, str) or not op:
            return "key change names no operator"
        shape = _key_change_shape_problem(data)
        if shape:
            return shape
        pub, previous, endorsement = data.get("publicKey"), data.get("previousPublicKey"), data.get("endorsement")
        if not isinstance(pub, str) or not pub:
            return "key change carries no public key"
        if data.get("fingerprint") != _pubkey_fingerprint(pub):
            return "key change fingerprint does not match its key"
        reason = data.get("reason")
        if not isinstance(reason, str) or not reason:
            return "key change carries no reason"
        if endorsement is not None and not isinstance(endorsement, str):
            return "key change endorsement is malformed"
        now = self.key_for(op)
        if previous != now:
            return "key change does not follow the operator's current key"
        if pub == now:
            return "key change to the key already in use"
        if endorsement is not None and now is None:
            return "key change endorsed with no previous key"
        sig = row.get("signature")
        if not isinstance(sig, str) or not sig:
            return "key change is not signed by its new key"
        return None

    def commit(self, row: Dict[str, Any], data: Dict[str, Any], endorsed: bool) -> Optional[str]:
        op = row["operator_id"]
        at = row.get("created_at")
        if not isinstance(at, int) or isinstance(at, bool) or not _is_bound(at):
            return "key change has no created_at to start its period"
        periods = self.derived.setdefault(op, [])
        if periods:
            last = periods[-1]
            if last[1] is not None and at <= last[1]:
                return "key change starts before the period it ends"
            last[2] = at
        pub = data["publicKey"]
        earlier = next((p for p in reversed(periods) if p[0] == pub), None)
        returns_until = earlier[2] if earlier is not None else None
        periods.append([pub, at, None])
        previous = self.current.get(op)
        self.current[op] = pub
        self.changes.append({
            "operatorId": op, "eventId": str(row.get("id")), "at": at, "fingerprint": _pubkey_fingerprint(pub),
            "previousFingerprint": None if previous is None else _pubkey_fingerprint(previous),
            "reason": str(data.get("reason")), "endorsed": endorsed, "returnsToKeyUsedUntil": returns_until,
        })
        return None

    def mismatch(self, operators: Dict[str, List[SignerKey]]) -> Optional[str]:
        names = list(dict.fromkeys(list(operators.keys()) + list(self.derived.keys())))
        for op in names:
            listed = [list(k) for k in operators.get(op, [])]
            if listed != self.derived.get(op, []):
                return f"the signing keys listed for operator {op} do not match the key changes on the chain"
        return None


def _key_change_line(c: Dict[str, Any]) -> str:
    if c["previousFingerprint"] is None:
        was = "no previous key"
    else:
        was = f"{'endorsed' if c['endorsed'] else 'not endorsed'} by the previous key sha256:{c['previousFingerprint']}"
    back = "" if c["returnsToKeyUsedUntil"] is None else (
        f"; returns to a key used earlier (sha256:{c['fingerprint']}, last used until {_iso_ms(c['returnsToKeyUsedUntil'])})")
    return f"Key change       : {c['operatorId']} at {_iso_ms(c['at'])} to sha256:{c['fingerprint']}; {was}{back}"


def _load_operators(path: Path) -> Dict[str, List[SignerKey]]:
    """Return {operator_id: [keys]} from a regular file: `signerKeys` when the
    operator lists them, else `signerPubKey` valid for every row (empty when it
    has none)."""
    try:
        rows = _json_loads(path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise ValueError(f"malformed: {exc}") from exc
    if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get("id"), str)
                                         for row in rows):
        raise ValueError("must contain operator objects with string IDs")
    out: Dict[str, List[SignerKey]] = {}
    for row in rows:
        if "signerKeys" in row:
            try:
                out[row["id"]] = _parse_signer_keys(row["signerKeys"])
            except ValueError as exc:
                raise ValueError(f"malformed: {exc}") from exc
        else:
            # As before key history: any truthy value is the key, so a bundle
            # from then gets the verdict it got then.
            pub = row.get("signerPubKey")
            out[row["id"]] = [(pub, None, None)] if pub else []
    return out


def _pubkey_fingerprint(pub_b64: str) -> str:
    """SHA-256 of the raw public key bytes, for out-of-band comparison."""
    try:
        raw = base64.b64decode(pub_b64)
    except Exception:
        raw = pub_b64.encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _iter_lines(path: Path, malformed, unreadable):
    """Yield (line number, byte offset, row), or None for a malformed row."""
    offset = 0
    try:
        with path.open("rb") as fh:
            for lineno, raw in enumerate(fh, start=1):
                start = offset
                offset += len(raw)
                try:
                    line = raw.decode("utf-8").strip()
                    if not line:
                        continue
                    row = _json_loads(line)
                    if not isinstance(row, dict):
                        raise ValueError("expected an object")
                    # json keeps the last of two equal keys and SQLite's
                    # json_extract the first; the writer never writes one.
                    # Same rule as parseLine in src/core/bundle-verify.ts.
                    twice = duplicate_json_keys(line)
                    if not twice and isinstance(row.get("data"), str):
                        twice = duplicate_json_keys(row["data"])
                    if twice:
                        raise ValueError(f"a key is written twice: {key_for_message(twice[0])}")
                except (ValueError, RecursionError) as exc:
                    malformed(f"malformed {path.name} at line {lineno}: {exc}")
                    row = None
                yield lineno, start, row
    except OSError as exc:
        unreadable(f"{path.name}: {exc}")


FILE_ATTRIBUTE_REPARSE_POINT = 0x400
# The name-surrogate bit of a reparse tag: the point stands for another name
# (a symbolic link 0xA000000C, a junction 0xA0000003, other redirects). Cloud
# placeholders (OneDrive), deduplicated files and app execution aliases are
# reparse points without it, and are ordinary files to read.
IO_REPARSE_TAG_NAME_SURROGATE = 0x20000000


def _is_link(st: os.stat_result) -> bool:
    """A symbolic link, or on Windows a reparse point that names another path."""
    if stat.S_ISLNK(st.st_mode):
        return True
    return (bool(getattr(st, "st_file_attributes", 0) & FILE_ATTRIBUTE_REPARSE_POINT)
            and bool(getattr(st, "st_reparse_tag", 0) & IO_REPARSE_TAG_NAME_SURROGATE))


def _link_free(bundle_dir: Path, path: Path) -> bool:
    """False when `path` is not under `bundle_dir`, or when any component of it
    below `bundle_dir` is a link. Each component is looked at with lstat, from
    the bundle folder down, so no link is followed to find out. A component
    that does not exist ends the walk: the caller then finds the path missing.
    """
    try:
        rel = path.relative_to(bundle_dir)
    except ValueError:
        return False
    cur = bundle_dir
    for part in rel.parts:
        cur = cur / part
        try:
            st = os.lstat(cur)
        except (FileNotFoundError, NotADirectoryError):
            return True
        if _is_link(st):
            return False
    return True


_DRIVE_RE = re.compile(r"[A-Za-z]:")


def _in_bundle(bundle_dir: Path, rel: str) -> Optional[Path]:
    """`rel` under `bundle_dir`, or None when it would leave it.

    Absolute, drive-letter, UNC and `..` paths are refused from the string
    alone, before any filesystem call, so none of them is ever opened or
    looked up. What passes is resolved and must stay inside the bundle.
    """
    if rel.startswith(("/", "\\")) or _DRIVE_RE.match(rel) or ".." in re.split(r"[\\/]", rel):
        return None
    target = bundle_dir / rel
    try:
        # Walked first, so resolve() below never follows a link.
        if not _link_free(bundle_dir, target):
            return None
        target.resolve().relative_to(bundle_dir.resolve())
    except (ValueError, OSError, RuntimeError):
        return None
    return target


def _file_mode(path: Path) -> int:
    """Distinguish an absent path from a path we could not inspect."""
    try:
        return path.stat().st_mode
    except (FileNotFoundError, NotADirectoryError):
        return 0


def _hash_file(path: Path, limit: Optional[int] = None) -> Tuple[str, int]:
    h = hashlib.sha256()
    n = 0
    with path.open("rb") as fh:
        while True:
            want = 65536 if limit is None else min(65536, limit - n)
            if want <= 0:
                break
            chunk = fh.read(want)
            if not chunk:
                break
            h.update(chunk)
            n += len(chunk)
    return h.hexdigest(), n


# ---------------------------------------------------------------------------
# v6: the source section (B2d-4)
# ---------------------------------------------------------------------------
# specs/077-personal-content-and-delivery/reexport-nested-source.md. A re-export
# carries its source's export as its first `lines` lines of events.jsonl, the
# source's manifest as source/manifest.json and the source's logged rows as the
# source wrote them. Same rules, in the same order, as src/core/bundle-verify.ts:
# every problem is a failure (exit 1) except the unsupported ones (exit 2).

def _read_source_section(bundle_dir: Path, manifest: Dict[str, Any]) -> Any:
    decl = manifest.get("source")
    tiers = manifest.get("tiers")
    chained = tiers.get("chained") if isinstance(tiers, dict) else None
    if (not isinstance(decl, dict) or sorted(decl.keys()) != ["lines", "manifest"]
            or decl.get("manifest") != SOURCE_MANIFEST_PATH or not _is_int(decl.get("lines")) or decl["lines"] < 1
            or not _is_int(chained) or decl["lines"] >= chained):
        return "the manifest's source section is not one this verifier understands"
    # The file is one the re-export lists: its digest is checked before it is read.
    path = bundle_dir / "source" / "manifest.json"
    files = manifest.get("files") if isinstance(manifest.get("files"), list) else []
    listed = next((f for f in files if isinstance(f, dict) and f.get("path") == SOURCE_MANIFEST_PATH), None)
    if listed is None:
        return {"failed": f"SOURCE MISMATCH: the manifest does not list {SOURCE_MANIFEST_PATH}"}
    if not _link_free(bundle_dir, path) or not path.is_file():
        return {"failed": f"SOURCE MISMATCH: {SOURCE_MANIFEST_PATH} is missing"}
    try:
        got_sha, got_bytes = _hash_file(path)
    except OSError:
        return {"failed": f"SOURCE MISMATCH: {SOURCE_MANIFEST_PATH} is missing"}
    if got_sha != listed.get("sha256") or got_bytes != listed.get("bytes") or isinstance(listed.get("bytes"), bool):
        return {"failed": f"SOURCE MISMATCH: {SOURCE_MANIFEST_PATH} differs from the digest the manifest lists"}
    try:
        text = path.read_bytes().decode("utf-8")
        m = _json_loads(text)
    except (OSError, ValueError, RecursionError):
        return {"failed": f"SOURCE MANIFEST MALFORMED: {SOURCE_MANIFEST_PATH} is not UTF-8 JSON"}
    if not isinstance(m, dict):
        return {"failed": f"SOURCE MANIFEST MALFORMED: {SOURCE_MANIFEST_PATH} is not an object"}
    twice = duplicate_json_keys(text)
    if twice:
        return {"failed": f"SOURCE MANIFEST MALFORMED: {SOURCE_MANIFEST_PATH} has a key written twice: {key_for_message(twice[0])}"}
    if m.get("bundleVersion") != 5 or isinstance(m.get("bundleVersion"), bool):
        return "the source manifest is not a version 5 bundle's"
    unknown = sorted((k for k in m if k not in V5_MANIFEST_KEYS), key=_utf16_order)
    if unknown:
        return f"the source manifest has field(s) this verifier does not understand: {', '.join(unknown)}"
    seal = m.get("seal")
    if not isinstance(seal, dict) or not isinstance(seal.get("exportId"), str) or not seal["exportId"]:
        return "the source manifest has no valid seal block"
    return {"lines": decl["lines"], "manifest": m, "exportId": seal["exportId"]}


def _locate_source_rows(source: Dict[str, Any], tail: List[Tuple[int, int, Optional[Dict[str, Any]]]]) -> Any:
    def at(n):
        return next((t for t in tail if t[0] == n), None)

    def found(line, subtype):
        if line is None or line[2] is None:
            return None
        d = _parsed_data(line[2])
        if (line[2].get("agent_type") == "system" and isinstance(d, dict) and d.get("subtype") == subtype
                and d.get("exportId") == source["exportId"]):
            return d
        return None

    seal_line = at(source["lines"])
    d = found(seal_line, SEAL_SUBTYPE)
    if seal_line is None or d is None:
        return f"SOURCE MISMATCH: line {source['lines']} of events.jsonl is not the source's seal"
    seal_row = seal_line[2]

    # The source's rows after its boundary are its seal's operator's, signed as
    # the seal is: another key's row there is not the source's.
    def own(line, subtype):
        data = found(line, subtype)
        if data is None:
            return None
        row = line[2]
        if row.get("operator_id") == seal_row.get("operator_id") and (not row.get("signature")) == (not seal_row.get("signature")):
            return data
        return "other"
    ev = d.get("events") if isinstance(d.get("events"), dict) else {}
    unknown = [k for k in d if k not in SEAL_DATA_KEYS]
    unknown_ev = [k for k in ev if k not in SEAL_EVENTS_KEYS]
    delivery = d.get("delivery")
    delivery_unsupported = "delivery" in d and (not isinstance(delivery, dict) or delivery.get("v") != 1
                                                or isinstance(delivery.get("v"), bool))
    if (d.get("sealVersion") != SEAL_VERSION or isinstance(d.get("sealVersion"), bool) or unknown or unknown_ev
            or delivery_unsupported):
        return (f"UNSUPPORTED: the source's seal version {d.get('sealVersion')} is not one this verifier "
                "understands; nothing was verified")
    offsets = [seal_line[1]]
    redaction = None
    red_line = at(source["lines"] - 1)
    red = own(red_line, REDACTION_SUBTYPE)
    if red == "other":
        return "SOURCE MISMATCH: the source's redaction row is not by the operator who sealed the source"
    if red is not None:
        read = read_redaction_record(red)
        if isinstance(read, str):
            if "does not understand" in read:
                return f"UNSUPPORTED: the source's {read}; nothing was verified"
            return f"SOURCE REDACTION MALFORMED: {read}"
        redaction = read
        offsets.append(red_line[1])
    approval_line = at(source["lines"] - 1 - (1 if redaction else 0))
    approval = own(approval_line, RAW_TRANSCRIPT_APPROVAL_SUBTYPE)
    if approval == "other":
        return "SOURCE MISMATCH: the source's approval row is not by the operator who sealed the source"
    # The source's manifest names its approval, when it has one.
    raw = source["manifest"].get("rawAgentTranscripts")
    approval_id = raw.get("approvalId") if isinstance(raw, dict) and isinstance(raw.get("approvalId"), str) else None
    approval_row_id = str(approval_line[2].get("id") or "") if approval is not None else None
    if approval_row_id != approval_id:
        return "SOURCE MISMATCH: the source's approval row differs from the one its manifest names"
    if approval is not None:
        offsets.append(approval_line[1])
    return {"offsets": offsets, "sealOffset": seal_line[1], "sealData": d, "redaction": redaction}


def _source_operators_problem(bundle_dir: Path, m: Dict[str, Any]) -> Optional[str]:
    """source/operators.json against the source manifest's operators.json entry,
    and each of its operators in this bundle's operators.json as it is there."""
    files = m.get("files") if isinstance(m.get("files"), list) else []
    listed = next((f for f in files if isinstance(f, dict) and f.get("path") == "operators.json"), None)
    path = bundle_dir / "source" / "operators.json"
    if listed is None or not _link_free(bundle_dir, path) or not path.is_file():
        return f"SOURCE MISMATCH: {SOURCE_OPERATORS_PATH} is missing, or the source manifest lists no operators.json"
    got_sha, got_bytes = _hash_file(path)
    if got_sha != listed.get("sha256") or got_bytes != listed.get("bytes") or isinstance(listed.get("bytes"), bool):
        return f"SOURCE MISMATCH: {SOURCE_OPERATORS_PATH} differs from the operators.json the source sealed"
    unreadable = "SOURCE MISMATCH: the operators the source section is checked with cannot be read"
    try:
        source_ops = _json_loads(path.read_bytes().decode("utf-8"))
        outer_ops = _json_loads((bundle_dir / "operators.json").read_bytes().decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        return unreadable
    if not isinstance(source_ops, list) or not isinstance(outer_ops, list):
        return unreadable
    for op in source_ops:
        here = (next((o for o in outer_ops if isinstance(o, dict) and o.get("id") == op.get("id")), None)
                if isinstance(op, dict) else None)
        if not isinstance(op, dict) or here is None or canonical_stringify(here) != canonical_stringify(op):
            name = str(op.get("id")) if isinstance(op, dict) else "?"
            return f"SOURCE MISMATCH: operators.json does not list the source's operator {name} as the source did"
    return None


def _source_section_problem(*, bundle_dir, source, rows, events_path, position_ids, head, stub_tally, stub_ids, redacted_ids,
                            redacted_data, outer_redacted, logged_rows, logged_path, outer_withheld, outer_tiers) -> Any:
    """Everything the source's seal vouches for, against what the bundle carries:
    the first problem, or what the verifiers print."""
    d = rows["sealData"]
    ev = d.get("events") if isinstance(d.get("events"), dict) else {}
    m = source["manifest"]
    n = source["lines"] - len(rows["offsets"])
    if d.get("bundleVersion") != 5 or isinstance(d.get("bundleVersion"), bool):
        return "SOURCE SEAL MISMATCH: the source's seal names another bundle version"
    if d.get("manifestSha256") != sealed_manifest_digest(m):
        return f"SOURCE SEAL MISMATCH: {SOURCE_MANIFEST_PATH} differs from the manifest the source sealed"
    if ev.get("count") != n or isinstance(ev.get("count"), bool) or ev.get("headHash") != head:
        return "SOURCE SEAL MISMATCH: the source's chain positions differ from the ones its seal names"
    # The re-export may change a source row (declared in its own redaction row)
    # only where every row has its own hash and signature: a source with no
    # redaction row. Otherwise the bytes are the ones the source sealed.
    remasked = 0
    for rid in sorted(outer_redacted):
        if rid not in position_ids:
            return (f"SOURCE MISMATCH: the re-export's redaction row names {rid}, which is not one of the "
                    "source's chain positions")
        remasked += 1
    if remasked and rows["redaction"]:
        return ("SOURCE MISMATCH: the re-export changed rows of a source that redacted rows, which only the "
                "source's seal vouches for")
    if not remasked:
        prefix_sha, _n = _hash_file(events_path, rows["sealOffset"])
        if ev.get("bytes") != rows["sealOffset"] or ev.get("sha256") != prefix_sha:
            return "SOURCE SEAL MISMATCH: events.jsonl lines before the source's seal differ from the ones it sealed"
    delivery = d.get("delivery") if isinstance(d.get("delivery"), dict) else None
    if delivery is None or delivery.get("exportId") != d.get("exportId") or delivery.get("format") != "bundle":
        return "SOURCE SEAL MISMATCH: the source's seal carries no delivery record of its own export"
    result = delivery.get("result") if isinstance(delivery.get("result"), dict) else None
    sealed_w = result.get("withheld") if result is not None and isinstance(result.get("withheld"), dict) else None
    mw = m.get("withheld") if isinstance(m.get("withheld"), dict) else None
    sc = _read_tally(sealed_w.get("chained")) if sealed_w else None
    sl = _read_tally(sealed_w.get("logged")) if sealed_w else None
    mc = _read_tally(mw.get("chained")) if mw else None
    ml = _read_tally(mw.get("logged")) if mw else None
    if (sc is None or sl is None or mc is None or ml is None or not _same_tally(sc, stub_tally)
            or not _same_tally(mc, stub_tally) or not _same_tally(sl, ml)):
        return "SOURCE SEAL MISMATCH: the withheld counts differ from the ones the source sealed"
    if result.get("stubIdsSha256") != id_list_digest(stub_ids):
        return "SOURCE SEAL MISMATCH: the stubs differ from the ones the source sealed"
    tiers = m.get("tiers") if isinstance(m.get("tiers"), dict) else {}
    if tiers.get("chained") != source["lines"] or isinstance(tiers.get("chained"), bool):
        return "SOURCE MISMATCH: the source manifest counts another number of chained rows"
    chain_head = m.get("chainHead") if isinstance(m.get("chainHead"), dict) else None
    if chain_head is not None and (
            (head is not None and chain_head.get("hash") != hashlib.sha256((head + str(n)).encode("utf-8")).hexdigest())
            or chain_head.get("eventCount") != n or isinstance(chain_head.get("eventCount"), bool)):
        return "SOURCE MISMATCH: the source manifest's chain head differs from the source's positions"
    red = m.get("redacted")
    if not isinstance(red, dict) or red.get("rows") != len(redacted_ids) or isinstance(red.get("rows"), bool):
        return "SOURCE MISMATCH: the source manifest's redacted count differs from the source's redaction row"
    for entry in (rows["redaction"]["replacements"] if rows["redaction"] else []):
        if entry["event"] not in redacted_data:
            return f"SOURCE REDACTION MISMATCH: {entry['event']} is declared redacted but is not a delivered row"
        problem = redaction_entry_problem(redacted_data[entry["event"]], entry)
        if problem:
            return f"SOURCE REDACTION MISMATCH: {problem}"
    # The keys: the source's operators.json, which its manifest lists, and every
    # operator of it unchanged in this bundle's operators.json, which the walk used.
    ops_problem = _source_operators_problem(bundle_dir, m)
    if ops_problem:
        return ops_problem
    # The logged rows: the source's file byte for byte, or none, withheld by the re-exporter.
    if "loggedDigest" in outer_tiers:
        return ("SOURCE MISMATCH: the re-export declares a logged digest of its own; only the source's manifest "
                "vouches for the logged rows")
    src_logged = tiers.get("logged")
    if not _is_int(src_logged) or src_logged < 0 or outer_withheld is None:
        return "SOURCE MISMATCH: the source manifest has no logged count"
    if logged_rows > 0:
        files = m.get("files") if isinstance(m.get("files"), list) else []
        entry = next((f for f in files if isinstance(f, dict) and f.get("path") == "events_logged.jsonl"), None)
        got_sha, got_bytes = _hash_file(logged_path)
        if (entry is None or entry.get("sha256") != got_sha or entry.get("bytes") != got_bytes
                or logged_rows != src_logged):
            return "SOURCE MISMATCH: events_logged.jsonl differs from the logged rows the source sealed"
        if not _same_tally(outer_withheld["logged"], ml):
            return "SOURCE MISMATCH: the re-export's withheld logged counts differ from the source's"
        carried = True
    else:
        want = dict(ml)
        want["operatorExcluded"] = ml["operatorExcluded"] + src_logged
        if not _same_tally(outer_withheld["logged"], want):
            return "SOURCE MISMATCH: the re-export's withheld logged counts differ from the source's"
        carried = src_logged == 0
    return {"logged": src_logged, "loggedCarried": carried, "remasked": remasked}


# What a bundle ships to check itself with.
SHIPPED_VERIFIER = frozenset(("redlog-verify.py", "verify.sh", "verify.cmd"))


def verify_bundle(bundle_dir: Path, verbose: bool = False, hash_only: bool = False,
                  require_seal: bool = False, unreadable_members=None, special_members=frozenset()) -> int:
    manifest_path = bundle_dir / "manifest.json"
    events_path = bundle_dir / "events.jsonl"

    failures: List[str] = []
    malformed: List[str] = []
    unavailable: List[str] = []
    seal_failures: List[str] = []
    attachment_failures: List[str] = []
    unreadable_members = unreadable_members or {}
    unavailable.extend(unreadable_members.values())

    def read_path(path, read, *args, missing=None, regular=True):
        if path in unreadable_members:
            return None
        try:
            # A path the bundle supplies is read only if no part of it is a
            # link: a refused one reads as missing, as an absent file does.
            if not _link_free(bundle_dir, path):
                return missing
            if regular and not stat.S_ISREG(_file_mode(path)):
                return missing
            return read(path, *args)
        except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
            return missing
        except OSError as exc:
            unavailable.append(f"{path.name}: {exc}")
        except (ValueError, RecursionError) as exc:
            failures.append(f"{path.name}: {exc}")
        return None

    def no_manifest_verdict(reason, prefix="CANNOT CHECK"):
        # A format we do not understand cannot define chain or seal rules.
        # Its manifest checksum and explicit file digests are independent.
        for rel in files_bad:
            failures.append(f"manifest file sha256 differs: {rel}")
        for rel in files_missing:
            failures.append(f"manifest file missing: {rel}")
        if failures:
            prefix = "VERIFICATION FAILED"
        print(f"{prefix}: {failures[0] if failures else reason}", file=sys.stderr)
        for line in failures[1:]:
            print(f"FAILED: {line}", file=sys.stderr)
        if failures:
            print(f"Bundle format unavailable: {reason}", file=sys.stderr)
        return 1 if failures else 2

    checksum_path = bundle_dir / "manifest.sha256"
    checksum = read_path(checksum_path, Path.read_bytes, missing=b"")
    declared = checksum.split(maxsplit=1) if checksum is not None else None
    checksum_state = "unavailable"
    if declared is not None and (not declared or not _hex64(declared[0].decode("ascii", "replace"))):
        failures.append("manifest checksum missing or malformed")
        checksum_state = "MISMATCH"

    manifest_bytes = read_path(manifest_path, Path.read_bytes, missing=())
    files_bad: List[str] = []
    files_missing: List[str] = []
    if manifest_bytes is None or manifest_bytes == ():
        # A directory with neither manifest nor checksum has no recognizable
        # bundle format. If only the manifest is unreadable, keep checksum failures.
        if manifest_bytes == () and checksum == b"":
            failures.clear()
        if manifest_bytes == ():
            return no_manifest_verdict("manifest.json missing", "MALFORMED BUNDLE")
        return no_manifest_verdict(unavailable[-1])
    if checksum_state != "MISMATCH" and declared:
        if declared[0] == hashlib.sha256(manifest_bytes).hexdigest().encode("ascii"):
            checksum_state = "matches (not an authenticated source identity)"
        else:
            print("VERIFICATION FAILED: manifest checksum mismatch", file=sys.stderr)
            return 1

    try:
        manifest = _json_loads(manifest_bytes.decode("utf-8"))
        if not isinstance(manifest, dict):
            raise ValueError("not an object")
    except (ValueError, RecursionError) as exc:
        return no_manifest_verdict(f"manifest.json malformed: {exc}", "MALFORMED BUNDLE")

    # File digests can be checked even if another input is unreadable.
    file_entries = manifest.get("files")
    if file_entries is None:
        file_entries = []
    if not isinstance(file_entries, list):
        malformed.append("manifest files must be a list")
        file_entries = []
    entries = []
    for entry in file_entries:
        if not isinstance(entry, dict) or any(entry.get(k) is not None and not isinstance(entry[k], str)
                                              for k in ("path", "sha256")):
            malformed.append("manifest file entries must have string paths and digests")
        else:
            entries.append(entry)
    file_entries = entries
    files_checked = 0
    files_unreadable = set()
    listed = set()
    actual: Dict[str, str] = {}
    SELF = {"manifest.json", "manifest.sha256", "manifest.hmac"}
    verifier_absent: List[str] = []
    for entry in file_entries:
        rel, want = entry.get("path"), entry.get("sha256")
        if isinstance(rel, str):
            listed.add(rel)
        if not rel or not want or rel in SELF:
            continue
        # The shipped verifier and its wrappers are not evidence, and mail filters
        # strip scripts: a copy without one verifies. A changed one fails (#370).
        if (rel in SHIPPED_VERIFIER and not os.path.lexists(bundle_dir / rel)
                and bundle_dir / rel not in unreadable_members and bundle_dir / rel not in special_members):
            verifier_absent.append(rel)
            continue
        target = _in_bundle(bundle_dir, rel)
        # A path outside the bundle is treated as missing, and never opened.
        result = read_path(target, _hash_file, missing=()) if target is not None else ()
        if result is None:
            files_unreadable.add(rel)
        elif not result:
            files_missing.append(rel)
        else:
            got, _n = result
            actual[rel] = got
            files_checked += 1
            if got != want:
                files_bad.append(rel)

    bundle_version = manifest.get("bundleVersion")
    if not _is_int(bundle_version):
        return no_manifest_verdict("bundleVersion missing or not an integer", "MALFORMED BUNDLE")
    if bundle_version > BUNDLE_VERSION:
        return no_manifest_verdict(f"unsupported bundle version {bundle_version} (supports up to {BUNDLE_VERSION})")
    # v4 and v5 are both sealed and declare their omissions; v5 adds stubs; v6
    # is v5 with a source section (a re-export, B2d-4).
    v4 = bundle_version >= 4
    v5 = bundle_version >= 5
    v6 = bundle_version >= SOURCE_SECTION_BUNDLE_VERSION
    if v4:
        paths = [e.get("path") for e in file_entries]
        if (any(not isinstance(e.get("path"), str) or not isinstance(e.get("sha256"), str)
                or not _is_int(e.get("bytes")) for e in file_entries)
                or len(set(paths)) != len(paths)):
            malformed.append("v4 manifest file list is malformed (each path once, with sha256 and bytes)")
    file_entries_valid = not malformed
    seal_id: Optional[str] = None
    seal_block_valid = True
    omissions_valid = True
    om = []
    unknown_manifest_keys = []
    if v4:
        known_keys = V6_MANIFEST_KEYS if v6 else V5_MANIFEST_KEYS if v5 else V4_MANIFEST_KEYS
        unknown_manifest_keys = sorted((k for k in manifest if k not in known_keys), key=_utf16_order)
        if unknown_manifest_keys:
            unavailable.append(f"unsupported manifest field(s): {', '.join(unknown_manifest_keys)}")
        seal_block = manifest.get("seal")
        if not isinstance(seal_block, dict) or not (isinstance(seal_block.get("exportId"), str) or seal_block.get("exportId", 0) is None):
            malformed.append("v4 manifest has no valid seal block")
            seal_block_valid = False
        else:
            seal_id = seal_block.get("exportId")
        om = manifest.get("omittedAttachments")
        if not isinstance(om, list) or any(not isinstance(o, dict) or not isinstance(o.get("path"), str)
                                           or not isinstance(o.get("reason"), str) for o in om):
            malformed.append("v4 manifest has no valid omittedAttachments list")
            omissions_valid = False
            om = []

    # -- v5: the withheld counts and the selection (FR-042 items 3 and 6) --
    declared_withheld: Optional[Dict[str, Dict[str, int]]] = None
    declared_redacted = 0
    selection = "all"
    if v5:
        ev5 = manifest.get("evidence")
        if not isinstance(ev5, dict):
            malformed.append("v5 manifest has no valid evidence declaration")
        else:
            ev_unknown = sorted((k for k in ev5 if k not in V5_EVIDENCE_KEYS), key=_utf16_order)
            if ev_unknown or ev5.get("kind") != "complete-chain":
                what = (f"field(s) {', '.join(ev_unknown)}" if ev5.get("kind") == "complete-chain"
                        else f"kind {json.dumps(ev5.get('kind'))}")
                return no_manifest_verdict(f"unsupported v5 evidence {what}")
            if ev5.get("selection") not in ("all", "filtered"):
                malformed.append("v5 manifest evidence.selection is neither all nor filtered")
            else:
                selection = ev5["selection"]
        w = manifest.get("withheld")
        wc = _read_tally(w.get("chained")) if isinstance(w, dict) else None
        wl = _read_tally(w.get("logged")) if isinstance(w, dict) else None
        if not isinstance(w, dict) or sorted(w.keys()) != ["chained", "logged"] or wc is None or wl is None:
            malformed.append("v5 manifest has no valid withheld counts")
        else:
            declared_withheld = {"chained": wc, "logged": wl}
        red = manifest.get("redacted")
        if (not isinstance(red, dict) or list(red.keys()) != ["rows"] or not _is_int(red.get("rows"))
                or red["rows"] < 0):
            malformed.append("v5 manifest has no valid redacted count")
        else:
            declared_redacted = red["rows"]
        t5 = manifest.get("tiers")
        if not isinstance(t5, dict) or not _is_int(t5.get("chained")) or not _is_int(t5.get("logged")):
            malformed.append("v5 manifest has no valid per-tier counts")
        listed_files = {e.get("path") for e in file_entries}
        unlisted_required = [f for f in V5_REQUIRED_FILES if f not in listed_files]
        if unlisted_required:
            malformed.append(f"v5 bundle does not list {', '.join(unlisted_required)} in its manifest files")

    for field in ("evidence", "tiers", "chainHead"):
        # HEAD treated an empty evidence list as empty metadata. The seal
        # still checks the original manifest, including that declaration.
        if field == "evidence" and manifest.get(field) == []:
            continue
        if manifest.get(field) is not None and not isinstance(manifest[field], dict):
            failures.append(f"manifest field {field} must be an object")
            return no_manifest_verdict("invalid manifest shape")
    # -- v6: the source section's declaration and the source's manifest --
    source: Optional[Dict[str, Any]] = None
    if v6:
        read = _read_source_section(bundle_dir, manifest)
        if isinstance(read, str):
            return no_manifest_verdict(read)
        if "failed" in read:
            print(f"VERIFICATION FAILED: {read['failed']}", file=sys.stderr)
            return 1
        source = read
    evidence = manifest.get("evidence") or {}
    kind = evidence.get("kind", "complete-chain")
    if kind not in ("complete-chain", "projection"):
        failures.append("unknown evidence kind")
        return no_manifest_verdict("unsupported evidence kind")
    projection = kind == "projection"
    transformed_list = evidence.get("transformedEventIds", [])
    if (not isinstance(transformed_list, list)
            or any(not isinstance(v, str) for v in transformed_list)
            or len(set(transformed_list)) != len(transformed_list)
            or (not projection and transformed_list)):
        print("ERROR: invalid transformed event identities", file=sys.stderr)
        return 1
    transformed = set(transformed_list)
    tiers = manifest.get("tiers") or {}
    if projection and any(type(tiers.get(t)) is not int or tiers[t] < 0
                          for t in ("chained", "logged")):
        print("ERROR: projection requires declared per-tier counts", file=sys.stderr)
        return 1
    seal_count = 1 if v4 and seal_id else 0
    source_chain = evidence.get("sourceChain") or {"eventCount": 0}
    if not isinstance(source_chain, dict):
        print("VERIFICATION FAILED: manifest evidence.sourceChain must be an object", file=sys.stderr)
        return 1
    if projection and (type(source_chain.get("eventCount")) is not int
                       or source_chain["eventCount"] < tiers["chained"] - seal_count):
        print("ERROR: invalid projection source boundary", file=sys.stderr)
        return 1
    seen_ids = set()

    # -- Locate this export's seal: the last row, naming the manifest's id --
    seal_offset: Optional[int] = None
    seal_row: Optional[Dict[str, Any]] = None
    last: Optional[Tuple[int, Optional[Dict[str, Any]]]] = None
    line_before: Optional[Tuple[int, Optional[Dict[str, Any]]]] = None
    line_before2: Optional[Tuple[int, Optional[Dict[str, Any]]]] = None
    total = 0
    operators = read_path(bundle_dir / "operators.json", _load_operators)
    # Spec 073 FR-039: each operator starts at its first key and follows the
    # chain's key-change rows; operators.json's periods must equal them.
    ledger = KeyLedger(operators or {})
    unendorsed_now: set = set()
    unendorsed_signed = 0
    signed_no_operators = 0
    events_mode = read_path(events_path, _file_mode, regular=False, missing=0)
    unavailable_before = len(unavailable)
    malformed_events = []
    # v6: the source's last three lines (its seal last), as the walk counts them.
    source_tail: List[Tuple[int, int, Optional[Dict[str, Any]]]] = []
    if not stat.S_ISREG(events_mode or 0):
        events_readable = False
        if events_mode is not None and "events.jsonl" not in files_missing:
            malformed.append("events.jsonl missing")
    else:
        for _lineno, offset, row in _iter_lines(events_path, malformed_events.append, unavailable.append):
            line_before2 = line_before
            line_before = last
            last = (offset, row)
            total += 1
            if source is not None and source["lines"] - 3 < total <= source["lines"]:
                source_tail.append((total, offset, row))
            if operators is None and row is not None and row.get("signature"):
                signed_no_operators += 1
        events_readable = len(unavailable) == unavailable_before
    if v4 and (seal_id or not seal_block_valid) and last is not None and last[1] is not None:
        d = _parsed_data(last[1])
        if (last[1].get("agent_type") == "system" and isinstance(d, dict)
                and d.get("subtype") == SEAL_SUBTYPE
                and (not seal_block_valid or d.get("exportId") == seal_id)):
            # With a malformed seal declaration we can still check the final
            # row's hash and signature without assuming that it links directly.
            seal_offset, seal_row = last
    # v5 (FR-053): the line just before the seal, when it is this export's
    # redaction row. Like the seal it follows the boundary, so it is exempt
    # from linking to the row before it; the seal's `events` commitment covers it.
    redaction_offset: Optional[int] = None
    redaction: Optional[Dict[str, Any]] = None
    if v5 and seal_row is not None and seal_block_valid and line_before is not None and line_before[1] is not None:
        d = _parsed_data(line_before[1])
        if (line_before[1].get("agent_type") == "system" and isinstance(d, dict)
                and d.get("subtype") == REDACTION_SUBTYPE and d.get("exportId") == seal_id):
            read = read_redaction_record(d)
            if isinstance(read, str):
                if "does not understand" in read:
                    return no_manifest_verdict(f"unsupported redaction row: {read}")
                print(f"VERIFICATION FAILED: REDACTION MALFORMED: {read}", file=sys.stderr)
                return 1
            redaction_offset = line_before[0]
            redaction = read
    # Spec 080: the operator's approval of the AI transcripts this export
    # carries, the line before the redaction row (or before the seal when there
    # is none). Exempt from linking like them; its hash and signature are checked.
    approval_offset: Optional[int] = None
    approval: Optional[Dict[str, Any]] = None
    approval_row: Optional[Dict[str, Any]] = None
    approval_line = line_before2 if redaction_offset is not None else line_before
    if v5 and seal_row is not None and seal_block_valid and approval_line is not None and approval_line[1] is not None:
        d = _parsed_data(approval_line[1])
        if (approval_line[1].get("agent_type") == "system" and isinstance(d, dict)
                and d.get("subtype") == RAW_TRANSCRIPT_APPROVAL_SUBTYPE and d.get("exportId") == seal_id):
            # The writer writes integers only (Spec 080); json reads `1.0` as a
            # float where JavaScript reads 1. Same rule as bundle-verify.ts.
            fractional = fractional_number_paths(d)
            if fractional:
                print(f"VERIFICATION FAILED: RAW TRANSCRIPT APPROVAL MALFORMED: the approval row has a number that is not an integer at {fractional[0]}", file=sys.stderr)
                return 1
            # json keeps the last of two equal keys; the writer never writes one.
            twice = duplicate_json_keys(approval_line[1].get("data"))
            if twice:
                print(f"VERIFICATION FAILED: RAW TRANSCRIPT APPROVAL MALFORMED: the approval row has a key written twice: {key_for_message(twice[0])}", file=sys.stderr)
                return 1
            read = read_raw_transcript_approval(d)
            if isinstance(read, str):
                if "does not understand" in read:
                    return no_manifest_verdict(f"unsupported approval row: {read}")
                print(f"VERIFICATION FAILED: RAW TRANSCRIPT APPROVAL MALFORMED: {read}", file=sys.stderr)
                return 1
            approval_offset = approval_line[0]
            approval = read
            approval_row = approval_line[1]
    # v6: the source's rows after its boundary, the last lines of the source section.
    source_rows: Optional[Dict[str, Any]] = None
    if source is not None:
        located = _locate_source_rows(source, source_tail)
        if isinstance(located, str):
            if located.startswith("UNSUPPORTED: "):
                return no_manifest_verdict(located[len("UNSUPPORTED: "):])
            print(f"VERIFICATION FAILED: {located}", file=sys.stderr)
            return 1
        source_rows = located
    source_offsets = set(source_rows["offsets"]) if source_rows else set()
    source_redacted_ids = ({e["event"] for e in source_rows["redaction"]["replacements"]}
                           if source_rows and source_rows["redaction"] else set())
    source_redacted_data: Dict[str, Any] = {}
    source_position_ids: set = set()
    source_stub_tally = _empty_tally()
    source_stub_ids: List[str] = []
    source_head: Optional[str] = None
    source_signer: Optional[Dict[str, Any]] = None
    # Rows only the source's seal vouches for (its redacted rows), for the attachment check.
    source_vouched: List[Tuple[Dict[str, Any], Any]] = []
    redacted_ids = {e["event"] for e in redaction["replacements"]} if redaction else set()
    redacted_data: Dict[str, Any] = {}

    def print_unchecked_signatures(stream):
        if signed_no_operators:
            print(f"Signatures unchecked: {signed_no_operators} (operators.json missing, unreadable or malformed)",
                  file=stream)

    def report_failure(message):
        print(message, file=sys.stderr)
        print_unchecked_signatures(sys.stderr)
        return 1

    ed_verify, signature_backend = _load_ed25519_verifier()
    next_progress = time.monotonic() + 1
    seal_signature_ok = False

    walked = 0
    expected_prev: Optional[str] = None
    signed_ok = 0
    signed_no_pubkey = 0
    unsigned = 0
    any_signature = False
    first_unsigned: Optional[str] = None
    signers: Dict[str, List[str]] = {}
    last_hash: Optional[str] = None
    hash_before_seal: Optional[str] = None
    verified_rows: List[Tuple[Dict[str, Any], Any]] = []
    unverified_rows: List[Tuple[Dict[str, Any], Any]] = []
    bundle_engagement = manifest.get("engagementId")

    def ignore_line_problem(_message):
        # Already collected by the scan for the seal.
        pass

    stub_tally = _empty_tally()
    stub_ids: List[str] = []
    previous_row_readable = True
    chain_lines = _iter_lines(events_path, ignore_line_problem, unavailable.append) if total else ()
    unavailable_before = len(unavailable)
    for lineno, offset, row in chain_lines:
        walked += 1
        if row is None:
            previous_row_readable = False
            continue
        rid = row.get("id")

        if not isinstance(rid, str) or rid in seen_ids:
            return report_failure(f"ERROR: missing or duplicate event identity: {rid}")
        seen_ids.add(rid)
        is_seal = seal_offset is not None and offset == seal_offset
        is_redaction = redaction_offset is not None and offset == redaction_offset
        is_approval = approval_offset is not None and offset == approval_offset
        if (is_approval or (is_redaction and approval_offset is None)
                or (is_seal and redaction_offset is None and approval_offset is None)):
            hash_before_seal = last_hash
        # v6: one of the source's own rows after its boundary.
        is_source_row = offset in source_offsets
        # One of this export's own rows after its boundary, or the source's.
        is_export_row = is_seal or is_redaction or is_approval or is_source_row
        in_source = source is not None and walked <= source["lines"]
        # The seal is exempt from linking to the row before it: rows recorded
        # between the export boundary and the seal are not in the bundle. What
        # it follows is checked against its own `events` commitment instead.
        row_prev = row.get("prev_hash")
        # FR-043: a stub's link is checked; its hash is not recomputed and it
        # has no signature. The next row's prev_hash (or the chain head and the
        # seal's headHash, for the last position) is what proves it.
        if v5 and not is_export_row and "withheld" in row:
            problem = _stub_problem(row)
            if problem:
                return report_failure(f"STUB MALFORMED at line {lineno}: {problem}")
            if previous_row_readable and row_prev != expected_prev:
                return report_failure(
                    f"CHAIN BROKEN at event {rid}: prev_hash mismatch "
                    f"(expected {expected_prev!r}, got {row_prev!r})")
            previous_row_readable = True
            stub_tally[WITHHELD_COUNT_KEYS[WITHHELD_REASONS.index(row["withheld"])]] += 1
            stub_ids.append(rid)
            if in_source:
                source_stub_tally[WITHHELD_COUNT_KEYS[WITHHELD_REASONS.index(row["withheld"])]] += 1
                source_stub_ids.append(rid)
                source_head = row["hash"]
            expected_prev = row["hash"]
            last_hash = row["hash"]
            continue
        if not projection and not is_export_row and previous_row_readable and row_prev != expected_prev:
            return report_failure(
                f"CHAIN BROKEN at event {rid}: prev_hash mismatch "
                f"(expected {expected_prev!r}, got {row_prev!r})")

        previous_row_readable = True
        stored_hash = row.get("hash")
        if not isinstance(stored_hash, str) or not stored_hash:
            return report_failure(f"CHAIN BROKEN at event {rid}: row has no stored hash")

        if row.get("signature"):
            any_signature = True
        # #4: a row that claims the gap contract is exported whatever the
        # scope or a mark says, so it must be exactly the content-free shape.
        if not is_export_row and _claims_gap_contract(row, _parsed_data(row)):
            gap_problem = _gap_shape_problem(_parsed_data(row))
            if gap_problem:
                return report_failure(f"CAPTURE GAP INVALID at event {rid}: {gap_problem}")
        # Without operators.json there is no first key to follow, so a key
        # change is a signed row that cannot be checked, as every other one.
        key_change = operators is not None and not is_export_row and _is_key_change(row, _parsed_data(row))
        # A key change is read for what it says, so it must arrive as written.
        if key_change and (rid in redacted_ids or rid in source_redacted_ids or rid in transformed):
            return report_failure(f"KEY CHANGE INVALID at event {rid}: the row was not delivered as written")
        if in_source and not is_source_row:
            source_position_ids.add(rid)
            source_head = stored_hash
        # v6: a row the source redacted is checked as one the export redacted,
        # against the source's redaction row (after the walk).
        if not is_export_row and rid in source_redacted_ids and rid not in redacted_ids:
            data = _parsed_data(row)
            source_redacted_data[rid] = data
            source_vouched.append((row, data))
            expected_prev = stored_hash
            last_hash = stored_hash
            continue

        # FR-053: a redacted row's link is checked; its hash and signature
        # cover bytes that were not delivered, so neither is checked. What was
        # delivered in their place is checked against the redaction row below.
        if not is_export_row and rid in redacted_ids:
            data = _parsed_data(row)
            redacted_data[rid] = data
            unverified_rows.append((row, data))
            expected_prev = stored_hash
            last_hash = stored_hash
            continue

        # Transformed projections prove the delivered bytes via file digests,
        # not their original payload hash/signature. Never call that a chain.
        if rid in transformed:
            unverified_rows.append((row, _parsed_data(row)))
            expected_prev = stored_hash
            last_hash = stored_hash
            continue

        attempts, canonical_strings = _rebuild_shapes(row)
        matched_label: Optional[str] = None
        for label, h in attempts:
            if h == stored_hash:
                matched_label = label
                break

        if matched_label is None:
            tried = ", ".join(f"{a[0]}={a[1][:8]}" for a in attempts)
            return report_failure(
                f"CHAIN BROKEN at event {rid}: hash mismatch "
                f"(tried {tried}; stored {stored_hash[:16]}...)")

        # Signature verification uses the same canonical payload.
        sig_b64 = row.get("signature")
        if key_change:
            change = _parsed_data(row)
            problem = ledger.check(row, change)
            if problem:
                return report_failure(f"KEY CHANGE INVALID at event {rid}: {problem}")
            op_id = row["operator_id"]
            try:
                sig_bytes = base64.b64decode(sig_b64, validate=True)
            except (ValueError, TypeError):
                sig_bytes = b""
            if not ed_verify(change["publicKey"], canonical_strings[matched_label].encode("utf-8"), sig_bytes):
                return report_failure(f"SIGNATURE INVALID at event {rid} (operator={op_id})")
            endorsement = change.get("endorsement")
            if endorsement is not None:
                try:
                    end_bytes = base64.b64decode(endorsement, validate=True)
                except (ValueError, TypeError):
                    end_bytes = b""
                message = _handoff_message(op_id, change["previousPublicKey"], change["publicKey"], row.get("prev_hash"))
                if not ed_verify(change["previousPublicKey"], message, end_bytes):
                    return report_failure(f"KEY CHANGE INVALID at event {rid}: the endorsement does not verify with the previous key")
            committed = ledger.commit(row, change, endorsement is not None)
            if committed:
                return report_failure(f"KEY CHANGE INVALID at event {rid}: {committed}")
            if endorsement is None and change.get("previousPublicKey") is not None:
                unendorsed_now.add(op_id)
            else:
                unendorsed_now.discard(op_id)
            signed_ok += 1
            fingerprint = _pubkey_fingerprint(change["publicKey"])
            if fingerprint not in signers.setdefault(op_id, []):
                signers[op_id].append(fingerprint)
        elif sig_b64:
            op_id = row.get("operator_id", "")
            pub_b64 = ledger.key_for(op_id) if operators is not None else None
            if not pub_b64:
                if operators is not None:
                    signed_no_pubkey += 1
                if is_source_row and offset == source_rows["sealOffset"]:
                    source_signer = {"operatorId": str(op_id or ""), "fingerprint": None, "signed": True}
            else:
                try:
                    sig_bytes = base64.b64decode(sig_b64, validate=True)
                except (ValueError, TypeError):
                    sig_bytes = b""
                msg = canonical_strings[matched_label].encode("utf-8")
                if not ed_verify(pub_b64, msg, sig_bytes):
                    return report_failure(f"SIGNATURE INVALID at event {rid} (operator={op_id})")
                signed_ok += 1
                if op_id in unendorsed_now:
                    unendorsed_signed += 1
                if is_seal:
                    seal_signature_ok = True
                fingerprint = _pubkey_fingerprint(pub_b64)
                if is_source_row and offset == source_rows["sealOffset"]:
                    source_signer = {"operatorId": str(op_id or ""), "fingerprint": fingerprint, "signed": True}
                if fingerprint not in signers.setdefault(op_id, []):
                    signers[op_id].append(fingerprint)
                now = time.monotonic()
                if now >= next_progress and "built-in verifier" in signature_backend():
                    print(f"Checking signatures: {walked} / {total} rows", file=sys.stderr, flush=True)
                    next_progress = now + 1
        else:
            unsigned += 1
            if first_unsigned is None:
                first_unsigned = rid
            if is_source_row and offset == source_rows["sealOffset"]:
                source_signer = {"operatorId": str(row.get("operator_id") or ""), "fingerprint": None, "signed": False}

        verified_rows.append((row, _parsed_data(row)))
        # The source's rows after its boundary do not move the chain: the next
        # row links to the source's last position, as the source's seal says.
        if is_source_row:
            continue
        expected_prev = stored_hash
        last_hash = stored_hash

        if verbose and walked % 500 == 0:
            print(f"... walked {walked} events", file=sys.stderr)

    if operators is not None:
        cache_mismatch = ledger.mismatch(operators)
        if cache_mismatch:
            return report_failure(f"KEY CHANGE INVALID: {cache_mismatch}")
    unendorsed_changes = [c for c in ledger.changes if not c["endorsed"] and c["previousFingerprint"] is not None]

    # The delivered chain the manifest's chainHead describes: everything
    # before this export's seal. chainHead is `sha256(lastHash || count)`
    # (see chainHeadHash in src/core/chain-anchor.ts).
    events_readable = events_readable and walked == total and len(unavailable) == unavailable_before
    if malformed_events:
        return report_failure(f"VERIFICATION FAILED: {malformed_events[0]}")
    before_seal = (walked - (1 if seal_row is not None else 0) - (1 if redaction_offset is not None else 0)
                   - (1 if approval_offset is not None else 0))
    # The chain positions, without the source's rows after its boundary.
    positions = before_seal - len(source_offsets)
    head_last = hash_before_seal if seal_row is not None else last_hash
    head_ok: Optional[bool] = None
    manifest_head = manifest.get("chainHead") or {}
    manifest_head_hash = manifest_head.get("hash")
    head_checkable = events_readable and not projection and (seal_block_valid or seal_row is not None)
    if head_checkable and head_last and manifest_head_hash:
        recomputed = hashlib.sha256(
            head_last.encode("utf-8") + str(before_seal).encode("utf-8")
        ).hexdigest()
        head_ok = recomputed == manifest_head_hash

    if events_readable and tiers.get("chained") is not None and tiers["chained"] != walked:
        return report_failure("ERROR: chained row count differs from manifest")
    if head_checkable and manifest_head.get("eventCount") is not None and manifest_head["eventCount"] != before_seal:
        return report_failure("CHAIN BROKEN: chain-head event count differs from delivered chain")

    # `events_logged.jsonl` is supporting evidence: it is not hash-chained,
    # signed, or anchored. Its rows are counted, compared with the digest the
    # export recorded, and read for attachment references.
    logged_path = bundle_dir / "events_logged.jsonl"
    logged_rows: Optional[int] = None
    logged_list: List[Tuple[Dict[str, Any], Any]] = []
    logged_mode = read_path(logged_path, _file_mode, regular=False, missing=0)
    unavailable_before = len(unavailable)
    malformed_logged = []
    logged_present = stat.S_ISREG(logged_mode or 0)
    if logged_present:
        logged_rows = 0
        for _lineno, _offset, row in _iter_lines(logged_path, malformed_logged.append, unavailable.append):
            if row is None:
                continue
            rid = row.get("id")
            if not isinstance(rid, str) or rid in seen_ids:
                return report_failure(f"ERROR: missing or duplicate event identity: {rid}")
            seen_ids.add(rid)
            data = _parsed_data(row)
            if rid in redacted_ids:
                redacted_data[rid] = data
            if rid in source_redacted_ids:
                source_redacted_data[rid] = data
            logged_list.append((row, data))
            logged_rows += 1
    if malformed_logged:
        return report_failure(f"VERIFICATION FAILED: {malformed_logged[0]}")
    logged_readable = logged_mode is not None and len(unavailable) == unavailable_before
    if (projection or v5) and logged_readable and (logged_rows or 0) != tiers.get("logged"):
        return report_failure("ERROR: logged row count differs from manifest")

    # -- v5: the stubs against the manifest's counts and its selection --
    withheld_lines: List[str] = []
    if v5 and declared_withheld is not None and events_readable:
        if not _same_tally(stub_tally, declared_withheld["chained"]):
            return report_failure("VERIFICATION FAILED: withheld counts in the manifest differ from the stubs in events.jsonl")
        any_withheld = bool(stub_ids) or any(v > 0 for v in declared_withheld["logged"].values())
        if (selection == "filtered") != any_withheld:
            return report_failure(f"VERIFICATION FAILED: evidence.selection is {selection}, but "
                                  + ("rows were" if any_withheld else "no row was") + " withheld")
        withheld_lines.append(withheld_line(stub_tally, declared_withheld["logged"]))
    if events_readable and logged_readable and not transformed.issubset(seen_ids):
        return report_failure("ERROR: transformed event identity is not delivered")

    # -- v5: what the redaction row declares against what was delivered --
    redacted_lines: List[str] = []
    if v5 and events_readable and logged_readable:
        if len(redacted_ids) != declared_redacted:
            return report_failure("VERIFICATION FAILED: redacted count in the manifest differs from the redaction row")
        if redaction is not None:
            for entry in redaction["replacements"]:
                if entry["event"] not in redacted_data:
                    return report_failure(f"VERIFICATION FAILED: REDACTION MISMATCH: {entry['event']} is declared "
                                          "redacted but is not a delivered row")
                problem = redaction_entry_problem(redacted_data[entry["event"]], entry)
                if problem:
                    return report_failure(f"VERIFICATION FAILED: REDACTION MISMATCH: {problem}")
            redacted_lines.append(redacted_line(len(redacted_ids), redaction["policyVersion"]))

    # -- v5: AI transcripts only by the operator's approval (Spec 080) --
    approved: Dict[str, Dict[str, Any]] = {f["path"]: f for f in (approval["files"] if approval else [])}
    raw_transcript_lines: List[str] = []
    if v5:
        raw_ok = True

        def raw_fail(message: str) -> None:
            nonlocal raw_ok
            raw_ok = False
            failures.append(message)

        twice = duplicate_json_keys(manifest_bytes)
        if twice:
            raw_fail(f"MANIFEST MALFORMED: the manifest has a key written twice: {key_for_message(twice[0])}")
        if "rawAgentTranscripts" in manifest:
            fractional = fractional_number_paths(manifest["rawAgentTranscripts"], "/rawAgentTranscripts")
            if fractional:
                raw_fail(f"RAW TRANSCRIPT APPROVAL MISMATCH: manifest.rawAgentTranscripts has a number that is not an integer at {fractional[0]}")

        if approval is not None and approval_row is not None:
            problem = raw_transcript_manifest_problem(manifest.get("rawAgentTranscripts"), approval_row.get("id"), approval)
            if problem:
                raw_fail(f"RAW TRANSCRIPT APPROVAL MISMATCH: {problem}")
            plan = manifest.get("exportPlan")
            if (not isinstance(plan, dict) or plan.get("id") != approval["planId"]
                    or plan.get("fingerprint") != approval["planFingerprint"]):
                raw_fail("RAW TRANSCRIPT APPROVAL MISMATCH: the approval names another export plan")
            for f in approval["files"]:
                target = bundle_dir / f["path"]
                mode = read_path(target, _file_mode, regular=False, missing=0)
                if mode is None:
                    continue
                if not stat.S_ISREG(mode):
                    raw_fail(f"RAW TRANSCRIPT MISSING: {f['path']} is approved and absent")
                    continue
                result = read_path(target, _hash_file)
                if result is None:
                    continue
                if result[0] != f["sha256"] or result[1] != f["bytes"]:
                    raw_fail(f"RAW TRANSCRIPT MISMATCH: {f['path']} differs from the digest the approval recorded")
        elif "rawAgentTranscripts" in manifest:
            raw_fail("RAW TRANSCRIPT APPROVAL MISSING: the manifest lists AI transcripts and the bundle carries "
                     "no approval row for this export")
        carried = {rel for rel in listed if rel.startswith("agent-transcripts/")}
        tdir = bundle_dir / "agent-transcripts"
        if stat.S_ISDIR(read_path(tdir, _file_mode, regular=False) or 0):
            for name in read_path(tdir, os.listdir, regular=False) or ():
                carried.add("agent-transcripts/" + name)
        for rel in sorted(carried, key=_utf16_order):
            if rel not in approved:
                raw_fail(f"RAW TRANSCRIPT NOT APPROVED: {rel} is in the bundle and no approval of this export names it")
        if approval is not None and approval_row is not None and raw_ok:
            raw_transcript_lines.append(raw_transcript_line(len(approval["files"]), approval_row.get("id"),
                                                            approval_row.get("operator_id"), approval["policyVersion"]))

    if projection and file_entries_valid:
        covered = {entry.get("path") for entry in file_entries if entry.get("sha256")}
        required = {"events.jsonl"} | ({"events_logged.jsonl"} if logged_present else set())
        if not required.issubset(covered):
            return report_failure("ERROR: projection event files are not covered by manifest digests")

    # ---------------------------------------------------------------------
    # Seal (bundle version 4)
    # ---------------------------------------------------------------------
    seal_state = "not-sealed" if seal_block_valid else "unchecked"
    if v4 and (seal_id or seal_row is not None):
        seal_state = "unchecked"
        if seal_row is None:
            if events_readable:
                seal_failures.append(f"the manifest names seal {seal_id}, but the last row of events.jsonl is not it")
        else:
            d = _parsed_data(seal_row)
            ev = d.get("events") if isinstance(d.get("events"), dict) else {}
            unknown = [k for k in d if k not in SEAL_DATA_KEYS]
            unknown_ev = [k for k in ev if k not in SEAL_EVENTS_KEYS]
            # `delivery` (Spec 077 FR-113) is the optional record of what the
            # export delivered. This verifier reads version 1 of it and no other.
            delivery = d.get("delivery")
            delivery_object = delivery if isinstance(delivery, dict) else None
            delivery_unsupported = "delivery" in d and (delivery_object is None or delivery_object.get("v") != 1
                                                        or isinstance(delivery_object.get("v"), bool))
            if d.get("sealVersion") != SEAL_VERSION or unknown or unknown_ev or delivery_unsupported:
                extra_fields = unknown + unknown_ev + (["delivery.v"] if delivery_unsupported else [])
                extra = f" with field(s) {', '.join(extra_fields)}" if extra_fields else ""
                unavailable.append(f"unsupported seal version {d.get('sealVersion')}{extra}")
            else:
                if seal_row.get("id") in transformed:
                    seal_failures.append("the seal row is declared transformed")
                if d.get("bundleVersion") != bundle_version:
                    seal_failures.append("bundle version differs from the sealed one")
                if delivery_object is not None and (delivery_object.get("exportId") != d.get("exportId")
                                                    or delivery_object.get("format") != "bundle"):
                    seal_failures.append("the delivery record names another export")
                # FR-042 item 4: a v5 seal commits to what was withheld through
                # its delivery record: both tiers' counts and the stub ids' digest.
                if v5 and declared_withheld is not None and events_readable:
                    result = delivery_object.get("result") if delivery_object is not None else None
                    sealed_w = result.get("withheld") if isinstance(result, dict) else None
                    sc = _read_tally(sealed_w.get("chained")) if isinstance(sealed_w, dict) else None
                    sl = _read_tally(sealed_w.get("logged")) if isinstance(sealed_w, dict) else None
                    if delivery_object is None:
                        seal_failures.append("a v5 seal carries no delivery record, so it does not commit to what was withheld")
                    elif sc is None or sl is None or not _same_tally(sc, stub_tally) or not _same_tally(sl, declared_withheld["logged"]):
                        seal_failures.append("the withheld counts differ from the ones the export sealed")
                    elif result.get("stubIdsSha256") != id_list_digest(stub_ids):
                        seal_failures.append("the stubs differ from the ones the export sealed")
                    if withheld_lines and selection == "filtered":
                        basis = delivery_object.get("basis") if delivery_object is not None else None
                        basis = basis if isinstance(basis, dict) else {}
                        withheld_lines.append(filtered_line(len(stub_ids), positions,
                                                            basis.get("policyVersion"), basis.get("scopeVersion")))
                manifest_checkable = not (unknown_manifest_keys or malformed)
                if manifest_checkable and d.get("manifestSha256") != sealed_manifest_digest(manifest):
                    seal_failures.append("manifest differs from the one the export sealed")
                prefix = read_path(events_path, _hash_file, seal_offset)
                if prefix is not None:
                    prefix_sha, _n = prefix
                    if (ev.get("bytes") != seal_offset or ev.get("sha256") != prefix_sha
                            or (events_readable and (ev.get("count") != before_seal or ev.get("headHash") != head_last))):
                        seal_failures.append("events.jsonl rows before the seal differ from the ones it sealed")
                    elif events_readable and manifest_checkable:
                        seal_state = "sealed" if seal_signature_ok else "consistent"
        if seal_failures:
            seal_state = "mismatch"
    seal_ok = seal_state == "sealed"

    # ---------------------------------------------------------------------
    # Authentication. The chain is made of hashes anyone can recompute, so on
    # its own it cannot tell an untouched bundle from a rewritten one. If the
    # bundle shows signing was in use, a missing or uncheckable signature is
    # therefore a failure, not a counter.
    # ---------------------------------------------------------------------
    signing_declared = any(bool(keys) for keys in (operators or {}).values())
    signing_in_use = any_signature or signing_declared
    auth_failures: List[str] = []
    if signing_in_use:
        why = "an event carries a signature" if any_signature else "operators.json lists a signer public key"
        if unsigned:
            auth_failures.append(
                f"{unsigned} event(s) carry no signature although signing was in use "
                f"({why}); first: {first_unsigned}. This is not a bad signature: "
                f"--hash-only reports the chain without authentication")
    unchecked = []
    if signed_no_operators:
        unchecked.append(f"{signed_no_operators} signed event(s) cannot be checked without operators.json")
    if signed_no_pubkey:
        unchecked.append(f"{signed_no_pubkey} signed event(s) cannot be checked: their operator has "
                         f"no signerPubKey in operators.json")
    unauthenticated = not signing_in_use
    if hash_only and (auth_failures or unchecked):
        # A signature that failed still exits 1 at the row.
        unauthenticated = True
        auth_failures_shown = [f"NOT AUTHENTICATED (--hash-only): {m}" for m in auth_failures + unchecked]
        auth_failures.clear()
        unchecked.clear()
    else:
        auth_failures_shown = [f"AUTHENTICATION FAILED: {m}" for m in auth_failures]
        auth_failures_shown += [f"AUTHENTICATION FAILED: {m}" for m in unchecked]

    if seal_state == "not-sealed":
        # Every bundle of version 4 or later is written with a seal, so one
        # without it has lost it. Earlier versions could not have one.
        if v4:
            seal_failures.append(f"a version {bundle_version} bundle carries no export seal")
        elif require_seal:
            seal_failures.append("the bundle is not sealed and --require-seal was given")

    # ---------------------------------------------------------------------
    # Logged-tier digest: recomputed when the delivered tier is the whole
    # digested tier, untransformed (same rows, same order, same columns).
    # ---------------------------------------------------------------------
    logged_digest_state = "n/a"
    declared_digest = tiers.get("loggedDigest")
    # v5: the digest covers exactly the delivered logged rows (FR-042 item 5).
    if v5 and isinstance(declared_digest, dict) and logged_readable and declared_digest.get("count") != (logged_rows or 0):
        failures.append("logged tier differs from its recorded digest")
    if isinstance(declared_digest, dict) and _is_int(declared_digest.get("count")) and isinstance(declared_digest.get("sha256"), str):
        if (logged_readable and logged_rows is not None and logged_rows == declared_digest["count"]
                and not any(r.get("id") in transformed for r, _d in logged_list)):
            h = hashlib.sha256()
            for r, _d in logged_list:
                h.update(canonical_stringify(r).encode("utf-8"))
                h.update(b"\n")
            # The JS writer's canonical form; must not rely on anything Python
            # serialises differently (see _js_encode_scalar).
            if h.hexdigest() == declared_digest["sha256"]:
                logged_digest_state = "matches"
            else:
                logged_digest_state = "MISMATCH"
                failures.append("logged tier differs from its recorded digest")
        else:
            logged_digest_state = "not comparable (the delivered logged tier is a subset or transformed)"

    # ---------------------------------------------------------------------
    # v6: the source section, checked with the source's key.
    # ---------------------------------------------------------------------
    source_report: Optional[Dict[str, Any]] = None
    source_ok = True
    if source is not None and source_rows is not None:
        checked = _source_section_problem(
            bundle_dir=bundle_dir, source=source, rows=source_rows, events_path=events_path, position_ids=source_position_ids,
            head=source_head, stub_tally=source_stub_tally, stub_ids=source_stub_ids,
            redacted_ids=source_redacted_ids, redacted_data=source_redacted_data, outer_redacted=redacted_ids,
            logged_rows=logged_rows or 0, logged_path=logged_path, outer_withheld=declared_withheld, outer_tiers=tiers)
        if isinstance(checked, str):
            source_ok = False
            failures.append(checked)
        else:
            source_report = {
                "signer": source_signer or {"operatorId": "", "fingerprint": None, "signed": False},
                "exportId": source["exportId"], "positions": source["lines"] - len(source_rows["offsets"]),
                "stubs": len(source_stub_ids), "redactedRows": len(source_redacted_ids),
                "policyVersion": source_rows["redaction"]["policyVersion"] if source_rows["redaction"] else None,
                **checked,
            }

    # ---------------------------------------------------------------------
    # Attachments against the digests their events recorded at capture.
    # ---------------------------------------------------------------------
    refs_by_path: Dict[str, List[Dict[str, Any]]] = {}

    # `by_seal`: what vouches for these rows when they are not verified one by
    # one: this export's seal, or (v6) the source section's checks.
    def add_refs(rows: List[Tuple[Dict[str, Any], Any]], verified: bool, by_seal: Optional[bool] = None) -> None:
        vouched = seal_ok if by_seal is None else by_seal
        for r, d in rows:
            if not isinstance(d, dict):
                continue
            for ref in attachment_refs(str(r.get("agent_type") or ""), d):
                ref["verified"] = verified or vouched
                refs_by_path.setdefault(ref["path"], []).append(ref)

    add_refs(verified_rows, True)
    add_refs(unverified_rows, False)
    # v6: the source's redacted rows and its logged rows are vouched for by the
    # source's seal alone, never by this export's.
    add_refs(source_vouched, False, source_ok)
    add_refs(logged_list, False, source_ok if source is not None else seal_ok)
    declared_omissions: Dict[str, str] = {}
    for o in om:
        declared_omissions[o["path"]] = o["reason"]
    bound: List[str] = []
    bound_unverified: List[str] = []
    mismatched: List[str] = []
    omitted_declared: List[Tuple[str, str]] = []
    missing_undeclared: List[str] = []
    file_mismatch_paths = set()
    for rel in sorted(refs_by_path, key=_utf16_order):
        refs = refs_by_path[rel]
        target_file = bundle_dir / rel
        mode = read_path(target_file, _file_mode, regular=False, missing=0)
        if mode is None or rel in files_unreadable:
            continue
        if not stat.S_ISREG(mode):
            if rel in declared_omissions:
                omitted_declared.append((rel, declared_omissions[rel]))
            elif rel in listed or omissions_valid:
                missing_undeclared.append(rel)
                # Listed by the manifest and gone is removal after export in
                # any version. Unlisted and undeclared is only knowable from
                # v4, which declares every omission.
                if rel in listed or v4:
                    attachment_failures.append(
                        f"ATTACHMENT MISSING: {rel} is referenced by an event and absent"
                        + (" although the manifest lists it" if rel in listed
                           else ", and the export did not declare leaving it out"))
                if rel in listed:
                    file_mismatch_paths.add(rel)
            continue
        # Spec 080: an approved transcript is the masked prefix, not the saved
        # bytes its snapshot rows describe. It is bound when one of those rows
        # recorded the prefix the approval says it was made from.
        approved_file = approved.get(rel) if v5 else None
        if approved_file is not None:
            source = [r for r in refs if r["bytes"] == approved_file["sourceBytes"] and r["sha256"] == approved_file["sourceSha256"]]
            if not source:
                failures.append(f"RAW TRANSCRIPT UNBOUND: {rel} was made from a prefix no snapshot row in this bundle recorded")
                file_mismatch_paths.add(rel)
            elif any(r["verified"] for r in source):
                bound.append(rel)
            else:
                bound_unverified.append(rel)
            continue
        wrong = False
        unreadable = False
        for ref in refs:
            if ref["prefix"]:
                result = read_path(target_file, _hash_file, ref["bytes"] or 0)
                if result is None:
                    unreadable = True
                    continue
                got, n = result
                if n != ref["bytes"]:
                    got = ""
            else:
                got = actual.get(rel)
                if got is None:
                    result = read_path(target_file, _hash_file)
                    if result is None:
                        unreadable = True
                        continue
                    got = result[0]
            if got != ref["sha256"]:
                wrong = True
        if wrong:
            mismatched.append(rel)
            file_mismatch_paths.add(rel)
        elif unreadable:
            continue
        elif any(ref["verified"] for ref in refs):
            bound.append(rel)
        else:
            bound_unverified.append(rel)
    unbound = sorted((rel for rel in listed if rel.startswith(ATTACHMENT_DIRS) and rel not in refs_by_path), key=_utf16_order)
    for rel in sorted(approved, key=_utf16_order):
        if rel not in refs_by_path:
            failures.append(f"RAW TRANSCRIPT UNBOUND: {rel} was made from a prefix no snapshot row in this bundle recorded")
    unlisted: List[str] = []
    for d in ATTACHMENT_DIRS:
        p = bundle_dir / d
        if stat.S_ISDIR(read_path(p, _file_mode, regular=False) or 0):
            for name in sorted(read_path(p, os.listdir, regular=False) or (), key=_utf16_order):
                rel = d + name
                if rel not in listed and rel not in refs_by_path:
                    unlisted.append(rel)
    # A bundle is files. A symbolic link inside it makes a check read a file
    # the bundle does not hold; it is refused wherever it is.
    # lstat, so a Windows junction counts and the walk does not descend into it.
    for top, dirs, names in os.walk(bundle_dir, followlinks=False):
        linked = set()
        for name in sorted(dirs + names, key=_utf16_order):
            entry = Path(top) / name
            try:
                is_link = _is_link(os.lstat(entry))
            except OSError:
                continue
            if is_link:
                linked.add(name)
                failures.append(f"BUNDLE LINK: {entry.relative_to(bundle_dir).as_posix()} is a symbolic link")
        dirs[:] = [d for d in dirs if d not in linked]
    for rel in mismatched:
        attachment_failures.insert(0, f"ATTACHMENT MISMATCH: {rel} differs from the sha256 its event recorded")
    files_bad_other = [r for r in files_bad if r not in file_mismatch_paths]
    files_missing_other = [r for r in files_missing if r not in file_mismatch_paths]

    # ---------------------------------------------------------------------
    # Report
    # ---------------------------------------------------------------------
    integrity_failed = head_ok is False or bool(files_bad_other or files_missing_other
                                               or auth_failures or unchecked or failures)
    if integrity_failed:
        print("VERIFICATION FAILED: bundle integrity or authentication check failed")
    elif attachment_failures:
        print("VERIFICATION FAILED: attachment check failed")
    elif seal_failures:
        print("VERIFICATION FAILED: export seal check failed")
    elif malformed:
        print(f"MALFORMED BUNDLE: {malformed[0]}")
    elif unavailable:
        print(f"CANNOT CHECK: {unavailable[0]}")
    print_unchecked_signatures(sys.stdout)
    print("")
    print("RedLog bundle verification report")
    print("=" * 40)
    print(f"Bundle dir       : {bundle_dir}")
    print(f"Bundle version   : {bundle_version}")
    print(f"Engagement ID    : {bundle_engagement}")
    print(f"Events walked    : {walked}")
    for line in withheld_lines:
        print(f"Withheld         : {line}")
    for line in redacted_lines:
        print(f"Redacted         : {line}")
    for line in (source_lines(source_report) if source_report else []):
        print(f"Source           : {line}")
    for line in raw_transcript_lines:
        print(f"AI transcripts   : {line}")
    print(f"Manifest checksum: {checksum_state}")
    if projection:
        print("Evidence         : Projection (delivered subset)")
        print("Source chain     : NOT VERIFIED (omitted/transformed source records)")
        print(f"Omitted chained  : {source_chain['eventCount'] - before_seal}")
        print(f"Transformed rows : {len(transformed)} (source payload/signature not verified)")
        print("Projection limits: policy/transformation metadata is exporter-declared")
    elif not events_readable:
        print("Chain            : check incomplete")
    elif signed_no_operators:
        print("Chain            : authentication check incomplete")
    elif auth_failures or unchecked:
        print("Chain            : hashes consistent, but AUTHENTICATION FAILED (see below)")
    elif unauthenticated:
        print("Chain            : hash chain consistent, NOT AUTHENTICATED")
    else:
        print("Chain            : INTACT")
    if head_ok is True:
        print(f"Chain-head match : yes (recomputed matches manifest.chainHead)")
    elif head_ok is False:
        print(f"Chain-head match : NO — manifest.chainHead does not match recomputed head")
    elif not seal_block_valid or not events_readable:
        print("Chain-head match : NOT VERIFIED")
    elif projection:
        print("Chain-head match : n/a (source boundary, not delivered subset)")
    else:
        print(f"Chain-head match : n/a (manifest has no chainHead)")
    if seal_state in ("sealed", "consistent"):
        follows = "directly" if seal_row.get("prev_hash") == head_last else (
            "after rows recorded past the export boundary, which are not in this bundle")
        seal_status = "SEALED" if seal_ok else "CONSISTENT, SIGNATURE NOT VERIFIED"
        print(f"Seal             : {seal_status} (export {seal_id}; it follows the delivered chain {follows})")
        if seal_ok:
            print("                   rows before it and the manifest are as exported")
    elif seal_state == "unchecked":
        print("Seal             : NOT VERIFIED")
    elif seal_state == "mismatch" or (v4 and seal_failures):
        print("Seal             : FAILED (see below)")
    else:
        print(f"Seal             : NOT SEALED (bundle version {bundle_version} predates export seals)")
    print(f"Signatures       : {signed_ok} verified")
    if signed_ok:
        print(f"Signature check  : {signature_backend()}")
    if signed_no_pubkey:
        print(f"  no pubkey       : {signed_no_pubkey} (operator missing signerPubKey)")
    if unsigned:
        print(f"Unsigned events  : {unsigned}")
    for op_id, fps in sorted(signers.items(), key=_signer_order):
        for fp in fps:
            print(f"Signer           : {op_id}  sha256:{fp}")
    if signers:
        print("  compare these fingerprints with the operator out of band;")
        print("  a key taken from this bundle only proves the bundle agrees with itself")
    for change in ledger.changes:
        print(_key_change_line(change))
    if unendorsed_signed:
        print(f"  rows signed by an unendorsed key: {unendorsed_signed}")
    for line in auth_failures_shown:
        print(line)
    if unauthenticated:
        print("Authentication   : NONE — the events cannot be tied to a signer.")
        print("                   Anyone holding this bundle could have rewritten its events")
        print("                   and re-hashed them; the hashes cannot tell.")
    if logged_rows is not None:
        print(f"Logged tier      : {logged_rows} rows present in events_logged.jsonl")
        print(f"                   (not chained or signed; digest {logged_digest_state}"
              + ("; bytes sealed by the export)" if seal_ok else ")"))

    if not (unavailable or malformed):
        # Receiver provenance (FR-022-024): counted, never part of the verdict.
        prov = receiver_provenance(
            [{"tier": "chained", "hash_checked": True, "session_id": r.get("session_id"), "agent_type": r.get("agent_type"), "data": d}
             for r, d in verified_rows]
            + [{"tier": "chained", "hash_checked": False, "session_id": r.get("session_id"), "agent_type": r.get("agent_type"), "data": d}
               for r, d in unverified_rows]
            + [{"tier": "chained", "hash_checked": False, "session_id": r.get("session_id"), "agent_type": r.get("agent_type"), "data": d}
               for r, d in source_vouched]
            + [{"tier": "logged", "hash_checked": False, "session_id": r.get("session_id"), "agent_type": r.get("agent_type"), "data": d}
               for r, d in logged_list])
        pc, pl = prov["chained"], prov["logged"]
        print(f"Receiver stamp   : events.jsonl: {pc['proven']} proven, {pc['selfDescribed']} self-described, "
              f"{pc['undetermined']} cannot be determined")
        if logged_rows is not None:
            print(f"                   events_logged.jsonl: {pl['selfDescribed']} self-described"
                  + (f" ({pl['stamped']} stamped, not protected row by row)" if pl["stamped"] else "")
                  + f", {pl['undetermined']} cannot be determined")
        print("                   proven: the row and its session's session_start both carry _ingest, under checked hashes")
        if pc["selfDescribed"] or pl["selfDescribed"]:
            print("                   self-described: no stamp, a session_start without one, or a row not hashed one by one")
        if pc["undetermined"] or pl["undetermined"]:
            print("                   cannot be determined: the bundle holds no session_start of that session"
                  " (an export of selected rows can leave it out)")
        print("                   these counts do not change the verdict or the exit code")

    def show(label: str, items: List[str]) -> None:
        for rel in items[:20]:
            print(f"  {label:<15}: {rel}")
        if len(items) > 20:
            print(f"  {label:<15}: … and {len(items) - 20} more")

    print(f"Attachments      : {len(bound)} match the digest recorded at capture")
    if bound_unverified:
        print(f"                   {len(bound_unverified)} match only a logged or transformed row's digest"
              " (that row is not authenticated)")
    if unbound:
        print(f"                   {len(unbound)} unbound: in the bundle, referenced by no event in it —"
              " NOT verified against capture")
    if omitted_declared:
        print(f"                   {len(omitted_declared)} referenced and left out by the export (declared)")
        show("omitted", [f"{p} ({r})" for p, r in omitted_declared])
    if missing_undeclared:
        print(f"                   {len(missing_undeclared)} referenced and absent, not declared"
              + ("" if v4 else " (this bundle version cannot declare omissions)"))
        show("absent", missing_undeclared)
    if mismatched:
        print(f"                   {len(mismatched)} DIFFER from the digest recorded at capture")
        show("differs", mismatched)
    if unlisted:
        print(f"                   {len(unlisted)} present but in no manifest entry and no event (ignored)")

    if file_entries:
        if files_bad_other or files_missing_other:
            print("Manifest files   : MISMATCH")
            for rel in files_missing_other:
                print(f"  missing         : {rel}")
            for rel in files_bad_other:
                print(f"  sha256 differs  : {rel}")
        else:
            print(f"Manifest files   : {files_checked} verified (sha256 matches)")
        if verifier_absent:
            print(f"                   not in this copy: {', '.join(sorted(verifier_absent))} (not evidence)")
    for line in failures:
        print(f"FAILED           : {line}")
    for line in malformed:
        print(f"Malformed bundle : {line}")
    for line in attachment_failures:
        print(line)
    for line in seal_failures:
        print(f"SEAL MISMATCH: {line}")

    for line in dict.fromkeys(unavailable):
        print(f"Check unavailable: {line}")

    if integrity_failed:
        return 1
    if attachment_failures:
        print("Exit 4: an attachment does not match the evidence recorded for it.")
        return 4
    if seal_failures:
        print("Exit 5: the bundle is not what its export sealed.")
        return 5
    if unavailable or malformed:
        return 2
    if unauthenticated and not hash_only:
        print("Exit 3: not authenticated. Re-run with --hash-only to accept a hash-chain-only check.")
        return 3
    if unendorsed_changes and not hash_only:
        for c in unendorsed_changes:
            print(f"KEY CHANGE NOT ENDORSED: operator {c['operatorId']} changed key at {_iso_ms(c['at'])} "
                  f"to sha256:{c['fingerprint']}; not endorsed by the previous key")
        print("Exit 6: a signing key changed without the previous key's endorsement. Compare the new key's")
        print("        fingerprint with the operator out of band, or re-run with --hash-only to accept it.")
        return 6
    return 0


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def _console_cannot_fail() -> None:
    """The report quotes what the bundle says: operator ids, file names, the
    bundle's own path. A console whose code page lacks one of those
    characters (cp1252, cp950, cp932 on Windows) raised UnicodeEncodeError
    mid-report, a traceback instead of a verdict on an intact bundle. Keep
    each stream's own encoding, so a cp950 console still shows Chinese, and
    write only what it cannot show as a backslash escape."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(errors="backslashreplace")
            except Exception:
                pass


def main(argv: Optional[List[str]] = None) -> int:
    _console_cannot_fail()
    p = argparse.ArgumentParser(
        prog="redlog-verify",
        description="Verify a RedLog evidence bundle (hash chain + optional Ed25519 signatures).",
    )
    p.add_argument(
        "bundle",
        nargs="?",
        default=".",
        help="Path to a bundle directory or .zip file (default: current directory)",
    )
    p.add_argument("-v", "--verbose", action="store_true",
                   help="Print progress every 500 events")
    p.add_argument("--hash-only", action="store_true",
                   help="Report the hash chain without authentication: exit 0 with "
                        "the 'NOT AUTHENTICATED' verdict instead of exit 3 (no "
                        "signatures) or an unsigned row or missing signer key. A signature "
                        "that fails to verify is still a failure")
    p.add_argument("--require-seal", action="store_true",
                   help="Fail (exit 5) a bundle that carries no export seal, including "
                        "one of a version that predates seals")
    args = p.parse_args(argv)

    try:
        target = Path(_extended_length(str(Path(args.bundle).resolve())))
        mode = _file_mode(target)
        if stat.S_ISREG(mode) and target.suffix.lower() == ".zip":
            # Unzip to a temp dir so we can walk the manifest + events.
            with tempfile.TemporaryDirectory(prefix="redlog-verify-") as tmp:
                try:
                    zf = zipfile.ZipFile(target, "r")
                except zipfile.BadZipFile as exc:
                    raise CannotCheck(f"cannot read ZIP: {exc}") from exc
                root = Path(tmp)
                unreadable_members = {}
                # Members not extracted because they are not regular files: in
                # the archive, so not absent from it.
                special_members = set()
                with zf:
                    for member in zf.infolist():
                        # RedLog exports archive paths relative to the root.
                        parts = [part for part in member.filename.split("/") if part not in ("", ".", "..")]
                        # zipfile extracts Unix special files as plain bytes.
                        # Their archive metadata, not the extraction, defines their kind.
                        if not member.is_dir():
                            file_type = stat.S_IFMT(member.external_attr >> 16) if member.create_system == 3 else 0
                            if (file_type and file_type != stat.S_IFREG) or member.external_attr & 0x10:
                                special_members.add(root.joinpath(*parts))
                                continue
                        try:
                            zf.extract(member, root)
                        except (zipfile.BadZipFile, EOFError) as exc:
                            print(f"VERIFICATION FAILED: damaged ZIP member: {exc}", file=sys.stderr)
                            return 1
                        except (OSError, RuntimeError, NotImplementedError) as exc:
                            if parts:
                                unreadable_members[root.joinpath(*parts)] = f"ZIP member {member.filename}: {exc}"
                entries = set(root.iterdir())
                entries.update(root / path.relative_to(root).parts[0]
                               for path in unreadable_members if root in path.parents)
                if len(entries) == 1:
                    entry = entries.pop()
                    if entry.is_dir():
                        root = entry
                return verify_bundle(root, verbose=args.verbose, hash_only=args.hash_only,
                                     require_seal=args.require_seal, unreadable_members=unreadable_members,
                                     special_members=special_members)

        if stat.S_ISDIR(mode):
            return verify_bundle(target, verbose=args.verbose, hash_only=args.hash_only,
                                 require_seal=args.require_seal)

        raise CannotCheck(f"{target} is neither a readable directory nor a .zip")
    except (RecursionError, UnicodeError) as exc:
        print(f"VERIFICATION FAILED: malformed evidence: {exc}", file=sys.stderr)
        return 1
    except (CannotCheck, OSError) as exc:
        print(f"CANNOT CHECK: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
