"""Standalone checks for redlog-verify.py, also run by Vitest."""
import base64
import gzip
import hashlib
import json
from contextlib import nullcontext
import os
from pathlib import Path
import runpy
import shutil
import secrets
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch


FIXTURES = Path(__file__).resolve().parent
VERIFIER = FIXTURES.parent.parent / "tools" / "redlog-verify.py"
BLOCK_IMPORT = (
    "import runpy, sys; sys.modules['cryptography'] = None; "
    "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"
)


def run_bundle(bundle, fallback, *flags):
    entry = ["-c", BLOCK_IMPORT, str(VERIFIER)] if fallback else [str(VERIFIER)]
    return subprocess.run([sys.executable, "-I", *entry, str(bundle), *flags],
                          capture_output=True, text=True, check=False)


def fixtures():
    for group in ("provenance-vectors", "depth-vectors", "golden-pre071"):
        yield from sorted((FIXTURES / group).glob("bundle*.json.gz"))


def unpack(archive, target):
    with gzip.open(archive, "rt", encoding="utf-8") as fh:
        for name, content in json.load(fh).items():
            file = target / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(base64.b64decode(content))


def write_manifest(bundle, manifest):
    raw = json.dumps(manifest).encode()
    (bundle / "manifest.json").write_bytes(raw)
    (bundle / "manifest.sha256").write_text(hashlib.sha256(raw).hexdigest() + "\n")


def load_verifier(fallback):
    blocked = dict.fromkeys(name for name in sys.modules if name.startswith("cryptography."))
    blocked["cryptography"] = None
    with patch.dict(sys.modules, blocked) if fallback else nullcontext():
        return runpy.run_path(str(VERIFIER))["_load_ed25519_verifier"]()


def flip(data):
    # TEST 1 has an empty message, so there is no bit position to flip.
    return bytes([data[0] ^ 1]) + data[1:] if data else b"\x01"


class VerifierChecks(unittest.TestCase):
    fallback = True

    def test_rfc8032_and_malformed_inputs(self):
        verify, backend = load_verifier(self.fallback)
        self.assertEqual(backend().startswith("built-in verifier"), self.fallback)
        vectors = json.loads((FIXTURES / "ed25519-rfc8032.json").read_text())
        for v in vectors:
            key, msg, sig = (bytes.fromhex(v[k]) for k in ("publicKey", "message", "signature"))
            for label, k, m, s, want in (
                ("valid", key, msg, sig, True),
                ("message bit flip", key, flip(msg), sig, False),
                ("signature bit flip", key, msg, flip(sig), False),
                ("key bit flip", flip(key), msg, sig, False),
                ("short signature", key, msg, sig[:-1], False),
                ("short key", key[:-1], msg, sig, False),
                ("S equals group order", key, msg,
                 sig[:32] + (2**252 + 27742317777372353535851937790883648493).to_bytes(32, "little"), False),
                ("all-zero key", bytes(32), msg, sig, False),
                ("R is noncanonical", key, msg, (2**255 - 19).to_bytes(32, "little") + sig[32:], False),
            ):
                with self.subTest(vector=v["name"], input=label):
                    self.assertEqual(verify(base64.b64encode(k).decode(), m, s), want)

    def test_strict_ed25519_rules(self):
        verify, _ = load_verifier(self.fallback)
        vectors = json.loads((FIXTURES / "ed25519-strict.json").read_text())
        for v in vectors:
            with self.subTest(vector=v["name"]):
                key, msg, sig = (bytes.fromhex(v[k]) for k in ("publicKey", "message", "signature"))
                self.assertFalse(verify(base64.b64encode(key).decode(), msg, sig))

    def test_signed_bundles(self):
        for archive in fixtures():
            with self.subTest(archive=archive), tempfile.TemporaryDirectory() as temp:
                bundle = Path(temp)
                unpack(archive, bundle)
                result = run_bundle(bundle, self.fallback)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                backend = "built-in verifier (cryptography unavailable)" if self.fallback else "cryptography"
                self.assertIn("Signature check  : " + backend + "\n", result.stdout)

                # The event hash excludes the signature. A changed signature
                # should reach the signature check before any file-digest check.
                events = bundle / "events.jsonl"
                lines = events.read_bytes().splitlines()
                row = json.loads(lines[0])
                row["signature"] = base64.b64encode(flip(base64.b64decode(row["signature"]))).decode()
                lines[0] = json.dumps(row).encode()
                events.write_bytes(b"\n".join(lines) + b"\n")
                result = run_bundle(bundle, self.fallback)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertTrue(result.stderr.startswith("SIGNATURE INVALID"), result.stderr)


class NativeVerifierChecks(VerifierChecks):
    fallback = False

    def test_random_signatures_agree(self):
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

        native, native_backend = load_verifier(False)
        builtin, _ = load_verifier(True)
        self.assertEqual(native_backend(), "cryptography")
        for _ in range(10):
            key = Ed25519PrivateKey.generate()
            public = base64.b64encode(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)).decode()
            for _ in range(30):
                msg = os.urandom(64)
                sig = key.sign(msg)
                self.assertTrue(native(public, msg, sig))
                self.assertTrue(builtin(public, msg, sig))
                flipped = bytearray(sig)
                bit = secrets.randbelow(512)
                flipped[bit // 8] ^= 1 << (bit % 8)
                self.assertFalse(native(public, msg, bytes(flipped)))
                self.assertFalse(builtin(public, msg, bytes(flipped)))
        self.assertEqual(native_backend(), "cryptography")

    def test_broken_native_provider_falls_back(self):
        import builtins
        from cryptography.hazmat.primitives.asymmetric import ed25519
        from cryptography.exceptions import UnsupportedAlgorithm

        class PanicException(BaseException):
            pass

        load = runpy.run_path(str(VERIFIER))["_load_ed25519_verifier"]
        original_import = builtins.__import__

        def broken_import(name, *args, **kwargs):
            if name == ed25519.__name__:
                raise import_error
            return original_import(name, *args, **kwargs)

        for import_error in (RuntimeError("broken install"), PanicException()):
            with self.subTest(error=type(import_error)), patch("builtins.__import__", broken_import):
                self.assert_builtin_works(load())
        for import_error in (KeyboardInterrupt(), SystemExit(11)):
            with self.subTest(error=type(import_error)), patch("builtins.__import__", broken_import):
                with self.assertRaises(type(import_error)):
                    load()

        with patch.object(ed25519.Ed25519PublicKey, "from_public_bytes",
                          side_effect=UnsupportedAlgorithm("Ed25519 disabled")):
            self.assert_builtin_works(load())

        from_public_bytes = ed25519.Ed25519PublicKey.from_public_bytes
        with patch.object(ed25519.Ed25519PublicKey, "from_public_bytes",
                          side_effect=[from_public_bytes(bytes.fromhex(
                              "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")),
                              UnsupportedAlgorithm("second construction failed")]):
            verifier = load()
            self.assertEqual(verifier[1](), "cryptography")
            self.assert_builtin_works(verifier)

    def test_native_probe_requires_rejection(self):
        from cryptography.hazmat.primitives.asymmetric import ed25519

        with patch.object(ed25519.Ed25519PublicKey, "from_public_bytes") as make_key:
            make_key.return_value.verify.return_value = None
            self.assert_builtin_works(load_verifier(False))
            self.assertEqual(make_key.return_value.verify.call_count, 2)

    def assert_builtin_works(self, verifier):
        verify, backend = verifier
        v = json.loads((FIXTURES / "ed25519-rfc8032.json").read_text())[0]
        key, msg, sig = (bytes.fromhex(v[k]) for k in ("publicKey", "message", "signature"))
        self.assertTrue(verify(base64.b64encode(key).decode(), msg, sig))
        self.assertTrue(backend().startswith("built-in verifier"))


class ExitChecks(unittest.TestCase):
    def check(self, bundle, code, first_line, *flags):
        result = run_bundle(bundle, True, *flags)
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, code, output)
        self.assertTrue(output.lstrip().splitlines()[0].startswith(first_line), output)
        return output

    def test_unsigned_and_required_seal(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)
            (bundle / "events.jsonl").touch()
            write_manifest(bundle, {"bundleVersion": 3})
            report = self.check(bundle, 3, "RedLog bundle verification report")
            self.assertIn("NOT AUTHENTICATED", report)
            self.check(bundle, 0, "RedLog bundle verification report", "--hash-only")
            self.check(bundle, 5, "VERIFICATION FAILED: export seal", "--require-seal")

    def test_attachment_mismatch(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)
            data = {"filename": "capture.png", "sha256": hashlib.sha256(b"capture").hexdigest()}
            row = {"id": "capture", "agent_type": "screenshot", "data": data}
            rebuild = runpy.run_path(str(VERIFIER))["_rebuild_shapes"]
            row["hash"] = rebuild(row)[0][0][1]
            (bundle / "events.jsonl").write_text(json.dumps(row) + "\n")
            (bundle / "screenshots").mkdir()
            (bundle / "screenshots" / "capture.png").write_bytes(b"changed")
            write_manifest(bundle, {"bundleVersion": 3})
            self.check(bundle, 4, "VERIFICATION FAILED: attachment")
            result = self.read_error(bundle, "manifest.sha256", "read_bytes")
            report = result.stdout + result.stderr
            self.assertEqual(result.returncode, 4, report)
            self.assertIn("Check unavailable: manifest.sha256", report)

    def test_cannot_check(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)
            (bundle / "events.jsonl").mkdir()
            write_manifest(bundle, {"bundleVersion": 3})
            self.check(bundle, 2, "MALFORMED BUNDLE: events.jsonl missing")
            invalid_zip = bundle / "invalid.zip"
            invalid_zip.write_bytes(b"not a ZIP")
            self.check(invalid_zip, 2, "CANNOT CHECK: cannot read ZIP")
            self.check(bundle / "absent", 2, "CANNOT CHECK:")

        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)
            unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
            manifest = json.loads((bundle / "manifest.json").read_bytes())
            write_manifest(bundle, {**manifest, "bundleVersion": 999})
            self.check(bundle, 2, "CANNOT CHECK: unsupported bundle version", "--hash-only")
            (bundle / "README.md").unlink()
            report = self.check(bundle, 1, "VERIFICATION FAILED")
            self.assertIn("manifest file missing: README.md", report)

    def test_zip_member_failure_preserves_other_checks(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "bundle.zip"
            manifest = {"bundleVersion": 3, "files": [
                {"path": "a", "sha256": hashlib.sha256(b"a").hexdigest()},
                {"path": "b", "sha256": hashlib.sha256(b"b").hexdigest()},
            ]}
            for contents, want in ((b"b", 2), (b"changed", 1)):
                with zipfile.ZipFile(archive, "w") as target:
                    raw = json.dumps(manifest).encode()
                    target.writestr("bundle/manifest.json", raw)
                    target.writestr("bundle/manifest.sha256", hashlib.sha256(raw).hexdigest())
                    target.writestr("bundle/events.jsonl", b"")
                    target.writestr("bundle/a", b"a")
                    target.writestr("bundle/b", contents)
                command = """
import runpy, sys, zipfile
extract = zipfile.ZipFile.extract
def selective_extract(self, member, path):
    if member.filename == "bundle/a":
        raise OSError("simulated archive member I/O")
    return extract(self, member, path)
zipfile.ZipFile.extract = selective_extract
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
"""
                result = subprocess.run([sys.executable, "-I", "-c", command, str(VERIFIER), str(archive)],
                                        capture_output=True, text=True, check=False)
                self.assertEqual(result.returncode, want, result.stdout + result.stderr)
                self.assertIn("simulated archive member I/O", result.stdout)
            with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_STORED) as target:
                target.writestr("file", b"check that this ZIP content is intact")
            archive.write_bytes(archive.read_bytes().replace(b"is intact", b"is broken"))
            self.check(archive, 1, "VERIFICATION FAILED: damaged ZIP member")

    def test_zip_with_a_special_wrapper_member_is_not_one_without_it(self):
        # #370: unzip makes a link or a file of these; the archive has the wrapper.
        for shape in ("absent", "link", "directory bit"):
            with self.subTest(shape=shape), tempfile.TemporaryDirectory() as temp:
                bundle = Path(temp) / "bundle"
                unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
                archive = Path(temp) / "bundle.zip"
                with zipfile.ZipFile(archive, "w") as target:
                    for file in sorted(p for p in bundle.rglob("*") if p.is_file() and p.name != "verify.sh"):
                        target.write(file, file.relative_to(bundle).as_posix())
                    member = zipfile.ZipInfo("verify.sh")
                    if shape == "link":
                        member.create_system = 3
                        member.external_attr = 0o120777 << 16
                        target.writestr(member, "evil.sh")
                    elif shape == "directory bit":
                        member.create_system = 0
                        member.external_attr = 0x10
                        target.writestr(member, "echo verified")
                if shape == "absent":
                    self.assertIn("not in this copy: verify.sh", self.check(archive, 0, "RedLog bundle verification report"))
                else:
                    self.assertIn("missing         : verify.sh", self.check(archive, 1, "VERIFICATION FAILED"))

    @unittest.skipUnless(shutil.which("bash") and os.name != "nt", "POSIX wrapper requires bash")
    def test_posix_wrapper_passes_only_real_verdicts(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp) / "bundle"
            unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
            bin_dir = Path(temp) / "bin"
            bin_dir.mkdir()
            shim = bin_dir / "python3"
            shim.write_text("#!/bin/sh\nexit 127\n")
            shim.chmod(0o700)
            env = {**os.environ, "PATH": str(bin_dir) + os.pathsep + os.environ["PATH"]}
            command = ["bash", str(bundle / "verify.sh")]
            stub = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
            self.assertEqual(stub.returncode, 2, stub.stdout + stub.stderr)
            self.assertIn("Python 3.8 or later is not usable", stub.stderr)
            shim.unlink()
            shim.symlink_to(sys.executable)
            passed = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
            self.assertEqual(passed.returncode, 0, passed.stdout + passed.stderr)
            (bundle / "README.md").unlink()
            failed = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
            self.assertEqual(failed.returncode, 1, failed.stdout + failed.stderr)

    def test_report_precedence_when_evidence_is_missing_or_malformed(self):
        def change_manifest(bundle):
            manifest = json.loads((bundle / "manifest.json").read_bytes())
            write_manifest(bundle, {**manifest, "sanitizedOutOfScope": 7})

        def bad_signature(bundle):
            events = bundle / "events.jsonl"
            lines = events.read_bytes().splitlines(keepends=True)
            row = json.loads(lines[0])
            row["signature"] = base64.b64encode(flip(base64.b64decode(row["signature"]))).decode()
            lines[0] = json.dumps(row).encode() + b"\n"
            events.write_bytes(b"".join(lines))

        def recompute_chain_without_signer(bundle):
            events = bundle / "events.jsonl"
            rebuild = runpy.run_path(str(VERIFIER))["_rebuild_shapes"]
            prev = None
            with tempfile.TemporaryFile() as rewritten:
                for i, line in enumerate(events.read_bytes().splitlines()):
                    row = json.loads(line)
                    if i == 0:
                        row["data"] = {"changed": True}
                    row["operator_id"] = "unknown"
                    row["prev_hash"] = prev
                    row["hash"] = prev = rebuild(row)[0][0][1]
                    rewritten.write(json.dumps(row).encode() + b"\n")
                rewritten.seek(0)
                events.write_bytes(rewritten.read())
            manifest = json.loads((bundle / "manifest.json").read_bytes())
            for f in manifest["files"]:
                if f["path"] == events.name:
                    raw = events.read_bytes()
                    f.update(sha256=hashlib.sha256(raw).hexdigest(), bytes=len(raw))
            write_manifest(bundle, manifest)

        def append_bad_line(bundle):
            with (bundle / "events.jsonl").open("ab") as events:
                events.write(b"{\n")

        cases = (
            ("rehashed chain with unknown signers", recompute_chain_without_signer,
             1, "Chain-head match : NO"),
            ("edited anchor only", lambda b: (b / "chain_anchors.json").write_text("[{}]"),
             1, "sha256 differs  : chain_anchors.json"),
            ("edited anchor and deleted README",
             lambda b: ((b / "chain_anchors.json").write_text("[{}]"), (b / "README.md").unlink()),
             1, "sha256 differs  : chain_anchors.json"),
            ("edited manifest only", change_manifest, 5, "SEAL MISMATCH"),
            ("edited manifest and deleted README",
             lambda b: (change_manifest(b), (b / "README.md").unlink()), 1, "SEAL MISMATCH"),
            ("deleted operators", lambda b: (b / "operators.json").unlink(),
             1, "AUTHENTICATION FAILED"),
            ("signature before a malformed tail", lambda b: (bad_signature(b), append_bad_line(b)),
             1, "SIGNATURE INVALID"),
            ("signature with no manifest checksum",
             lambda b: (bad_signature(b), (b / "manifest.sha256").unlink()), 1, "SIGNATURE INVALID"),
            ("signature before a malformed tail and no checksum",
             lambda b: (bad_signature(b), append_bad_line(b), (b / "manifest.sha256").unlink()),
             1, "SIGNATURE INVALID"),
            ("malformed operators", lambda b: (b / "operators.json").write_text("{"),
             1, "operators.json: malformed"),
            ("missing checksum", lambda b: (b / "manifest.sha256").unlink(),
             1, "manifest checksum missing or malformed"),
            ("malformed checksum", lambda b: (b / "manifest.sha256").write_bytes(b"\xff"),
             1, "manifest checksum missing or malformed"),
            ("listed README absent", lambda b: (b / "README.md").unlink(), 1, "missing         : README.md"),
            ("malformed events", append_bad_line, 1, "malformed events.jsonl"),
        )
        for name, mutate, code, diagnostic in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                bundle = Path(temp)
                unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
                mutate(bundle)
                result = run_bundle(bundle, True)
                output = result.stdout + result.stderr
                self.assertEqual(result.returncode, code, output)
                self.assertIn(diagnostic, output)
                self.assertEqual(output.lstrip().startswith("CANNOT CHECK:"), code == 2, output)

    def read_error(self, bundle, file, method, error="PermissionError"):
        command = """
import errno, pathlib, runpy, sys
from unittest.mock import patch
file, method, error = sys.argv[1:4]
original = getattr(pathlib.Path, method)
def selective_read(path, *args, **kwargs):
    if path.name == file:
        if error == "PermissionError":
            raise PermissionError(errno.EACCES, "simulated permission error", str(path))
        raise OSError(errno.EIO, "simulated I/O error", str(path))
    return original(path, *args, **kwargs)
sys.argv = sys.argv[4:]
with patch.object(pathlib.Path, method, selective_read):
    runpy.run_path(sys.argv[0], run_name="__main__")
"""
        return subprocess.run([sys.executable, "-I", "-c", command, file, method,
                               error, str(VERIFIER), str(bundle)],
                              capture_output=True, text=True, check=False)

    def assert_unchecked_signatures(self, report, count):
        line = f"Signatures unchecked: {count} (operators.json missing, unreadable or malformed)"
        self.assertIn(line, report)
        self.assertLess(report.index(line), report.index("Chain-head match"))
        self.assertIn("Seal             : CONSISTENT, SIGNATURE NOT VERIFIED", report)
        self.assertNotIn("rows before it and the manifest are as exported", report)

    def test_nonregular_listed_files_are_missing(self):
        archive = FIXTURES / "provenance-vectors" / "bundle.json.gz"
        for name in ("operators.json", "README.md", "chain_anchors.json",
                     "events_logged.jsonl", "events.jsonl"):
            for layout in ("absent", "directory", "ZIP directory"):
                with self.subTest(name=name, layout=layout), tempfile.TemporaryDirectory() as temp:
                    bundle = Path(temp) / "bundle"
                    unpack(archive, bundle)
                    count = sum(bool(json.loads(line).get("signature"))
                                for line in (bundle / "events.jsonl").read_bytes().splitlines())
                    member = bundle / name
                    member.unlink()
                    if layout != "absent":
                        member.mkdir()
                    target = bundle
                    if layout == "ZIP directory":
                        target = Path(temp) / "bundle.zip"
                        with zipfile.ZipFile(target, "w") as zf:
                            for entry in bundle.rglob("*"):
                                zf.write(entry, entry.relative_to(bundle))
                    report = self.check(target, 1, "VERIFICATION FAILED")
                    self.assertIn(f"missing         : {name}", report)
                    self.assertNotIn("Check unavailable:", report)
                    if name == "operators.json":
                        self.assert_unchecked_signatures(report, count)

    @unittest.skipUnless(hasattr(os, "mkfifo"), "FIFO and POSIX symlink required")
    def test_nonregular_paths_are_never_opened_as_files(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)
            unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
            readme = bundle / "README.md"
            readme.unlink()
            readme.symlink_to(bundle, target_is_directory=True)
            self.check(bundle, 1, "VERIFICATION FAILED")
            readme.unlink()
            os.mkfifo(readme)
            result = subprocess.run([sys.executable, "-I", str(VERIFIER), str(bundle)],
                                    capture_output=True, text=True, check=False, timeout=10)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_regular_operators_read_error_fails_authentication(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp) / "bundle"
            unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
            count = sum(bool(json.loads(line).get("signature"))
                        for line in (bundle / "events.jsonl").read_bytes().splitlines())
            for error in ("PermissionError", "EIO"):
                with self.subTest(error=error):
                    result = self.read_error(bundle, "operators.json", "read_text", error)
                    report = result.stdout + result.stderr
                    self.assertEqual(result.returncode, 1, report)
                    self.assert_unchecked_signatures(report, count)
                    self.assertIn("Check unavailable: operators.json:", report)
                    self.assertNotIn("Check unavailable: bundle:", report)

    def test_regular_io_errors_do_not_override_other_failures(self):
        for name, code in (("manifest", 5), ("anchor", 1), ("signature", 1)):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                bundle = Path(temp)
                unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
                unreadable, method = "README.md", "open"
                if name == "manifest":
                    manifest = json.loads((bundle / "manifest.json").read_bytes())
                    write_manifest(bundle, {**manifest, "sanitizedOutOfScope": 7})
                    diagnostic = "SEAL MISMATCH"
                elif name == "anchor":
                    (bundle / "chain_anchors.json").write_text("[{}]")
                    diagnostic = "sha256 differs  : chain_anchors.json"
                else:
                    events = bundle / "events.jsonl"
                    rows = events.read_bytes().splitlines(keepends=True)
                    row = json.loads(rows[0])
                    row["signature"] = base64.b64encode(flip(base64.b64decode(row["signature"]))).decode()
                    rows[0] = json.dumps(row).encode() + b"\n"
                    events.write_bytes(b"".join(rows))
                    unreadable, method = "manifest.sha256", "read_bytes"
                    diagnostic = "SIGNATURE INVALID"
                result = self.read_error(bundle, unreadable, method)
                report = result.stdout + result.stderr
                self.assertEqual(result.returncode, code, report)
                self.assertIn(diagnostic, report)

    def test_independent_failures_precede_manifest_shape_errors(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)
            unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
            manifest = json.loads((bundle / "manifest.json").read_bytes())
            write_manifest(bundle, {**manifest, "seal": 5})
            self.check(bundle, 2, "MALFORMED BUNDLE: v4 manifest has no valid seal block")
            (bundle / "README.md").unlink()
            report = self.check(bundle, 1, "VERIFICATION FAILED")
            self.assertIn("missing         : README.md", report)

    @unittest.skipUnless(shutil.which("bash") and os.name != "nt", "POSIX wrapper requires bash")
    def test_bundle_directory_is_not_an_import_source(self):
        for module in ("json.py", "cryptography/__init__.py"):
            with self.subTest(module=module), tempfile.TemporaryDirectory() as temp:
                bundle = Path(temp) / "bundle"
                unpack(FIXTURES / "provenance-vectors" / "bundle.json.gz", bundle)
                shutil.copyfile(VERIFIER, bundle / VERIFIER.name)
                marker = Path(temp) / "imported"
                planted = bundle / module
                planted.parent.mkdir(parents=True, exist_ok=True)
                planted.write_text(f"open({str(marker)!r}, 'w').close()\nraise ImportError('sentinel')\n")
                bin_dir = Path(temp) / "bin"
                bin_dir.mkdir()
                (bin_dir / "python3").symlink_to(sys.executable)
                env = {**os.environ, "PATH": str(bin_dir) + os.pathsep + os.environ["PATH"]}
                commands = ([sys.executable, str(bundle / VERIFIER.name), str(bundle)],
                            ["bash", str(bundle / "verify.sh")])
                for command in commands:
                    for expected in (0, 1):
                        with self.subTest(command=command[0], expected=expected):
                            readme = bundle / "README.md"
                            original = readme.read_bytes()
                            if expected:
                                readme.write_bytes(original + b"changed")
                            result = subprocess.run(command, env=env, capture_output=True,
                                                    text=True, check=False)
                            readme.write_bytes(original)
                            self.assertFalse(marker.exists(), result.stdout + result.stderr)
                            self.assertEqual(result.returncode, expected, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
